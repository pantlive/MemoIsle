// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import TagInput from "../TagInput";

let container: HTMLDivElement;
let root: Root;
let latest: string[] = [];

function Harness({
  initial = [],
  suggestions,
  suggestionLabel,
}: {
  initial?: string[];
  suggestions?: string[];
  suggestionLabel?: string;
}) {
  const [value, setValue] = useState<string[]>(initial);
  latest = value;
  return <TagInput value={value} onChange={setValue} suggestions={suggestions} suggestionLabel={suggestionLabel} />;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  latest = [];
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function input(): HTMLInputElement {
  return container.querySelector(".tag-input-box input") as HTMLInputElement;
}

function type(text: string) {
  const el = input();
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    input().dispatchEvent(event);
  });
  return event;
}

describe("TagInput", () => {
  it("回车提交关键词且不触发表单提交", () => {
    act(() => root.render(<Harness />));
    type("React");
    const event = press("Enter");
    expect(event.defaultPrevented).toBe(true);
    type("前端");
    press("Enter");
    expect(latest).toEqual(["React", "前端"]);
    expect(input().value).toBe("");
  });

  it("逗号提交关键词", () => {
    act(() => root.render(<Harness />));
    type("Vue");
    press(",");
    expect(latest).toEqual(["Vue"]);
  });

  it("输入法组字期间不提交", () => {
    act(() => root.render(<Harness />));
    type("qianduan");
    press("Enter", { isComposing: true });
    expect(latest).toEqual([]);
    expect(input().value).toBe("qianduan");
  });

  it("输入框为空时 Backspace 删除最后一个", () => {
    act(() => root.render(<Harness initial={["a", "b"]} />));
    press("Backspace");
    expect(latest).toEqual(["a"]);
  });

  it("点 × 删除指定关键词", () => {
    act(() => root.render(<Harness initial={["a", "b"]} />));
    const remove = container.querySelector(".tag-input-chip button") as HTMLButtonElement;
    act(() => remove.click());
    expect(latest).toEqual(["b"]);
  });

  it("点建议词加入，已加入的不再出现", () => {
    act(() => root.render(<Harness initial={["a"]} suggestions={["a", "b"]} />));
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".tag-input-suggestion"));
    expect(buttons.map((node) => node.textContent)).toEqual(["+b"]);
    act(() => buttons[0].click());
    expect(latest).toEqual(["a", "b"]);
    expect(container.querySelector(".tag-input-suggestion")).toBeNull();
  });

  it("传入标题时显示，且建议词最多 12 个", () => {
    const many = Array.from({ length: 20 }, (_, index) => `s${index}`);
    act(() => root.render(<Harness suggestions={many} suggestionLabel="最近用过" />));
    expect(container.querySelector(".tag-input-suggestions-label")?.textContent).toBe("最近用过");
    expect(container.querySelectorAll(".tag-input-suggestion")).toHaveLength(12);
  });

  it("没有建议词时不显示标题", () => {
    act(() => root.render(<Harness suggestions={[]} suggestionLabel="最近用过" />));
    expect(container.querySelector(".tag-input-suggestions-label")).toBeNull();
  });

  it("达到 20 个后禁用输入框", () => {
    const full = Array.from({ length: 20 }, (_, index) => `t${index}`);
    act(() => root.render(<Harness initial={full} />));
    expect(input().disabled).toBe(true);
  });
});
