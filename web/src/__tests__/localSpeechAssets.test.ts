import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalSpeechAsset } from "../localSpeech/assets";

/** 只实现用到的部分的内存版 Cache Storage。 */
function createCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (key: string | Request) =>
    typeof key === "string" ? key : new URL(key.url).pathname;
  return {
    stores,
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        match: async (key: string) => store.get(key)?.clone(),
        put: async (key: string, response: Response) => { store.set(key, response); },
        keys: async () => [...store.keys()].map((key) => new Request(`https://example.com${key}`)),
        delete: async (key: string | Request) => store.delete(keyOf(key)),
      };
    },
    delete: async (name: string) => stores.delete(name),
  };
}

const contents: Record<string, Uint8Array<ArrayBuffer>> = {
  engine: new TextEncoder().encode("engine-bytes"),
  vad: new TextEncoder().encode("vad"),
  model: new TextEncoder().encode("model-content"),
};

let assets: typeof import("../localSpeech/assets");
let cacheStorage: ReturnType<typeof createCaches>;
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

function nameOf(url: string): string {
  return assets.LOCAL_SPEECH_ASSETS.find((asset) => asset.url === url)!.name;
}

function download(signal = new AbortController().signal, onProgress = vi.fn()) {
  return assets.downloadLocalSpeechAssets({ signal, onProgress });
}

beforeEach(async () => {
  vi.resetModules();
  cacheStorage = createCaches();
  vi.stubGlobal("caches", cacheStorage);
  vi.stubGlobal("fetch", fetchMock);
  assets = await import("../localSpeech/assets");
  // 换成小文件，校验流程与真实文件一致。
  for (const asset of assets.LOCAL_SPEECH_ASSETS as LocalSpeechAsset[]) {
    const data = contents[asset.name];
    asset.bytes = data.length;
    asset.sha256 = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
  }
  fetchMock.mockReset().mockImplementation(async (url) => new Response(contents[nameOf(url)]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("本地识别文件下载", () => {
  it("下载地址固定到具体版本，不跟随上游分支", () => {
    for (const asset of assets.LOCAL_SPEECH_ASSETS) {
      expect(asset.url).toMatch(/\/[0-9a-f]{40}\//);
    }
  });

  it("可用构建变量改成自托管目录", async () => {
    vi.stubEnv("VITE_LOCAL_SPEECH_BASE_URL", "https://example.com/speech");
    vi.resetModules();
    const custom = await import("../localSpeech/assets");
    expect(custom.LOCAL_SPEECH_ASSETS.map((asset) => asset.url)).toEqual([
      "https://example.com/speech/tinyasr.wasm",
      "https://example.com/speech/silero_vad.onnx.gz",
      "https://example.com/speech/zh.tzf.gz",
    ]);
  });

  it("下载后写入缓存，再次下载不发请求，删除后可重新下载", async () => {
    const onProgress = vi.fn();
    expect(await assets.hasLocalSpeechAssets()).toBe(false);
    await download(undefined, onProgress);
    expect(await assets.hasLocalSpeechAssets()).toBe(true);
    const total = Object.values(contents).reduce((sum, data) => sum + data.length, 0);
    expect(onProgress).toHaveBeenLastCalledWith(total);
    expect(await (await assets.readCachedAsset("model"))!.text()).toBe("model-content");

    await download();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await assets.deleteLocalSpeechAssets();
    expect(await assets.hasLocalSpeechAssets()).toBe(false);
    await download();
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["返回首页（内容更长）", "<!doctype html><html></html>"],
    ["大小相同但内容不同", "model-c0ntent"],
    ["内容被截断", "model"],
  ])("%s时报校验错误且不写缓存", async (_name, body) => {
    fetchMock.mockImplementation(async (url) =>
      new Response(nameOf(url) === "model" ? body : contents[nameOf(url)]));
    await expect(download()).rejects.toMatchObject({ code: "checksum" });
    expect(await assets.readCachedAsset("model")).toBeNull();
    expect(await assets.hasLocalSpeechAssets()).toBe(false);
  });

  it("网络失败后重试只下载缺少的文件", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (nameOf(url) === "model") throw new TypeError("Failed to fetch");
      return new Response(contents[nameOf(url)]);
    });
    await expect(download()).rejects.toMatchObject({ code: "network" });
    fetchMock.mockClear().mockImplementation(async (url) => new Response(contents[nameOf(url)]));
    await download();
    expect(fetchMock.mock.calls.map(([url]) => nameOf(url))).toEqual(["model"]);
  });

  it("存储空间不足时报存储错误", async () => {
    const open = cacheStorage.open;
    cacheStorage.open = async (name) => ({
      ...await open(name),
      put: async () => { throw new DOMException("full", "QuotaExceededError"); },
    });
    await expect(download()).rejects.toMatchObject({ code: "storage" });
  });

  it("取消后以 AbortError 结束，不写入未完成的文件", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await expect(download(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(await assets.hasLocalSpeechAssets()).toBe(false);
  });

  it("下载完成后清掉旧版本文件", async () => {
    const cache = await caches.open("memoisle-local-speech");
    await cache.put("/__local-speech__/old/zh.tzf.gz", new Response("old"));
    await download();
    const keys = (await cache.keys()).map((request) => request.url);
    expect(keys).toHaveLength(3);
    expect(keys.some((url) => url.includes("/old/"))).toBe(false);
  });
});
