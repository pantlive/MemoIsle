/**
 * 会议录音的能力探测与错误类型。
 *
 * 渲染时会同步调用 `supportsMeetingAudio()`，因此把它单独拆成一个很小的模块，
 * 让首屏不必为此下载完整的录音混音实现（见 meetingAudio.ts）。
 */

/** 浏览器缺少抓取系统音频的能力时抛出。 */
export class MeetingAudioUnavailableError extends Error {}

/** 浏览器是否具备抓取系统音频的基础能力。 */
export function supportsMeetingAudio(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function"
  );
}
