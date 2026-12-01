// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError, createLedgerEntry, deleteLedgerEntry, getLedgerDaily, getLedgerSummary, getLedgerTotals,
  listLedgerCategories, listLedgerEntries, listLedgerTags, quickCreateLedgerEntry, recognizeLedgerImage,
  updateLedgerEntry,
} from "../api";
import { compressImageIfNeeded } from "../imageCompression";
import { isoDateOf, monthOf } from "../ledger";
import LedgerPanel from "../LedgerPanel";
import type { LedgerEntry, LedgerImageDraft } from "../types";

vi.mock("../api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api")>(),
  createLedgerEntry: vi.fn(), deleteLedgerEntry: vi.fn(), getLedgerDaily: vi.fn(), getLedgerSummary: vi.fn(),
  getLedgerTotals: vi.fn(), listLedgerCategories: vi.fn(), listLedgerEntries: vi.fn(), listLedgerTags: vi.fn(),
  quickCreateLedgerEntry: vi.fn(), recognizeLedgerImage: vi.fn(), updateLedgerEntry: vi.fn(),
}));

vi.mock("../imageCompression", () => ({
  compressImageIfNeeded: vi.fn(async (file: Blob, declaredMimeType: string) => ({
    blob: file,
    compressed: false,
    originalBytes: file.size,
    newBytes: file.size,
    originalWidth: 1,
    originalHeight: 1,
    newWidth: 1,
    newHeight: 1,
    originalType: declaredMimeType,
    newType: file.type || declaredMimeType,
    animationDropped: false,
  })),
}));

const entry: LedgerEntry = {
  id: "11111111-1111-4111-8111-111111111111", version: 3, kind: "expense",
  amount_cents: 2550, currency: "CNY", occurred_on: "2026-11-03", category: "餐饮",
  account: "现金", note: "午饭", tags: [], created_at: "2026-11-03T00:00:00Z", updated_at: "2026-11-03T00:00:00Z",
};
let container: HTMLDivElement;
let root: Root;

async function click(text: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find((element) => element.textContent?.trim() === text);
  expect(button, text).toBeTruthy();
  await act(async () => { button!.click(); });
}

function quickInput(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>('input[aria-label="一句话记账"]')!;
}

