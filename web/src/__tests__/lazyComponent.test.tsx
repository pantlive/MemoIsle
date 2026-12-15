// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lazyComponent } from "../lazyComponent";

type PanelModule = { default: () => ReactElement };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 可控的模块加载器：记录调用次数，并允许手动决定何时 resolve。 */
function createLoader() {
  let resolveLoad: ((value: PanelModule) => void) | null = null;
  const loader = vi.fn(() => new Promise<PanelModule>((resolve) => {
    resolveLoad = resolve;
  }));
  return {
    loader,
    finish: () => resolveLoad?.({ default: () => <p>loaded</p> }),
  };
}

describe("lazyComponent", () => {
  it("多次调用 preload 只触发一次加载", async () => {
    const { loader, finish } = createLoader();
    const Component = lazyComponent(loader);

    const pending = Promise.all([
      Component.preload(),
      Component.preload(),
      Component.preload(),
    ]);
    finish();
    await pending;

    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("预加载后再渲染不会重复加载", async () => {
    const { loader, finish } = createLoader();
    const Component = lazyComponent(loader, <p>loading</p>);

    const pending = Component.preload();
    finish();
    await pending;

    await act(async () => {
      root.render(<Component />);
    });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("loaded");
  });

  it("加载失败时 preload 把错误抛给调用方", async () => {
    const failure = new Error("chunk load failed");
    const loader = vi.fn(async () => {
      throw failure;
    });
    const Component = lazyComponent(loader);

    await expect(Component.preload()).rejects.toBe(failure);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("渲染时先显示 fallback，加载完成后显示内容", async () => {
    const { loader, finish } = createLoader();
    const Component = lazyComponent(loader, <p>loading</p>);

    await act(async () => {
      root.render(<Component />);
    });

    expect(container.textContent).toContain("loading");

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("loaded");
  });
});
