import { t } from "./i18n";
import type { MemoSearchSource } from "./types";

/**
 * 搜索关键词高亮：把文本切成「命中 / 未命中」片段，交给组件用 <mark> 渲染。
 *
 * 只做字符串切分，不拼 HTML，也不使用 innerHTML；关键词里的正则特殊字符
 * 一律转义，按字面匹配。多个关键词同时高亮，长词优先，避免短词把长词切碎。
 */

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** 与服务端一致：最多参与匹配的关键词数量。 */
const MAX_TOKENS = 12;

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 把搜索框输入拆成关键词：按空白和常见标点分隔，去重（不区分大小写）。 */
export function splitSearchTokens(query: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of query.split(/[\s,，;；、]+/u)) {
    const token = part.trim();
    if (!token) continue;
    const folded = token.toLocaleLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    tokens.push(token);
    if (tokens.length >= MAX_TOKENS) break;
  }
  return tokens;
}

export function buildHighlightPattern(tokens: readonly string[]): RegExp | null {
  const cleaned = [...new Set(tokens.map((token) => token.trim()).filter(Boolean))]
    .sort((left, right) => right.length - left.length);
  if (cleaned.length === 0) return null;
  return new RegExp(cleaned.map(escapeRegExp).join("|"), "giu");
}

export function highlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  const pattern = buildHighlightPattern(tokens);
  if (!pattern || !text) return text ? [{ text, match: false }] : [];
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const found of text.matchAll(pattern)) {
    const index = found.index ?? 0;
    if (found[0].length === 0) continue;
    if (index > cursor) segments.push({ text: text.slice(cursor, index), match: false });
    segments.push({ text: found[0], match: true });
    cursor = index + found[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}

export function hasHighlight(text: string, tokens: readonly string[]): boolean {
  return highlightSegments(text, tokens).some((segment) => segment.match);
}

export function searchSourceLabel(source: MemoSearchSource): string {
  switch (source) {
    case "title": return t("标题");
    case "content": return t("正文");
    case "ocr": return t("图片文字");
    case "transcript": return t("转写");
    case "word": return t("释义");
    case "summary": return t("网页摘要");
    case "link": return t("网址");
    case "tags": return t("标签");
    default: return source;
  }
}
