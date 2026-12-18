import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  ApiError,
  createMemo,
  exchangeBrowserCapture,
  listOpenBrowserTabs,
  lookupWord,
  mergeWord,
  updateMemo,
} from "../api";
import type { PendingResource } from "../appTypes";
import {
  extractCaptureUrl,
  suggestCaptureType,
  type CaptureTypeSuggestion,
} from "../captureTypeSuggestion";
import { parseClipboardWord } from "../clipboardWord";
import { describeError } from "../memoListHelpers";
import {
  clearCaptureDraft,
  loadCaptureDrafts,
  saveCaptureDraft,
  type CaptureDrafts,
} from "../offlineDrafts";
import type { ReviewQueueFilter } from "../ReviewPanel";
import type {
  BrowserCaptureContext,
  BrowserOpenTab,
  Memo,
  WordLookupResponse,
} from "../types";
import { isMemoIslePageUrl, readWebMentionQuery, tabMatchesMentionQuery } from "../webMention";
import { normalizeWebUrl, sourceHost } from "../webUrl";
import { isCaptureType, viewCopy, type ActiveView } from "../workspaceViews";
import { visibleInterval } from "../visibleInterval";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

export function useMemoCapture(options: {
  authUserId: string;
  activeType: ActiveView;
  activeTypeRef: MutableRefObject<ActiveView>;
  setActiveType: Dispatch<SetStateAction<ActiveView>>;
  setVaultOpen: Dispatch<SetStateAction<boolean>>;
  setLedgerOpen: Dispatch<SetStateAction<boolean>>;
  setRelayOpen: Dispatch<SetStateAction<boolean>>;
  setForgetOpen: Dispatch<SetStateAction<boolean>>;
  setVehicleOpen: Dispatch<SetStateAction<boolean>>;
  selectedId: string | null;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setMessage: Dispatch<SetStateAction<string>>;
  setResourcePreviewMemo: Dispatch<SetStateAction<Memo | null>>;
  selectedMemo: Memo | null;
  selectMemo: (memo: Memo) => void;
  refreshMemoCounts: () => Promise<void>;
  loadReviewQueue: (filter?: ReviewQueueFilter) => Promise<void>;
  switchTypeRef: MutableRefObject<(type: ActiveView, preserveCapture?: boolean) => void>;
  setResourceCategoryFilter: Dispatch<SetStateAction<import("../types").ResourceCategory | "">>;
  setResourceStarredOnly: Dispatch<SetStateAction<boolean>>;
}) {
  const { t } = useI18n();
  const {
    authUserId,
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
    setMemos,
    setMessage,
    setResourcePreviewMemo,
    selectedMemo,
    selectMemo,
    refreshMemoCounts,
    loadReviewQueue,
    switchTypeRef,
    setResourceCategoryFilter,
    setResourceStarredOnly,
  } = options;
  const [wordLookup, setWordLookup] = useState<WordLookupResponse | null>(null);
  const [wordLookupSelection, setWordLookupSelection] = useState<number[]>([]);
  const [wordLookupBusy, setWordLookupBusy] = useState(false);
  const [duplicateWord, setDuplicateWord] = useState<Memo | null>(null);
  const [duplicateResource, setDuplicateResource] = useState<Memo | null>(null);
  const [pendingResource, setPendingResource] = useState<PendingResource | null>(null);
  const [dismissedSuggestionKey, setDismissedSuggestionKey] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newTags, setNewTags] = useState<string[]>([]);
  const [newPhonetic, setNewPhonetic] = useState("");
  const [newExample, setNewExample] = useState("");
  const [pendingWord, setPendingWord] = useState<{
    title: string;
    meaning: string;
    phonetic: string;
    example: string;
  } | null>(null);
  const [webAttachment, setWebAttachment] = useState<
    BrowserCaptureContext | BrowserOpenTab | null
  >(null);
  const [openBrowserTabs, setOpenBrowserTabs] = useState<BrowserOpenTab[]>([]);
  const [openBrowserTabsLoading, setOpenBrowserTabsLoading] = useState(false);
  const [openBrowserTabsError, setOpenBrowserTabsError] = useState<string | null>(
    null,
  );
  const [webAttachmentHelp, setWebAttachmentHelp] = useState(false);
  const [webCommandOpen, setWebCommandOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [undoMemo, setUndoMemo] = useState<Memo | null>(null);
  const storedCaptureDrafts = useMemo(
    () => loadCaptureDrafts(authUserId),
    [authUserId],
  );
  const captureRef = useRef<HTMLTextAreaElement>(null);
  const quickSaveBusyRef = useRef(false);
  const quickSaveRecentPageRef = useRef<() => void>(() => undefined);
  const urlRef = useRef<HTMLInputElement>(null);
  const wordRef = useRef<HTMLInputElement>(null);
  const wordLookupRequestRef = useRef(0);
  const autoFilledWordRef = useRef({
    lemma: "",
    phonetic: "",
    meaning: "",
    example: "",
  });
  const wordDraftRef = useRef({
    phonetic: "",
    meaning: "",
    example: "",
  });
  wordDraftRef.current = {
    phonetic: newPhonetic,
    meaning: newBody,
    example: newExample,
  };
  const captureFieldsRef = useRef({
    title: "",
    body: "",
    url: "",
    phonetic: "",
    example: "",
  });
  captureFieldsRef.current = {
    title: newTitle,
    body: newBody,
    url: newUrl,
    phonetic: newPhonetic,
    example: newExample,
  };
  const captureDraftsRef = useRef<CaptureDrafts>(storedCaptureDrafts);
  const captureTokenHandledRef = useRef<string | null>(null);
  const captureHasContent = Boolean(
    newUrl.trim() ||
      newTitle.trim() ||
      (activeType === "resource" && newTags.length > 0) ||
      newBody.trim() ||
      newPhonetic.trim() ||
      newExample.trim() ||
      webAttachment ||
      wordLookup,
  );
  const captureTypeSuggestion = useMemo<CaptureTypeSuggestion | null>(
    () => suggestCaptureType({ title: newTitle, body: newBody, url: newUrl }),
    [newBody, newTitle, newUrl],
  );

  const refreshOpenBrowserTabs = useCallback(async (showLoading = true) => {
    if (showLoading) {
      setOpenBrowserTabsLoading(true);
    }
    try {
      const tabs = await listOpenBrowserTabs();
      setOpenBrowserTabs(tabs);
      setOpenBrowserTabsError(null);
    } catch (error) {
      setOpenBrowserTabsError(describeError(error));
      if (showLoading) {
        setOpenBrowserTabs([]);
      }
    } finally {
      if (showLoading) {
        setOpenBrowserTabsLoading(false);
      }
    }
  }, []);

  const fillWordFromClipboard = useCallback(async (options?: {
    overwrite?: boolean;
    silent?: boolean;
  }) => {
    const overwrite = options?.overwrite ?? false;
    const silent = options?.silent ?? true;
    if (!overwrite && newTitle.trim()) {
      return false;
    }
    if (!navigator.clipboard?.readText) {
      if (!silent) {
        setMessage(t("当前浏览器不能读取剪贴板，请直接粘贴单词。"));
      }
      return false;
    }
    try {
      const draft = parseClipboardWord(await navigator.clipboard.readText());
      if (!draft) {
        if (!silent) {
          setMessage(t("剪贴板里没有可收藏的英语单词。"));
        }
        return false;
      }
      setNewTitle((current) =>
        overwrite || !current.trim() ? draft.lemma : current,
      );
      if (draft.phonetic) {
        setNewPhonetic((current) =>
          overwrite || !current.trim() ? draft.phonetic ?? current : current,
        );
      }
      if (draft.meaning) {
        setNewBody((current) =>
          overwrite || !current.trim() ? draft.meaning ?? current : current,
        );
      }
      if (draft.example) {
        setNewExample((current) =>
          overwrite || !current.trim() ? draft.example ?? current : current,
        );
      }
      setMessage(t("已从剪贴板填入「{lemma}」，确认后保存。", { lemma: draft.lemma }));
      return true;
    } catch {
      if (!silent) {
        setMessage(t("无法读取剪贴板，请允许访问或直接粘贴单词。"));
      }
      return false;
    }
  }, [newTitle]);

  const clearWordLookup = () => {
    wordLookupRequestRef.current += 1;
    setWordLookup(null);
    setWordLookupSelection([]);
    setWordLookupBusy(false);
  };

  const persistCaptureDraft = (type: ActiveView) => {
    if (!isCaptureType(type)) {
      return;
    }
    const fields = captureFieldsRef.current;
    const draft = { ...fields };
    captureDraftsRef.current[type] = draft;
    saveCaptureDraft(authUserId, type, draft);
  };

  const loadCaptureDraft = (type: ActiveView) => {
    if (type === "idea") {
      setNewBody(captureDraftsRef.current.idea.body);
      setNewTitle("");
      setNewUrl("");
      setNewPhonetic("");
      setNewExample("");
      return;
    }
    if (type === "word") {
      const draft = captureDraftsRef.current.word;
      setNewTitle(draft.title);
      setNewPhonetic(draft.phonetic);
      setNewBody(draft.body);
      setNewExample(draft.example);
      setNewUrl("");
      return;
    }
    if (type === "resource") {
      const draft = captureDraftsRef.current.resource;
      setNewUrl(draft.url);
      setNewTitle(draft.title);
      setNewBody(draft.body);
      setNewPhonetic("");
      setNewExample("");
      return;
    }
    setNewTitle("");
    setNewBody("");
    setNewUrl("");
    setNewPhonetic("");
    setNewExample("");
  };

  const changeActiveType = (type: ActiveView, preserveCapture = false) => {
    setVaultOpen(false);
    setLedgerOpen(false);
    setRelayOpen(false);
    setForgetOpen(false);
    setVehicleOpen(false);
    if (type === activeType) {
      return;
    }
    persistCaptureDraft(activeType);
    if (!preserveCapture) {
      loadCaptureDraft(type);
    }
    if (type !== "word") {
      clearWordLookup();
    }
    setActiveType(type);
  };

  useEffect(() => {
    if (!isCaptureType(activeType)) {
      return;
    }
    const timer = window.setTimeout(() => {
      const draft = { ...captureFieldsRef.current };
      const hasContent = Object.values(draft).some((value) => value.trim());
      captureDraftsRef.current[activeType] = draft;
      if (hasContent) {
        saveCaptureDraft(authUserId, activeType, draft);
      } else {
        clearCaptureDraft(authUserId, activeType);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    activeType,
    authUserId,
    newBody,
    newExample,
    newPhonetic,
    newTitle,
    newUrl,
  ]);
  const formatLookupMeaning = (senses: WordLookupResponse["senses"]): string =>
    senses
      .slice(0, 4)
      .map((sense) =>
        sense.part_of_speech
          ? `${sense.part_of_speech}: ${sense.definition}`
          : sense.definition,
      )
      .join("\n");

  const applyDictionaryPreview = (
    preview: WordLookupResponse,
    selectedIndices?: number[],
  ): string[] => {
    const current = wordDraftRef.current;
    const selectedSenses =
      selectedIndices && selectedIndices.length > 0
        ? preview.senses.filter((sense) => selectedIndices.includes(sense.index))
        : preview.senses.slice(0, 4);
    const meaning = formatLookupMeaning(selectedSenses);
    const example =
      selectedSenses.find((sense) => sense.example?.trim())?.example?.trim() ??
      "";
    const phonetic = preview.phonetic?.trim() ?? "";
    if (activeTypeRef.current !== "word") {
      return [];
    }
    const filled: string[] = [];
    if (
      phonetic &&
      (!current.phonetic.trim() ||
        current.phonetic.trim() === autoFilledWordRef.current.phonetic)
    ) {
      filled.push(t("音标"));
      autoFilledWordRef.current.phonetic = phonetic;
      setNewPhonetic(phonetic);
    }
    if (
      meaning &&
      (!current.meaning.trim() ||
        current.meaning.trim() === autoFilledWordRef.current.meaning)
    ) {
      filled.push(t("中文释义"));
      autoFilledWordRef.current.meaning = meaning;
      setNewBody(meaning);
    }
    if (
      example &&
      (!current.example.trim() ||
        current.example.trim() === autoFilledWordRef.current.example)
    ) {
      filled.push(t("例句"));
      autoFilledWordRef.current.example = example;
      setNewExample(example);
    }
    autoFilledWordRef.current.lemma = preview.lemma || preview.word;
    return filled;
  };

  const lookupWordAndMaybeApply = async (
    word: string,
    autoApply: boolean,
  ): Promise<void> => {
    if (!word || creating) {
      return;
    }
    if (autoApply && !parseClipboardWord(word)) {
      return;
    }
    const requestId = ++wordLookupRequestRef.current;
    setWordLookupBusy(true);
    if (!autoApply) {
      setWordLookup(null);
      setWordLookupSelection([]);
    }
    try {
      const preview = await lookupWord(word);
      if (
        requestId !== wordLookupRequestRef.current ||
        activeTypeRef.current !== "word"
      ) {
        return;
      }
      const filled = applyDictionaryPreview(
        preview,
        autoApply
          ? undefined
          : preview.senses.length > 0
            ? [preview.senses[0].index]
            : [],
      );
      if (autoApply) {
        if (filled.length > 0) {
          setMessage(t("已自动填入{value}。", { value: filled.join(t("、")) }));
        }
        return;
      }
      setWordLookup(preview);
      setWordLookupSelection(
        preview.senses.length > 0 ? [preview.senses[0].index] : [],
      );
      setMessage(
        preview.senses.length > 0
          ? filled.length > 0
            ? t("已自动填入{value}，也可继续选择其他释义。", { value: filled.join(t("、")) })
            : t("已查到中文释义，请选择后使用。")
          : t("词典没有返回中文释义，请手动填写。"),
      );
    } catch (error) {
      if (!autoApply && requestId === wordLookupRequestRef.current) {
        setMessage(t("查词失败：{value}", { value: describeError(error) }));
      }
    } finally {
      if (requestId === wordLookupRequestRef.current) {
        setWordLookupBusy(false);
      }
    }
  };

  const handleLookupWord = async (): Promise<void> => {
    await lookupWordAndMaybeApply(newTitle.trim(), false);
  };

  const applyWordLookup = () => {
    if (!wordLookup || wordLookupSelection.length === 0) {
      return;
    }
    const filled = applyDictionaryPreview(wordLookup, wordLookupSelection);
    clearWordLookup();
    setMessage(
      filled.length > 0
        ? t("已应用所选释义（{value}）；手工填写的内容已保留。", { value: filled.join(t("、")) })
        : t("已保留手工填写的内容。"),
    );
  };

  const applyCaptureTypeSuggestion = (suggestion: CaptureTypeSuggestion) => {
    const fields = captureFieldsRef.current;
    persistCaptureDraft(activeType);
    if (suggestion.type === "resource") {
      const extractedUrl = extractCaptureUrl(fields.url || fields.body);
      if (extractedUrl) {
        setNewUrl(extractedUrl);
      }
      setNewTitle(fields.title);
      setNewBody(fields.body);
      setNewPhonetic("");
      setNewExample("");
    } else if (suggestion.type === "word") {
      const wordDraft = parseClipboardWord(fields.title || fields.body);
      setNewTitle(wordDraft?.lemma ?? (fields.title || fields.body.trim()));
      setNewBody(wordDraft?.meaning ?? (fields.title ? fields.body : ""));
      setNewPhonetic(wordDraft?.phonetic ?? fields.phonetic);
      setNewExample(wordDraft?.example ?? fields.example);
      setNewUrl("");
    } else {
      setNewBody(fields.body || fields.title);
      setNewTitle(fields.title);
      setNewUrl("");
      setNewPhonetic("");
      setNewExample("");
    }
    changeActiveType(suggestion.type, true);
    setDismissedSuggestionKey(suggestion.key);
    setMessage(t("已切换为{itemLabel}，请确认后保存。", { itemLabel: viewCopy[suggestion.type].itemLabel }));
  };
  useEffect(() => {
    if (activeType !== "word") {
      return;
    }
    const word = newTitle.trim();
    if (!parseClipboardWord(word)) {
      return;
    }
    const timer = window.setTimeout(() => {
      void lookupWordAndMaybeApply(word, true);
    }, 450);
    return () => {
      window.clearTimeout(timer);
      wordLookupRequestRef.current += 1;
      setWordLookupBusy(false);
    };
  }, [activeType, newTitle]);
  useEffect(() => {
    if (!webCommandOpen) {
      return;
    }
    void refreshOpenBrowserTabs();
    return visibleInterval(() => void refreshOpenBrowserTabs(false), 5_000);
  }, [webCommandOpen, refreshOpenBrowserTabs]);

  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    const token = currentUrl.searchParams.get("memoisle_capture");
    const captureError = currentUrl.searchParams.get("memoisle_capture_error");
    const attemptedApiBaseUrl = currentUrl.searchParams.get("memoisle_capture_api");
    if (!token && !captureError) {
      return;
    }
    currentUrl.searchParams.delete("memoisle_capture");
    currentUrl.searchParams.delete("memoisle_capture_error");
    currentUrl.searchParams.delete("memoisle_capture_api");
    window.history.replaceState({}, "", currentUrl);
    changeActiveType("resource");
    setSelectedId(null);
    if (captureError) {
      const authenticationError = captureError === "not_authenticated";
      setWebAttachmentHelp(!authenticationError);
      setMessage(
        captureError === "unsupported_page"
          ? t("当前页面不支持收藏，请在普通公网 HTTP(S) 网页使用扩展。")
          : captureError === "not_authenticated"
            ? t("请先在 MemoIsle 中登录，扩展即可一键收藏当前网页。")
            : captureError === "capture_failed"
              ? t("网页收藏失败，请稍后重试，也可以粘贴网址或输入 @ 选择网页后保存。")
            : t("扩展暂时无法连接 MemoIsle{value}，请确认后端已启动，并刷新本页让扩展同步当前地址。", { value: attemptedApiBaseUrl ? t("（已尝试 {attemptedApiBaseUrl}）", { attemptedApiBaseUrl }) : "" }),
      );
      return;
    }
    if (!token || captureTokenHandledRef.current === token) {
      return;
    }
    captureTokenHandledRef.current = token;
    void exchangeBrowserCapture(token)
      .then((capture) => {
        setWebAttachment(capture);
        setWebAttachmentHelp(false);
        setNewUrl(capture.page_url);
        setNewTitle(capture.page_title);
        setMessage(t("已附加当前网页；输入 @ 可从当前浏览器的其他打开网页中选择。"));
        void refreshOpenBrowserTabs();
      })
      .catch((captureExchangeError) => {
        setWebAttachmentHelp(true);
        setMessage(describeError(captureExchangeError));
      });
  }, [refreshOpenBrowserTabs]);
  const handleCaptureBodyChange = (value: string) => {
    setNewBody(value);
    setWebCommandOpen(
      activeType === "resource" && readWebMentionQuery(value) !== null,
    );
  };

  const webMentionQuery = readWebMentionQuery(newBody) ?? "";
  const matchedOpenBrowserTabs = useMemo(() => {
    return openBrowserTabs.filter((tab) =>
      tabMatchesMentionQuery(tab, webMentionQuery),
    );
  }, [openBrowserTabs, webMentionQuery]);

  const clearWebCommandMarker = () => {
    setNewBody((current) => current.replace(/(^|\s)@[^\s]*$/, "$1"));
    setWebCommandOpen(false);
  };

  const chooseOpenBrowserTab = (tab: BrowserOpenTab) => {
    clearWebCommandMarker();
    setWebAttachment(tab);
    setWebAttachmentHelp(false);
    setNewUrl(tab.page_url);
    setNewTitle(tab.page_title);
    setMessage(t("已附加当前浏览器中的网页，可以补充备注后保存。"));
  };

  const showBrowserPageHelp = () => {
    clearWebCommandMarker();
    if (!webAttachment) {
      setWebAttachmentHelp(true);
    }
  };

  const removeWebAttachment = () => {
    if (webAttachment) {
      if (newUrl === webAttachment.page_url) {
        setNewUrl("");
      }
      if (newTitle === webAttachment.page_title) {
        setNewTitle("");
      }
    }
    setWebAttachment(null);
    setWebAttachmentHelp(false);
  };
  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      creating ||
      activeType === "all" ||
      activeType === "review" ||
      activeType === "inbox" ||
      activeType === "trash"
    ) {
      return;
    }
    const body = newBody.trim();
    const sourceUrl = activeType === "resource" ? normalizeWebUrl(newUrl) : null;
    if (activeType === "idea" && !body) {
      return;
    }
    if (activeType === "word" && !newTitle.trim()) {
      setMessage(t("请输入要收藏的英语单词或短语。"));
      wordRef.current?.focus();
      return;
    }
    if (activeType === "resource" && !sourceUrl) {
      setMessage(t("请输入有效的网址，例如 https://example.com/article。"));
      urlRef.current?.focus();
      return;
    }

    setCreating(true);
    setMessage("");
    setDuplicateWord(null);
    setDuplicateResource(null);
    setPendingResource(null);
    const pendingResourceDraft: PendingResource | null =
      activeType === "resource" && sourceUrl
        ? {
            clientId: "",
            url: sourceUrl,
            title: newTitle.trim(),
            body: body || sourceUrl || newTitle.trim(),
            tags: newTags,
          }
        : null;
    try {
      const clientId = crypto.randomUUID();
      if (pendingResourceDraft) {
        pendingResourceDraft.clientId = clientId;
      }
      const created = await createMemo({
        type: activeType,
        title: newTitle.trim() || undefined,
        body: body || sourceUrl || newTitle.trim(),
        source_url: sourceUrl ?? undefined,
        source_title:
          activeType === "resource" ? newTitle.trim() || undefined : undefined,
        word_phonetic:
          activeType === "word" ? newPhonetic.trim() || undefined : undefined,
        word_meaning: activeType === "word" ? body || undefined : undefined,
        word_example:
          activeType === "word" ? newExample.trim() || undefined : undefined,
        tags: activeType === "resource" ? newTags : [],
      }, clientId);
      const deduplicatedResource =
        activeType === "resource" && created.client_id !== clientId;
      setMemos((current) => [
        created,
        ...current.filter((memo) => memo.id !== created.id),
      ]);
      void refreshMemoCounts();
      void loadReviewQueue();
      setNewBody("");
      setNewUrl("");
      setNewTitle("");
      setNewTags([]);
      setNewPhonetic("");
      setNewExample("");
      clearWordLookup();
      setWebAttachment(null);
      setWebAttachmentHelp(false);
      setWebCommandOpen(false);
      setUndoMemo(deduplicatedResource ? null : created);
      setDuplicateResource(null);
      setPendingResource(null);
      selectMemo(created);
      setMessage(
        deduplicatedResource
          ? t("该网址已经收藏，已定位到资料库中的原有条目。")
          : t("{itemLabel}已保存，并可在 Android 端同步。", { itemLabel: viewCopy[activeType].itemLabel }),
      );
    } catch (error) {
      if (
        activeType === "word" &&
        error instanceof ApiError &&
        error.code === "duplicate_lemma" &&
        error.current
      ) {
        setDuplicateWord(error.current);
        setPendingWord({
          title: newTitle.trim(),
          meaning: body,
          phonetic: newPhonetic.trim(),
          example: newExample.trim(),
        });
        setMessage(t("已收藏相同词形，可以查看、合并例句或仍然保存。"));
      } else if (
        activeType === "resource" &&
        error instanceof ApiError &&
        error.code === "duplicate_resource" &&
        error.current &&
        pendingResourceDraft
      ) {
        setDuplicateResource(error.current);
        setPendingResource(pendingResourceDraft);
        setMessage(t("已收藏相同网址，可以查看已有资料或仍然保存。"));
      } else {
        setMessage(describeError(error));
      }
    } finally {
      setCreating(false);
    }
  };

  const quickSaveRecentPage = async () => {
    if (creating || quickSaveBusyRef.current) {
      return;
    }
    quickSaveBusyRef.current = true;
    // 跳到资料视图，清掉分页/搜索/分类过滤，确保新收藏的条目立即可见。
    const switchToResourceView = () => {
      switchTypeRef.current("resource");
      setResourceCategoryFilter("");
      setResourceStarredOnly(false);
    };
    // 切换视图会触发列表重载并清空提示，延迟一帧再写入消息以避免被清掉。
    const showMessageSoon = (text: string) => {
      window.setTimeout(() => setMessage(text), 150);
    };
    let pendingResourceDraft: PendingResource | null = null;
    try {
      const tabs = await listOpenBrowserTabs();
      // 列表按最近查看排序（last_seen_at 降序），跳过 MemoIsle 本站自身标签页。
      const target = tabs.find((tab) => !isMemoIslePageUrl(tab.page_url));
      if (!target) {
        switchToResourceView();
        setWebAttachmentHelp(true);
        showMessageSoon(
          tabs.length === 0
            ? t("暂未读取到可收藏的网页，请打开普通公网网页后重试；若已打开，请检查扩展是否允许访问本站并刷新页面。")
            : t("最近浏览的网页是 MemoIsle 本站页面，请先切到想收藏的网页再按快捷键。"),
        );
        return;
      }
      const sourceUrl = normalizeWebUrl(target.page_url);
      if (!sourceUrl) {
        switchToResourceView();
        showMessageSoon(t("最近浏览的网页地址无效，请在资料视图粘贴网址后保存。"));
        return;
      }
      showMessageSoon(t("正在收藏「{value}」…", { value: target.page_title || sourceHost(sourceUrl) }));
      const clientId = crypto.randomUUID();
      pendingResourceDraft = {
        clientId,
        url: sourceUrl,
        title: target.page_title.trim(),
        body: sourceUrl,
        tags: [],
      };
      const created = await createMemo(
        {
          type: "resource",
          body: sourceUrl,
          source_url: sourceUrl,
          source_title: target.page_title.trim() || undefined,
          tags: [],
        },
        clientId,
      );
      const deduplicatedResource = created.client_id !== clientId;
      switchToResourceView();
      if (!deduplicatedResource) {
        setMemos((current) => [
          created,
          ...current.filter((memo) => memo.id !== created.id),
        ]);
        setUndoMemo(created);
      }
      setDuplicateResource(null);
      setPendingResource(null);
      void refreshMemoCounts();
      void loadReviewQueue();
      showMessageSoon(
        deduplicatedResource
          ? t("该网页已在资料库中，已定位到原有条目。")
          : t("已收藏「{value}」，可在此查看。", { value: target.page_title || sourceHost(sourceUrl) }),
      );
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.code === "duplicate_resource" &&
        error.current &&
        pendingResourceDraft
      ) {
        setDuplicateResource(error.current);
        setPendingResource(pendingResourceDraft);
        switchToResourceView();
        showMessageSoon(t("该网页已经收藏，可以查看已有资料或仍然保存。"));
        return;
      }
      showMessageSoon(describeError(error));
    } finally {
      quickSaveBusyRef.current = false;
    }
  };
  quickSaveRecentPageRef.current = quickSaveRecentPage;

  const handleUndoSave = async () => {
    const target = undoMemo;
    if (!target || creating) {
      return;
    }
    const version =
      selectedMemo?.id === target.id ? selectedMemo.version : target.version;
    try {
      await updateMemo(target.id, {
        expected_version: version,
        status: "trashed",
      });
      setMemos((current) => current.filter((memo) => memo.id !== target.id));
      if (selectedId === target.id) {
        setSelectedId(null);
      }
      setUndoMemo(null);
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已撤销刚才的保存，可在回收站恢复。"));
    } catch (error) {
      setMessage(describeError(error));
    }
  };

  const handleViewDuplicateWord = () => {
    if (!duplicateWord) {
      return;
    }
    selectMemo(duplicateWord);
    setDuplicateWord(null);
    setPendingWord(null);
    setMessage(t("已打开已有单词，可继续补充语境。"));
  };

  const handleMergeDuplicateWord = async () => {
    if (!duplicateWord || !pendingWord || creating) {
      return;
    }
    setCreating(true);
    try {
      const merged = await mergeWord(duplicateWord.id, {
        expectedVersion: duplicateWord.version,
        wordPhonetic: pendingWord.phonetic || undefined,
        wordMeaning: pendingWord.meaning || undefined,
        wordExample: pendingWord.example || undefined,
      });
      setMemos((current) => [
        merged,
        ...current.filter((memo) => memo.id !== merged.id),
      ]);
      setNewBody("");
      setNewTitle("");
      setNewPhonetic("");
      setNewExample("");
      clearWordLookup();
      setDuplicateWord(null);
      setPendingWord(null);
      setUndoMemo(null);
      selectMemo(merged);
      setMessage(t("已把新语境合并进已有单词。"));
      void loadReviewQueue();
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setCreating(false);
    }
  };

  const handleForceDuplicateWord = async () => {
    if (!pendingWord || creating) {
      return;
    }
    setCreating(true);
    try {
      const created = await createMemo({
        type: "word",
        title: pendingWord.title,
        body: pendingWord.meaning || pendingWord.title,
        word_phonetic: pendingWord.phonetic || undefined,
        word_meaning: pendingWord.meaning || undefined,
        word_example: pendingWord.example || undefined,
        allow_duplicate: true,
        tags: [],
      });
      setMemos((current) => [created, ...current]);
      setNewBody("");
      setNewTitle("");
      setNewPhonetic("");
      setNewExample("");
      clearWordLookup();
      setDuplicateWord(null);
      setPendingWord(null);
      setUndoMemo(created);
      selectMemo(created);
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已另外保存这条单词。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setCreating(false);
    }
  };

  const handleViewDuplicateResource = () => {
    if (!duplicateResource) {
      return;
    }
    setMemos((current) => [
      duplicateResource,
      ...current.filter((memo) => memo.id !== duplicateResource.id),
    ]);
    setResourcePreviewMemo(duplicateResource);
    setMessage(t("已打开已有网页资料；原输入仍然保留，可以返回后选择仍然保存。"));
  };

  const handleForceDuplicateResource = async () => {
    if (!pendingResource || creating) {
      return;
    }
    setCreating(true);
    try {
      const created = await createMemo(
        {
          type: "resource",
          title: pendingResource.title || undefined,
          body: pendingResource.body,
          source_url: pendingResource.url,
          source_title: pendingResource.title || undefined,
          allow_duplicate: true,
          tags: pendingResource.tags,
        },
        pendingResource.clientId,
      );
      setMemos((current) => [
        created,
        ...current.filter((memo) => memo.id !== created.id),
      ]);
      setUndoMemo(created);
      setNewBody("");
      setNewUrl("");
      setNewTitle("");
      setNewTags([]);
      setDuplicateResource(null);
      setPendingResource(null);
      setWebAttachment(null);
      setWebAttachmentHelp(false);
      void refreshMemoCounts();
      void loadReviewQueue();
      setMessage(t("已另外保存这条网页资料，可撤销刚才的保存。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setCreating(false);
    }
  };

  return {
    wordLookup,
    wordLookupSelection,
    setWordLookupSelection,
    wordLookupBusy,
    duplicateWord,
    duplicateResource,
    pendingWord,
    pendingResource,
    dismissedSuggestionKey,
    setDismissedSuggestionKey,
    newBody,
    setNewBody,
    newUrl,
    setNewUrl,
    newTitle,
    setNewTitle,
    newTags,
    setNewTags,
    newPhonetic,
    setNewPhonetic,
    newExample,
    setNewExample,
    webAttachment,
    openBrowserTabs,
    openBrowserTabsLoading,
    openBrowserTabsError,
    webAttachmentHelp,
    setWebAttachmentHelp,
    webCommandOpen,
    setWebCommandOpen,
    creating,
    undoMemo,
    setUndoMemo,
    captureRef,
    quickSaveRecentPageRef,
    urlRef,
    wordRef,
    captureHasContent,
    captureTypeSuggestion,
    webMentionQuery,
    matchedOpenBrowserTabs,
    changeActiveType,
    persistCaptureDraft,
    loadCaptureDraft,
    fillWordFromClipboard,
    clearWordLookup,
    handleLookupWord,
    applyWordLookup,
    applyCaptureTypeSuggestion,
    handleCaptureBodyChange,
    chooseOpenBrowserTab,
    showBrowserPageHelp,
    removeWebAttachment,
    handleCreate,
    handleUndoSave,
    handleViewDuplicateWord,
    handleMergeDuplicateWord,
    handleForceDuplicateWord,
    handleViewDuplicateResource,
    handleForceDuplicateResource,
    refreshOpenBrowserTabs,
  };
}
