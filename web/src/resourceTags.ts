export const MAX_TAGS = 20;

function cleanTag(tag: string): string {
  return tag.replace(/^#+/, "").trim();
}

// 关键词输入支持逗号、顿号或空格分隔，允许带 # 前缀。
export function parseTagInput(value: string): string[] {
  const tags = value
    .split(/[,，、\s]+/)
    .map(cleanTag)
    .filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

// 把新增关键词并入现有列表：去 # 前缀、去空、去重，最多保留 MAX_TAGS 个。
export function mergeTags(current: string[], incoming: string[]): string[] {
  const merged = [...current, ...incoming].map(cleanTag).filter(Boolean);
  return [...new Set(merged)].slice(0, MAX_TAGS);
}
