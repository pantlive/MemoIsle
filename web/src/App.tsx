import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { AppShell } from "./app/AppShell";
import { AppViewContext } from "./app/appView";
import type { AppProps } from "./appTypes";
import { ExtensionUpdateBanner } from "./ExtensionUpdateBanner";
import {
  type AppRoute,
  isStandaloneView,
  readAppRoute,
  writeAppRoute,
} from "./appRoute";
import {
  downloadUserData,
  getAdminProfile,
  getLinkHealthCenter,
  getMemo,
  getMemoCounts,
  getResourceCategories,
  getResourceCategoryRules,
  importLibraryData,
  importWords,
  listQuickAccess,
  listRecentResourceTags,
  listVehicles,
  recordResourceOpen,
  setQuickAccessHidden,
} from "./api";
import type { DataExportFormat } from "./api";
import type { SettingsTab } from "./ModelSettingsDialog";
import { deriveSyncState } from "./syncStatus";
import { useImageUpload } from "./hooks/useImageUpload";
import { useMemoBatch } from "./hooks/useMemoBatch";
import { useMemoCapture } from "./hooks/useMemoCapture";
import { useMemoEditor } from "./hooks/useMemoEditor";
import { useMemoList } from "./hooks/useMemoList";
import { resourceRowElements, useMemoMutations } from "./hooks/useMemoMutations";
import { useReviewActions } from "./hooks/useReviewActions";
import { useVoiceCapture } from "./hooks/useVoiceCapture";
import { useClassificationReviewCount } from "./classificationBadge";
import { onIdle } from "./idlePreload";
import { useI18n } from "./I18nProvider";
import { pendingHealthIssueCount } from "./linkHealth";
import { ResourcePreviewDialog, ReviewPanel } from "./lazyAppPanels";
import { defaultResourceCategories } from "./memoCategories";
import { languageOptions } from "./i18n";
import { describeError } from "./memoListHelpers";
import {
  VEHICLE_CHANGED_EVENT,
  countVehicleReminders,
  localIsoDate,
} from "./vehicle";
import { type MemoRowActions } from "./MemoListRow";
import { useModelConnectionWatcher } from "./modelConnectionWatcher";
import { useRelayWatcher } from "./relayWatcher";
import { readSidebarCollapsed, saveSidebarCollapsed } from "./sidebarPreference";
import {
  applyTheme,
  readThemePreference,
  saveThemePreference,
  themeOptions,
  type ThemePreference,
} from "./theme";
import { thumbnailCache } from "./MemoImageThumb";
import type {
  Memo,
  MemoCounts,
  ResourceCategory,
  ResourceCategoryRule,
} from "./types";
import { lockVaultSession } from "./vaultSession";
import { saveVaultReminderCount, useVaultReminderCount } from "./vaultReminderBadge";
import { viewCopy, type ActiveView, type ResourceViewMode } from "./workspaceViews";
import { visibleInterval } from "./visibleInterval";

