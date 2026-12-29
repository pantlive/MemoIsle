// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useVoiceCapture } from "../hooks/useVoiceCapture";
import {
  createLocalSpeechRecognition,
  type LocalSpeechFailure,
} from "../localSpeech/localSpeechRecognition";
import { saveLocalSpeechEnabled } from "../localSpeech/preference";

vi.mock("../localSpeech/localSpeechRecognition", () => ({
  createLocalSpeechRecognition: vi.fn(),
}));

class FakeRecorder {
  static isTypeSupported = () => true;
  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly stream: MediaStream) {}
  start() { this.state = "recording"; }
  pause() { this.state = "paused"; }
  resume() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"]) });
    this.onstop?.();
  }
}

class FakeBrowserRecognition {
  static instances: FakeBrowserRecognition[] = [];
  onresult: ((event: unknown) => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() { FakeBrowserRecognition.instances.push(this); }
}

const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
const local = {
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  abort: vi.fn(),
  finish: vi.fn<(timeoutMs: number) => Promise<boolean>>(),
};
let localOptions: Parameters<typeof createLocalSpeechRecognition>[0];
let settleFinish: (completed: boolean) => void;
let voice: ReturnType<typeof useVoiceCapture>;
let root: Root;

function Harness() {
  voice = useVoiceCapture({
    activeType: "idea",
    switchType: vi.fn(),
    setMemos: vi.fn(),
    setMessage: vi.fn(),
    refreshMemoCounts: async () => undefined,
    queueFailedAudio: vi.fn(),
  });
  return null;
}

const start = () => act(async () => { await voice.startVoiceCapture(); });
const hear = (text: string) => act(() => localOptions.onTranscript(text));
const failLocal = (failure: LocalSpeechFailure) => act(() => localOptions.onFailure(failure));
const finish = (completed: boolean) => act(async () => { settleFinish(completed); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  FakeBrowserRecognition.instances = [];
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("webkitSpeechRecognition", FakeBrowserRecognition);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => stream },
  });
  local.finish.mockImplementation(() => new Promise((resolve) => { settleFinish = resolve; }));
  vi.mocked(createLocalSpeechRecognition).mockImplementation((options) => {
    localOptions = options;
    return local;
  });
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("useVoiceCapture 默认使用浏览器识别", () => {
  it("未启用时不创建本地识别，结束后立即可以保存", async () => {
    await start();
    expect(createLocalSpeechRecognition).not.toHaveBeenCalled();
    expect(FakeBrowserRecognition.instances).toHaveLength(1);
    expect(voice.voiceUsesLocalSpeech).toBe(false);
    act(() => FakeBrowserRecognition.instances[0].onresult?.({
      results: [Object.assign([{ transcript: "你好" }], { isFinal: true })],
    }));
    act(() => voice.stopVoiceCapture());
    expect(voice.voiceState).toBe("ready");
    expect(voice.voiceText).toBe("你好");
    expect(voice.voiceEngineNotice).toBe("");
  });
});

