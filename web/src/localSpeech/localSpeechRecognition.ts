import { isLocalSpeechSupported } from "./assets";
import type {
  LocalSpeechRequest,
  LocalSpeechResponse,
  LocalSpeechWorkerErrorCode,
} from "./protocol";
import {
  applyLocalSpeechEvents,
  EMPTY_LOCAL_TRANSCRIPT,
  localTranscriptText,
} from "./transcript";

/** unsupported：浏览器缺少能力；backlog：电脑太慢，识别跟不上录音。 */
export type LocalSpeechFailure = LocalSpeechWorkerErrorCode | "unsupported" | "backlog";

export interface LocalSpeechRecognition {
  start(): void;
  pause(): void;
  resume(): void;
  /** 立即停止并丢弃结果；之后不再触发任何回调。 */
  abort(): void;
  /** 处理完剩余音频后返回 true；超时、出错或已中止返回 false。结束后自动释放资源。 */
  finish(timeoutMs: number): Promise<boolean>;
}

/** 模型加载期间最多暂存的音频；加载更久就视为失败。 */
const MAX_LOADING_SECONDS = 60;
/** 加载完成后允许积压的音频，避免慢电脑上内存一直增长。 */
const MAX_BACKLOG_SECONDS = 120;
/** 等待采集线程交出最后一小块音频的时间。 */
const FLUSH_TIMEOUT_MS = 300;

/**
 * 采集线程：攒够 2048 帧再发给页面。
 * 暂停和收尾时先交出手里的半块，避免丢掉最后一个字。
 * 处理器代码以字符串内联，避免构建工具把它当普通资源而不编译。
 */
const CAPTURE_PROCESSOR = `
class LocalSpeechCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(2048);
    this.filled = 0;
    this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data === "resume") { this.active = true; return; }
      this.active = false;
      this.send();
      if (data === "flush") this.port.postMessage("flushed");
    };
  }
  send() {
    if (this.filled === 0) return;
    const samples = this.chunk.slice(0, this.filled);
    this.filled = 0;
    this.port.postMessage(samples, [samples.buffer]);
  }
  process(inputs) {
    const channels = inputs[0];
    if (!this.active || channels.length === 0) return true;
    for (let i = 0; i < channels[0].length; i += 1) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      this.chunk[this.filled] = sum / channels.length;
      this.filled += 1;
      if (this.filled === this.chunk.length) this.send();
    }
    return true;
  }
}
registerProcessor("memoisle-local-speech", LocalSpeechCapture);
`;

/** 识别正在录制的音轨；会议模式传入混音，因此也包含对方的声音。 */
export function createLocalSpeechRecognition(options: {
  stream: MediaStream;
  onTranscript: (text: string) => void;
  /** 只触发一次；触发时资源已释放。 */
  onFailure: (failure: LocalSpeechFailure) => void;
}): LocalSpeechRecognition {
  const { stream, onTranscript, onFailure } = options;
  let worker: Worker | null = null;
  let context: AudioContext | null = null;
  let node: AudioWorkletNode | null = null;
  let sampleRate = 48_000;
  let ready = false;
  let closed = false;
  let paused = false;
  let transcript = EMPTY_LOCAL_TRANSCRIPT;
  let lastText = "";
  let loadingChunks: Float32Array<ArrayBuffer>[] = [];
  /** 已采集但尚未识别完的帧数。 */
  let pendingFrames = 0;
  let finishRequested = false;
  let settleFinish: ((completed: boolean) => void) | null = null;
  let onFlushed: (() => void) | null = null;

  const close = (completed: boolean) => {
    if (closed) {
      return;
    }
    closed = true;
    loadingChunks = [];
    worker?.terminate();
    worker = null;
    if (node) {
      node.port.onmessage = null;
      node.disconnect();
      node = null;
    }
    void context?.close().catch(() => undefined);
    context = null;
    onFlushed?.();
    settleFinish?.(completed);
    settleFinish = null;
  };

  const fail = (failure: LocalSpeechFailure) => {
    if (closed) {
      return;
    }
    close(false);
    onFailure(failure);
  };

  const send = (request: LocalSpeechRequest) => {
    worker?.postMessage(
      request,
      request.type === "audio" ? [request.samples.buffer] : [],
    );
  };

  const acceptSamples = (samples: Float32Array<ArrayBuffer>) => {
    pendingFrames += samples.length;
    const limit = ready ? MAX_BACKLOG_SECONDS : MAX_LOADING_SECONDS;
    if (pendingFrames > limit * sampleRate) {
      fail(ready ? "backlog" : "load");
      return;
    }
    if (ready) {
      send({ type: "audio", samples });
    } else {
      loadingChunks.push(samples);
    }
  };

  const handleResponse = (response: LocalSpeechResponse) => {
    if (closed) {
      return;
    }
    if (response.type === "ready") {
      ready = true;
      for (const samples of loadingChunks) {
        send({ type: "audio", samples });
      }
      loadingChunks = [];
      if (finishRequested) {
        send({ type: "finish" });
      }
    } else if (response.type === "result") {
      pendingFrames -= response.frames;
      transcript = applyLocalSpeechEvents(transcript, response.events);
      const text = localTranscriptText(transcript);
      if (text !== lastText) {
        lastText = text;
        onTranscript(text);
      }
    } else if (response.type === "finished") {
      close(true);
    } else {
      fail(response.code);
    }
  };

  const startCapture = async (audioContext: AudioContext) => {
    const moduleUrl = URL.createObjectURL(
      new Blob([CAPTURE_PROCESSOR], { type: "text/javascript" }),
    );
    try {
      await audioContext.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    if (closed) {
      return;
    }
    const capture = new AudioWorkletNode(audioContext, "memoisle-local-speech", {
      numberOfOutputs: 0,
    });
    node = capture;
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array<ArrayBuffer> | "flushed">) => {
      if (data === "flushed") {
        onFlushed?.();
      } else if (!closed) {
        acceptSamples(data);
      }
    };
    if (paused) {
      capture.port.postMessage("pause");
    }
    audioContext.createMediaStreamSource(stream).connect(capture);
    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }
  };

  const flushCapture = () =>
    new Promise<void>((resolve) => {
      if (!node) {
        resolve();
        return;
      }
      const timer = setTimeout(() => onFlushed?.(), FLUSH_TIMEOUT_MS);
      onFlushed = () => {
        clearTimeout(timer);
        onFlushed = null;
        resolve();
      };
      node.port.postMessage("flush");
    });

  return {
    start() {
      if (!isLocalSpeechSupported()) {
        fail("unsupported");
        return;
      }
      try {
        context = new AudioContext();
        sampleRate = context.sampleRate;
        worker = new Worker(new URL("./asr.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = ({ data }: MessageEvent<LocalSpeechResponse>) => handleResponse(data);
        worker.onerror = () => fail(ready ? "runtime" : "load");
        send({ type: "init", sampleRate });
        startCapture(context).catch(() => fail("load"));
      } catch {
        fail("load");
      }
    },
    pause() {
      paused = true;
      node?.port.postMessage("pause");
    },
    resume() {
      paused = false;
      node?.port.postMessage("resume");
    },
    abort() {
      close(false);
    },
    finish(timeoutMs) {
      if (closed) {
        return Promise.resolve(false);
      }
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => close(false), timeoutMs);
        settleFinish = (completed) => {
          clearTimeout(timer);
          resolve(completed);
        };
        void flushCapture().then(() => {
          finishRequested = true;
          if (ready) {
            send({ type: "finish" });
          }
        });
      });
    },
  };
}
