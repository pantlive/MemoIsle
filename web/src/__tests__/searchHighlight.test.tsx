// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import HighlightedText from "../HighlightedText";
import {
  buildHighlightPattern,
  escapeRegExp,
  hasHighlight,
  highlightSegments,
  searchSourceLabel,
  splitSearchTokens,
} from "../searchHighlight";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("searchHighlight", () => {
  it("多个关键词同时高亮，不区分大小写", () => {
    expect(highlightSegments("Vector 数据库与向量检索", ["vector", "向量"])).toEqual([
      { text: "Vector", match: true },
      { text: " 数据库与", match: false },
      { text: "向量", match: true },
      { text: "检索", match: false },
    ]);
  });

  it("长词优先，短词不会把长词切碎", () => {
    expect(highlightSegments("向量数据库", ["向量", "向量数据库"])).toEqual([
      { text: "向量数据库", match: true },
    ]);
  });

  it("正则特殊字符按字面匹配", () => {
    expect(escapeRegExp("C++ (1.0)*")).toBe("C\\+\\+ \\(1\\.0\\)\\*");
    expect(highlightSegments("学 C++ 和 a.b", ["C++", "."])).toEqual([
      { text: "学 ", match: false },
      { text: "C++", match: true },
      { text: " 和 a", match: false },
      { text: ".", match: true },
      { text: "b", match: false },
    ]);
    expect(hasHighlight("abc", [".*"])).toBe(false);
  });

  it("没有关键词时原样返回", () => {
    expect(buildHighlightPattern(["", "  "])).toBeNull();
    expect(highlightSegments("原文", [])).toEqual([{ text: "原文", match: false }]);
    expect(highlightSegments("", ["x"])).toEqual([]);
  });

  it("拆分关键词时去重并支持中文标点", () => {
    expect(splitSearchTokens(" 向量，数据库 向量  RAG,rag ")).toEqual(["向量", "数据库", "RAG"]);
  });

  it("命中来源有中文名称", () => {
    expect(searchSourceLabel("ocr")).toBe("图片文字");
    expect(searchSourceLabel("transcript")).toBe("转写");
  });

  it("组件用 <mark> 渲染命中，不解析 HTML", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(<HighlightedText text="<b>危险</b> 危险" tokens={["危险"]} />));
    const marks = container.querySelectorAll("mark");
    expect(marks).toHaveLength(2);
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toBe("<b>危险</b> 危险");
    act(() => root.unmount());
  });
});
