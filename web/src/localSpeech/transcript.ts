/** tinyasr 输出的词；`join` 为真表示与前一个词之间不加空格（中文逐字输出）。 */
export interface LocalSpeechWord {
  text: string;
  join?: boolean;
}

export type LocalSpeechEvent =
  | { type: "commit"; words: LocalSpeechWord[] }
  | { type: "replace"; words: LocalSpeechWord[] }
  | { type: "partial"; open: LocalSpeechWord[]; tail: LocalSpeechWord[] }
  | { type: "eou" };

export interface LocalTranscript {
  /** 已确定的文字。 */
  committed: string;
  /** 仍可能变化的文字，每次 partial 整体替换。 */
  partial: readonly LocalSpeechWord[];
}

export const EMPTY_LOCAL_TRANSCRIPT: LocalTranscript = { committed: "", partial: [] };

function appendWords(text: string, words: readonly LocalSpeechWord[]): string {
  let result = text;
  for (const word of words) {
    result += result && !word.join ? ` ${word.text}` : word.text;
  }
  return result;
}

export function applyLocalSpeechEvents(
  transcript: LocalTranscript,
  events: readonly LocalSpeechEvent[],
): LocalTranscript {
  let { committed, partial } = transcript;
  for (const event of events) {
    if (event.type === "commit") {
      committed = appendWords(committed, event.words);
      // 已确定的词来自此前的 partial；同批的新 partial 会再补上剩余部分。
      partial = [];
    } else if (event.type === "replace") {
      committed = appendWords("", event.words);
      partial = [];
    } else if (event.type === "partial") {
      partial = [...event.open, ...event.tail];
    }
  }
  return { committed, partial };
}

export function localTranscriptText(transcript: LocalTranscript): string {
  return appendWords(transcript.committed, transcript.partial).trim();
}
