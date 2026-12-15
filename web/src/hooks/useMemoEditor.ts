import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from "react";

import {
  ApiError,
  getMemo,
  loadMemoAudioUrl,
  loadMemoImageUrl,
  recognizeMemoImageOcr,
  reviewWord,
  updateMemo,
  uploadMemoImage,
} from "../api";
import type { SaveState } from "../appTypes";
import { audioDownloadFileName, isMeetingRecording, triggerBlobDownload } from "../audioFiles";
import { imageFileExtension, imageMimeFromFile } from "../imageFiles";
import { describeError } from "../memoListHelpers";
import { clearEditorDraft, loadEditorDraft, saveEditorDraft } from "../offlineDrafts";
import type { ImageOcrStatus, Memo, ReviewFeedback } from "../types";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

const IMAGE_OCR_POLL_INTERVAL_MS = 2_000;
const IMAGE_OCR_POLL_MAX_ATTEMPTS = 10;
export const IMAGE_OCR_STATUS_LABELS: Record<ImageOcrStatus, string> = {
  get none() { return t("未识别"); },
  get pending() { return t("排队中"); },
  get processing() { return t("识别中"); },
  get ready() { return t("已识别"); },
  get failed() { return t("识别失败"); },
  get disabled() { return t("服务端未启用"); },
};

