import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  ApiError,
  emptyTrash,
  getMemo,
  permanentlyDeleteMemo,
  restoreAllTrash,
  restoreMemo,
  trashMemo,
  updateMemo,
} from "../api";
import type { ResourceEditChanges } from "../ResourcePreviewDialog";
import {
  MAX_MEMO_CATEGORIES,
  memoCategoryCodes,
  memoMatchesCategoryFilter,
} from "../memoCategories";
import { describeError, TRASH_RETENTION_DAYS } from "../memoListHelpers";
import type { LoadState } from "../appTypes";
import type { Memo, MemoType, ResourceCategory, ResourceCategoryOption } from "../types";
import { viewCopy, type ActiveView } from "../workspaceViews";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

export function resourceRowElements(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".memo-list .memo-row[data-memo-id]"));
}

export function useMemoMutations(options: {
  activeType: ActiveView;
  activeTypeRef: MutableRefObject<ActiveView>;
  creating: boolean;
  selectedId: string | null;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  selectedMemo: Memo | null;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setCurrentResultCount: Dispatch<SetStateAction<number>>;
  setTrashTotalCount: Dispatch<SetStateAction<number>>;
  setMessage: Dispatch<SetStateAction<string>>;
  resourcePreviewMemo: Memo | null;
  setResourcePreviewMemo: Dispatch<SetStateAction<Memo | null>>;
  undoMemo: Memo | null;
  setUndoMemo: Dispatch<SetStateAction<Memo | null>>;
  editorTitle: string;
  editorBody: string;
  imageCategoryFilter: string;
  resourceCategoryFilter: ResourceCategory | "";
  resourceStarredOnly: boolean;
  resourceCategories: ResourceCategoryOption[];
  memos: Memo[];
  loadState: LoadState;
  refreshMemoCounts: () => Promise<void>;
  loadReviewQueue: () => Promise<void>;
  loadCurrentMemos: (showLoading?: boolean) => Promise<void>;
  loadCurrentMemosRef: MutableRefObject<(showLoading?: boolean) => Promise<void>>;
  refreshHealthSummary: () => Promise<void>;
  switchType: (type: ActiveView, preserveCapture?: boolean) => void;
  selectMemo: (memo: Memo) => void;
  handleResourceOpened: (memo: Memo) => void;
  setResourceQuery: Dispatch<SetStateAction<string>>;
  setResourcePage: Dispatch<SetStateAction<number>>;
}) {
  const { t } = useI18n();
  const {
    activeType,
    activeTypeRef,
    creating,
    selectedId,
    setSelectedId,
    selectedMemo,
    setMemos,
    setCurrentResultCount,
    setTrashTotalCount,
    setMessage,
    resourcePreviewMemo,
    setResourcePreviewMemo,
    undoMemo,
    setUndoMemo,
    editorTitle,
    editorBody,
    imageCategoryFilter,
    resourceCategoryFilter,
    resourceStarredOnly,
    resourceCategories,
    memos,
    loadState,
    refreshMemoCounts,
    loadReviewQueue,
    loadCurrentMemos,
    loadCurrentMemosRef,
    refreshHealthSummary,
    switchType,
    selectMemo,
    handleResourceOpened,
    setResourceQuery,
    setResourcePage,
  } = options;
  const [trashBulkAction, setTrashBulkAction] = useState<"restore" | "empty" | null>(null);
  const trashBulkBusyRef = useRef(false);
  const [updatingResourceId, setUpdatingResourceId] = useState<string | null>(null);
  const [typeChangingId, setTypeChangingId] = useState<string | null>(null);
  const [resourcePreviewEditing, setResourcePreviewEditing] = useState(false);
  const previewReturnIdRef = useRef<string[] | null>(null);
  const pendingRowFocusRef = useRef<string[] | "first" | null>(null);

  const handleMoveToTrash = async (memo: Memo) => {
    if (creating) {
      return;
    }
    if (
      !window.confirm(
        t("「{title}」将移入回收站，{TRASH_RETENTION_DAYS} 天后永久删除。继续吗？", { title: memo.title, TRASH_RETENTION_DAYS }),
      )
    ) {
      return;
    }
    try {
      await trashMemo(memo.id, memo.version);
      setMemos((current) => current.filter((item) => item.id !== memo.id));
      if (selectedId === memo.id) {
        setSelectedId(null);
      }
      if (resourcePreviewMemo?.id === memo.id) {
        setResourcePreviewMemo(null);
      }
      if (undoMemo?.id === memo.id) {
        setUndoMemo(null);
      }
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已移入回收站，可在 30 天内恢复。"));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  const handleRestoreFromTrash = async (memo: Memo) => {
    if (trashBulkBusyRef.current) return;
    try {
      const restored = await restoreMemo(memo.id, memo.version);
      setMemos((current) => current.filter((item) => item.id !== memo.id));
      if (activeTypeRef.current === "trash") {
        setTrashTotalCount((count) => Math.max(0, count - 1));
        setCurrentResultCount((count) => Math.max(0, count - 1));
      }
      void refreshMemoCounts();
      setMessage(t("已恢复「{title}」。", { title: restored.title }));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  const handlePermanentDelete = async (memo: Memo) => {
    if (trashBulkBusyRef.current) return;
    if (
      !window.confirm(
        t("将永久删除「{title}」，此操作不可恢复。确定继续吗？", { title: memo.title }),
      )
    ) {
      return;
    }
    try {
      await permanentlyDeleteMemo(memo.id, memo.version);
      setMemos((current) => current.filter((item) => item.id !== memo.id));
      if (activeTypeRef.current === "trash") {
        setTrashTotalCount((count) => Math.max(0, count - 1));
        setCurrentResultCount((count) => Math.max(0, count - 1));
      }
      if (selectedId === memo.id) {
        setSelectedId(null);
      }
      if (resourcePreviewMemo?.id === memo.id) {
        setResourcePreviewMemo(null);
      }
      setMessage(t("已永久删除。"));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  const handleTrashBulkAction = async (action: "restore" | "empty"): Promise<void> => {
    if (trashBulkBusyRef.current) return;
    if (action === "empty" && !window.confirm(
      t("确定永久删除回收站的全部内容及图片、录音附件？此操作无法恢复。"),
    )) return;
    trashBulkBusyRef.current = true;
    setTrashBulkAction(action);
    try {
      const count = action === "restore"
        ? (await restoreAllTrash()).restored_count
        : (await emptyTrash()).deleted_count;
      if (activeTypeRef.current === "trash") {
        setSelectedId(null);
        setResourcePreviewMemo(null);
      }
      // 用当前视图的最新查询刷新，避免操作期间切换页面或搜索造成旧结果回写。
      await Promise.all([
        loadCurrentMemosRef.current(false),
        refreshMemoCounts(),
        loadReviewQueue(),
        refreshHealthSummary(),
      ]);
      setMessage(action === "restore"
        ? t("已还原 {count} 条内容，恢复到删除前的状态。", { count })
        : t("回收站已清空，永久删除 {count} 条内容。", { count }));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      trashBulkBusyRef.current = false;
      setTrashBulkAction(null);
    }
  };
  const handleCopyResourceLink = async (memo: Memo) => {
    if (!memo.source_url || !navigator.clipboard?.writeText) {
      setMessage(t("当前浏览器不能写入剪贴板，请手动复制网址。"));
      return;
    }
    try {
      await navigator.clipboard.writeText(memo.source_url);
      setMessage(t("网页链接已复制。"));
    } catch {
      setMessage(t("复制失败，请手动复制网址。"));
    }
  };

  const handleArchiveResource = async (memo: Memo) => {
    if (typeChangingId || creating) {
      return;
    }
    setUpdatingResourceId(memo.id);
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        status: "archived",
      });
      setMemos((current) => current.filter((item) => item.id !== updated.id));
      setResourcePreviewMemo(null);
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("网页资料已归档。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setUpdatingResourceId(null);
    }
  };

  const handleChangeMemoType = async (memo: Memo, nextType: MemoType) => {
    if (memo.type === nextType || typeChangingId || creating) {
      return;
    }
    if (memo.type === "image" || nextType === "image") {
      setMessage(t("图片收藏不支持类型转换，请保留为图片内容。"));
      return;
    }
    const warnings: Record<MemoType, string> = {
      idea: t("转换后会清理单词或网页专属字段，标题、正文和来源链接会保留。继续吗？"),
      word: t("转换后正文会作为单词释义，并清理网页专属字段。继续吗？"),
      resource: t("转换后需要网址，网页元数据会重新抓取；标题、正文和来源链接会保留。继续吗？"),
      image: t("图片收藏需要图片文件，不能从其他类型转换。"),
    };
    if (!window.confirm(warnings[nextType])) {
      return;
    }
    setTypeChangingId(memo.id);
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        type: nextType,
      });
      setMemos((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      if (updated.type === "resource") {
        setSelectedId(null);
        setResourcePreviewMemo(updated);
      } else {
        setResourcePreviewMemo(null);
        selectMemo(updated);
      }
      void refreshMemoCounts();
      void loadReviewQueue();
      void loadCurrentMemos(false);
      setMessage(t("已将内容转换为{itemLabel}。", { itemLabel: viewCopy[nextType].itemLabel }));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setTypeChangingId(null);
    }
  };

  const updateResourceOrganization = async (
    memo: Memo,
    changes: {
      resource_category?: ResourceCategory;
      resource_categories?: ResourceCategory[];
      starred?: boolean;
    },
  ) => {
    if ((memo.type !== "resource" && memo.type !== "image") || updatingResourceId === memo.id) {
      return;
    }
    setUpdatingResourceId(memo.id);
    setMessage("");
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        ...changes,
      });
      const remainsVisible =
        activeType === "image" ? (!imageCategoryFilter || memoMatchesCategoryFilter(updated, imageCategoryFilter, resourceCategories)) :
        activeType !== "resource" ||
        ((!resourceCategoryFilter ||
          memoMatchesCategoryFilter(
            updated,
            resourceCategoryFilter,
            resourceCategories,
          )) &&
          (!resourceStarredOnly || updated.starred));
      setMemos((current) =>
        remainsVisible
          ? current.map((item) => (item.id === updated.id ? updated : item))
          : current.filter((item) => item.id !== updated.id),
      );
      if (!remainsVisible) void loadCurrentMemos(false);
    } catch (error) {
      setMessage(describeError(error));
      if (error instanceof ApiError && error.status === 409) {
        await loadCurrentMemos(false);
      }
    } finally {
      setUpdatingResourceId(null);
    }
  };

  const closeResourcePreview = useCallback(() => setResourcePreviewMemo(null), []);
  const openPreviewSource = useCallback(() => {
    if (resourcePreviewMemo) handleResourceOpened(resourcePreviewMemo);
  }, [resourcePreviewMemo, handleResourceOpened]);

  const openResourcePreview = (memo: Memo, editing = false) => {
    // 记下当前行和相邻行，关闭弹窗后焦点回到原处；原行被删除时落到相邻行。
    const index = memos.findIndex((item) => item.id === memo.id);
    previewReturnIdRef.current = [memo.id, memos[index + 1]?.id, memos[index - 1]?.id]
      .filter((id): id is string => Boolean(id));
    setResourcePreviewEditing(editing);
    setResourcePreviewMemo(memo);
  };

  const openSavedHistoryMemo = async (memoId: string) => {
    // 历史面板里点「已收藏」：条目可能不在当前分页/筛选里，按 ID 单独取一次。
    const known = memos.find((item) => item.id === memoId);
    if (known) {
      openResourcePreview(known);
      return;
    }
    try {
      const memo = await getMemo(memoId);
      openResourcePreview(memo);
    } catch (error) {
      setMessage(describeError(error));
    }
  };
  const focusPendingRow = useCallback(() => {
    const pending = pendingRowFocusRef.current;
    if (!pending) return;
    pendingRowFocusRef.current = null;
    const rows = resourceRowElements();
    const row = pending === "first"
      ? rows[0]
      : pending
        .map((id) => rows.find((item) => item.dataset.memoId === id))
        .find(Boolean);
    row?.focus();
  }, []);

  useEffect(() => {
    if (resourcePreviewMemo) return;
    setResourcePreviewEditing(false);
    if (!previewReturnIdRef.current) return;
    pendingRowFocusRef.current = previewReturnIdRef.current;
    previewReturnIdRef.current = null;
    window.requestAnimationFrame(focusPendingRow);
  }, [resourcePreviewMemo, focusPendingRow]);

  useEffect(() => {
    // 翻页或删除后等新列表渲染完成再落焦点。
    if (loadState === "ready") focusPendingRow();
  }, [memos, loadState, focusPendingRow]);
  const saveResourceEdits = async (
    memo: Memo,
    changes: ResourceEditChanges,
  ): Promise<string | null> => {
    setUpdatingResourceId(memo.id);
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        ...changes,
      });
      setMemos((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setResourcePreviewMemo(updated);
      setMessage(t("网页资料已保存。"));
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // 别处已改过这条资料：换成最新版本，让用户在新内容上重新编辑。
        try {
          const latest = await getMemo(memo.id);
          setResourcePreviewMemo(latest);
          setMemos((current) =>
            current.map((item) => (item.id === latest.id ? latest : item)),
          );
        } catch {
          void loadCurrentMemos(false);
        }
        return t("这条资料刚在别处被修改过，已载入最新内容，请重新编辑。");
      }
      return describeError(error);
    } finally {
      setUpdatingResourceId(null);
    }
  };

  const handleResourceTagSearch = (tag: string) => {
    setResourcePreviewMemo(null);
    if (activeType !== "resource") {
      switchType("resource");
    }
    setResourceQuery(tag);
    setResourcePage(1);
  };

  const toggleMemoCategory = (memo: Memo, code: string) => {
    const current = memoCategoryCodes(memo);
    if (!current.includes(code) && current.length >= MAX_MEMO_CATEGORIES) {
      setMessage(t("最多 8 个分类"));
      return;
    }
    const next = current.includes(code)
      ? current.filter((item) => item !== code)
      : [...current, code];
    void updateResourceOrganization(memo, { resource_categories: next });
  };
  const handleOrganizeInboxItem = async (memo: Memo) => {
    const nextTitle = (
      memo.id === selectedId ? editorTitle : memo.title
    ).trim();
    const nextBody = (memo.id === selectedId ? editorBody : memo.body).trim();
    if (memo.type === "idea" && !nextBody) {
      setMessage(t("请先补充内容，再标记为整理完成。"));
      return;
    }
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        title: nextTitle || undefined,
        body: nextBody || memo.body,
        status: "active",
      });
      setMemos((current) => current.filter((item) => item.id !== updated.id));
      setCurrentResultCount((count) => Math.max(0, count - 1));
      if (selectedId === memo.id) {
        setSelectedId(null);
      }
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已整理完成，并移出收件箱。"));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  const handleArchiveInboxItem = async (memo: Memo) => {
    try {
      const updated = await updateMemo(memo.id, {
        expected_version: memo.version,
        status: "archived",
      });
      setMemos((current) => current.filter((item) => item.id !== updated.id));
      setCurrentResultCount((count) => Math.max(0, count - 1));
      if (selectedId === memo.id) {
        setSelectedId(null);
      }
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已归档，并移出收件箱。"));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  return {
    trashBulkAction,
    trashBulkBusyRef,
    updatingResourceId,
    typeChangingId,
    resourcePreviewEditing,
    setResourcePreviewEditing,
    previewReturnIdRef,
    pendingRowFocusRef,
    handleMoveToTrash,
    handleRestoreFromTrash,
    handlePermanentDelete,
    handleTrashBulkAction,
    handleCopyResourceLink,
    handleArchiveResource,
    handleChangeMemoType,
    updateResourceOrganization,
    openResourcePreview,
    openPreviewSource,
    openSavedHistoryMemo,
    focusPendingRow,
    saveResourceEdits,
    handleResourceTagSearch,
    toggleMemoCategory,
    handleOrganizeInboxItem,
    handleArchiveInboxItem,
    closeResourcePreview,
  };
}
