/**
 * 本地识别所需文件的下载、校验与缓存。
 *
 * tinyasr 的程序和模型采用 GPL-3.0，仓库不收录，只在用户主动启用时从固定版本下载。
 * 本模块同时被页面和 Worker 引用，不要在这里引入界面或 i18n 代码。
 */

export type LocalSpeechAssetName = "engine" | "model" | "vad";

export interface LocalSpeechAsset {
  name: LocalSpeechAssetName;
  fileName: string;
  url: string;
  /** 压缩包（下载内容）的字节数与 SHA-256。 */
  bytes: number;
  sha256: string;
}

const ENGINE_REVISION = "8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0";
const MODEL_REVISION = "fd84d0d9d53869464859e521b7e783ddae89f056";
const ENGINE_BASE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${ENGINE_REVISION}/web/`;
const MODEL_BASE = `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${MODEL_REVISION}/models/`;

/** 自托管目录：设置后三个文件都从这里下载，文件名与校验值不变。 */
const customBase = import.meta.env.VITE_LOCAL_SPEECH_BASE_URL?.trim().replace(/\/*$/, "/");

function assetUrl(defaultBase: string, fileName: string): string {
  return `${customBase && customBase !== "/" ? customBase : defaultBase}${fileName}`;
}

export const LOCAL_SPEECH_ASSETS: readonly LocalSpeechAsset[] = [
  {
    name: "engine",
    fileName: "tinyasr.wasm",
    url: assetUrl(ENGINE_BASE, "tinyasr.wasm"),
    bytes: 885_977,
    sha256: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
  },
  {
    name: "vad",
    fileName: "silero_vad.onnx.gz",
    url: assetUrl(MODEL_BASE, "silero_vad.onnx.gz"),
    bytes: 1_936_861,
    sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
  },
  {
    name: "model",
    fileName: "zh.tzf.gz",
    url: assetUrl(MODEL_BASE, "zh.tzf.gz"),
    bytes: 37_248_428,
    sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59",
  },
];

export const LOCAL_SPEECH_TOTAL_BYTES = LOCAL_SPEECH_ASSETS.reduce(
  (total, asset) => total + asset.bytes,
  0,
);

const CACHE_NAME = "memoisle-local-speech";

export type LocalSpeechDownloadErrorCode = "network" | "checksum" | "storage";

export class LocalSpeechDownloadError extends Error {
  constructor(readonly code: LocalSpeechDownloadErrorCode, message: string) {
    super(message);
  }
}

/** 当前浏览器是否具备运行本地识别的能力（非 HTTPS 页面没有 caches 与 subtle）。 */
export function isLocalSpeechSupported(): boolean {
  return (
    typeof caches !== "undefined" &&
    typeof crypto !== "undefined" &&
    Boolean(crypto.subtle) &&
    typeof WebAssembly === "object" &&
    typeof Worker === "function" &&
    typeof AudioContext === "function" &&
    typeof AudioWorkletNode === "function" &&
    typeof DecompressionStream === "function"
  );
}

/** 缓存键带校验值：升级到新版本文件后旧缓存自然失效。 */
function cacheKey(asset: LocalSpeechAsset): string {
  return `/__local-speech__/${asset.sha256}/${asset.fileName}`;
}

/** 从缓存读取一个文件；没有缓存时返回 null。 */
export async function readCachedAsset(
  name: LocalSpeechAssetName,
): Promise<Response | null> {
  const asset = LOCAL_SPEECH_ASSETS.find((item) => item.name === name);
  if (!asset) {
    return null;
  }
  const cache = await caches.open(CACHE_NAME);
  return (await cache.match(cacheKey(asset))) ?? null;
}

/** 三个文件是否都已在本机。 */
export async function hasLocalSpeechAssets(): Promise<boolean> {
  const found = await Promise.all(
    LOCAL_SPEECH_ASSETS.map((asset) => readCachedAsset(asset.name)),
  );
  return found.every(Boolean);
}

export async function deleteLocalSpeechAssets(): Promise<void> {
  await caches.delete(CACHE_NAME);
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function abortError(): DOMException {
  return new DOMException("aborted", "AbortError");
}

async function fetchAsset(
  asset: LocalSpeechAsset,
  signal: AbortSignal,
  onBytes: (received: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  // 大小由常量给定，直接写入一块缓冲，避免拼接时占用两倍内存。
  const data = new Uint8Array(asset.bytes);
  let received = 0;
  try {
    const response = await fetch(asset.url, { signal, credentials: "omit" });
    if (!response.ok || !response.body) {
      throw new LocalSpeechDownloadError("network", `HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (received + value.length > asset.bytes) {
        void reader.cancel().catch(() => undefined);
        throw new LocalSpeechDownloadError("checksum", `${asset.fileName}: unexpected size`);
      }
      data.set(value, received);
      received += value.length;
      onBytes(received);
    }
  } catch (error) {
    if (signal.aborted) {
      throw abortError();
    }
    if (error instanceof LocalSpeechDownloadError) {
      throw error;
    }
    throw new LocalSpeechDownloadError("network", String(error));
  }
  // 站点找不到文件时可能返回 200 的首页，必须核对大小和内容后才能写入缓存。
  if (received !== asset.bytes || (await sha256Hex(data)) !== asset.sha256) {
    throw new LocalSpeechDownloadError("checksum", `${asset.fileName}: checksum mismatch`);
  }
  return data;
}

/** 下载缺少的文件；已校验并缓存的文件不重复下载，所以失败后重试会接着来。 */
export async function downloadLocalSpeechAssets(options: {
  signal: AbortSignal;
  onProgress: (receivedBytes: number) => void;
}): Promise<void> {
  const { signal, onProgress } = options;
  let finished = 0;
  for (const asset of LOCAL_SPEECH_ASSETS) {
    if (signal.aborted) {
      throw abortError();
    }
    if (!(await readCachedAsset(asset.name))) {
      const base = finished;
      const data = await fetchAsset(asset, signal, (received) => onProgress(base + received));
      if (signal.aborted) {
        throw abortError();
      }
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(cacheKey(asset), new Response(data));
      } catch (error) {
        throw new LocalSpeechDownloadError("storage", String(error));
      }
    }
    finished += asset.bytes;
    onProgress(finished);
  }
  await removeStaleAssets();
}

/** 清掉旧版本留下的文件，失败不影响使用。 */
async function removeStaleAssets(): Promise<void> {
  try {
    const cache = await caches.open(CACHE_NAME);
    const current = new Set(LOCAL_SPEECH_ASSETS.map(cacheKey));
    for (const request of await cache.keys()) {
      if (!current.has(new URL(request.url).pathname)) {
        await cache.delete(request);
      }
    }
  } catch {
    // 多占一点空间而已，下次下载时再清理。
  }
}