async function submitQuick(text: string): Promise<void> {
  const input = quickInput();
  await act(async () => {
    // 走原生 setter，React 才能感知到受控输入框的变化。
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    container.querySelector("form.ledger-quick")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.open = false; });
  vi.mocked(listLedgerEntries).mockResolvedValue([entry]);
  vi.mocked(listLedgerCategories).mockResolvedValue([{ kind: "expense", category: "餐饮", entry_count: 1 }]);
  vi.mocked(listLedgerTags).mockResolvedValue([]);
  vi.mocked(getLedgerSummary).mockResolvedValue({ month: "2026-11", totals: [{ currency: "CNY", income_cents: 0, expense_cents: 2550, balance_cents: -2550, entry_count: 1 }], categories: [] });
  vi.mocked(getLedgerTotals).mockResolvedValue([]);
  vi.mocked(getLedgerDaily).mockResolvedValue([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("记账界面", () => {
  it("renders server totals and deletes only after confirmation with the current version", async () => {
    await act(async () => root.render(<LedgerPanel />));
    expect(container.textContent).toContain("-¥25.50");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await click("删除");
    expect(deleteLedgerEntry).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    vi.mocked(deleteLedgerEntry).mockResolvedValue(undefined);
    await click("删除");
    expect(deleteLedgerEntry).toHaveBeenCalledWith(entry.id, 3);
    expect(listLedgerEntries).toHaveBeenCalledTimes(2);
  });

  it("submits editor values as integer cents with the read version", async () => {
    vi.mocked(updateLedgerEntry).mockResolvedValue(entry);
    await act(async () => root.render(<LedgerPanel />));
    await click("编辑");
    const form = container.querySelector("dialog form")!;
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(updateLedgerEntry).toHaveBeenCalledWith(entry.id, {
      kind: "expense", amount_cents: 2550, currency: "CNY", occurred_on: "2026-11-03",
      category: "餐饮", account: "现金", note: "午饭", tags: [],
    }, 3);
    expect(createLedgerEntry).not.toHaveBeenCalled();
    expect(container.querySelector("dialog")).toBeNull();
  });

  it("closes stale editors, reports conflicts and reloads server data", async () => {
    vi.mocked(updateLedgerEntry).mockRejectedValue(new ApiError("冲突", 409));
    await act(async () => root.render(<LedgerPanel />));
    await click("编辑");
    await act(async () => { container.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(container.textContent).toContain("已在其他设备修改");
    expect(container.querySelector("dialog")).toBeNull();
    expect(getLedgerSummary).toHaveBeenCalledTimes(2);
  });

  it("reports offline failures without showing data for the previous month", async () => {
    await act(async () => root.render(<LedgerPanel />));
    vi.mocked(listLedgerEntries).mockRejectedValue(new Error("网络不可用"));
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="上个月"]')!.click(); });
    expect(container.textContent).toContain("网络不可用");
    expect(container.textContent).not.toContain("午饭");
    expect(container.querySelectorAll(".ledger-totals article")).toHaveLength(0);
  });

  it("saves a sentence, shows what was recognized and opens it for editing", async () => {
    const today = isoDateOf();
    const saved: LedgerEntry = { ...entry, id: "22222222-2222-4222-8222-222222222222", version: 1,
      amount_cents: 1000, occurred_on: today, account: null, note: "今天早饭花了10元" };
    vi.mocked(quickCreateLedgerEntry).mockResolvedValue({ ...saved, parsed_by: "rule" });
    await act(async () => root.render(<LedgerPanel />));
    await submitQuick("  今天早饭花了10元 ");
    expect(quickCreateLedgerEntry).toHaveBeenCalledWith("今天早饭花了10元", today);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("已记下：餐饮 -¥10.00 · ");
    expect(container.querySelector('[role="status"]')?.textContent).not.toContain("本地模型");
    expect(quickInput().value).toBe("");
    expect(listLedgerEntries).toHaveBeenCalledTimes(2);
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ month: monthOf() }));
    expect(createLedgerEntry).not.toHaveBeenCalled();

    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="编辑刚记下的这一笔"]')!.click(); });
    const dialog = container.querySelector("dialog")!;
    expect(dialog.textContent).toContain("编辑流水");
    expect(dialog.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.value).toBe("10");
    vi.mocked(updateLedgerEntry).mockResolvedValue({ ...saved, version: 2 });
    await act(async () => { dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(updateLedgerEntry).toHaveBeenCalledWith(saved.id, expect.objectContaining({ amount_cents: 1000, occurred_on: today }), 1);
    expect(container.querySelector('[aria-label="编辑刚记下的这一笔"]')).toBeNull();
  });

  it("notes when the local model recognized the sentence and edits without the extra field", async () => {
    const today = isoDateOf();
    const saved: LedgerEntry = { ...entry, id: "33333333-3333-4333-8333-333333333333", version: 1,
      amount_cents: 1000, occurred_on: today, account: null, note: "今天早饭花了10元" };
    vi.mocked(quickCreateLedgerEntry).mockResolvedValue({ ...saved, parsed_by: "llm" });
    await act(async () => root.render(<LedgerPanel />));
    await submitQuick("今天早饭花了10元");
    const notice = container.querySelector('[role="status"]')?.textContent ?? "";
    expect(notice).toContain("已记下：餐饮 -¥10.00 · ");
    expect(notice).toContain("（本地模型识别）");

    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="编辑刚记下的这一笔"]')!.click(); });
    vi.mocked(updateLedgerEntry).mockResolvedValue({ ...saved, version: 2 });
    await act(async () => { container.querySelector("dialog form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(updateLedgerEntry).toHaveBeenCalledWith(saved.id, expect.not.objectContaining({ parsed_by: expect.anything() }), 1);
  });

  it("keeps the sentence and shows the reason below the input when it cannot be recognized", async () => {
    vi.mocked(quickCreateLedgerEntry).mockRejectedValue(new ApiError("没有识别到金额，请写明多少钱", 422));
    await act(async () => root.render(<LedgerPanel />));
    await submitQuick("早饭");
    expect(container.querySelector("#ledger-quick-error")?.textContent).toBe("没有识别到金额，请写明多少钱");
    expect(quickInput().value).toBe("早饭");
    expect(quickInput().getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).not.toContain("已记下");
    expect(container.querySelector("dialog")).toBeNull();
    expect(listLedgerEntries).toHaveBeenCalledTimes(1);
  });

  it("switches to the month of an entry recorded in another month", async () => {
    vi.mocked(quickCreateLedgerEntry).mockResolvedValue({ ...entry, occurred_on: "1999-03-05", parsed_by: "rule" });
    await act(async () => root.render(<LedgerPanel />));
    await submitQuick("1999年3月5号午饭25.5元");
    expect(container.textContent).toContain("已记下：餐饮 -¥25.50 · 1999年3月5日 · 现金");
    expect(container.querySelector<HTMLInputElement>('input[type="month"]')!.value).toBe("1999-03");
    // 只按新月份重新读取一次，不再多读一遍原来的月份。
    expect(listLedgerEntries).toHaveBeenCalledTimes(2);
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ month: "1999-03" }));
    expect(getLedgerSummary).toHaveBeenLastCalledWith("1999-03");
  });

  it("prefills a new entry from a recognized image and saves only after confirmation", async () => {
    const today = isoDateOf();
    const draft: LedgerImageDraft = {
      kind: "expense", amount_cents: 6000, currency: "CNY", occurred_on: today,
      category: "餐饮", account: "微信", note: "图片：星巴克", tags: [], parsed_by: "vision",
    };
    vi.mocked(recognizeLedgerImage).mockResolvedValue(draft);
    const saved: LedgerEntry = {
      ...entry, id: "44444444-4444-4444-8444-444444444444", version: 1,
      amount_cents: 6000, occurred_on: today, account: "微信", note: "图片：星巴克",
    };
    vi.mocked(createLedgerEntry).mockResolvedValue(saved);
    await act(async () => root.render(<LedgerPanel />));
    const input = container.querySelector<HTMLInputElement>('input[aria-label="选择记账图片"]')!;
    const file = new File([Uint8Array.from([1, 2, 3])], "receipt.jpg", { type: "image/jpeg" });
    await act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(compressImageIfNeeded).toHaveBeenCalledWith(file, "image/jpeg");
    expect(recognizeLedgerImage).toHaveBeenCalledWith(file, today);
    expect(createLedgerEntry).not.toHaveBeenCalled();
    const dialog = container.querySelector("dialog")!;
    expect(dialog.textContent).toContain("识别来源：视觉模型");
    expect(dialog.textContent).toContain("尚未写入");
    expect(dialog.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.value).toBe("60");
    expect(dialog.querySelector("textarea")!.value).toBe("图片：星巴克");
    await act(async () => {
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(createLedgerEntry).toHaveBeenCalledWith({
      kind: "expense", amount_cents: 6000, currency: "CNY", occurred_on: today,
      category: "餐饮", account: "微信", note: "图片：星巴克", tags: [],
    });
    expect(container.querySelector("dialog")).toBeNull();
  });

  it("searches all months after a keyword and restores the month when cleared", async () => {
    await act(async () => root.render(<LedgerPanel />));
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ month: monthOf() }));
    expect(vi.mocked(listLedgerEntries).mock.lastCall![0]).not.toHaveProperty("query");

    vi.mocked(listLedgerEntries).mockResolvedValue([]);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索流水"]')!;
    expect(input.maxLength).toBe(100);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "午饭");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ query: "午饭" }));
    expect(vi.mocked(listLedgerEntries).mock.lastCall?.[0]?.month).toBeUndefined();
    expect(container.textContent).toContain("没有找到匹配的流水");
    expect(container.textContent).toContain("在全部月份中搜索“午饭”");

    vi.mocked(listLedgerEntries).mockResolvedValue([entry]);
    await click("清空");
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ month: monthOf() }));
    expect(vi.mocked(listLedgerEntries).mock.lastCall![0]).not.toHaveProperty("query");
    expect(container.textContent).not.toContain("没有找到匹配的流水");
    expect(container.textContent).not.toContain("在全部月份中搜索");
  });

  it("shows image recognition errors under the quick entry box", async () => {
    vi.mocked(recognizeLedgerImage).mockRejectedValue(new ApiError("还没有配置图片记账识别", 503));
    await act(async () => root.render(<LedgerPanel />));
    const input = container.querySelector<HTMLInputElement>('input[aria-label="选择记账图片"]')!;
    const file = new File([Uint8Array.from([1])], "receipt.png", { type: "image/png" });
    await act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector("#ledger-quick-error")?.textContent).toBe("还没有配置图片记账识别");
    expect(container.querySelector("dialog")).toBeNull();
    expect(createLedgerEntry).not.toHaveBeenCalled();
  });

  it("filters across months when a tag is selected", async () => {
    vi.mocked(listLedgerTags).mockResolvedValue([{
      tag: "纽约旅游", entry_count: 2, first_on: "2026-10-02", last_on: "2026-11-20",
      totals: [{ currency: "CNY", income_cents: 0, expense_cents: 3500, balance_cents: -3500, entry_count: 2 }],
    }]);
    await act(async () => root.render(<LedgerPanel />));
    expect(container.textContent).toContain("标签统计");
    expect(container.textContent).toContain("支出 ¥35.00");
    const select = container.querySelector<HTMLSelectElement>('[aria-label="流水标签"]')!;
    expect(select).toBeTruthy();
    await act(async () => {
      select.value = "纽约旅游";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "纽约旅游" }));
    expect(vi.mocked(listLedgerEntries).mock.lastCall?.[0]?.month).toBeUndefined();
    expect(getLedgerDaily).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "纽约旅游" }));
    expect(vi.mocked(getLedgerDaily).mock.lastCall?.[0]?.month).toBeUndefined();
    expect(getLedgerTotals).toHaveBeenCalledWith(expect.objectContaining({ tag: "纽约旅游" }));
    expect(container.textContent).toContain("在全部月份中查看标签“纽约旅游”");
  });

  it("submits tags typed into the editor", async () => {
    vi.mocked(updateLedgerEntry).mockResolvedValue(entry);
    await act(async () => root.render(<LedgerPanel />));
    await click("编辑");
    const dialog = container.querySelector("dialog")!;
    const input = dialog.querySelector<HTMLInputElement>('input[aria-label="标签"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " #纽约旅游，买车、买车 ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(updateLedgerEntry).toHaveBeenCalledWith(entry.id, expect.objectContaining({
      tags: ["纽约旅游", "买车"],
    }), 3);
  });

  it("filters the list from a category subtotal and shows filtered totals", async () => {
    vi.mocked(getLedgerSummary).mockResolvedValue({
      month: "2026-11",
      totals: [{ currency: "CNY", income_cents: 0, expense_cents: 2550, balance_cents: -2550, entry_count: 1 }],
      categories: [{ currency: "CNY", kind: "expense", category: "餐饮", amount_cents: 2550, entry_count: 1 }],
    });
    vi.mocked(getLedgerTotals).mockResolvedValue([
      { currency: "CNY", income_cents: 0, expense_cents: 2550, balance_cents: -2550, entry_count: 1 },
    ]);
    await act(async () => root.render(<LedgerPanel />));
    expect(getLedgerTotals).not.toHaveBeenCalled();
    const button = container.querySelector<HTMLButtonElement>('[aria-label="筛选分类餐饮"]')!;
    expect(button).toBeTruthy();
    await act(async () => { button.click(); });
    expect(listLedgerEntries).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "expense", category: "餐饮" }));
    expect(getLedgerTotals).toHaveBeenCalledWith(expect.objectContaining({ kind: "expense", category: "餐饮" }));
    expect(container.querySelector<HTMLSelectElement>('[aria-label="流水方向"]')!.value).toBe("expense");
    expect(container.querySelector<HTMLSelectElement>('[aria-label="流水分类"]')!.value).toBe("餐饮");
    expect(container.textContent).toContain("筛选合计");
    expect(container.querySelector('[aria-label="筛选分类餐饮"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  it("does not request filtered totals without an active filter", async () => {
    await act(async () => root.render(<LedgerPanel />));
    expect(getLedgerTotals).not.toHaveBeenCalled();
    expect(getLedgerDaily).toHaveBeenCalledWith(expect.objectContaining({ month: monthOf() }));
    expect(container.textContent).not.toContain("筛选合计");
  });

  it("shows a day header whose subtotal comes from daily totals, and merges that day after loading more", async () => {
    const page = Array.from({ length: 500 }, (_, index) => ({
      ...entry,
      id: `day-${index}`,
      occurred_on: "2026-11-03",
    }));
    const extra = { ...entry, id: "day-extra", occurred_on: "2026-11-03", note: "晚饭" };
    vi.mocked(listLedgerEntries).mockResolvedValueOnce(page).mockResolvedValueOnce([extra]);
    vi.mocked(getLedgerDaily).mockResolvedValue([
      { date: "2026-11-03", currency: "CNY", income_cents: 5_000, expense_cents: 9_900, balance_cents: -4_900, entry_count: 501 },
      { date: "2026-10-01", currency: "USD", income_cents: 100, expense_cents: 0, balance_cents: 100, entry_count: 1 },
    ]);
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    await act(async () => root.render(<LedgerPanel />));
    expect(container.querySelectorAll(".ledger-day")).toHaveLength(1);
    const header = container.querySelector(".ledger-day")!;
    expect(header.textContent).toContain("11月3日 周二");
    expect(header.textContent).toContain("CNY 收入 ¥50.00 · 支出 ¥99.00");
    expect(header.textContent).not.toContain("¥25.50");
    await click("加载更多流水");
    expect(getLedgerDaily).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll(".ledger-day")).toHaveLength(1);
    expect(container.textContent).toContain("晚饭");

    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="查看 11月3日 周二 的流水"]')!.click(); });
    expect(scroll).toHaveBeenCalled();
    expect(container.querySelector(".ledger-daily-list button.is-highlighted")).toBeNull();
    scroll.mockClear();
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="查看 10月1日 周四 的流水"]')!.click(); });
    expect(scroll).not.toHaveBeenCalled();
    expect(container.querySelector(".ledger-daily-list button.is-highlighted")?.textContent).toContain("10月1日 周四");
  });

  it("requests daily totals with the active filter and drops the month while searching", async () => {
    vi.mocked(getLedgerSummary).mockResolvedValue({
      month: "2026-11",
      totals: [{ currency: "CNY", income_cents: 0, expense_cents: 2550, balance_cents: -2550, entry_count: 1 }],
      categories: [{ currency: "CNY", kind: "expense", category: "餐饮", amount_cents: 2550, entry_count: 1 }],
    });
    await act(async () => root.render(<LedgerPanel />));
    expect(getLedgerDaily).toHaveBeenLastCalledWith(expect.objectContaining({ month: monthOf() }));
    expect(vi.mocked(getLedgerDaily).mock.lastCall?.[0]).not.toHaveProperty("query");
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="筛选分类餐饮"]')!.click(); });
    expect(getLedgerDaily).toHaveBeenLastCalledWith(expect.objectContaining({ month: monthOf(), kind: "expense", category: "餐饮" }));

    const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索流水"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "午饭");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(getLedgerDaily).toHaveBeenLastCalledWith(expect.objectContaining({ query: "午饭", kind: "expense", category: "餐饮" }));
    expect(vi.mocked(getLedgerDaily).mock.lastCall?.[0]?.month).toBeUndefined();
  });
});
