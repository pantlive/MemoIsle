/**
 * 识别 Worker：从缓存加载 tinyasr，把麦克风音频转成文字事件。
 *
 * 对接代码按上游公开的 C 接口（include/tinyasr.h）自行编写，只用单线程版，
 * 因此不要求网站开启跨域隔离。每次录音一个 Worker，结束后由页面终止并释放内存。
 */
import { readCachedAsset, type LocalSpeechAssetName } from "./assets";
import type {
  LocalSpeechRequest,
  LocalSpeechResponse,
  LocalSpeechWorkerErrorCode,
} from "./protocol";
import { StreamingResampler } from "./resampler";
import type { LocalSpeechEvent } from "./transcript";

interface TinyAsrExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(size: number): number;
  tinyasr_dealloc(pointer: number, size: number): void;
  tinyasr_clock(): number;
  tinyasr_load(
    model: number, modelSize: number, vad: number, vadSize: number, error: number, errorSize: number,
  ): number;
  tinyasr_session_new(
    models: number, language: number, clock: number, beam: number, lowCpu: number,
    error: number, errorSize: number,
  ): number;
  tinyasr_session_push(session: number, samples: number, count: number): number;
  tinyasr_session_finish(session: number): number;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LocalSpeechRequest>) => void) | null;
  postMessage(message: LocalSpeechResponse): void;
};

const ERROR_SIZE = 512;
// 逐词贪心搜索加省电模式：实测速度约提升四成，最终文字基本不变。
const BEAM = 1;
const LOW_CPU = 1;

class MissingAssetError extends Error {}

let wasm: TinyAsrExports | null = null;
let session = 0;
let resampler: StreamingResampler | null = null;
let failed = false;

// 内存增长会让旧视图失效，每次使用都重新取。
function bytes(): Uint8Array {
  return new Uint8Array(wasm!.memory.buffer);
}

function readString(pointer: number): string {
  const memory = bytes();
  const end = memory.indexOf(0, pointer);
  return new TextDecoder().decode(memory.slice(pointer, end));
}

function withBytes<T>(data: Uint8Array, use: (pointer: number) => T): T {
  const pointer = wasm!.tinyasr_alloc(data.length);
  try {
    bytes().set(data, pointer);
    return use(pointer);
  } finally {
    wasm!.tinyasr_dealloc(pointer, data.length);
  }
}

/** 调用会返回对象指针的接口；返回空指针时抛出库给出的原因。 */
function createHandle(create: (error: number) => number): number {
  return withBytes(new Uint8Array(ERROR_SIZE), (error) => {
    const handle = create(error);
    if (!handle) {
      throw new Error(readString(error) || "tinyasr returned null");
    }
    return handle;
  });
}

async function loadAsset(name: LocalSpeechAssetName, gzip: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const cached = await readCachedAsset(name);
  if (!cached?.body) {
    throw new MissingAssetError(name);
  }
  const response = gzip
    ? new Response(cached.body.pipeThrough(new DecompressionStream("gzip")))
    : cached;
  return new Uint8Array(await response.arrayBuffer());
}

async function initialize(sampleRate: number): Promise<void> {
  const [engine, vad, model] = await Promise.all([
    loadAsset("engine", false),
    loadAsset("vad", true),
    loadAsset("model", true),
  ]);
  const { instance } = await WebAssembly.instantiate(engine, {
    env: { now: () => performance.now() / 1000 },
  });
  wasm = instance.exports as unknown as TinyAsrExports;
  const api = wasm;
  const models = withBytes(model, (modelPointer) =>
    withBytes(vad, (vadPointer) =>
      createHandle((error) =>
        api.tinyasr_load(modelPointer, model.length, vadPointer, vad.length, error, ERROR_SIZE))));
  session = withBytes(new TextEncoder().encode("zh\0"), (language) =>
    createHandle((error) =>
      api.tinyasr_session_new(
        models, language, api.tinyasr_clock(), BEAM, LOW_CPU, error, ERROR_SIZE,
      )));
  resampler = new StreamingResampler(sampleRate);
}

function pushSamples(samples: Float32Array<ArrayBuffer>): LocalSpeechEvent[] {
  if (samples.length === 0) {
    return [];
  }
  const raw = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  return withBytes(raw, (pointer) =>
    JSON.parse(readString(wasm!.tinyasr_session_push(session, pointer, samples.length))));
}

function fail(code: LocalSpeechWorkerErrorCode, error: unknown): void {
  failed = true;
  scope.postMessage({ type: "error", code, detail: String(error) });
}

scope.onmessage = ({ data }) => {
  if (failed) {
    return;
  }
  if (data.type === "init") {
    initialize(data.sampleRate).then(
      () => scope.postMessage({ type: "ready" }),
      (error: unknown) => fail(error instanceof MissingAssetError ? "missing" : "load", error),
    );
    return;
  }
  // 页面收到 ready 之后才会发送音频和结束指令。
  try {
    if (data.type === "audio") {
      const events = pushSamples(resampler!.push(data.samples));
      scope.postMessage({ type: "result", events, frames: data.samples.length });
    } else {
      const events = pushSamples(resampler!.flush());
      events.push(...JSON.parse(readString(wasm!.tinyasr_session_finish(session))) as LocalSpeechEvent[]);
      scope.postMessage({ type: "result", events, frames: 0 });
      scope.postMessage({ type: "finished" });
    }
  } catch (error) {
    fail("runtime", error);
  }
};
