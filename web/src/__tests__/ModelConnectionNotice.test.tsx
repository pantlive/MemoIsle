// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModelConnectionNotice } from "../ModelConnectionNotice";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button"))
    .find((node) => node.textContent === label);
  if (!found) throw new Error(`没有找到按钮：${label}`);
  return found;
}

describe("模型服务提醒条", () => {
  it("没有失败项时不渲染", () => {
    act(() => {
      root.render(
        <ModelConnectionNotice
          failures={[]}
          onOpenSettings={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
    });
    expect(container.textContent).toBe("");
  });

  it("逐条显示服务名和后端文案，按钮分别去设置和忽略", () => {
    const onOpenSettings = vi.fn();
    const onDismiss = vi.fn();
    act(() => {
      root.render(
        <ModelConnectionNotice
          failures={[
            { provider: "deepseek", message: "密钥无效" },
            { provider: "jev", message: "模型响应超时" },
          ]}
          onOpenSettings={onOpenSettings}
          onDismiss={onDismiss}
        />,
      );
    });

    const text = container.textContent ?? "";
    expect(text).toContain("DeepSeek 模型服务无法连接：密钥无效");
    expect(text).toContain("Jev · TypeSafe AI 模型服务无法连接：模型响应超时");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("密钥无效");

    act(() => { button("去设置").click(); });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    act(() => { button("忽略").click(); });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
