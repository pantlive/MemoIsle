import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import { getReviewQueue, listMemos } from "../api";
import { keepLinkedMemo } from "../appRoute";
import type { LoadState } from "../appTypes";
import { describeError, effectiveSort } from "../memoListHelpers";
import type { ReviewQueueFilter } from "../ReviewPanel";
import type {
  Memo,
  MemoSort,
  ResourceCategory,
  ReviewQueueResponse,
} from "../types";
import type { ActiveView } from "../workspaceViews";

const RESOURCE_PAGE_SIZE = 10;

export function useMemoList(options: {
  activeType: ActiveView;
  reviewFilter: ReviewQueueFilter;
  resourceCategoryFilter: ResourceCategory | "";
  imageCategoryFilter: string;
  resourceStarredOnly: boolean;
  linkedMemoIdRef: MutableRefObject<string | null>;
  setReviewQueue: Dispatch<SetStateAction<ReviewQueueResponse | null>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setMessage: Dispatch<SetStateAction<string>>;
  refreshMemoCounts: () => Promise<void>;
}) {
  const {
    activeType,
    reviewFilter,
    resourceCategoryFilter,
    imageCategoryFilter,
    resourceStarredOnly,
    linkedMemoIdRef,
    setReviewQueue,
    setSelectedId,
    setMessage,
    refreshMemoCounts,
  } = options;
  const [memos, setMemos] = useState<Memo[]>([]);
  const [currentResultCount, setCurrentResultCount] = useState(0);
  const [trashTotalCount, setTrashTotalCount] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  // 顶栏同步状态：最近一次成功拉取列表的时间和最近一次失败原因。
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  // 网页收藏有自己的搜索框，输入时留在当前视图，不再跳回「全部」。
  const [resourceQuery, setResourceQuery] = useState("");
  const [debouncedResourceQuery, setDebouncedResourceQuery] = useState("");
  const [resourcePage, setResourcePage] = useState(1);
  const [pageSize, setPageSize] = useState(RESOURCE_PAGE_SIZE);
  const [memoSort, setMemoSort] = useState<MemoSort>("updated_desc");
  // 搜索时单独记一套排序，默认按相关度；清空搜索后恢复原来的排序。
  const [searchSort, setSearchSort] = useState<MemoSort>("relevance");
  const loadRequestRef = useRef(0);
  const resourcePageCount = Math.max(
    1,
    Math.ceil(currentResultCount / pageSize),
  );
  const viewQuery = activeType === "resource" ? resourceQuery : searchQuery;
  const searchActive = Boolean(
    (activeType === "resource" ? debouncedResourceQuery : debouncedQuery).trim(),
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedResourceQuery(resourceQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [resourceQuery]);

  // 搜索条件变化后回到第一页，避免停留在越界页码上看到空结果。
  useEffect(() => {
    setResourcePage(1);
  }, [debouncedResourceQuery]);

  const loadCurrentMemos = useCallback(async (showLoading = true) => {
    const requestId = ++loadRequestRef.current;
    if (activeType === "review") {
      if (showLoading) {
        setLoadState("loading");
      }
      try {
        const queue = await getReviewQueue({
          type: reviewFilter === "all" ? undefined : reviewFilter,
        });
        if (requestId !== loadRequestRef.current) {
          return;
        }
        setReviewQueue(queue);
        setLoadState("ready");
      } catch (error) {
        if (requestId !== loadRequestRef.current) {
          return;
        }
        if (showLoading) {
          setMessage(describeError(error));
          setLoadState("error");
        }
      }
      return;
    }
    if (showLoading) {
      setLoadState("loading");
    }
    try {
      const resourceView = activeType === "resource";
      const trashView = activeType === "trash";
      const inboxView = activeType === "inbox";
      const [response, allTrash] = await Promise.all([
        listMemos({
          type:
            activeType === "all" || trashView || inboxView ? undefined : activeType,
          query: resourceView ? debouncedResourceQuery : debouncedQuery,
          category: resourceView ? resourceCategoryFilter || undefined
            : activeType === "image" ? imageCategoryFilter || undefined : undefined,
          starred: resourceView && resourceStarredOnly ? true : undefined,
          status: trashView ? "trashed" : inboxView ? "inbox" : undefined,
          // 「最常打开」只对网页资料有意义，其他视图沿用默认排序。
          sort: effectiveSort(
            (resourceView ? debouncedResourceQuery : debouncedQuery).trim()
              ? searchSort
              : memoSort,
            resourceView,
          ),
          limit: pageSize,
          offset: (resourcePage - 1) * pageSize,
        }),
        // 一键回收站操作使用全量计数，选中条目操作另按当前页快照处理。
        trashView && debouncedQuery.trim()
          ? listMemos({ status: "trashed", limit: 1 })
          : Promise.resolve(null),
      ]);
      if (requestId !== loadRequestRef.current) {
        return;
      }
      setMemos((current) =>
        keepLinkedMemo(response.items, current, linkedMemoIdRef.current),
      );
      setCurrentResultCount(response.total_count);
      if (trashView) setTrashTotalCount(allTrash?.total_count ?? response.total_count);
      setLoadState("ready");
      setLastSyncedAt(new Date());
      setLastSyncError(null);
    } catch (error) {
      if (requestId !== loadRequestRef.current) {
        return;
      }
      setLastSyncError(describeError(error));
      // 静默轮询失败时保留现有内容，避免网络波动导致页面闪烁。
      if (showLoading) {
        setMessage(describeError(error));
        setLoadState("error");
      }
    }
  }, [
    activeType,
    debouncedQuery,
    debouncedResourceQuery,
    memoSort,
    searchSort,
    resourceCategoryFilter,
    imageCategoryFilter,
    resourcePage,
    pageSize,
    resourceStarredOnly,
    reviewFilter,
  ]);

  const loadCurrentMemosRef = useRef(loadCurrentMemos);
  loadCurrentMemosRef.current = loadCurrentMemos;

  useEffect(() => { setResourcePage(1); }, [activeType, debouncedQuery]);

  useEffect(() => {
    // 换视图/筛选时清空选中；但深链接、后退或随机漫游刚打开的条目要保留。
    setSelectedId((current) =>
      current !== null && current === linkedMemoIdRef.current ? current : null,
    );
    setMessage("");
    void loadCurrentMemos();
  }, [loadCurrentMemos]);

  useEffect(() => {
    let refreshTimer: number | null = null;
    const refreshOnReturn = (): void => {
      if (document.visibilityState !== "visible" || refreshTimer !== null) {
        return;
      }
      // 回到 Web 时刷新扩展新收藏的内容；合并同次切换触发的可见性与焦点事件。
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        void loadCurrentMemos(false);
        void refreshMemoCounts();
      }, 150);
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", refreshOnReturn);
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
    };
  }, [loadCurrentMemos, refreshMemoCounts]);
  useEffect(() => {
    if (activeType === "review" || loadState !== "ready") {
      return;
    }
    setResourcePage((page) => Math.min(page, resourcePageCount));
  }, [activeType, loadState, resourcePageCount]);

  useEffect(() => {
    const hasPendingResource = memos.some(
      (memo) =>
        memo.type === "resource" &&
        ["pending", "processing"].includes(memo.resource_metadata_status),
    );
    if (!hasPendingResource) {
      return;
    }
    // 后台标签页跳过这一轮；回到页面时 refreshOnReturn 会重新加载并续上轮询。
    const timer = window.setTimeout(() => {
      if (!document.hidden) void loadCurrentMemos(false);
    }, 5_000);
    return () => window.clearTimeout(timer);
  }, [loadCurrentMemos, memos]);

  return {
    memos,
    setMemos,
    currentResultCount,
    setCurrentResultCount,
    trashTotalCount,
    setTrashTotalCount,
    loadState,
    lastSyncedAt,
    lastSyncError,
    searchQuery,
    setSearchQuery,
    debouncedQuery,
    setDebouncedQuery,
    resourceQuery,
    setResourceQuery,
    debouncedResourceQuery,
    resourcePage,
    setResourcePage,
    pageSize,
    setPageSize,
    memoSort,
    setMemoSort,
    searchSort,
    setSearchSort,
    loadCurrentMemos,
    loadCurrentMemosRef,
    resourcePageCount,
    viewQuery,
    searchActive,
  };
}
