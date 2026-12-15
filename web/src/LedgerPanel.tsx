import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import "./styles/ledger.css";

import {
  ApiError, createLedgerEntry, deleteLedgerEntry, getLedgerDaily, getLedgerSummary, getLedgerTotals,
  listLedgerCategories, listLedgerEntries, listLedgerTags, quickCreateLedgerEntry, recognizeLedgerImage,
  updateLedgerEntry,
} from "./api";
import Icon from "./Icon";
import { compressImageIfNeeded } from "./imageCompression";
import {
  categoryOptions, centsToAmountInput, formatDayHeader, formatEntryDate, formatMoney, formatMonthLabel,
  formatSignedAmount, formatTags, groupEntriesByDate, isoDateOf, LEDGER_CURRENCIES, LEDGER_MAX_TAGS,
  LEDGER_TAG_MAX_LENGTH, ledgerKindLabels, monthOf, parseAmountToCents, parseTagsInput, shiftMonth,
} from "./ledger";
import type {
  LedgerCategoryUsage, LedgerCurrencyTotal, LedgerDailyTotal, LedgerEntry, LedgerEntryInput, LedgerImageParsedBy, LedgerKind, LedgerSummary, LedgerTagUsage,
} from "./types";
import { t } from "./i18n";
import { useI18n } from "./I18nProvider";

const PARSED_BY_LABELS: Record<LedgerImageParsedBy, string> = {
  get vision() { return t("视觉模型"); },
  get llm() { return t("本地模型"); },
  get rule() { return t("规则"); },
};

const PAGE_SIZE = 500;
const QUICK_TEXT_MAX_LENGTH = 200;
const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_MAX_LENGTH = 100;
const describe = (error: unknown): string => error instanceof Error ? error.message : t("操作失败，请重试。");

/** 一句话记账成功后的识别结果，例如「餐饮 -¥10.00 · 11月16日 · 微信」；不是今年的带上年份。 */
function describeQuickEntry(entry: LedgerEntry): string {
  const year = entry.occurred_on.slice(0, 4);
  const day = formatEntryDate(entry.occurred_on);
  const date = year === String(new Date().getFullYear()) ? day : t("{year}年{day}", { year, day });
  return [`${entry.category} ${formatSignedAmount(entry.kind, entry.amount_cents, entry.currency)}`, date, entry.account]
    .filter(Boolean).join(" · ");
}

interface MutationOptions<T> {
  /** 自定义成功提示；返回的 month 与当前月份不同时切过去，由切月触发重新读取。 */
  onSuccess?: (result: T) => { notice: string; month?: string };
  /** 自定义失败提示的位置，例如一句话记账显示在输入框下方。 */
  onError?: (message: string) => void;
}