export function useMemoEditor(options: {
  authUserId: string;
  selectedMemo: Memo | null;
  selectedId: string | null;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setMessage: Dispatch<SetStateAction<string>>;
  undoMemo: Memo | null;
  setUndoMemo: Dispatch<SetStateAction<Memo | null>>;
  loadCurrentMemos: (showLoading?: boolean) => Promise<void>;
  loadReviewQueue: () => Promise<void>;
  setImageDuplicateNotice: Dispatch<SetStateAction<{ memoId: string; message: string } | null>>;
  handleSearchChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const {
    authUserId,
    selectedMemo,
    selectedId,
    setSelectedId,
    setMemos,
    setMessage,
    undoMemo,
    setUndoMemo,
    loadCurrentMemos,
    loadReviewQueue,
    setImageDuplicateNotice,
    handleSearchChange,
  } = options;
  const [editorTitle, setEditorTitle] = useState("");
  const [editorBody, setEditorBody] = useState("");
  const [editorPhonetic, setEditorPhonetic] = useState("");
  const [editorExample, setEditorExample] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [conflictMemo, setConflictMemo] = useState<Memo | null>(null);
  // 编辑冲突选择「稍后处理」后仍记在同步状态里，可从顶栏重新打开。
  const [deferredConflict, setDeferredConflict] = useState<Memo | null>(null);
  const [showWordAnswer, setShowWordAnswer] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [audioUrl, setAudioUrl] = useState("");
  // 对象 URL 对应的条目；切换详情时避免把上一条录音误当成当前条目下载。
  const [audioUrlMemoId, setAudioUrlMemoId] = useState("");
  const [audioDownloadBusy, setAudioDownloadBusy] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [imageFullUrl, setImageFullUrl] = useState("");
  const [imagePreviewFailed, setImagePreviewFailed] = useState(false);
  const [imagePreviewBusy, setImagePreviewBusy] = useState(false);
  const [replaceImageBusy, setReplaceImageBusy] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState("");
  const imageReplaceInputRef = useRef<HTMLInputElement>(null);
  // 编辑器保存时的乐观锁基准：在 selectMemo 时固定，
  // 不随后台对 memos 的整表刷新而漂移（否则可能覆盖它处刚保存的版本）。
  const editorBaseVersionRef = useRef(0);
  // 与基准版本对应的服务端内容，用来判断编辑器里有没有未保存的修改。
  const editorBaseContentRef = useRef({ title: "", body: "", phonetic: "", example: "" });
  // 编辑器当前内容对应的条目；不经点击选中（深链接、后退、随机漫游）时据此补做初始化。
  const editorMemoIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      !selectedMemo ||
      selectedMemo.type === "resource" ||
      editorBaseVersionRef.current === 0 ||
      selectedMemo.version === editorBaseVersionRef.current
    ) {
      return;
    }
    const base = editorBaseContentRef.current;
    const hasLocalEdits =
      editorTitle !== base.title ||
      editorBody !== base.body ||
      editorPhonetic !== base.phonetic ||
      editorExample !== base.example;
    if (hasLocalEdits) {
      // 有未保存的修改：保留旧基准，保存时由服务端返回 409，进入冲突处理，
      // 不能静默覆盖其他设备或后台刚写入的版本。
      return;
    }
    // 没有本地修改：服务端版本变化（其他设备、后台刷新、本页的复习/OCR 等）
    // 直接同步到编辑器并推进基准，避免下一次保存误报冲突。
    const nextBody = selectedMemo.type === "word"
      ? selectedMemo.word_meaning ?? selectedMemo.body
      : selectedMemo.body;
    const next = {
      title: selectedMemo.title,
      body: nextBody,
      phonetic: selectedMemo.word_phonetic ?? "",
      example: selectedMemo.word_example ?? "",
    };
    editorBaseVersionRef.current = selectedMemo.version;
    editorBaseContentRef.current = next;
    setEditorTitle(next.title);
    setEditorBody(next.body);
    setEditorPhonetic(next.phonetic);
    setEditorExample(next.example);
    // 只在 version 变化时检查；编辑器输入变化不应触发同步。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMemo?.id, selectedMemo?.version]);

  useEffect(() => {
    if (!selectedMemo || selectedMemo.type === "resource") {
      return;
    }
    const serverBody = selectedMemo.type === "word"
      ? selectedMemo.word_meaning ?? selectedMemo.body
      : selectedMemo.body;
    const unchanged =
      editorTitle === selectedMemo.title &&
      editorBody === serverBody &&
      editorPhonetic === (selectedMemo.word_phonetic ?? "") &&
      editorExample === (selectedMemo.word_example ?? "");
    const timer = window.setTimeout(() => {
      if (unchanged) {
        clearEditorDraft(authUserId, selectedMemo.id);
        return;
      }
      saveEditorDraft(authUserId, selectedMemo.id, {
        title: editorTitle,
        body: editorBody,
        phonetic: editorPhonetic,
        example: editorExample,
        baseVersion: editorBaseVersionRef.current || selectedMemo.version,
        updatedAt: new Date().toISOString(),
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    authUserId,
    editorBody,
    editorExample,
    editorPhonetic,
    editorTitle,
    selectedMemo,
  ]);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setAudioUrlMemoId("");
    if (!selectedMemo?.audio_mime_type) {
      setAudioUrl("");
      return;
    }

    // 录音接口需要 Bearer 头，因此先读取 Blob 再生成对象 URL。
    void loadMemoAudioUrl(selectedMemo.id)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setAudioUrl(url);
        setAudioUrlMemoId(selectedMemo.id);
      })
      .catch(() => {
        if (active) {
          setAudioUrl("");
          setAudioUrlMemoId("");
        }
      });
    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    selectedMemo?.audio_mime_type,
    selectedMemo?.id,
    selectedMemo?.version,
  ]);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setImageFullUrl("");
    setImagePreviewFailed(false);
    if (!selectedMemo || selectedMemo.type !== "image" || !selectedMemo.image_mime_type) {
      setImagePreviewUrl("");
      return;
    }
    setImagePreviewUrl("");
    setImagePreviewBusy(true);
    // 详情先展示缩略图，原图在用户点击“查看原图”时再按需读取。
    void loadMemoImageUrl(selectedMemo.id, "thumbnail")
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setImagePreviewUrl(url);
      })
      .catch(() => {
        if (active) {
          setImagePreviewUrl("");
        }
      })
      .finally(() => {
        if (active) {
          setImagePreviewBusy(false);
        }
      });
    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    selectedMemo?.id,
    selectedMemo?.image_mime_type,
    selectedMemo?.version,
    selectedMemo?.type,
  ]);

  useEffect(() => {
    // 原图对象 URL 替换或卸载时释放，避免内存泄漏。
    return () => {
      if (imageFullUrl) {
        URL.revokeObjectURL(imageFullUrl);
      }
    };
  }, [imageFullUrl]);

  useEffect(() => {
    setOcrError("");
  }, [selectedId]);

  useEffect(() => {
    // 上传/替换后 OCR 在后台执行，轮询选中条目直到拿到结果。
    const ocrStatus = selectedMemo?.image_ocr_status;
    if (
      !selectedMemo ||
      selectedMemo.type !== "image" ||
      (ocrStatus !== "pending" && ocrStatus !== "processing")
    ) {
      return;
    }
    const memoId = selectedMemo.id;
    let active = true;
    let attempts = 0;
    let timer: number | null = null;
    const poll = async () => {
      attempts += 1;
      try {
        const latest = await getMemo(memoId);
        if (!active) {
          return;
        }
        setMemos((current) =>
          current.map((memo) => (memo.id === latest.id ? latest : memo)),
        );
        if (
          (latest.image_ocr_status === "pending" ||
            latest.image_ocr_status === "processing") &&
          attempts < IMAGE_OCR_POLL_MAX_ATTEMPTS
        ) {
          timer = window.setTimeout(
            () => void poll(),
            IMAGE_OCR_POLL_INTERVAL_MS,
          );
        }
      } catch {
        // 轮询失败时保留现有状态，避免打断浏览。
      }
    };
    timer = window.setTimeout(() => void poll(), IMAGE_OCR_POLL_INTERVAL_MS);
    return () => {
      active = false;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [selectedMemo?.id, selectedMemo?.image_ocr_status]);
  const selectMemo = (memo: Memo) => {
    if (memo.type === "resource") {
      return;
    }
    editorMemoIdRef.current = memo.id;
    const savedDraft = loadEditorDraft(authUserId, memo.id);
    const serverBody = memo.type === "word" ? memo.word_meaning ?? memo.body : memo.body;
    setSelectedId(memo.id);
    setEditorTitle(savedDraft?.title ?? memo.title);
    setEditorBody(savedDraft?.body ?? serverBody);
    setEditorPhonetic(savedDraft?.phonetic ?? memo.word_phonetic ?? "");
    setEditorExample(savedDraft?.example ?? memo.word_example ?? "");
    setConflictMemo(null);
    setDeferredConflict(null);
    setShowWordAnswer(false);
    setSaveState("idle");
    // 固定编辑基准，避免后台刷新 memos 导致 version 漂移。
    editorBaseVersionRef.current = memo.version;
    editorBaseContentRef.current = {
      title: memo.title,
      body: serverBody,
      phonetic: memo.word_phonetic ?? "",
      example: memo.word_example ?? "",
    };
    setMessage(
      savedDraft
        ? savedDraft.baseVersion !== memo.version
          ? t("已恢复基于旧版本的本地草稿，保存时会检查编辑冲突。")
          : t("已恢复未提交的本地草稿。")
        : "",
    );
  };

  useEffect(() => {
    if (!selectedMemo) {
      editorMemoIdRef.current = null;
      return;
    }
    if (selectedMemo.type !== "resource" && editorMemoIdRef.current !== selectedMemo.id) {
      selectMemo(selectedMemo);
    }
    // 只在选中的条目变化（或其数据首次到位）时初始化编辑器。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedMemo?.id]);
  const handleUpdate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !selectedMemo ||
      selectedMemo.type === "resource" ||
      !editorTitle.trim()
    ) {
      return;
    }
    if (selectedMemo.type === "idea" && !editorBody.trim()) {
      return;
    }
    setSaveState("saving");
    setMessage("");
    try {
      const updated = await updateMemo(selectedMemo.id, {
        expected_version: editorBaseVersionRef.current || selectedMemo.version,
        title: editorTitle.trim(),
        body:
          selectedMemo.type === "image"
            ? editorBody.trim()
            : editorBody.trim() || selectedMemo.body,
        word_phonetic:
          selectedMemo.type === "word" ? editorPhonetic.trim() || undefined : undefined,
        word_meaning:
          selectedMemo.type === "word" ? editorBody.trim() || undefined : undefined,
        word_example:
          selectedMemo.type === "word" ? editorExample.trim() || undefined : undefined,
      });
      setMemos((current) =>
        current.map((memo) => (memo.id === updated.id ? updated : memo)),
      );
      clearEditorDraft(authUserId, updated.id);
      // 保存成功后基准跟上新版本，否则下一次保存必然 409。
      editorBaseVersionRef.current = updated.version;
      editorBaseContentRef.current = {
        title: updated.title,
        body: updated.type === "word" ? updated.word_meaning ?? updated.body : updated.body,
        phonetic: updated.word_phonetic ?? "",
        example: updated.word_example ?? "",
      };
      setSaveState("saved");
      if (undoMemo?.id === updated.id) {
        setUndoMemo(updated);
      }
    } catch (error) {
      setSaveState("error");
      setMessage(describeError(error));
      if (error instanceof ApiError && error.status === 409 && error.current) {
        const serverMemo = error.current;
        // 只更新服务端基线，编辑器中的本地字段继续保留给用户选择。
        setMemos((current) => {
          const hasCurrent = current.some((memo) => memo.id === serverMemo.id);
          return hasCurrent
            ? current.map((memo) => (memo.id === serverMemo.id ? serverMemo : memo))
            : [serverMemo, ...current];
        });
        setConflictMemo(serverMemo);
      } else if (error instanceof ApiError && error.status === 409) {
        setMessage(t("内容已在其他设备更新，但服务端没有返回当前版本，请刷新后再处理。"));
      }
    }
  };

  const deferConflict = () => {
    setDeferredConflict(conflictMemo);
    setConflictMemo(null);
  };

  const reopenDeferredConflict = () => {
    setConflictMemo(deferredConflict);
    setDeferredConflict(null);
  };

  const keepLocalConflict = () => {
    // 用户选择以本地内容覆盖：基准改成服务端当前版本，否则再次保存仍会 409。
    if (conflictMemo) {
      editorBaseVersionRef.current = conflictMemo.version;
    }
    setConflictMemo(null);
    setDeferredConflict(null);
    setSaveState("idle");
    setMessage(t("已保留本地修改，请确认内容后再次保存。"));
  };

  const useServerConflict = () => {
    if (!conflictMemo) {
      return;
    }
    const serverMemo = conflictMemo;
    editorBaseVersionRef.current = serverMemo.version;
    editorBaseContentRef.current = {
      title: serverMemo.title,
      body: serverMemo.type === "word"
        ? serverMemo.word_meaning ?? serverMemo.body
        : serverMemo.body,
      phonetic: serverMemo.word_phonetic ?? "",
      example: serverMemo.word_example ?? "",
    };
    setEditorTitle(serverMemo.title);
    setEditorBody(
      serverMemo.type === "word"
        ? serverMemo.word_meaning ?? serverMemo.body
        : serverMemo.body,
    );
    setEditorPhonetic(serverMemo.word_phonetic ?? "");
    setEditorExample(serverMemo.word_example ?? "");
    clearEditorDraft(authUserId, serverMemo.id);
    setMemos((current) =>
      current.map((memo) => (memo.id === serverMemo.id ? serverMemo : memo)),
    );
    setShowWordAnswer(false);
    setConflictMemo(null);
    setDeferredConflict(null);
    setSaveState("idle");
    setMessage(t("已采用服务端版本。"));
  };
  const handleReview = async (feedback: ReviewFeedback) => {
    if (!selectedMemo || selectedMemo.type !== "word" || reviewing) {
      return;
    }
    setReviewing(true);
    setMessage("");
    try {
      const reviewed = await reviewWord(
        selectedMemo.id,
        selectedMemo.version,
        feedback,
      );
      setMemos((current) =>
        current.map((memo) => (memo.id === reviewed.id ? reviewed : memo)),
      );
      setMessage(t("复习结果已记录，下次回顾时间已经更新。"));
      setShowWordAnswer(false);
      void loadReviewQueue();
    } catch (error) {
      setMessage(describeError(error));
      if (error instanceof ApiError && error.status === 409) {
        await loadCurrentMemos();
      }
    } finally {
      setReviewing(false);
    }
  };
  // 已保存的录音先读取带 Bearer 头的 Blob，再按标题和真实容器生成文件名。
  const handleDownloadAudio = async (memo: Memo) => {
    if (!memo.audio_mime_type || audioDownloadBusy) {
      return;
    }
    setAudioDownloadBusy(true);
    let objectUrl: string | null = null;
    try {
      let url = audioUrlMemoId === memo.id ? audioUrl : "";
      if (!url) {
        objectUrl = await loadMemoAudioUrl(memo.id);
        url = objectUrl;
      }
      triggerBlobDownload(url, audioDownloadFileName(memo));
      setMessage(
        isMeetingRecording(memo) ? t("会议录音已开始下载。") : t("录音已开始下载。"),
      );
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setAudioDownloadBusy(false);
      const revokeUrl = objectUrl;
      if (revokeUrl) {
        window.setTimeout(() => URL.revokeObjectURL(revokeUrl), 60_000);
      }
    }
  };
  const handleViewOriginal = async (memo: Memo) => {
    if (!memo.image_mime_type) {
      return;
    }
    // 先同步打开标签页，异步读取原图后再写入地址，避免被拦截。
    const newTab = window.open("", "_blank");
    setImagePreviewBusy(true);
    try {
      let url = imageFullUrl;
      if (!url) {
        url = await loadMemoImageUrl(memo.id, "original");
        setImageFullUrl(url);
      }
      if (newTab) {
        newTab.opener = null;
        newTab.location.replace(url);
      } else {
        setMessage(t("浏览器拦截了新标签页，请允许弹出窗口后重试。"));
      }
    } catch (error) {
      newTab?.close();
      setMessage(describeError(error));
    } finally {
      setImagePreviewBusy(false);
    }
  };

  const handleDownloadImage = async (memo: Memo) => {
    if (!memo.image_mime_type) {
      return;
    }
    setImagePreviewBusy(true);
    try {
      let url = imageFullUrl;
      if (!url) {
        url = await loadMemoImageUrl(memo.id, "original");
        setImageFullUrl(url);
      }
      const anchor = document.createElement("a");
      anchor.href = url;
      const safeTitle = (memo.title || t("图片收藏"))
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 80);
      anchor.download = `${safeTitle}.${imageFileExtension(memo.image_mime_type)}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setMessage(t("原图已开始下载。"));
    } catch (error) {
      setMessage(describeError(error));
    } finally {
      setImagePreviewBusy(false);
    }
  };

  const handleReplaceImage = async (file: File) => {
    if (!selectedMemo || selectedMemo.type !== "image" || replaceImageBusy) {
      return;
    }
    const declaredMime = imageMimeFromFile(file);
    if (!declaredMime) {
      setMessage(t("请选择图片文件（PNG、JPEG、WebP 或 GIF）。"));
      return;
    }
    setReplaceImageBusy(true);
    setMessage("");
    try {
      const { compressImageIfNeeded, describeImageCompression } =
        await import("../imageCompression");
      const prepared = await compressImageIfNeeded(file, declaredMime);
      const uploadMime = prepared.compressed ? prepared.newType : declaredMime;
      const uploadFile =
        prepared.blob.type === uploadMime
          ? prepared.blob
          : new File([prepared.blob], file.name || "image", { type: uploadMime });
      const { memo: updated, duplicateOf } = await uploadMemoImage(
        selectedMemo.id,
        uploadFile,
        selectedMemo.version,
      );
      setMemos((current) =>
        current.map((memo) => (memo.id === updated.id ? updated : memo)),
      );
      const replacedText = prepared.compressed
        ? t("图片已替换，原图和缩略图都已更新。{value}", { value: describeImageCompression(prepared) })
        : t("图片已替换，原图和缩略图都已更新。");
      if (duplicateOf) {
        const text = t("{replacedText}这张图片与另一条收藏相同。", { replacedText });
        setMessage(text);
        setImageDuplicateNotice({ memoId: duplicateOf, message: text });
      } else {
        setMessage(replacedText);
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.current) {
        const serverMemo = error.current;
        setMemos((current) =>
          current.map((memo) => (memo.id === serverMemo.id ? serverMemo : memo)),
        );
        setMessage(t("图片已在其他设备更新，已刷新为服务端版本，请重新选择替换文件。"));
      } else {
        setMessage(describeError(error));
      }
    } finally {
      setReplaceImageBusy(false);
    }
  };

  const handleRecognizeImageOcr = async () => {
    if (!selectedMemo || selectedMemo.type !== "image" || ocrBusy) {
      return;
    }
    setOcrBusy(true);
    setOcrError("");
    try {
      const updated = await recognizeMemoImageOcr(selectedMemo.id);
      setMemos((current) =>
        current.map((memo) => (memo.id === updated.id ? updated : memo)),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 503) {
        setOcrError(t("服务端未启用图片文字识别，请联系管理员开启后再试。"));
      } else {
        setOcrError(describeError(error));
      }
    } finally {
      setOcrBusy(false);
    }
  };

  const handleImageOcrTagClick = (tag: string) => {
    // 自动标签走全局搜索，服务端已覆盖 OCR 文本与自动标签。
    handleSearchChange(tag);
  };

  return {
    editorTitle,
    setEditorTitle,
    editorBody,
    setEditorBody,
    editorPhonetic,
    setEditorPhonetic,
    editorExample,
    setEditorExample,
    saveState,
    setSaveState,
    conflictMemo,
    setConflictMemo,
    deferredConflict,
    deferConflict,
    reopenDeferredConflict,
    showWordAnswer,
    setShowWordAnswer,
    reviewing,
    audioUrl,
    audioUrlMemoId,
    audioDownloadBusy,
    imagePreviewUrl,
    imageFullUrl,
    setImageFullUrl,
    imagePreviewFailed,
    setImagePreviewFailed,
    imagePreviewBusy,
    replaceImageBusy,
    ocrBusy,
    ocrError,
    imageReplaceInputRef,
    selectMemo,
    handleUpdate,
    keepLocalConflict,
    useServerConflict,
    handleReview,
    handleDownloadAudio,
    handleViewOriginal,
    handleDownloadImage,
    handleReplaceImage,
    handleRecognizeImageOcr,
    handleImageOcrTagClick,
  };
}
