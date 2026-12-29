// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalSpeechRecognition } from "../localSpeech/localSpeechRecognition";
import type { LocalSpeechRequest, LocalSpeechResponse } from "../localSpeech/protocol";

class FakeWorker {
  static last: FakeWorker;
  onmessage: ((event: { data: LocalSpeechResponse }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: LocalSpeechRequest[] = [];
  terminate = vi.fn();
  constructor() { FakeWorker.last = this; }
  postMessage(request: LocalSpeechRequest) { this.sent.push(request); }
  reply(response: LocalSpeechResponse) { this.onmessage?.({ data: response }); }
  types() { return this.sent.map((request) => request.type); }
}

class FakeNode {
  static last: FakeNode;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    commands: [] as string[],
    postMessage: (command: string) => {
      this.port.commands.push(command);
      if (command === "flush") this.port.onmessage?.({ data: "flushed" });
    },
  };
  disconnect = vi.fn();
  constructor() { FakeNode.last = this; }
  capture(frames: number) { this.port.onmessage?.({ data: new Float32Array(frames) }); }
}

const closeContext = vi.fn(async () => undefined);
const onTranscript = vi.fn();
const onFailure = vi.fn();

async function startRecognition() {
  const recognition = createLocalSpeechRecognition({
    stream: {} as MediaStream,
    onTranscript,
    onFailure,
  });
  recognition.start();
  await vi.advanceTimersByTimeAsync(0);
  return recognition;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("caches", {});
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("AudioWorkletNode", FakeNode);
  vi.stubGlobal("DecompressionStream", class {});
  vi.stubGlobal("AudioContext", class {
    sampleRate = 48_000;
    state = "running";
    audioWorklet = { addModule: async () => undefined };
    createMediaStreamSource = () => ({ connect: () => undefined });
    close = closeContext;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("本地识别控制器", () => {
  it("加载期间的音频先暂存，就绪后按顺序送去识别", async () => {
    await startRecognition();
    FakeNode.last.capture(100);
    FakeNode.last.capture(200);
    expect(FakeWorker.last.types()).toEqual(["init"]);
    FakeWorker.last.reply({ type: "ready" });
    FakeNode.last.capture(300);
    expect(FakeWorker.last.sent.slice(1).map((request) =>
      request.type === "audio" ? request.samples.length : request.type)).toEqual([100, 200, 300]);
  });

  it("还没加载完就结束录音时，先补送音频再收尾", async () => {
    const recognition = await startRecognition();
    FakeNode.last.capture(100);
    const finished = recognition.finish(10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWorker.last.types()).toEqual(["init"]);
    FakeWorker.last.reply({ type: "ready" });
    expect(FakeWorker.last.types()).toEqual(["init", "audio", "finish"]);
    FakeWorker.last.reply({
      type: "result", frames: 100, events: [{ type: "commit", words: [{ text: "结尾" }] }],
    });
    FakeWorker.last.reply({ type: "finished" });
    await expect(finished).resolves.toBe(true);
    expect(onTranscript).toHaveBeenLastCalledWith("结尾");
    expect(FakeWorker.last.terminate).toHaveBeenCalledTimes(1);
    expect(closeContext).toHaveBeenCalledTimes(1);
  });

  it("收尾超时返回 false 并释放资源，之后的结果被忽略", async () => {
    const recognition = await startRecognition();
    const worker = FakeWorker.last;
    const lateMessage = worker.onmessage;
    worker.reply({ type: "ready" });
    const finished = recognition.finish(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(finished).resolves.toBe(false);
    expect(worker.terminate).toHaveBeenCalled();
    lateMessage?.({ data: {
      type: "result", frames: 0, events: [{ type: "commit", words: [{ text: "迟到" }] }],
    } });
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("暂停和继续沿用同一个 Worker", async () => {
    const recognition = await startRecognition();
    const worker = FakeWorker.last;
    recognition.pause();
    recognition.resume();
    expect(FakeNode.last.port.commands).toEqual(["pause", "resume"]);
    expect(FakeWorker.last).toBe(worker);
    expect(worker.terminate).not.toHaveBeenCalled();
  });

  it("模型缺失时只上报一次并释放资源", async () => {
    await startRecognition();
    FakeWorker.last.reply({ type: "error", code: "missing", detail: "" });
    FakeWorker.last.onerror?.();
    expect(onFailure.mock.calls).toEqual([["missing"]]);
    expect(FakeWorker.last.terminate).toHaveBeenCalled();
  });

  it("加载过久视为加载失败，识别跟不上时停止以免占满内存", async () => {
    await startRecognition();
    for (let second = 0; second <= 60; second += 1) FakeNode.last.capture(48_000);
    expect(onFailure.mock.calls).toEqual([["load"]]);

    onFailure.mockClear();
    await startRecognition();
    FakeWorker.last.reply({ type: "ready" });
    // 处理得过来时，再长的录音也不算积压。
    for (let second = 0; second < 600; second += 1) {
      FakeNode.last.capture(48_000);
      FakeWorker.last.reply({ type: "result", frames: 48_000, events: [] });
    }
    expect(onFailure).not.toHaveBeenCalled();
    for (let second = 0; second <= 120; second += 1) FakeNode.last.capture(48_000);
    expect(onFailure.mock.calls).toEqual([["backlog"]]);
  });

  it("环境不支持时不创建 Worker", async () => {
    vi.stubGlobal("caches", undefined);
    const before = FakeWorker.last;
    await startRecognition();
    expect(onFailure.mock.calls).toEqual([["unsupported"]]);
    expect(FakeWorker.last).toBe(before);
  });

  it("中止后不再触发回调", async () => {
    const recognition = await startRecognition();
    const worker = FakeWorker.last;
    const finished = recognition.finish(10_000);
    recognition.abort();
    await expect(finished).resolves.toBe(false);
    worker.reply({ type: "error", code: "load", detail: "" });
    expect(onFailure).not.toHaveBeenCalled();
  });
});
