import { describe, expect, it } from "vitest";
import { extractCaptureUrl, suggestCaptureType } from "../captureTypeSuggestion";
import { parseClipboardWord } from "../clipboardWord";
import { normalizeWebUrl, sourceHost } from "../webUrl";

describe("parseClipboardWord", () => {
  it("splits lemma, phonetic and Chinese meaning", () => {
    expect(parseClipboardWord("serendipity /ˌserənˈdɪpəti/ 意外发现")).toEqual({
      lemma: "serendipity",
      phonetic: "/ˌserənˈdɪpəti/",
      meaning: "意外发现",
      example: null,
    });
  });

  it("rejects urls, paths and sentences", () => {
    expect(parseClipboardWord("https://example.com")).toBeNull();
    expect(parseClipboardWord("src/App.tsx")).toBeNull();
    expect(parseClipboardWord("This is a sentence.")).toBeNull();
    expect(parseClipboardWord("   ")).toBeNull();
  });
});

describe("capture type suggestion", () => {
  it("extracts the first url without trailing punctuation", () => {
    expect(extractCaptureUrl("看看 https://a.test/x）。")).toBe("https://a.test/x");
    expect(extractCaptureUrl("纯文字")).toBeNull();
  });

  it("stops at quotes around the link but keeps apostrophes in the path", () => {
    for (const text of [
      "<a href='https://a.test/x' title='说明'>",
      "<a href='https://a.test/x'title='说明'>",
      "<a href='https://a.test/x'/>",
      '<a href="https://a.test/x">链接</a>',
      "看'https://a.test/x'很好",
      "https://a.test/x'",
    ]) {
      expect(extractCaptureUrl(text), text).toBe("https://a.test/x");
    }
    expect(extractCaptureUrl("'https://a.test/it's-here'")).toBe("https://a.test/it's-here");
  });

  it("takes only the first link when quoted links are glued to other text", () => {
    for (const text of [
      "'https://example.com/a'and'https://example.com/b'",
      "'https://example.com/a'and https://example.com/b",
      "'https://example.com/a'andhttps://example.com/b",
      "'https://example.com/a'https://example.com/b",
      "'https://example.com/a''https://example.com/b'",
      "'https://example.com/a','https://example.com/b'",
      "'https://example.com/a'and more",
    ]) {
      expect(extractCaptureUrl(text), text).toBe("https://example.com/a");
    }
    for (const [text, url] of [
      ["'https://example.com/it's-here'and'https://example.com/b'", "https://example.com/it's-here"],
      ["'https://example.com/it's-here'and", "https://example.com/it's-here"],
      ["'https://example.com/r?u=https://example.com/b'", "https://example.com/r?u=https://example.com/b"],
    ]) {
      expect(extractCaptureUrl(text), text).toBe(url);
    }
  });

  it("suggests resource for text containing a url", () => {
    expect(suggestCaptureType({ title: "", body: "https://a.test", url: "" })?.type).toBe(
      "resource",
    );
    expect(suggestCaptureType({ title: "", body: "", url: "" })).toBeNull();
  });
});

describe("web urls", () => {
  it("normalizes and reads hosts", () => {
    expect(normalizeWebUrl("example.com/a")).toMatch(/^https?:\/\/example\.com\/a$/);
    expect(sourceHost("https://www.example.com/path")).toMatch(/example\.com$/);
    expect(sourceHost(null)).toBe("网页资料");
  });
});
