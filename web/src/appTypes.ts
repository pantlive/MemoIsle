import type { AuthUser } from "./types";

export type LoadState = "loading" | "ready" | "error";
export type SaveState = "idle" | "saving" | "saved" | "error";
export type VoiceState =
  | "idle"
  | "requesting"
  | "recording"
  | "paused"
  // 录音已结束，本地识别正在处理最后几句；此时还不能保存。
  | "finalizing"
  | "ready"
  | "saving";

export interface AppProps {
  authUser: AuthUser;
  onLogout: () => void;
  onPasswordChanged: () => void;
}

export interface PendingResource {
  clientId: string;
  url: string;
  title: string;
  body: string;
  tags: string[];
}