function LedgerEditor({ entry, draft = null, parsedBy = null, month, categories, tagOptions, busy, error, onClose, onSave }: {
  entry: LedgerEntry | null;
  /** 图片识别出的草稿；有 entry 时忽略，保存仍走新建。 */
  draft?: LedgerEntryInput | null;
  parsedBy?: LedgerImageParsedBy | null;
  month: string;
  categories: LedgerCategoryUsage[];
  tagOptions: string[];
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (input: LedgerEntryInput) => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const initial = entry ?? draft;
  const [kind, setKind] = useState<LedgerKind>(initial?.kind ?? "expense");
  const [amount, setAmount] = useState(initial ? centsToAmountInput(initial.amount_cents) : "");
  const [currency, setCurrency] = useState(initial?.currency ?? "CNY");
  const [date, setDate] = useState(initial?.occurred_on ?? (month === monthOf() ? isoDateOf() : `${month}-01`));
  const [category, setCategory] = useState(initial?.category ?? t("餐饮"));
  const [account, setAccount] = useState(initial?.account ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [tagsText, setTagsText] = useState(formatTags(initial?.tags));
  const [validation, setValidation] = useState("");

  useEffect(() => {
    // 原生模态框负责焦点约束与关闭后恢复焦点。
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const cents = parseAmountToCents(amount);
    if (cents === null) {
      setValidation(t("请输入大于 0、最多两位小数且不超过 10 亿元的金额。"));
      return;
    }
    if (!category.trim() || !/^[A-Z]{3}$/.test(currency.trim().toUpperCase())) {
      setValidation(t("请填写分类和三位字母币种。"));
      return;
    }
    const tags = parseTagsInput(tagsText);
    if (tags.length > LEDGER_MAX_TAGS || tags.some((tag) => [...tag].length > LEDGER_TAG_MAX_LENGTH)) {
      setValidation(t("标签最多 10 个，每个最多 20 个字。"));
      return;
    }
    setValidation("");
    onSave({ kind, amount_cents: cents, currency: currency.trim().toUpperCase(), occurred_on: date,
      category: category.trim(), account: account.trim() || null, note: note.trim() || null, tags });
  }

  return <dialog ref={dialog} className="ledger-dialog" aria-labelledby="ledger-editor-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <h2 id="ledger-editor-title">{entry ? t("编辑流水") : t("记一笔")}</h2>
      {parsedBy && <p className="ledger-source">{t("识别来源：{value}。请核对后再保存，尚未写入。", { value: PARSED_BY_LABELS[parsedBy] })}</p>}
      <fieldset disabled={busy} className="ledger-fields">
        <label>{t("方向")}<select aria-label={t("方向")} value={kind} onChange={(event) => {
          const value = event.target.value as LedgerKind;
          setKind(value); setCategory(value === "income" ? t("工资") : t("餐饮"));
        }}><option value="expense">{t("支出")}</option><option value="income">{t("收入")}</option></select></label>
        <label>{t("金额")}<input autoFocus inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required placeholder="0.00" /></label>
        <label>{t("币种")}<input list="ledger-currencies" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} maxLength={3} pattern="[A-Za-z]{3}" required /></label>
        <datalist id="ledger-currencies">{LEDGER_CURRENCIES.map((value) => <option key={value} value={value} />)}</datalist>
        <label>{t("日期")}<input type="date" value={date} min="1900-01-01" max="2100-12-31" onChange={(event) => setDate(event.target.value)} required /></label>
        <label>{t("分类")}<input list="ledger-category-options" value={category} onChange={(event) => setCategory(event.target.value)} maxLength={30} required /></label>
        <datalist id="ledger-category-options">{categoryOptions(kind, categories).map((value) => <option key={value} value={value} />)}</datalist>
        <label>{t("账户（选填）")}<input value={account} onChange={(event) => setAccount(event.target.value)} maxLength={30} placeholder={t("如现金、银行卡")} /></label>
        <label className="ledger-wide">{t("标签（选填）")}<input aria-label={t("标签")} list="ledger-tag-options" value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder={t("如：纽约旅游、买车")} /></label>
        <datalist id="ledger-tag-options">{tagOptions.map((value) => <option key={value} value={value} />)}</datalist>
        <label className="ledger-wide">{t("备注（选填）")}<textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={3} /></label>
      </fieldset>
      {(validation || error) && <p role="alert" className="ledger-error">{validation || error}</p>}
      <div className="ledger-actions"><button type="button" onClick={onClose} disabled={busy}>{t("取消")}</button><button className="primary" disabled={busy}>{busy ? t("保存中…") : t("保存")}</button></div>
    </form>
  </dialog>;
}

export default function LedgerPanel() {
  const { t } = useI18n();
  const [month, setMonth] = useState(monthOf);
  const [kind, setKind] = useState<LedgerKind | "">("");
  const [category, setCategory] = useState("");
  const [tag, setTag] = useState("");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [filteredTotals, setFilteredTotals] = useState<LedgerCurrencyTotal[] | null>(null);
  const [daily, setDaily] = useState<LedgerDailyTotal[]>([]);
  const [highlightedDay, setHighlightedDay] = useState("");
  const [categories, setCategories] = useState<LedgerCategoryUsage[]>([]);
  const [tagUsages, setTagUsages] = useState<LedgerTagUsage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<{
    entry: LedgerEntry | null;
    draft?: LedgerEntryInput | null;
    parsedBy?: LedgerImageParsedBy | null;
  } | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [quickError, setQuickError] = useState("");
  const [quickSaved, setQuickSaved] = useState<LedgerEntry | null>(null);
  const requestId = useRef(0);
  const mutationBusy = useRef(false);
  const imageInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const reload = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    // 切换月份或筛选时立即移除旧数据，避免把上月金额当成当月。
    setEntries([]); setSummary(null); setFilteredTotals(null); setDaily([]); setHighlightedDay(""); setHasMore(false);
    try {
      const crossMonth = Boolean(appliedQuery || tag);
      const filters = {
        ...(crossMonth ? {} : { month }),
        kind: kind || undefined, category: category || undefined, ...(appliedQuery ? { query: appliedQuery } : {}),
        ...(tag ? { tag } : {}),
      };
      const hasFilter = Boolean(kind || category || appliedQuery || tag);
      const [rows, totals, used, tags, filtered, days] = await Promise.all([
        listLedgerEntries({ ...filters, limit: PAGE_SIZE }),
        getLedgerSummary(month), listLedgerCategories(), listLedgerTags(),
        hasFilter ? getLedgerTotals(filters) : Promise.resolve(null),
        getLedgerDaily(filters),
      ]);
      if (id !== requestId.current) return;
      setEntries(rows); setSummary(totals); setCategories(used); setTagUsages(tags);
      setFilteredTotals(filtered); setDaily(days);
      setHasMore(rows.length === PAGE_SIZE);
    } catch (failure) {
      if (id === requestId.current) setError(t("无法读取记账数据：{value}", { value: describe(failure) }));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [month, kind, category, tag, appliedQuery]);

  useEffect(() => { void reload(); return () => { requestId.current++; }; }, [reload]);

  async function loadMore(): Promise<void> {
    const id = ++requestId.current;
    setLoading(true); setError("");
    try {
      const rows = await listLedgerEntries({
        ...(appliedQuery || tag ? {} : { month }),
        kind: kind || undefined, category: category || undefined,
        ...(appliedQuery ? { query: appliedQuery } : {}), ...(tag ? { tag } : {}),
        limit: PAGE_SIZE, offset: entries.length,
      });
      if (id !== requestId.current) return;
      setEntries((current) => [...current, ...rows.filter((row) => !current.some((item) => item.id === row.id))]);
      setHasMore(rows.length === PAGE_SIZE);
    } catch (failure) {
      if (id === requestId.current) setError(describe(failure));
    } finally { if (id === requestId.current) setLoading(false); }
  }

  async function mutate<T>(action: () => Promise<T>, options: MutationOptions<T> = {}): Promise<void> {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    setBusy(true); setDialogError(""); setNotice(""); setQuickSaved(null);
    try {
      const result = await action();
      const success = options.onSuccess?.(result);
      setEditor(null); setNotice(success?.notice ?? t("已保存。"));
      if (success?.month && success.month !== month) setMonth(success.month);
      else await reload();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setEditor(null);
        setNotice(t("已在其他设备修改，已重新读取数据，请重新打开后操作。"));
        await reload();
      } else if (options.onError) options.onError(describe(failure));
      else if (editor) setDialogError(describe(failure));
      else setError(describe(failure));
    } finally { mutationBusy.current = false; setBusy(false); }
  }

  async function recognizeFile(file: File): Promise<void> {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    setBusy(true);
    setQuickError("");
    setNotice("");
    setQuickSaved(null);
    try {
      const prepared = await compressImageIfNeeded(file, file.type || "application/octet-stream");
      const type = prepared.newType || prepared.blob.type || file.type || "application/octet-stream";
      const body = prepared.blob.type === type ? prepared.blob : new Blob([prepared.blob], { type });
      const draft = await recognizeLedgerImage(body, isoDateOf());
      const { parsed_by: parsedBy, ...input } = draft;
      setDialogError("");
      // 只预填编辑框，确认保存时才调用 createLedgerEntry。
      setEditor({ entry: null, draft: input, parsedBy });
    } catch (failure) {
      setQuickError(describe(failure));
    } finally {
      mutationBusy.current = false;
      setBusy(false);
    }
  }

  function submitQuick(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = quickText.trim();
    if (!text) { setQuickError(t("请输入一句话，如：今天早饭花了10元")); return; }
    setQuickError("");
    // 识别失败时保留输入，方便改一改再记。
    void mutate(() => quickCreateLedgerEntry(text, isoDateOf()), {
      onSuccess: ({ parsed_by: parsedBy, ...entry }) => {
        setQuickText(""); setQuickSaved(entry);
        const source = parsedBy === "llm" ? t("（本地模型识别）") : "";
        return { notice: t("已记下：{value}{source}", { value: describeQuickEntry(entry), source }), month: entry.occurred_on.slice(0, 7) };
      },
      onError: setQuickError,
    });
  }

  const usedCategories = [...new Set(categories.filter((item) => !kind || item.kind === kind).map((item) => item.category))];
  const tagOptions = [...new Set([...(tag ? [tag] : []), ...tagUsages.map((item) => item.tag)])];
  const crossMonth = Boolean(appliedQuery || tag);
  const entryGroups = useMemo(() => groupEntriesByDate(entries), [entries]);
  const dailyByDate = useMemo(() => {
    const grouped = new Map<string, LedgerDailyTotal[]>();
    for (const row of daily) {
      const current = grouped.get(row.date);
      if (current) current.push(row);
      else grouped.set(row.date, [row]);
    }
    return grouped;
  }, [daily]);

  function showDay(date: string): void {
    const element = document.getElementById(`ledger-day-${date}`);
    if (!element) {
      setHighlightedDay(date);
      return;
    }
    setHighlightedDay("");
    element.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  return <section className="ledger-panel" aria-label={t("记账")}>
    <div className="page-heading"><div><h1>{t("记账")}</h1><p className="page-subtitle">{t("每一笔收支，都心中有数")}</p></div>
      <div className="ledger-actions"><button disabled={loading || busy} onClick={() => void reload()}>{t("刷新")}</button><button className="primary" disabled={busy || loading} onClick={() => { setDialogError(""); setEditor({ entry: null }); }}><Icon name="plus" size={16} />{t(" 记一笔")}</button></div></div>
    <form className="ledger-quick" onSubmit={submitQuick}>
      <input aria-label={t("一句话记账")} value={quickText} maxLength={QUICK_TEXT_MAX_LENGTH} readOnly={busy}
        placeholder={t("如：今天早饭花了10元")} enterKeyHint="done" aria-invalid={quickError ? true : undefined}
        aria-describedby={quickError ? "ledger-quick-error" : undefined}
        onChange={(event) => { setQuickText(event.target.value); setQuickError(""); }} />
      <button className="primary" disabled={busy || !quickText.trim()}>{t("记下")}</button>
      <button type="button" disabled={busy || loading} onClick={() => imageInput.current?.click()}>{t("识别图片")}</button>
      <input ref={imageInput} type="file" accept="image/*" hidden aria-label={t("选择记账图片")}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void recognizeFile(file);
        }} />
      {quickError && <p id="ledger-quick-error" role="alert" className="ledger-error">{quickError}</p>}
    </form>
    <div className="ledger-month">
      <button aria-label={t("上个月")} disabled={busy || month === "1900-01"} onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
      <label><span className="sr-only">{t("月份")}</span><input type="month" value={month} min="1900-01" max="2100-12" disabled={busy} onChange={(event) => { if (/^(19\d{2}|20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(event.target.value)) setMonth(event.target.value); }} /></label>
      <button aria-label={t("下个月")} disabled={busy || month === "2100-12"} onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
      <button disabled={busy} onClick={() => setMonth(monthOf())}>{t("本月")}</button>
    </div>
    {notice && <p role="status" className="ledger-notice">{notice}{quickSaved && <button type="button" disabled={busy || loading}
      aria-label={t("编辑刚记下的这一笔")} onClick={() => {
        // 列表里有更新的版本时用它，避免拿旧版本号保存。
        setDialogError(""); setEditor({ entry: entries.find((item) => item.id === quickSaved.id) ?? quickSaved });
      }}>{t("编辑")}</button>}</p>}
    {error && <p role="alert" className="ledger-error">{error} <button disabled={loading || busy} onClick={() => void reload()}>{t("重试")}</button></p>}
    {loading && <p role="status">{t("正在读取…")}</p>}
    <div className="ledger-totals">{summary?.totals.map((total) => <article className="ledger-card" key={total.currency}>
      <h2>{total.currency} <small>{t("{entry_count} 笔", { entry_count: total.entry_count })}</small></h2><dl>
        <div><dt>{t("收入")}</dt><dd className="ledger-income">{formatMoney(total.income_cents, total.currency)}</dd></div>
        <div><dt>{t("支出")}</dt><dd>{formatMoney(total.expense_cents, total.currency)}</dd></div>
        <div><dt>{t("结余")}</dt><dd>{formatMoney(total.balance_cents, total.currency)}</dd></div>
      </dl></article>)}</div>
    {!!summary?.categories.length && <details className="ledger-card"><summary>{t("分类小计 · {value}", { value: formatMonthLabel(month) })}</summary><ul className="ledger-category-totals">{summary.categories.map((total) => {
      const selected = kind === total.kind && category === total.category;
      return <li key={`${total.currency}-${total.kind}-${total.category}`}>
        <button type="button" className={selected ? "ledger-category-filter is-selected" : "ledger-category-filter"}
          aria-pressed={selected} disabled={busy}
          aria-label={t("筛选分类{category}", { category: total.category })}
          onClick={() => {
            if (kind === total.kind && category === total.category) setCategory("");
            else { setKind(total.kind); setCategory(total.category); }
          }}>
          <span>{total.category} · {ledgerKindLabels[total.kind]} · {total.currency}</span>
          <strong>{formatMoney(total.amount_cents, total.currency)}</strong>
        </button>
      </li>;
    })}</ul></details>}
    {tagUsages.length > 0 && <details className="ledger-card"><summary>{t("标签统计")}</summary><ul className="ledger-tag-totals">{tagUsages.map((usage) => {
      const selected = tag === usage.tag;
      return <li key={usage.tag}>
        <button type="button" className={selected ? "ledger-tag-filter is-selected" : "ledger-tag-filter"}
          aria-pressed={selected} disabled={busy}
          aria-label={t("筛选标签{tag}", { tag: usage.tag })}
          onClick={() => setTag(selected ? "" : usage.tag)}>
          <span>{usage.tag}</span>
          <span className="ledger-tag-amounts">{usage.totals.map((total) => <span key={total.currency}>{t("{currency} 支出 {expense} · 收入 {income}", { currency: total.currency, expense: formatMoney(total.expense_cents, total.currency), income: formatMoney(total.income_cents, total.currency) })}</span>)}</span>
          <small>{t("{first_on} 至 {last_on}", { first_on: usage.first_on, last_on: usage.last_on })}</small>
        </button>
      </li>;
    })}</ul></details>}
    {dailyByDate.size > 0 && <details className="ledger-card ledger-daily"><summary>{t("每日统计")}</summary><ul className="ledger-daily-list">{[...dailyByDate.entries()].map(([date, rows]) => <li key={date}>
      <button type="button" className={highlightedDay === date ? "is-highlighted" : undefined}
        aria-label={t("查看 {date} 的流水", { date: formatDayHeader(date) })}
        onClick={() => showDay(date)}>
        <span>{formatDayHeader(date)}</span>
        <span className="ledger-day-amounts">{rows.map((row) => <span key={row.currency}>{t("{currency} 收入 {income} · 支出 {expense}", { currency: row.currency, income: formatMoney(row.income_cents, row.currency), expense: formatMoney(row.expense_cents, row.currency) })}</span>)}</span>
      </button>
    </li>)}</ul></details>}
    <div className="ledger-filters">
      <label className="ledger-search">{t("搜索")}<span className="ledger-search-field">
        <input type="search" aria-label={t("搜索流水")} value={query} maxLength={SEARCH_MAX_LENGTH} disabled={busy}
          placeholder={t("分类、账户、备注或金额")}
          onChange={(event) => setQuery(event.target.value)} />
        {query && <button type="button" className="ledger-search-clear" aria-label={t("清空搜索")} disabled={busy}
          onClick={() => { setQuery(""); setAppliedQuery(""); }}>{t("清空")}</button>}
      </span></label>
      <label>{t("方向")}<select aria-label={t("流水方向")} value={kind} disabled={busy} onChange={(event) => { setKind(event.target.value as LedgerKind | ""); setCategory(""); }}><option value="">{t("全部收支")}</option><option value="expense">{t("支出")}</option><option value="income">{t("收入")}</option></select></label>
      <label>{t("分类")}<select aria-label={t("流水分类")} value={category} disabled={busy} onChange={(event) => setCategory(event.target.value)}><option value="">{t("全部分类")}</option>{usedCategories.map((value) => <option key={value}>{value}</option>)}</select></label>
      <label>{t("标签")}<select aria-label={t("流水标签")} value={tag} disabled={busy} onChange={(event) => setTag(event.target.value)}><option value="">{t("全部标签")}</option>{tagOptions.map((value) => <option key={value}>{value}</option>)}</select></label>
      <small>{t("汇总包含当月全部收支")}</small>
    </div>
    {appliedQuery && <p className="ledger-search-scope">{t("在全部月份中搜索“{value}”", { value: appliedQuery })}</p>}
    {tag && <p className="ledger-search-scope">{t("在全部月份中查看标签“{value}”", { value: tag })}</p>}
    {filteredTotals !== null && <section className="ledger-filtered" aria-label={t("筛选合计")}>
      <h2>{t("筛选合计")}</h2>
      <div className="ledger-totals">{filteredTotals.map((total) => <article className="ledger-card" key={total.currency}>
        <h2>{total.currency} <small>{t("{entry_count} 笔", { entry_count: total.entry_count })}</small></h2><dl>
          <div><dt>{t("收入")}</dt><dd className="ledger-income">{formatMoney(total.income_cents, total.currency)}</dd></div>
          <div><dt>{t("支出")}</dt><dd>{formatMoney(total.expense_cents, total.currency)}</dd></div>
          <div><dt>{t("结余")}</dt><dd>{formatMoney(total.balance_cents, total.currency)}</dd></div>
        </dl></article>)}</div>
    </section>}
    {!loading && !error && !entries.length && <div className="ledger-empty"><Icon name="ledger" size={32} /><p>{crossMonth ? t("没有找到匹配的流水") : t("这个月还没有符合条件的流水")}</p>{!crossMonth && <span>{t("记下第一笔，开始了解自己的收支。")}</span>}</div>}
    <ul className="ledger-entries">{entryGroups.map((group) => <li className="ledger-day-group" key={group.date}>
      <div className="ledger-day" id={`ledger-day-${group.date}`}>
        <h3>{formatDayHeader(group.date)}</h3>
        <p className="ledger-day-totals">{(dailyByDate.get(group.date) ?? []).map((row) => <span key={row.currency}>{t("{currency} 收入 {income} · 支出 {expense}", { currency: row.currency, income: formatMoney(row.income_cents, row.currency), expense: formatMoney(row.expense_cents, row.currency) })}</span>)}</p>
      </div>
      <ul className="ledger-day-entries">{group.entries.map((entry) => <li className="ledger-row" key={entry.id}>
        <div className="ledger-row-info"><strong>{entry.category}</strong><small><time dateTime={entry.occurred_on}>{formatEntryDate(entry.occurred_on)}</time>{entry.account ? ` · ${entry.account}` : ""}</small>{!!entry.tags?.length && <ul className="ledger-tags">{entry.tags.map((item) => <li key={item}>{item}</li>)}</ul>}{entry.note && <p>{entry.note}</p>}</div>
        <strong className={entry.kind === "income" ? "ledger-income" : ""}>{formatSignedAmount(entry.kind, entry.amount_cents, entry.currency)}</strong>
        <div className="ledger-actions"><button disabled={busy || loading} aria-label={t("编辑{category} {occurred_on}", { category: entry.category, occurred_on: entry.occurred_on })} onClick={() => { setDialogError(""); setEditor({ entry }); }}>{t("编辑")}</button><button className="danger-text" disabled={busy || loading} aria-label={t("删除{category} {occurred_on}", { category: entry.category, occurred_on: entry.occurred_on })} onClick={() => {
          if (window.confirm(t("确定永久删除 {occurred_on} 的「{category}」{value}？", { occurred_on: entry.occurred_on, category: entry.category, value: formatMoney(entry.amount_cents, entry.currency) }))) void mutate(() => deleteLedgerEntry(entry.id, entry.version));
        }}>{t("删除")}</button></div>
      </li>)}</ul>
    </li>)}</ul>
    {hasMore && <button disabled={loading || busy} onClick={() => void loadMore()}>{t("加载更多流水")}</button>}
    {editor && <LedgerEditor entry={editor.entry} draft={editor.draft} parsedBy={editor.parsedBy} month={month} categories={categories} tagOptions={tagOptions} busy={busy} error={dialogError} onClose={() => setEditor(null)} onSave={(input) => void mutate(() => editor.entry ? updateLedgerEntry(editor.entry.id, input, editor.entry.version) : createLedgerEntry(input))} />}
  </section>;
}
