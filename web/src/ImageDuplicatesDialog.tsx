import "./styles/sync-storage.css";
import { useEffect, useState } from "react";
import { clearIgnoredDuplicates, listDuplicateGroups, resolveDuplicateGroup } from "./api";
import Icon from "./Icon";
import { t as translate } from "./i18n";
import type { DuplicateAction, DuplicateGroup, DuplicateGroupList, DuplicateKind } from "./types";
import { useI18n } from "./I18nProvider";

type KindFilter = DuplicateKind | "all";
const PAGE_SIZE = 10;

export function duplicateKindLabel(kind: DuplicateKind): string {
  if (kind === "image") return translate("重复图片");
  if (kind === "url") return translate("重复网址");
  return translate("重复单词");
}

/**
 * 重复收藏统一整理：重复图片、重复网址、重复单词，可按类型筛选。
 *
 * 每组先选一条要保留的，然后：
 * - 合并：其余条目的标签、收藏夹、分类和备注并入保留项，其余移入回收站；
 * - 只保留：其余移入回收站，不合并信息；
 * - 不是重复：之后不再提示这一组；
 * - 永久删除：勾选条目并二次确认后删除，不进回收站，且不能删光整组。
 */
export default function ImageDuplicatesDialog({
  onClose,
  onChanged,
  initialKind = "image",
}: {
  onClose: () => void;
  onChanged: () => void;
  initialKind?: KindFilter;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<KindFilter>(initialKind);
  const [list, setList] = useState<DuplicateGroupList | null>(null);
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [toDelete, setToDelete] = useState<Record<string, Set<string>>>({});
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError("");
    void listDuplicateGroups(kind === "all" ? undefined : kind, offset, PAGE_SIZE).then((loaded) => {
      if (cancelled) return;
      if (loaded.groups.length === 0 && offset > 0) { setOffset(Math.max(0, offset - PAGE_SIZE)); return; }
      setList(loaded);
    })
      .catch((loadError: unknown) => { if (!cancelled) setError(loadError instanceof Error ? loadError.message : t("读取重复收藏失败")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [kind, offset, refresh, t]);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onClose]);

  const groupId = (group: DuplicateGroup) => `${group.kind}:${group.key}`;
  const keepIdOf = (group: DuplicateGroup) => keep[groupId(group)] ?? group.items[0]?.id;

  const resolve = async (group: DuplicateGroup, action: DuplicateAction) => {
    if (busy) return;
    const id = groupId(group);
    const keepId = keepIdOf(group);
    const deleteIds = [...(toDelete[id] ?? [])];
    setBusy(true); setError(""); setNotice("");
    try {
      const versions = Object.fromEntries(group.items.map((item) => [item.id, item.version]));
      const result = await resolveDuplicateGroup({
        kind: group.kind,
        key: group.key,
        action,
        keepId: action === "merge" || action === "keep" ? keepId : undefined,
        deleteIds: action === "delete" ? deleteIds : undefined,
        versions,
        confirm: action === "delete",
      });
      setNotice(action === "ignore"
        ? t("已标记为不是重复，这组不会再出现。")
        : action === "delete"
          ? t("已永久删除 {count} 条。", { count: result.deleted_ids.length })
          : action === "merge"
            ? t("已合并，其余 {count} 条移入回收站，可还原。", { count: result.trashed_ids.length })
            : t("已保留选中项，其余 {count} 条移入回收站，可还原。", { count: result.trashed_ids.length }));
      setConfirming(null);
      setToDelete((current) => ({ ...current, [id]: new Set() }));
      setRefresh((value) => value + 1);
      if (action !== "ignore") onChanged();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t("整理失败"));
    } finally {
      setBusy(false);
    }
  };

  const restoreIgnored = async () => {
    setBusy(true); setError("");
    try {
      const result = await clearIgnoredDuplicates(kind === "all" ? undefined : kind);
      setNotice(t("已恢复 {count} 组被忽略的重复。", { count: result.cleared_count }));
      setRefresh((value) => value + 1);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t("操作失败"));
    } finally {
      setBusy(false);
    }
  };

  const filters: KindFilter[] = ["all", "image", "url", "word"];
  return <div className="dialog-backdrop" role="presentation"><section className="classification-review-dialog image-duplicates-dialog dialog-shell" role="dialog" aria-modal="true" aria-labelledby="image-duplicates-title">
    <div className="dialog-header"><div>
      <span className="type-label"><Icon name="image" size={16} />{t("重复整理")}</span>
      <h2 id="image-duplicates-title">{t("重复收藏")}</h2>
      <p>{t("图片按完整文件、网址按规范化地址、单词按原形判断重复。合并会保留标签、收藏夹、分类和备注；移入回收站的条目可以还原。")}</p>
    </div>
      <button type="button" className="icon-button" aria-label={t("关闭重复收藏")} onClick={onClose} disabled={busy}>
        <Icon name="close" size={16} />
      </button></div>
    <div className="duplicate-filters" role="tablist" aria-label={t("按类型筛选")}>
      {filters.map((value) => <button key={value} type="button" role="tab" aria-selected={kind === value}
        className={kind === value ? "active" : ""} disabled={busy}
        onClick={() => { setKind(value); setOffset(0); }}>
        {value === "all" ? t("全部") : duplicateKindLabel(value)}
        {list && value !== "all" ? ` ${list.counts[value]}` : ""}
      </button>)}
    </div>
    <div className="dialog-body">
    {notice && <p role="status">{notice}</p>}
    {loading ? <p role="status">{t("正在读取重复收藏…")}</p> : <>
      <p>{t("共 {count} 组重复", { count: list?.total_count ?? 0 })}</p>
      {list?.groups.map((group) => {
        const id = groupId(group);
        const keepId = keepIdOf(group);
        const deleting = toDelete[id] ?? new Set<string>();
        return <section className="duplicate-image-group" key={id}>
          <strong>{duplicateKindLabel(group.kind)} · {t("{count} 条", { count: group.count })}</strong>
          {group.count > group.items.length && <p>{t("只显示最早的 {length} 条。", { length: group.items.length })}</p>}
          {group.items.map((item) => <div className="duplicate-item" key={item.id}>
            <label>
              <input type="radio" name={`keep-${id}`} checked={keepId === item.id} disabled={busy}
                aria-label={t("保留 {title}", { title: item.title })}
                onChange={() => setKeep((current) => ({ ...current, [id]: item.id }))} />
              <span className="duplicate-item-title">{item.title}</span>
            </label>
            <span className="duplicate-item-meta">
              {item.created_at && new Date(item.created_at).toLocaleDateString()}
              {item.tags.length > 0 && ` · #${item.tags.join(" #")}`}
              {item.collections.length > 0 && ` · ${item.collections.join("、")}`}
              {item.resource_category_label && ` · ${item.resource_category_label}`}
            </span>
            {item.body_excerpt && <span className="duplicate-item-excerpt">{item.body_excerpt}</span>}
            <label className="duplicate-item-delete">
              <input type="checkbox" disabled={busy || keepId === item.id} checked={deleting.has(item.id)}
                aria-label={t("永久删除 {title}", { title: item.title })}
                onChange={() => setToDelete((current) => {
                  const next = new Set(current[id] ?? []);
                  if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
                  return { ...current, [id]: next };
                })} />
              {t("永久删除")}
            </label>
          </div>)}
          <div className="duplicate-actions">
            <button type="button" disabled={busy} onClick={() => void resolve(group, "merge")}>{t("合并到保留项")}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => void resolve(group, "keep")}>{t("只保留选中项")}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => void resolve(group, "ignore")}>{t("不是重复")}</button>
            <button type="button" className="danger-button" disabled={busy || deleting.size === 0} onClick={() => setConfirming(id)}>
              {t("永久删除所选（{count}）", { count: deleting.size })}
            </button>
          </div>
          {confirming === id && <div className="storage-confirm" role="alertdialog" aria-label={t("确认永久删除")}>
            <p>{t("将永久删除 {count} 条收藏及其文件，无法恢复。确定吗？", { count: deleting.size })}</p>
            <button type="button" className="danger-button" disabled={busy} onClick={() => void resolve(group, "delete")}>{t("确认删除")}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => setConfirming(null)}>{t("取消")}</button>
          </div>}
        </section>;
      })}
      <div className="classification-review-pagination">
        <button type="button" className="ghost" disabled={busy || loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t("上一页重复组")}</button>
        <button type="button" className="ghost" disabled={busy || loading || !list || offset + PAGE_SIZE >= list.total_count} onClick={() => setOffset(offset + PAGE_SIZE)}>{t("下一页重复组")}</button>
      </div>
    </>}
    </div>
    <div className="dialog-actions">
      <button type="button" className="ghost" disabled={busy} onClick={() => void restoreIgnored()}>{t("恢复已忽略的重复")}</button>
    </div>
    {error && <div className="dialog-error" role="alert">{error}</div>}
  </section></div>;
}