export default function App({ authUser, onLogout, onPasswordChanged }: AppProps) {
  const { t, preference: languagePreference, setPreference: setLanguagePreference } = useI18n();
  const [themePreference, setThemePreference] = useState(readThemePreference);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const currentThemeIndex = themeOptions.findIndex((option) => option.value === themePreference);
  const currentTheme = themeOptions[currentThemeIndex];
  const nextTheme = themeOptions[(currentThemeIndex + 1) % themeOptions.length];
  const themeButtonLabel = t("主题：{label}，点击切换为{label2}", {
    label: currentTheme.label,
    label2: nextTheme.label,
  });

  const currentLanguageIndex = Math.max(0, languageOptions.findIndex((option) => option.value === languagePreference));
  const currentLanguageOption = languageOptions[currentLanguageIndex];
  const nextLanguageOption = languageOptions[(currentLanguageIndex + 1) % languageOptions.length];
  const languageButtonLabel = t("语言：{label}，点击切换为{label2}", {
    label: currentLanguageOption.label,
    label2: nextLanguageOption.label,
  });

  function handleThemeChange(pref: ThemePreference): void {
    const saved = saveThemePreference(pref);
    applyTheme(saved);
    setThemePreference(saved);
  }

  function toggleSidebar(): void {
    setSidebarCollapsed(saveSidebarCollapsed(!sidebarCollapsed));
  }

  const initialRouteRef = useRef<AppRoute | null>(null);
  if (initialRouteRef.current === null) {
    initialRouteRef.current = readAppRoute(window.location.search);
  }
  const initialRoute = initialRouteRef.current;
  const [activeType, setActiveType] = useState<ActiveView>(
    isStandaloneView(initialRoute.view) ? "all" : initialRoute.view,
  );
  const [message, setMessage] = useState("");
  const [storageOpen, setStorageOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const [resourceCategoryFilter, setResourceCategoryFilter] = useState<
    ResourceCategory | ""
  >("");
  const [resourceStarredOnly, setResourceStarredOnly] = useState(false);
  const [imageCategoryFilter, setImageCategoryFilter] = useState("");
  const [memoCounts, setMemoCounts] = useState<MemoCounts | null>(null);
  const [quickAccessItems, setQuickAccessItems] = useState<Memo[]>([]);
  const [recentResourceTags, setRecentResourceTags] = useState<string[]>([]);
  const [quickAccessLoaded, setQuickAccessLoaded] = useState(false);
  const [quickAccessUndo, setQuickAccessUndo] = useState<{ memo: Memo; message: string } | null>(null);
  const [imageDuplicateNotice, setImageDuplicateNotice] = useState<
    { memoId: string; message: string } | null
  >(null);
  const [resourceViewMode, setResourceViewMode] = useState<ResourceViewMode>("list");
  const [resourceCategories, setResourceCategories] = useState(defaultResourceCategories);
  const [categoryRules, setCategoryRules] = useState<ResourceCategoryRule[]>([]);
  const [categorySettingsOpen, setCategorySettingsOpen] = useState(false);
  const [categorySettingsLoading, setCategorySettingsLoading] = useState(false);
  const categorySettingsRef = useRef<HTMLElement>(null);
  const [bookmarkImportOpen, setBookmarkImportOpen] = useState(false);
  const [cloudAccountOpen, setCloudAccountOpen] = useState(false);
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [modelSettingsTab, setModelSettingsTab] = useState<SettingsTab>("general");
  // 从不同入口打开设置时直接落在对应分类页。
  const openModelSettings = useCallback((tab: SettingsTab = "general") => {
    setModelSettingsTab(tab);
    setModelSettingsOpen(true);
  }, []);
  const [ebookCollectOpen, setEbookCollectOpen] = useState(false);
  const [healthCenterOpen, setHealthCenterOpen] = useState(false);
  const [healthIssueCount, setHealthIssueCount] = useState(0);
  const [browserHistoryOpen, setBrowserHistoryOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialRoute.item);
  const linkedMemoIdRef = useRef<string | null>(initialRoute.item);
  const [resourcePreviewMemo, setResourcePreviewMemo] = useState<Memo | null>(null);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(initialRoute.view === "vault");
  const [ledgerOpen, setLedgerOpen] = useState(initialRoute.view === "ledger");
  const [relayOpen, setRelayOpen] = useState(initialRoute.view === "relay");
  const [relayUnread, setRelayUnread] = useState(0);
  const [showRelayNotice, setShowRelayNotice] = useState(false);
  const [forgetOpen, setForgetOpen] = useState(initialRoute.view === "forget");
  const [vehicleOpen, setVehicleOpen] = useState(initialRoute.view === "vehicle");
  const [vehicleReminderCount, setVehicleReminderCount] = useState(0);
  const openRelay = useCallback(() => {
    setSelectedId(null);
    setVaultOpen(false);
    setLedgerOpen(false);
    setForgetOpen(false);
    setVehicleOpen(false);
    setRelayOpen(true);
  }, []);
  const relayInbox = useRelayWatcher({
    enabled: true,
    relayOpen,
    onNew: (count) => {
      setRelayUnread((current) => current + count);
      setShowRelayNotice(true);
    },
    onOpen: openRelay,
  });
  const relayUnreadLabel = relayUnread > 0 ? t("传输，{count} 条未读", { count: relayUnread }) : undefined;
  const relayBadgeText = relayUnread > 99 ? "99+" : String(relayUnread);
  useEffect(() => {
    if (!relayOpen) return;
    setRelayUnread(0);
    setShowRelayNotice(false);
  }, [relayOpen]);
  useEffect(() => {
    if (!showRelayNotice) return;
    const timer = window.setTimeout(() => setShowRelayNotice(false), 6_000);
    return () => window.clearTimeout(timer);
  }, [relayUnread, showRelayNotice]);
  // 已登录后打开 Web 时测一次已启用的模型服务；失败才提醒，见 modelConnectionWatcher。
  // 设置弹窗关闭后只重测失败项，用户改好配置时提醒会自动消失。
  const {
    failures: modelConnectionFailures,
    dismiss: dismissModelConnections,
  } = useModelConnectionWatcher({ enabled: true, settingsOpen: modelSettingsOpen });
  const ledgerOpenRef = useRef(ledgerOpen);
  ledgerOpenRef.current = ledgerOpen;
  const relayOpenRef = useRef(relayOpen);
  relayOpenRef.current = relayOpen;
  const forgetOpenRef = useRef(forgetOpen);
  forgetOpenRef.current = forgetOpen;
  const vehicleOpenRef = useRef(vehicleOpen);
  vehicleOpenRef.current = vehicleOpen;
  const vaultReminderCount = useVaultReminderCount();
  const vaultOpenRef = useRef(vaultOpen);
  vaultOpenRef.current = vaultOpen;
  useEffect(() => {
    const refresh = () => {
      void listVehicles(localIsoDate())
        .then((rows) => setVehicleReminderCount(countVehicleReminders(rows)))
        .catch(() => setVehicleReminderCount(0));
    };
    refresh();
    window.addEventListener(VEHICLE_CHANGED_EVENT, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(VEHICLE_CHANGED_EVENT, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => () => lockVaultSession(), []);
  useEffect(() => () => thumbnailCache.clear(), []);
  const [classificationToolsOpen, setClassificationToolsOpen] = useState(false);
  const [classificationToolsMounted, setClassificationToolsMounted] = useState(false);
  const [classificationReviewCount, setClassificationReviewCount] = useState(0);
  const classificationPanelMounted =
    classificationToolsMounted && activeType === "resource";
  const collapsedClassificationCount = useClassificationReviewCount(
    activeType === "resource" && !classificationToolsMounted,
  );
  const effectiveClassificationCount = classificationPanelMounted
    ? classificationReviewCount
    : collapsedClassificationCount;

  const activeTypeRef = useRef(activeType);
  activeTypeRef.current = activeType;
  const searchRef = useRef<HTMLInputElement>(null);
  const resourceSearchRef = useRef<HTMLInputElement>(null);
  const wordImportInputRef = useRef<HTMLInputElement>(null);
  const libraryImportInputRef = useRef<HTMLInputElement>(null);
  const resourceListKeyRef = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const switchTypeRef = useRef<(type: ActiveView, preserveCapture?: boolean) => void>(() => undefined);
  const selectMemoRef = useRef<(memo: Memo) => void>(() => undefined);
  const handleResourceOpenedRef = useRef<(memo: Memo) => void>(() => undefined);
  const selectMemo = useCallback((memo: Memo) => {
    selectMemoRef.current(memo);
  }, []);
  const handleResourceOpened = useCallback((memo: Memo) => {
    handleResourceOpenedRef.current(memo);
  }, []);

  const refreshHealthSummary = useCallback(async () => {
    try {
      const center = await getLinkHealthCenter();
      setHealthIssueCount(pendingHealthIssueCount(center.counts));
    } catch {
      // 巡检摘要失败不应阻断资料库主体读取。
    }
  }, []);

  const refreshMemoCounts = useCallback(async () => {
    try {
      setMemoCounts(await getMemoCounts());
    } catch {
      // 数量摘要失败不应阻断最近内容列表。
    }
  }, []);

  const loadQuickAccess = useCallback(async () => {
    try {
      setQuickAccessItems(await listQuickAccess(8));
      setQuickAccessLoaded(true);
    } catch {
      // 快速访问只是入口，读取失败时保留上次结果。
    }
  }, []);

  const loadRecentResourceTags = useCallback(async () => {
    try {
      setRecentResourceTags(await listRecentResourceTags(12));
    } catch {
      // 最近关键词只是输入辅助，读取失败时保留上次结果。
    }
  }, []);

  const review = useReviewActions({
    activeType,
    setMessage,
    handleResourceOpened,
  });

  const list = useMemoList({
    activeType,
    reviewFilter: review.reviewFilter,
    resourceCategoryFilter,
    imageCategoryFilter,
    resourceStarredOnly,
    linkedMemoIdRef,
    setReviewQueue: review.setReviewQueue,
    setSelectedId,
    setMessage,
    refreshMemoCounts,
  });

  handleResourceOpenedRef.current = (memo: Memo) => {
    if (memo.type !== "resource") return;
    void recordResourceOpen(memo.id)
      .then((stats) => {
        const patch = (item: Memo) => (item.id === memo.id ? { ...item, ...stats } : item);
        list.setMemos((current) => current.map(patch));
        setResourcePreviewMemo((current) => (current ? patch(current) : current));
        void loadQuickAccess();
      })
      .catch(() => {
        void loadQuickAccess();
      });
  };

  const selectedMemo = useMemo(
    () => list.memos.find((memo) => memo.id === selectedId) ?? null,
    [list.memos, selectedId],
  );
  const copy = viewCopy[activeType];
  const selectedCopy = selectedMemo ? viewCopy[selectedMemo.type] : copy;

  const capture = useMemoCapture({
    authUserId: authUser.id,
    activeType,
    activeTypeRef,
    setActiveType,
    setVaultOpen,
    setLedgerOpen,
    setRelayOpen,
    setForgetOpen,
    setVehicleOpen,
    selectedId,
    setSelectedId,
    setMemos: list.setMemos,
    setMessage,
    setResourcePreviewMemo,
    selectedMemo,
    selectMemo,
    refreshMemoCounts,
    loadReviewQueue: review.loadReviewQueue,
    switchTypeRef,
    setResourceCategoryFilter,
    setResourceStarredOnly,
  });

  const handleSearchChange = (value: string) => {
    list.setSearchQuery(value);
    if (value.trim()) {
      setVaultOpen(false);
      setLedgerOpen(false);
      setRelayOpen(false);
      setForgetOpen(false);
      setVehicleOpen(false);
    }
    if (
      value.trim() &&
      activeType !== "all" &&
      activeType !== "trash" &&
      activeType !== "inbox"
    ) {
      capture.changeActiveType("all");
      setResourceCategoryFilter("");
      setResourceStarredOnly(false);
      setSelectedId(null);
    }
  };

  const editor = useMemoEditor({
    authUserId: authUser.id,
    selectedMemo,
    selectedId,
    setSelectedId,
    setMemos: list.setMemos,
    setMessage,
    undoMemo: capture.undoMemo,
    setUndoMemo: capture.setUndoMemo,
    loadCurrentMemos: list.loadCurrentMemos,
    loadReviewQueue: review.loadReviewQueue,
    setImageDuplicateNotice,
    handleSearchChange,
  });
  selectMemoRef.current = editor.selectMemo;

  const switchType = (type: ActiveView, preserveCapture = false) => {
    capture.changeActiveType(type, preserveCapture);
    list.setResourcePage(1);
    list.setSearchQuery("");
    list.setDebouncedQuery("");
    setSelectedId(null);
    editor.setSaveState("idle");
    if (type !== "image") setImageCategoryFilter("");
    if (type !== "resource") {
      setResourceCategoryFilter("");
      setResourceStarredOnly(false);
    }
  };
  switchTypeRef.current = switchType;

  const mutations = useMemoMutations({
    activeType,
    activeTypeRef,
    creating: capture.creating,
    selectedId,
    setSelectedId,
    selectedMemo,
    setMemos: list.setMemos,
    setCurrentResultCount: list.setCurrentResultCount,
    setTrashTotalCount: list.setTrashTotalCount,
    setMessage,
    resourcePreviewMemo,
    setResourcePreviewMemo,
    undoMemo: capture.undoMemo,
    setUndoMemo: capture.setUndoMemo,
    editorTitle: editor.editorTitle,
    editorBody: editor.editorBody,
    imageCategoryFilter,
    resourceCategoryFilter,
    resourceStarredOnly,
    resourceCategories,
    memos: list.memos,
    loadState: list.loadState,
    refreshMemoCounts,
    loadReviewQueue: review.loadReviewQueue,
    loadCurrentMemos: list.loadCurrentMemos,
    loadCurrentMemosRef: list.loadCurrentMemosRef,
    refreshHealthSummary,
    switchType,
    selectMemo,
    handleResourceOpened,
    setResourceQuery: list.setResourceQuery,
    setResourcePage: list.setResourcePage,
  });

  const imageUpload = useImageUpload({
    userId: authUser.id,
    activeType,
    activeTypeRef,
    setMemos: list.setMemos,
    setMessage,
    loadCurrentMemos: list.loadCurrentMemos,
    refreshMemoCounts,
  });

  const voice = useVoiceCapture({
    activeType,
    switchType,
    setMemos: list.setMemos,
    setMessage,
    refreshMemoCounts,
    queueFailedAudio: imageUpload.queueFailedAudio,
  });

  const batch = useMemoBatch(list.loadCurrentMemos);

  const changeQuickAccessHidden = useCallback(async (memo: Memo, hidden: boolean) => {
    const patch = (item: Memo) => (
      item.id === memo.id ? { ...item, resource_quick_access_hidden: hidden } : item
    );
    if (hidden) {
      setQuickAccessItems((current) => current.filter((item) => item.id !== memo.id));
    }
    try {
      await setQuickAccessHidden(memo.id, hidden);
      list.setMemos((current) => current.map(patch));
      setResourcePreviewMemo((current) => (current ? patch(current) : current));
      capture.setUndoMemo(null);
      if (hidden) {
        const text = t("已从快速访问移除「{title}」，仍会继续记录打开次数。", { title: memo.title });
        setMessage(text);
        setQuickAccessUndo({ memo, message: text });
      } else {
        setMessage(t("「{title}」已重新显示在快速访问。", { title: memo.title }));
        setQuickAccessUndo(null);
      }
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      void loadQuickAccess();
    }
  }, [capture, list, loadQuickAccess, t]);

  const refreshCategorySettings = useCallback(async () => {
    setCategorySettingsLoading(true);
    try {
      const [categories, rules] = await Promise.all([
        getResourceCategories(),
        getResourceCategoryRules(),
      ]);
      setResourceCategories(categories);
      setCategoryRules(rules);
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setCategorySettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHealthSummary();
    return visibleInterval(() => void refreshHealthSummary(), 60_000);
  }, [refreshHealthSummary]);

  useEffect(() => {
    void refreshMemoCounts();
  }, [refreshMemoCounts]);

  useEffect(() => onIdle(() => {
    void ReviewPanel.preload().catch(() => undefined);
    void ResourcePreviewDialog.preload().catch(() => undefined);
  }), []);

  useEffect(() => {
    if (activeType === "resource") {
      void refreshCategorySettings();
    }
  }, [activeType, refreshCategorySettings]);

  useEffect(() => {
    if (!categorySettingsOpen) {
      return;
    }
    categorySettingsRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [categorySettingsOpen]);

  useEffect(() => {
    if (activeType === "all" || activeType === "resource") {
      void loadQuickAccess();
    }
  }, [activeType, memoCounts, loadQuickAccess]);

  useEffect(() => {
    if (activeType === "all" || activeType === "resource") {
      void loadRecentResourceTags();
    }
  }, [activeType, memoCounts, loadRecentResourceTags]);

  // 管理员白名单由服务端决定；读取失败时按非管理员处理。
  useEffect(() => {
    let cancelled = false;
    void getAdminProfile()
      .then((profile) => { if (!cancelled) setIsAdmin(profile.is_admin); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [authUser.id]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    const reconnect = () => {
      update();
      void list.loadCurrentMemosRef.current(false);
    };
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", update);
    };
  }, [list.loadCurrentMemosRef]);

  const syncNow = () => {
    void refreshMemoCounts();
    void list.loadCurrentMemosRef.current(false);
  };

  const refreshAfterMaintenance = () => {
    void refreshMemoCounts();
    void list.loadCurrentMemosRef.current(false);
  };

  const conflictCount = editor.conflictMemo || editor.deferredConflict ? 1 : 0;
  const syncState = deriveSyncState({
    busy: list.loadState === "loading" || editor.saveState === "saving",
    lastError: list.lastSyncError,
    uploads: imageUpload.uploadSummary,
    conflicts: conflictCount,
    online,
  });

  const handleExport = async (format: DataExportFormat): Promise<void> => {
    if (isExporting || isImporting) {
      return;
    }
    setIsExporting(true);
    try {
      const blob = await downloadUserData(format);
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `memoisle-export-${new Date().toISOString().slice(0, 10)}.${format === "markdown" ? "md" : format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
      const formatLabel = format === "json" ? "JSON" : format === "csv" ? "CSV" : "Markdown";
      setMessage(t("个人数据已导出为 {formatLabel}，录音文件未打包。", { formatLabel }));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setIsExporting(false);
    }
  };

  const handleLibraryImport = async (file: File): Promise<void> => {
    if (isImporting || isExporting) {
      return;
    }
    if (file.name.toLowerCase().endsWith(".md")) {
      setMessage(t("Markdown 仅供阅读，完整恢复请使用 JSON 或 CSV 备份。"));
      return;
    }
    setIsImporting(true);
    try {
      const result = await importLibraryData(file);
      await Promise.all([list.loadCurrentMemos(false), refreshMemoCounts()]);
      const errorPreview = result.errors
        .slice(0, 2)
        .map((error) => t("第 {row} 行：{message}", { row: error.row, message: error.message }))
        .join(t("；"));
      const suffix = errorPreview ? t("；{errorPreview}", { errorPreview }) : "";
      setMessage(
        t("备份导入完成：新增 {imported_count}，重复 {duplicate_count}，失败 {failed_count}{suffix}", {
          imported_count: result.imported_count,
          duplicate_count: result.duplicate_count,
          failed_count: result.failed_count,
          suffix,
        }),
      );
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setIsImporting(false);
    }
  };

  const handleWordImport = async (file: File): Promise<void> => {
    if (isImporting || isExporting) {
      return;
    }
    setIsImporting(true);
    try {
      const result = await importWords(file);
      await Promise.all([list.loadCurrentMemos(false), refreshMemoCounts()]);
      const errorPreview = result.errors
        .slice(0, 2)
        .map((error) => t("第 {row} 行：{message}", { row: error.row, message: error.message }))
        .join(t("；"));
      const suffix = errorPreview ? t("；{errorPreview}", { errorPreview }) : "";
      setMessage(
        t("单词导入完成：新增 {imported_count}，重复 {duplicate_count}，跳过 {skipped_count}，失败 {failed_count}{suffix}", {
          imported_count: result.imported_count,
          duplicate_count: result.duplicate_count,
          skipped_count: result.skipped_count,
          failed_count: result.failed_count,
          suffix,
        }),
      );
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setIsImporting(false);
    }
  };

  const focusCapture = useCallback(() => {
    setVaultOpen(false);
    setLedgerOpen(false);
    setRelayOpen(false);
    setForgetOpen(false);
    setVehicleOpen(false);
    if (
      activeType === "all" ||
      activeType === "inbox" ||
      activeType === "review" ||
      activeType === "trash"
    ) {
      capture.changeActiveType("idea");
      list.setSearchQuery("");
      list.setDebouncedQuery("");
      window.setTimeout(() => capture.captureRef.current?.focus(), 0);
      return;
    }
    if (activeType === "resource") {
      capture.urlRef.current?.focus();
    } else if (activeType === "word") {
      void capture.fillWordFromClipboard({ silent: true });
      capture.wordRef.current?.focus();
    } else if (activeType === "image") {
      imageUpload.imageInputRef.current?.click();
    } else {
      capture.captureRef.current?.focus();
    }
  }, [activeType, capture, imageUpload.imageInputRef, list]);

  const enterWordCapture = () => {
    switchType("word");
    void capture.fillWordFromClipboard({
      overwrite: false,
      silent: true,
    });
    window.setTimeout(() => capture.wordRef.current?.focus(), 0);
  };

  useEffect(() => {
    writeAppRoute({
      view: vehicleOpen ? "vehicle" : forgetOpen ? "forget" : relayOpen ? "relay" : ledgerOpen ? "ledger" : vaultOpen ? "vault" : activeType,
      item: vaultOpen || ledgerOpen || relayOpen || forgetOpen || vehicleOpen ? null : selectedId,
    });
  }, [activeType, selectedId, vaultOpen, ledgerOpen, relayOpen, forgetOpen, vehicleOpen]);

  useEffect(() => {
    if (selectedId !== linkedMemoIdRef.current) {
      linkedMemoIdRef.current = null;
    }
  }, [selectedId]);

  const openLinkedMemo = (memoId: string) => {
    linkedMemoIdRef.current = memoId;
    setSelectedId(memoId);
    void getMemo(memoId)
      .then((memo) => {
        if (linkedMemoIdRef.current !== memoId) {
          return;
        }
        list.setMemos((current) =>
          current.some((item) => item.id === memo.id) ? current : [memo, ...current],
        );
      })
      .catch(() => {
        if (linkedMemoIdRef.current === memoId) {
          linkedMemoIdRef.current = null;
          setSelectedId(null);
          setMessage(t("链接里的条目不存在或已被删除。"));
        }
      });
  };

  const showMemo = (memo: Memo) => {
    if (memo.type === "resource") {
      mutations.openResourcePreview(memo);
      return;
    }
    if (memo.type !== activeType || vaultOpen || ledgerOpen || relayOpen || forgetOpen || vehicleOpen) {
      switchType(memo.type);
    }
    linkedMemoIdRef.current = memo.id;
    setSelectedId(memo.id);
    list.setMemos((current) =>
      current.some((item) => item.id === memo.id) ? current : [memo, ...current],
    );
  };

  const applyRouteRef = useRef<(route: AppRoute) => void>(() => undefined);
  applyRouteRef.current = (route) => {
    if (isStandaloneView(route.view)) {
      setSelectedId(null);
      setVaultOpen(route.view === "vault");
      setLedgerOpen(route.view === "ledger");
      setRelayOpen(route.view === "relay");
      setForgetOpen(route.view === "forget");
      setVehicleOpen(route.view === "vehicle");
      return;
    }
    if (route.view !== activeType || vaultOpen || ledgerOpen || relayOpen || forgetOpen || vehicleOpen) {
      switchType(route.view);
    }
    if (route.item && route.item !== selectedId) {
      if (list.memos.some((memo) => memo.id === route.item)) {
        setSelectedId(route.item);
      } else {
        openLinkedMemo(route.item);
      }
    } else if (!route.item) {
      setSelectedId(null);
    }
  };

  useEffect(() => {
    const handlePopState = () => {
      applyRouteRef.current(readAppRoute(window.location.search));
    };
    window.addEventListener("popstate", handlePopState);
    const linkedId = linkedMemoIdRef.current;
    if (linkedId) {
      openLinkedMemo(linkedId);
    }
    return () => window.removeEventListener("popstate", handlePopState);
    // 只在挂载时注册；最新状态经 applyRouteRef 读取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const quickBookmarkHotkey =
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.altKey &&
        event.key.toLowerCase() === "b";
      if (quickBookmarkHotkey) {
        event.preventDefault();
        capture.quickSaveRecentPageRef.current?.();
        return;
      }
      const target = event.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        Boolean(target?.isContentEditable);
      if (isEditing || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setShortcutHelpOpen(true);
        return;
      }
      if (vaultOpenRef.current || ledgerOpenRef.current || relayOpenRef.current || forgetOpenRef.current || vehicleOpenRef.current) {
        return;
      }
      if (activeTypeRef.current === "resource" && resourceListKeyRef.current(event)) {
        return;
      }
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        focusCapture();
      }
      if (event.key === "/") {
        event.preventDefault();
        if (activeTypeRef.current === "resource") {
          resourceSearchRef.current?.focus();
          return;
        }
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [capture.quickSaveRecentPageRef, focusCapture]);

  resourceListKeyRef.current = (event: KeyboardEvent): boolean => {
    if (list.loadState !== "ready") return false;
    const rows = resourceRowElements();
    const active = document.activeElement as HTMLElement | null;
    const currentRow = active?.closest<HTMLElement>(".memo-list .memo-row[data-memo-id]") ?? null;
    const onRow = currentRow !== null && active === currentRow;
    const index = currentRow ? rows.indexOf(currentRow) : -1;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const changePage = (delta: number) => {
      const page = list.resourcePage + delta;
      if (batch.batchBusy || page < 1 || page > list.resourcePageCount) return;
      mutations.pendingRowFocusRef.current = "first";
      list.setResourcePage(page);
    };

    if (key === "j" || (key === "ArrowDown" && currentRow)) {
      event.preventDefault();
      rows[index < 0 ? 0 : Math.min(index + 1, rows.length - 1)]?.focus();
      return true;
    }
    if (key === "k" || (key === "ArrowUp" && currentRow)) {
      event.preventDefault();
      rows[Math.max(index - 1, 0)]?.focus();
      return true;
    }
    if (key === "]" || (key === "ArrowRight" && onRow)) {
      event.preventDefault();
      changePage(1);
      return true;
    }
    if (key === "[" || (key === "ArrowLeft" && onRow)) {
      event.preventDefault();
      changePage(-1);
      return true;
    }
    if (!onRow) return false;
    const memo = list.memos.find((item) => item.id === currentRow.dataset.memoId);
    if (!memo || memo.type !== "resource") return false;
    switch (key) {
      case "e":
        mutations.openResourcePreview(memo, true);
        break;
      case "o":
        if (memo.source_url) {
          window.open(memo.source_url, "_blank", "noopener,noreferrer");
          handleResourceOpened(memo);
        }
        break;
      case "c":
        void mutations.handleCopyResourceLink(memo);
        break;
      case "s":
        void mutations.updateResourceOrganization(memo, { starred: !memo.starred });
        break;
      case "x":
        if (!batch.batchBusy) batch.toggleBatchMemo(memo);
        break;
      case "Delete": {
        const fallback = [memo.id, rows[index + 1]?.dataset.memoId, rows[index - 1]?.dataset.memoId]
          .filter((id): id is string => Boolean(id));
        void mutations.handleMoveToTrash(memo).then(() => {
          mutations.pendingRowFocusRef.current = fallback;
          window.requestAnimationFrame(mutations.focusPendingRow);
        });
        break;
      }
      default:
        return false;
    }
    event.preventDefault();
    return true;
  };

  const closeShortcutHelp = useCallback(() => setShortcutHelpOpen(false), []);

  const memoRowHandlersRef = useRef<MemoRowActions | null>(null);
  memoRowHandlersRef.current = {
    select: selectMemo,
    openPreview: (memo) => mutations.openResourcePreview(memo),
    opened: handleResourceOpened,
    toggleBatch: batch.toggleBatchMemo,
    organizeInbox: (memo) => void mutations.handleOrganizeInboxItem(memo),
    archiveInbox: (memo) => void mutations.handleArchiveInboxItem(memo),
    restore: (memo) => void mutations.handleRestoreFromTrash(memo),
    permanentDelete: (memo) => void mutations.handlePermanentDelete(memo),
    toggleCategory: mutations.toggleMemoCategory,
    toggleStar: (memo) => void mutations.updateResourceOrganization(memo, { starred: !memo.starred }),
    moveToTrash: (memo) => void mutations.handleMoveToTrash(memo),
  };
  const memoRowActions = useMemo<MemoRowActions>(() => {
    const latest = () => memoRowHandlersRef.current!;
    return {
      select: (memo) => latest().select(memo),
      openPreview: (memo) => latest().openPreview(memo),
      opened: (memo) => latest().opened(memo),
      toggleBatch: (memo) => latest().toggleBatch(memo),
      organizeInbox: (memo) => latest().organizeInbox(memo),
      archiveInbox: (memo) => latest().archiveInbox(memo),
      restore: (memo) => latest().restore(memo),
      permanentDelete: (memo) => latest().permanentDelete(memo),
      toggleCategory: (memo, code) => latest().toggleCategory(memo, code),
      toggleStar: (memo) => latest().toggleStar(memo),
      moveToTrash: (memo) => latest().moveToTrash(memo),
    };
  }, []);

  const view = {
    t,
    authUser,
    onLogout,
    onPasswordChanged,
    themePreference,
    handleThemeChange,
    currentTheme,
    nextTheme,
    themeButtonLabel,
    languagePreference,
    setLanguagePreference,
    nextLanguageOption,
    languageButtonLabel,
    sidebarCollapsed,
    toggleSidebar,
    activeType,
    switchType,
    enterWordCapture,
    focusCapture,
    vaultOpen,
    setVaultOpen,
    ledgerOpen,
    setLedgerOpen,
    relayOpen,
    setRelayOpen,
    forgetOpen,
    setForgetOpen,
    vehicleOpen,
    setVehicleOpen,
    vehicleReminderCount,
    openRelay,
    relayUnread,
    relayUnreadLabel,
    relayBadgeText,
    showRelayNotice,
    relayInbox,
    modelConnectionFailures,
    dismissModelConnections,
    vaultReminderCount,
    browserHistoryOpen,
    setBrowserHistoryOpen,
    healthCenterOpen,
    setHealthCenterOpen,
    healthIssueCount,
    bookmarkImportOpen,
    setBookmarkImportOpen,
    cloudAccountOpen,
    setCloudAccountOpen,
    modelSettingsOpen,
    setModelSettingsOpen,
    modelSettingsTab,
    openModelSettings,
    ebookCollectOpen,
    setEbookCollectOpen,
    shortcutHelpOpen,
    setShortcutHelpOpen,
    closeShortcutHelp,
    categorySettingsOpen,
    setCategorySettingsOpen,
    categorySettingsLoading,
    categorySettingsRef,
    classificationToolsOpen,
    setClassificationToolsOpen,
    classificationToolsMounted,
    setClassificationToolsMounted,
    classificationPanelMounted,
    effectiveClassificationCount,
    classificationReviewCount,
    setClassificationReviewCount,
    memoCounts,
    copy,
    selectedCopy,
    message,
    setMessage,
    quickAccessItems,
    recentResourceTags,
    quickAccessLoaded,
    quickAccessUndo,
    changeQuickAccessHidden,
    imageDuplicateNotice,
    resourceViewMode,
    setResourceViewMode,
    resourceCategories,
    categoryRules,
    resourceCategoryFilter,
    setResourceCategoryFilter,
    resourceStarredOnly,
    setResourceStarredOnly,
    imageCategoryFilter,
    setImageCategoryFilter,
    handleSearchChange,
    searchRef,
    resourceSearchRef,
    selectedId,
    setSelectedId,
    selectedMemo,
    showMemo,
    openLinkedMemo,
    resourcePreviewMemo,
    setResourcePreviewMemo,
    handleResourceOpened,
    refreshMemoCounts,
    refreshHealthSummary,
    refreshCategorySettings,
    isExporting,
    isImporting,
    handleExport,
    handleLibraryImport,
    handleWordImport,
    wordImportInputRef,
    libraryImportInputRef,
    memoRowActions,
    storageOpen,
    setStorageOpen,
    duplicatesOpen,
    setDuplicatesOpen,
    backupOpen,
    setBackupOpen,
    isAdmin,
    online,
    syncNow,
    syncState,
    conflictCount,
    refreshAfterMaintenance,
    ...list,
    ...batch,
    ...review,
    ...capture,
    ...editor,
    ...mutations,
    saveResourceEdits: async (...args: Parameters<typeof mutations.saveResourceEdits>) => {
      const result = await mutations.saveResourceEdits(...args);
      if (result === null) void loadRecentResourceTags();
      return result;
    },
    ...imageUpload,
    ...voice,
    selectMemo,
  };

  return (
    <AppViewContext.Provider value={view}>
      <>
        <ExtensionUpdateBanner />
        <AppShell />
      </>
    </AppViewContext.Provider>
  );
}
