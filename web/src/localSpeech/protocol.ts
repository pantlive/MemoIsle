import type { LocalSpeechEvent } from "./transcript";

/** missing：模型不在本机；load：加载失败；runtime：识别中途出错。 */
export type LocalSpeechWorkerErrorCode = "missing" | "load" | "runtime";

export type LocalSpeechRequest =
  | { type: "init"; sampleRate: number }
  | { type: "audio"; samples: Float32Array<ArrayBuffer> }
  | { type: "finish" };

export type LocalSpeechResponse =
  | { type: "ready" }
  /** frames 是本次处理掉的输入帧数，用于计算积压。 */
  | { type: "result"; events: LocalSpeechEvent[]; frames: number }
  | { type: "finished" }
  | { type: "error"; code: LocalSpeechWorkerErrorCode; detail: string };
