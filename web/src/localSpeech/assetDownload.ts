import { useSyncExternalStore } from "react";

import {
  downloadLocalSpeechAssets,
  LocalSpeechDownloadError,
  type LocalSpeechDownloadErrorCode,
} from "./assets";
import { saveLocalSpeechEnabled } from "./preference";

export type LocalSpeechDownloadState =
  | { status: "idle" }
  | { status: "downloading"; receivedBytes: number }
  | { status: "done"; enabled: boolean }
  | { status: "error"; code: LocalSpeechDownloadErrorCode };

/**
 * 下载任务放在组件外：约 40 MB 要下一会儿，关掉设置弹窗后应继续，
 * 重新打开时也能接着看到进度。
 */
let state: LocalSpeechDownloadState = { status: "idle" };
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function setState(next: LocalSpeechDownloadState): void {
  state = next;
  for (const listener of listeners) listener();
}

export async function startLocalSpeechDownload(): Promise<void> {
  if (controller) {
    return;
  }
  const current = new AbortController();
  controller = current;
  setState({ status: "downloading", receivedBytes: 0 });
  let shownStep = -1;
  try {
    await downloadLocalSpeechAssets({
      signal: current.signal,
      onProgress: (receivedBytes) => {
        // 数据块很碎，进度每变化约 0.4 MB 才通知一次界面。
        const step = Math.floor(receivedBytes / 400_000);
        if (step !== shownStep && !current.signal.aborted) {
          shownStep = step;
          setState({ status: "downloading", receivedBytes });
        }
      },
    });
    setState({ status: "done", enabled: saveLocalSpeechEnabled(true) });
  } catch (error) {
    if (current.signal.aborted) {
      setState({ status: "idle" });
    } else {
      setState({
        status: "error",
        code: error instanceof LocalSpeechDownloadError ? error.code : "storage",
      });
    }
  } finally {
    controller = null;
  }
}

export function cancelLocalSpeechDownload(): void {
  controller?.abort();
}

/** 删除模型后清掉上一次的下载结果。 */
export function resetLocalSpeechDownload(): void {
  if (!controller) {
    setState({ status: "idle" });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocalSpeechDownload(): LocalSpeechDownloadState {
  return useSyncExternalStore(subscribe, () => state);
}
