import { describe, expect, it } from "vitest";

import { MAX_TAGS, mergeTags, parseTagInput } from "../resourceTags";

describe("parseTagInput", () => {
  it("支持逗号、顿号和空格分隔", () => {
    expect(parseTagInput("React，前端、Vue, Svelte  Solid")).toEqual([
      "React", "前端", "Vue", "Svelte", "Solid",
    ]);
  });

  it("去掉 # 前缀、空项和重复项", () => {
    expect(parseTagInput("#React ##前端 # React")).toEqual(["React", "前端"]);
  });

  it("最多保留 20 个", () => {
    const text = Array.from({ length: 30 }, (_, index) => `t${index}`).join(",");
    expect(parseTagInput(text)).toHaveLength(MAX_TAGS);
  });
});

describe("mergeTags", () => {
  it("追加新词并去重，保持原有顺序", () => {
    expect(mergeTags(["a", "b"], ["b", "#c", " ", "d"])).toEqual(["a", "b", "c", "d"]);
  });

  it("最多保留 20 个", () => {
    const current = Array.from({ length: 19 }, (_, index) => `t${index}`);
    expect(mergeTags(current, ["x", "y"])).toHaveLength(MAX_TAGS);
    expect(mergeTags(current, ["x", "y"]).at(-1)).toBe("x");
  });
});