describe("useVoiceCapture 本地识别", () => {
  beforeEach(() => { saveLocalSpeechEnabled(true); });

  it("识别正在录制的音轨，不启动浏览器识别", async () => {
    await start();
    expect(localOptions.stream).toBe(stream);
    expect(local.start).toHaveBeenCalledTimes(1);
    expect(FakeBrowserRecognition.instances).toHaveLength(0);
    expect(voice.voiceUsesLocalSpeech).toBe(true);
  });

  it("暂停后继续沿用同一次识别", async () => {
    await start();
    act(() => voice.pauseVoiceCapture());
    expect(local.pause).toHaveBeenCalledTimes(1);
    act(() => voice.resumeVoiceCapture());
    expect(local.resume).toHaveBeenCalledTimes(1);
    expect(createLocalSpeechRecognition).toHaveBeenCalledTimes(1);
    expect(FakeBrowserRecognition.instances).toHaveLength(0);
  });

  it("录音先就绪，等到最后几句后才允许保存", async () => {
    await start();
    hear("前半句");
    act(() => voice.stopVoiceCapture());
    expect(voice.voiceState).toBe("finalizing");
    expect(voice.voiceBlob).not.toBeNull();
    expect(local.finish).toHaveBeenCalledWith(10_000);
    hear("前半句，后半句。");
    await finish(true);
    expect(voice.voiceState).toBe("ready");
    expect(voice.voiceText).toBe("前半句，后半句。");
    expect(voice.voiceTranscriptionMessage).toContain("转写完成");
  });

  it("收尾超时保留已有文字，录音仍可保存", async () => {
    await start();
    hear("已有文字");
    act(() => voice.stopVoiceCapture());
    await finish(false);
    expect(voice.voiceState).toBe("ready");
    expect(voice.voiceText).toBe("已有文字");
    expect(voice.voiceBlob).not.toBeNull();
    expect(voice.voiceTranscriptionMessage).toContain("最后几句可能没有识别完");
  });

  it("用户改过的文字不被后续结果覆盖", async () => {
    await start();
    hear("自动文字");
    act(() => voice.setVoiceText("我改过的文字"));
    hear("自动文字更多");
    act(() => voice.stopVoiceCapture());
    hear("自动文字更多。");
    await finish(true);
    expect(voice.voiceText).toBe("我改过的文字");
  });

  it.each(["missing", "unsupported", "load"] as const)(
    "%s 时改用浏览器识别并说明",
    async (failure) => {
      await start();
      failLocal(failure);
      expect(FakeBrowserRecognition.instances).toHaveLength(1);
      expect(FakeBrowserRecognition.instances[0].start).toHaveBeenCalled();
      expect(voice.voiceUsesLocalSpeech).toBe(false);
      expect(voice.voiceEngineNotice).toContain("可能由浏览器服务处理");
      act(() => voice.stopVoiceCapture());
      expect(voice.voiceState).toBe("ready");
    },
  );

  it("暂停时加载失败，继续录音后才启动浏览器识别", async () => {
    await start();
    act(() => voice.pauseVoiceCapture());
    failLocal("load");
    expect(FakeBrowserRecognition.instances).toHaveLength(0);
    act(() => voice.resumeVoiceCapture());
    expect(FakeBrowserRecognition.instances).toHaveLength(1);
  });

  it.each(["runtime", "backlog"] as const)(
    "中途 %s 不把语音转交浏览器，保留文字和录音",
    async (failure) => {
      await start();
      hear("前面的内容");
      failLocal(failure);
      act(() => voice.pauseVoiceCapture());
      act(() => voice.resumeVoiceCapture());
      expect(FakeBrowserRecognition.instances).toHaveLength(0);
      await act(async () => voice.stopVoiceCapture());
      expect(voice.voiceState).toBe("ready");
      expect(voice.voiceText).toBe("前面的内容");
      expect(voice.voiceBlob).not.toBeNull();
    },
  );

  it("收尾时发现模型缺失，不再启动浏览器识别", async () => {
    await start();
    act(() => voice.stopVoiceCapture());
    failLocal("missing");
    await finish(false);
    expect(FakeBrowserRecognition.instances).toHaveLength(0);
    expect(voice.voiceState).toBe("ready");
    expect(voice.voiceEngineNotice).toContain("重新下载");
  });

  it("收尾时放弃，会释放识别并忽略迟到结果", async () => {
    await start();
    act(() => voice.stopVoiceCapture());
    act(() => voice.discardVoiceCapture());
    expect(local.abort).toHaveBeenCalled();
    hear("迟到的文字");
    failLocal("load");
    await finish(true);
    expect(voice.voiceState).toBe("idle");
    expect(voice.voiceText).toBe("");
    expect(voice.voiceEngineNotice).toBe("");
    expect(FakeBrowserRecognition.instances).toHaveLength(0);
  });

  it("卸载时释放识别", async () => {
    await start();
    act(() => root.unmount());
    expect(local.abort).toHaveBeenCalled();
    root = createRoot(document.createElement("div"));
  });
});
