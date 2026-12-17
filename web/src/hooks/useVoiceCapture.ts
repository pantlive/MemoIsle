import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import {
  createBrowserSpeechRecognition,
  type BrowserSpeechRecognitionController,
} from "../browserSpeechRecognition";
import { createMemo, uploadMemoAudio } from "../api";
import { audioFileExtension, triggerBlobDownload } from "../audioFiles";
import { createLevelStore } from "../levelStore";
import type { MeetingCapture } from "../meetingAudio";
import { MeetingAudioUnavailableError } from "../meetingAudioSupport";
import { describeError } from "../memoListHelpers";
import type { Memo } from "../types";
import type { ActiveView } from "../workspaceViews";
import type { VoiceState } from "../appTypes";
import { createAudioUploadRecord, type AudioUploadRecord } from "../uploadQueue";
import { t } from "../i18n";
import { useI18n } from "../I18nProvider";

// 会议录音用较低码率换更长时长，与服务端 20 MB 上限配合。
const MEETING_AUDIO_BITRATE = 48_000;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

export function useVoiceCapture(options: {
  activeType: ActiveView;
  switchType: (type: ActiveView, preserveCapture?: boolean) => void;
  setMemos: Dispatch<SetStateAction<Memo[]>>;
  setMessage: Dispatch<SetStateAction<string>>;
  refreshMemoCounts: () => Promise<void>;
  /** 保存失败的录音转入上传任务，由上传队列负责重试。 */
  queueFailedAudio: (record: AudioUploadRecord, error: unknown) => void;
}) {
  const { t } = useI18n();
  const {
    activeType,
    switchType,
    setMemos,
    setMessage,
    refreshMemoCounts,
    queueFailedAudio,
  } = options;
  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  // 电平每帧都在变，放在外部 store 里，只让音量条重绘。
  const [voiceLevel] = useState(() => createLevelStore());
  const [voiceText, setVoiceText] = useState("");
  const [voiceTranscriptionMessage, setVoiceTranscriptionMessage] = useState("");
  const [voiceBlob, setVoiceBlob] = useState<Blob | null>(null);
  const [voiceDraftMemo, setVoiceDraftMemo] = useState<Memo | null>(null);
  const [voiceDiscardConfirmOpen, setVoiceDiscardConfirmOpen] = useState(false);
  const [meetingMode, setMeetingMode] = useState(false);
  const [meetingRemoteLevel] = useState(() => createLevelStore());
  const [meetingRemoteMissing, setMeetingRemoteMissing] = useState(false);
  const voiceCloseRef = useRef<HTMLButtonElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceStartedAtRef = useRef(0);
  const voiceTimerRef = useRef<number | null>(null);
  const voicePausedAtRef = useRef<number | null>(null);
  const voicePausedTotalMsRef = useRef(0);
  const voiceDiscardingRef = useRef(false);
  const voiceCaptureGenerationRef = useRef(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meetingCaptureRef = useRef<MeetingCapture | null>(null);
  const meetingRemoteTimerRef = useRef<number | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const volumeAnimationRef = useRef<number | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognitionController | null>(null);
  const voiceTranscriptionActiveRef = useRef(false);
  const voiceTranscriptionStartedRef = useRef(false);
  const voiceAutomaticTextRef = useRef("");
  const recognitionBaseTextRef = useRef("");

  useEffect(() => {
    // 关闭放弃确认后将焦点交还录音弹窗，保证后续 Esc 和键盘操作仍然有效。
    if (voicePanelOpen && !voiceDiscardConfirmOpen) {
      voiceCloseRef.current?.focus();
    }
  }, [voicePanelOpen, voiceDiscardConfirmOpen]);

  const stopMeetingCapture = () => {
    if (meetingRemoteTimerRef.current !== null) {
      window.clearInterval(meetingRemoteTimerRef.current);
      meetingRemoteTimerRef.current = null;
    }
    const capture = meetingCaptureRef.current;
    meetingCaptureRef.current = null;
    if (capture) {
      capture.onSystemAudioEnded = undefined;
      capture.stop();
    }
    meetingRemoteLevel.set(0);
    setMeetingRemoteMissing(false);
  };

  /** 持续读取对方音量，让用户能确认系统声音真的被抓到了。 */
  const startMeetingRemoteMonitor = () => {
    if (meetingRemoteTimerRef.current !== null) {
      window.clearInterval(meetingRemoteTimerRef.current);
    }
    meetingRemoteTimerRef.current = window.setInterval(() => {
      const active = meetingCaptureRef.current;
      if (!active) {
        return;
      }
      meetingRemoteLevel.set(active.readRemoteLevel());
    }, 120);
  };

  const stopVoiceVolumeMonitor = () => {
    if (volumeAnimationRef.current !== null) {
      window.cancelAnimationFrame(volumeAnimationRef.current);
      volumeAnimationRef.current = null;
    }
    analyserRef.current = null;
    const audioContext = audioContextRef.current;
    audioContextRef.current = null;
    if (audioContext) {
      void audioContext.close().catch(() => undefined);
    }
    voiceLevel.set(0);
  };

  const startVoiceVolumeMonitor = (stream: MediaStream) => {
    const audioContextConstructor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!audioContextConstructor) {
      return;
    }
    try {
      const audioContext = new audioContextConstructor();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      audioContextRef.current = audioContext;
      analyserRef.current = analyser;
      const updateVolume = () => {
        analyser.getByteTimeDomainData(samples);
        let sumSquares = 0;
        for (const sample of samples) {
          const normalized = (sample - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / samples.length);
        // 放大低音量输入，保留 0-100 的简单、易懂反馈。
        voiceLevel.set(Math.min(100, Math.round(rms * 180)));
        volumeAnimationRef.current = window.requestAnimationFrame(updateVolume);
      };
      if (audioContext.state === "suspended") {
        void audioContext.resume();
      }
      volumeAnimationRef.current = window.requestAnimationFrame(updateVolume);
    } catch {
      // 音量监测失败不应阻塞录音本身。
      stopVoiceVolumeMonitor();
    }
  };

  const activeVoiceElapsedMs = () => {
    const endAt = voicePausedAtRef.current ?? Date.now();
    return Math.max(
      0,
      endAt - voiceStartedAtRef.current - voicePausedTotalMsRef.current,
    );
  };

  const updateVoiceElapsed = () => {
    setVoiceSeconds(Math.floor(activeVoiceElapsedMs() / 1_000));
  };

  const resetVoiceCapture = () => {
    voiceCaptureGenerationRef.current += 1;
    stopMeetingCapture();
    stopVoiceVolumeMonitor();
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    recorderRef.current = null;
    voiceTranscriptionActiveRef.current = false;
    voiceTranscriptionStartedRef.current = false;
    voicePausedAtRef.current = null;
    voicePausedTotalMsRef.current = 0;
    voiceDiscardingRef.current = false;
    recognitionBaseTextRef.current = "";
    try {
      speechRecognitionRef.current?.abort();
    } catch {
      // 识别器已经结束时 abort 可能抛异常，清理流程仍应继续。
    }
    speechRecognitionRef.current = null;
    setVoiceState("idle");
    setVoiceSeconds(0);
    setVoiceText("");
    setVoiceTranscriptionMessage("");
    setVoiceBlob(null);
    setVoiceDraftMemo(null);
    setVoiceDiscardConfirmOpen(false);
    voiceChunksRef.current = [];
    voiceAutomaticTextRef.current = "";
  };

  const startBrowserTranscription = (resetAutomaticText = true) => {
    const recognition = createBrowserSpeechRecognition();
    if (!recognition) {
      setVoiceTranscriptionMessage(t("当前浏览器不支持自动转写，服务端也不提供转写，录音完成后可手动填写文字。"));
      return;
    }
    voiceTranscriptionActiveRef.current = true;
    voiceTranscriptionStartedRef.current = true;
    recognitionBaseTextRef.current = resetAutomaticText
      ? ""
      : voiceAutomaticTextRef.current.trim();
    if (resetAutomaticText) {
      voiceAutomaticTextRef.current = "";
    }
    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.length === 0) {
          continue;
        }
        if (result.isFinal) {
          finalText += `${result[0].transcript} `;
        } else {
          interimText += `${result[0].transcript} `;
        }
      }
      const sessionText = `${finalText}${interimText}`.trim();
      const transcript = [recognitionBaseTextRef.current, sessionText]
        .filter(Boolean)
        .join(" ");
      const previousAutomaticText = voiceAutomaticTextRef.current;
      voiceAutomaticTextRef.current = transcript;
      setVoiceText((current) => {
        const cleanedCurrent = current.trim();
        if (!cleanedCurrent || cleanedCurrent === previousAutomaticText) {
          return transcript;
        }
        return current;
      });
      if (transcript) {
        setVoiceTranscriptionMessage(t("正在实时转写，录音结束后仍可编辑结果。"));
      }
    };
    recognition.onerror = (event) => {
      const fatalErrors = new Set(["audio-capture", "not-allowed", "service-not-allowed"]);
      if (fatalErrors.has(event.error)) {
        voiceTranscriptionActiveRef.current = false;
        voiceTranscriptionStartedRef.current = false;
        setVoiceTranscriptionMessage(t("浏览器语音识别不可用，原始录音仍会保留，可手动填写文字。"));
      } else if (event.error !== "no-speech") {
        setVoiceTranscriptionMessage(t("浏览器转写暂时失败，录音仍会继续。"));
      }
    };
    recognition.onend = () => {
      if (
        !voiceTranscriptionActiveRef.current ||
        recorderRef.current?.state !== "recording"
      ) {
        return;
      }
      // Chrome 可能在静音或短暂网络波动后结束识别，录音期间自动重启。
      window.setTimeout(() => {
        if (
          !voiceTranscriptionActiveRef.current ||
          recorderRef.current?.state !== "recording"
        ) {
          return;
        }
        try {
          recognition.start();
        } catch {
          // 已经启动时忽略重复 start，等待下一次结果或录音结束。
        }
      }, 100);
    };
    speechRecognitionRef.current = recognition;
    setVoiceTranscriptionMessage(t("正在启动浏览器语音识别…"));
    try {
      recognition.start();
    } catch {
      voiceTranscriptionActiveRef.current = false;
      voiceTranscriptionStartedRef.current = false;
      speechRecognitionRef.current = null;
      setVoiceTranscriptionMessage(t("浏览器语音识别启动失败，录音仍会继续。"));
    }
  };

  const startVoiceCapture = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !("MediaRecorder" in window)) {
      setMessage(t("当前浏览器不支持录音，请使用文字输入或 Android 客户端。"));
      return;
    }
    const captureGeneration = voiceCaptureGenerationRef.current + 1;
    voiceCaptureGenerationRef.current = captureGeneration;
    voiceDiscardingRef.current = false;
    voicePausedAtRef.current = null;
    voicePausedTotalMsRef.current = 0;
    voiceLevel.set(0);
    setVoiceState("requesting");
    setMessage("");
    try {
      // 保留浏览器默认的语音处理（含回声消除）：
      // 会议模式下对方的声音已经由系统音轨单独采集，若关掉回声消除，
      // 外放出来的同一段声音会被麦克风再录一遍，叠成双重人声。
      const microphoneStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });
      if (captureGeneration !== voiceCaptureGenerationRef.current) {
        microphoneStream.getTracks().forEach((track) => track.stop());
        return;
      }
      let stream = microphoneStream;
      let meetingCapture: MeetingCapture | null = null;
      if (meetingMode) {
        // 会议混音的实现只有真要录会议声音时才下载。
        const { startMeetingCapture } = await import("../meetingAudio");
        try {
          meetingCapture = await startMeetingCapture(microphoneStream);
        } catch (error) {
          if (captureGeneration !== voiceCaptureGenerationRef.current) {
            microphoneStream.getTracks().forEach((track) => track.stop());
            return;
          }
          // 用户取消共享、或浏览器不支持系统音频：继续录自己，但要说清楚缺了什么。
          const reason =
            error instanceof MeetingAudioUnavailableError
              ? error.message
              : t("没有授权共享系统声音，对方的声音将无法录入。");
          setMeetingRemoteMissing(true);
          setMessage(t("{reason}录音会继续，只包含你的麦克风。", { reason }));
        }
        if (meetingCapture) {
          if (captureGeneration !== voiceCaptureGenerationRef.current) {
            meetingCapture.stop();
            microphoneStream.getTracks().forEach((track) => track.stop());
            return;
          }
          stream = meetingCapture.stream;
          meetingCaptureRef.current = meetingCapture;
          setMeetingRemoteMissing(!meetingCapture.hasSystemAudio);
          if (meetingCapture.hasSystemAudio) {
            startMeetingRemoteMonitor();
          }
          meetingCapture.onSystemAudioEnded = () => {
            setMeetingRemoteMissing(true);
            meetingRemoteLevel.set(0);
            setMessage(t("系统声音共享已停止，对方的声音不再录入；重新开始可再次授权。"));
          };
        }
      }
      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
      ].find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        // 语音编码 48 kbps 足够清晰；按此码率 20 MB 上限可录约 55 分钟。
        ...(meetingMode ? { audioBitsPerSecond: MEETING_AUDIO_BITRATE } : {}),
      });
      voiceChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          voiceChunksRef.current.push(event.data);
        }
      };
      recorder.onstop = () => {
        const durationMs = activeVoiceElapsedMs();
        const blob = new Blob(voiceChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        recorder.stream.getTracks().forEach((track) => track.stop());
        stopMeetingCapture();
        stopVoiceVolumeMonitor();
        if (voiceTimerRef.current !== null) {
          window.clearInterval(voiceTimerRef.current);
          voiceTimerRef.current = null;
        }
        voiceTranscriptionActiveRef.current = false;
        try {
          speechRecognitionRef.current?.stop();
        } catch {
          // 识别器已结束时无需再次停止。
        }
        speechRecognitionRef.current = null;
        recorderRef.current = null;
        voicePausedAtRef.current = null;
        voicePausedTotalMsRef.current = 0;
        if (voiceDiscardingRef.current) {
          voiceDiscardingRef.current = false;
          voiceChunksRef.current = [];
          resetVoiceCapture();
          setVoicePanelOpen(false);
          setVoiceDiscardConfirmOpen(false);
          return;
        }
        setVoiceSeconds(Math.max(1, Math.round(durationMs / 1_000)));
        setVoiceBlob(blob);
        setVoiceState("ready");
        if (blob.size > MAX_AUDIO_BYTES) {
          // 服务端上限 20 MB，超了会在上传时被拒；这里提前说明清楚。
          setVoiceTranscriptionMessage(
            t("录音约 {value} MB，超过 20 MB 上传上限，请缩短后重录。", { value: Math.round(blob.size / 1024 / 1024) }),
          );
        }
        const recognizedText = voiceAutomaticTextRef.current.trim();
        if (recognizedText) {
          setVoiceText((current) => current.trim() || recognizedText);
          setVoiceTranscriptionMessage(t("转写完成，可直接编辑结果。"));
        } else if (voiceTranscriptionStartedRef.current) {
          setVoiceTranscriptionMessage(t("未识别到可用文字，可手动填写。"));
        }
      };
      recorder.onerror = () => {
        recorder.stream.getTracks().forEach((track) => track.stop());
        stopMeetingCapture();
        stopVoiceVolumeMonitor();
        voiceTranscriptionActiveRef.current = false;
        try {
          speechRecognitionRef.current?.abort();
        } catch {
          // 识别器已经结束时无需再次停止。
        }
        speechRecognitionRef.current = null;
        recorderRef.current = null;
        voiceChunksRef.current = [];
        voicePausedAtRef.current = null;
        voicePausedTotalMsRef.current = 0;
        setVoiceState("idle");
        setMessage(t("录音失败，请检查麦克风权限后重试。"));
      };
      recorderRef.current = recorder;
      voiceStartedAtRef.current = Date.now();
      startVoiceVolumeMonitor(stream);
      startBrowserTranscription();
      recorder.start(500);
      setVoiceSeconds(0);
      setVoiceState("recording");
      voiceTimerRef.current = window.setInterval(() => {
        updateVoiceElapsed();
      }, 500);
    } catch (error) {
      if (captureGeneration !== voiceCaptureGenerationRef.current) {
        return;
      }
      stopVoiceVolumeMonitor();
      stopMeetingCapture();
      recorderRef.current?.stream.getTracks().forEach((track) => track.stop());
      recorderRef.current = null;
      setVoiceState("idle");
      setMessage(
        error instanceof Error
          ? t("无法使用麦克风：{message}", { message: error.message })
          : t("无法使用麦克风。"),
      );
    }
  };

  const stopVoiceCapture = () => {
    const recorder = recorderRef.current;
    if (recorder && (recorder.state === "recording" || recorder.state === "paused")) {
      voiceTranscriptionActiveRef.current = false;
      try {
        speechRecognitionRef.current?.stop();
      } catch {
        // 识别器已结束时无需再次停止。
      }
      recorder.stop();
    }
  };

  const pauseVoiceCapture = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") {
      return;
    }
    try {
      recorder.pause();
      voicePausedAtRef.current = Date.now();
      voiceLevel.set(0);
      voiceTranscriptionActiveRef.current = false;
      try {
        speechRecognitionRef.current?.stop();
      } catch {
        // 识别器已结束时无需再次停止。
      }
      setVoiceState("paused");
      updateVoiceElapsed();
    } catch {
      setMessage(t("当前浏览器暂不支持暂停录音，请直接结束录音。"));
    }
  };

  const resumeVoiceCapture = () => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") {
      return;
    }
    try {
      recorder.resume();
      if (voicePausedAtRef.current !== null) {
        voicePausedTotalMsRef.current += Date.now() - voicePausedAtRef.current;
      }
      voicePausedAtRef.current = null;
      setVoiceState("recording");
      startBrowserTranscription(false);
      updateVoiceElapsed();
    } catch {
      setMessage(t("录音继续失败，请结束当前录音后重试。"));
    }
  };

  const requestVoiceClose = () => {
    if (voiceState === "saving") {
      return;
    }
    if (voiceState === "idle" && !voiceText.trim() && !voiceBlob) {
      setVoicePanelOpen(false);
      resetVoiceCapture();
      return;
    }
    setVoiceDiscardConfirmOpen(true);
  };

  const discardVoiceCapture = () => {
    voiceDiscardingRef.current = true;
    setVoiceDiscardConfirmOpen(false);
    setVoicePanelOpen(false);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
        return;
      } catch {
        // 停止失败时仍然继续释放麦克风和临时状态。
      }
    }
    voiceDiscardingRef.current = false;
    resetVoiceCapture();
  };

  const saveVoiceCapture = async () => {
    if (!voiceBlob || voiceState === "saving") {
      return;
    }
    setVoiceState("saving");
    setMessage("");
    const spokenText = voiceText.trim();
    // 会议模式把转写放进 transcript 字段，详情页才能按「我 / 对方」展示。
    const draftPayload = {
      type: "idea" as const,
      body: spokenText || (meetingMode ? t("会议记录") : t("语音记录")),
      transcript: meetingMode && spokenText ? spokenText : null,
      // 标签是数据标记（isMeetingRecording 据此判断），固定用中文，不随界面语言变化。
      tags: meetingMode ? ["语音", "会议"] : ["语音"],
    };
    // 先生成任务记录：client_id 固定，失败转入上传任务重试时不会重复建条目。
    const audioRecord = createAudioUploadRecord({
      name: meetingMode ? t("会议录音") : t("语音灵感"),
      blob: voiceBlob,
      durationMs: voiceSeconds * 1_000,
      ...draftPayload,
      draft: voiceDraftMemo,
    });
    try {
      const draft = voiceDraftMemo ?? await createMemo(draftPayload, audioRecord.clientId);
      setVoiceDraftMemo(draft);
      audioRecord.memoId = draft.id;
      audioRecord.version = draft.version;
      audioRecord.stage = "upload";
      const uploaded = await uploadMemoAudio(
        draft.id,
        draft.version,
        voiceBlob,
        voiceSeconds * 1_000,
      );
      if (activeType === "idea") {
        setMemos((current) => [uploaded, ...current]);
      } else {
        switchType("idea");
      }
      void refreshMemoCounts();
      setVoicePanelOpen(false);
      resetVoiceCapture();
      setMessage(
        meetingMode
          ? t("会议录音已保存，可在详情中播放、下载并查看转写。")
          : t("语音灵感已保存，可在详情中播放并下载。"),
      );
    } catch (error) {
      // 录音转入上传任务，文件存在本机，可在顶栏同步状态或图片页的任务列表里重试。
      queueFailedAudio(audioRecord, error);
      setVoicePanelOpen(false);
      resetVoiceCapture();
      setMessage(t("录音保存失败：{reason}。已放入上传任务，可稍后重试。", { reason: describeError(error) }));
    }
  };

  // 保存前也允许先下载；会议录音与普通语音灵感走同一套 Blob 保存逻辑。
  const downloadVoiceCapture = () => {
    if (!voiceBlob) {
      return;
    }
    const objectUrl = URL.createObjectURL(voiceBlob);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    triggerBlobDownload(
      objectUrl,
      `${meetingMode ? t("会议录音") : t("语音灵感")}-${stamp}.${audioFileExtension(voiceBlob.type)}`,
    );
    // 下载动作是同步触发的，延迟释放避免浏览器还没读取完 Blob。
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    setMessage(t("录音已开始下载。"));
  };

  useEffect(() => {
    return () => {
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
      }
      stopVoiceVolumeMonitor();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      }
      recorder?.stream.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return {
    voicePanelOpen,
    setVoicePanelOpen,
    voiceState,
    voiceSeconds,
    voiceLevel,
    voiceText,
    setVoiceText,
    voiceTranscriptionMessage,
    voiceBlob,
    voiceDiscardConfirmOpen,
    setVoiceDiscardConfirmOpen,
    meetingMode,
    setMeetingMode,
    meetingRemoteLevel,
    meetingRemoteMissing,
    voiceCloseRef,
    startVoiceCapture,
    stopVoiceCapture,
    pauseVoiceCapture,
    resumeVoiceCapture,
    requestVoiceClose,
    discardVoiceCapture,
    saveVoiceCapture,
    downloadVoiceCapture,
    resetVoiceCapture,
  };
}
