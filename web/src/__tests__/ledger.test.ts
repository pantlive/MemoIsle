import { describe, expect, it } from "vitest";

import { setLanguagePreference } from "../i18n";
import {
  LEDGER_PRESET_CATEGORIES,
  categoryOptions,
  centsToAmountInput,
  formatCents,
  formatDayHeader,
  formatEntryDate,
  formatMoney,
  formatMonthLabel,
  formatSignedAmount,
  formatTags,
  groupEntriesByDate,
  isValidMonth,
  isoDateOf,
  monthOf,
  parseAmountToCents,
  parseTagsInput,
  shiftMonth,
} from "../ledger";
import type { LedgerEntry } from "../types";

// 与 Android 端 LedgerTest.kt 使用同一组用例，两端换算结果必须一致。
describe("parseAmountToCents", () => {
  it.each([
    ["25", 2_500],
    ["25.5", 2_550],
    ["25.50", 2_550],
    ["0.01", 1],
    [".5", 50],
    ["12.", 1_200],
    ["1,234.56", 123_456],
    [" ¥1 234.5 ", 123_450],
    ["１２．３", 1_230],
    ["1000000000", 100_000_000_000],
  ])("parses %s", (input, cents) => {
    expect(parseAmountToCents(input)).toBe(cents);
  });

  it.each(["", "0", "0.00", ".", "-5", "1.234", "abc", "1e3", "9999999999", "1000000000.01", "12.3.4"])(
    "rejects %s",
    (input) => {
      expect(parseAmountToCents(input)).toBeNull();
    },
  );

  it("does not drift like floating point math", () => {
    expect(parseAmountToCents("0.1")! + parseAmountToCents("0.2")!).toBe(30);
    expect(parseAmountToCents("19.99")).toBe(1_999);
  });
});

describe("formatting cents", () => {
  it.each([
    [0, "0.00"],
    [1, "0.01"],
    [2_550, "25.50"],
    [123_456, "1,234.56"],
    [100_000_000_000, "1,000,000,000.00"],
    [-1_500, "-15.00"],
  ])("formats %d", (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  it.each([
    [2_500, "25"],
    [2_550, "25.50"],
    [1, "0.01"],
    [5, "0.05"],
    [123_456, "1234.56"],
  ])("fills the editor with %d", (cents, text) => {
    expect(centsToAmountInput(cents)).toBe(text);
    // 回填的文本再解析回来不变。
    expect(parseAmountToCents(text)).toBe(cents);
  });

  it("adds currency symbols and direction", () => {
    expect(formatMoney(-150, "CNY")).toBe("-¥1.50");
    expect(formatMoney(2_000, "USD")).toBe("$20.00");
    expect(formatMoney(100, "CHF")).toBe("CHF 1.00");
    expect(formatSignedAmount("expense", 2_550, "CNY")).toBe("-¥25.50");
    expect(formatSignedAmount("income", 2_550, "CNY")).toBe("+¥25.50");
  });
});

describe("months", () => {
  it.each([
    ["2026-01", -1, "2025-12"],
    ["2026-12", 1, "2027-01"],
    ["2026-11", 0, "2026-11"],
    ["2026-03", -14, "2025-01"],
    ["2026-03", 25, "2028-04"],
    ["2026-13", 1, "2026-13"],
  ])("shifts %s by %d", (month, delta, expected) => {
    expect(shiftMonth(month, delta)).toBe(expected);
  });

  it("validates and formats months", () => {
    expect(isValidMonth("2026-03")).toBe(true);
    expect(isValidMonth("2026-3")).toBe(false);
    expect(isValidMonth("2026-00")).toBe(false);
    expect(formatMonthLabel("2026-03")).toBe("2026年3月");
    expect(formatEntryDate("2026-11-03")).toBe("11月3日");
  });

  it("uses the local calendar date", () => {
    expect(monthOf(new Date(2026, 0, 31, 23, 59))).toBe("2026-01");
    expect(isoDateOf(new Date(2026, 1, 3, 0, 1))).toBe("2026-02-03");
  });
});

function dayEntry(id: string, occurredOn: string): LedgerEntry {
  return {
    id, version: 1, kind: "expense", amount_cents: 100, currency: "CNY", occurred_on: occurredOn,
    category: "餐饮", account: null, note: null, tags: [], created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-26T00:00:00Z",
  };
}

describe("groupEntriesByDate", () => {
  it("keeps incoming order and merges only a consecutive day", () => {
    const newer = dayEntry("a", "2026-11-26");
    const sameDay = dayEntry("b", "2026-11-26");
    const older = dayEntry("c", "2026-11-25");
    expect(groupEntriesByDate([newer, sameDay, older])).toEqual([
      { date: "2026-11-26", entries: [newer, sameDay] },
      { date: "2026-11-25", entries: [older] },
    ]);
    const early = dayEntry("d", "2026-11-03");
    const later = dayEntry("e", "2026-11-26");
    expect(groupEntriesByDate([early, later]).map((group) => group.date)).toEqual(["2026-11-03", "2026-11-26"]);
    expect(groupEntriesByDate([])).toEqual([]);
  });
});

describe("parseTagsInput", () => {
  it("splits on commas, enumeration marks and spaces, then strips hashes and duplicates", () => {
    expect(parseTagsInput(" #纽约旅游，买车、买车  周末度假 ")).toEqual(["纽约旅游", "买车", "周末度假"]);
    expect(parseTagsInput("# #买车")).toEqual(["买车"]);
    expect(parseTagsInput("")).toEqual([]);
    expect(parseTagsInput("#")).toEqual([]);
    expect(parseTagsInput("  ，、  ")).toEqual([]);
    expect(parseTagsInput("买车,买车")).toEqual(["买车"]);
    expect(parseTagsInput("纽约旅游 买车")).toEqual(["纽约旅游", "买车"]);
    expect(formatTags(["纽约旅游", "买车"])).toBe("纽约旅游、买车");
    expect(parseTagsInput(formatTags(["纽约旅游", "买车"]))).toEqual(["纽约旅游", "买车"]);
    expect(formatTags(null)).toBe("");
  });
});

describe("formatDayHeader", () => {
  it("formats Chinese and English headings and leaves invalid dates unchanged", () => {
    expect(formatDayHeader("2026-11-26")).toBe("11月26日 周四");
    expect(formatDayHeader("2026-11-03")).toBe("11月3日 周二");
    expect(formatDayHeader("2026-02-31")).toBe("2026-02-31");
    expect(formatDayHeader("not-a-date")).toBe("not-a-date");
    try {
      setLanguagePreference("en");
      expect(formatDayHeader("2026-11-26")).toBe("Thu, Nov 26");
      expect(formatDayHeader("2026-11-03")).toBe("Tue, Nov 3");
    } finally {
      setLanguagePreference("zh");
    }
  });
});

describe("categoryOptions", () => {
  it("lists presets first and appends used custom categories of the same kind", () => {
    const options = categoryOptions("expense", [
      { kind: "expense", category: "咖啡" },
      { kind: "income", category: "理财" },
      { kind: "expense", category: "餐饮" },
    ]);
    expect(options).toEqual([...LEDGER_PRESET_CATEGORIES.expense, "咖啡"]);
    expect(categoryOptions("income", [{ kind: "income", category: "理财" }])).toEqual(["工资", "其他", "理财"]);
  });
});
