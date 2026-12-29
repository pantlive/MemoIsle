// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { readLocalSpeechEnabled, saveLocalSpeechEnabled } from "../localSpeech/preference";
import { StreamingResampler } from "../localSpeech/resampler";
import {
  applyLocalSpeechEvents,
  EMPTY_LOCAL_TRANSCRIPT,
  localTranscriptText,
  type LocalSpeechEvent,
} from "../localSpeech/transcript";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function textAfter(...batches: LocalSpeechEvent[][]): string {
  return localTranscriptText(batches.reduce(applyLocalSpeechEvents, EMPTY_LOCAL_TRANSCRIPT));
}

const zh = (text: string) => [...text].map((char) => ({ text: char, join: true }));

describe("本地识别文字合并", () => {
  it("中文逐字相连，英文词之间加空格", () => {
    expect(textAfter([{
      type: "commit",
      words: [{ text: "昨" }, ...zh("天是"), { text: "Monday，" }, { text: "Today" }, { text: "is" }],
    }])).toBe("昨天是 Monday， Today is");
  });

  it("partial 整体替换上一次 partial，不影响已确定的文字", () => {
    expect(textAfter(
      [{ type: "commit", words: zh("你好，") }],
      [{ type: "partial", open: zh("世"), tail: zh("姐") }],
      [{ type: "partial", open: zh("世界"), tail: [] }],
    )).toBe("你好，世界");
  });

  it("commit 后不会重复显示已确定的 partial", () => {
    expect(textAfter(
      [{ type: "partial", open: zh("你好"), tail: [] }],
      [{ type: "commit", words: zh("你好。") }, { type: "eou" }],
    )).toBe("你好。");
  });

  it("replace 重写全部已确定的文字", () => {
    expect(textAfter(
      [{ type: "commit", words: zh("错字") }],
      [{ type: "replace", words: zh("对的") }],
    )).toBe("对的");
  });
});

describe("重采样到 16 kHz", () => {
  function sine(rate: number, frequency: number, seconds: number): Float32Array {
    return Float32Array.from(
      { length: rate * seconds },
      (_, index) => Math.sin((2 * Math.PI * frequency * index) / rate),
    );
  }

  function resample(input: Float32Array, rate: number, chunk: number): Float32Array {
    const resampler = new StreamingResampler(rate);
    const output: number[] = [];
    for (let offset = 0; offset < input.length; offset += chunk) {
      output.push(...resampler.push(input.subarray(offset, offset + chunk)));
    }
    output.push(...resampler.flush());
    return Float32Array.from(output);
  }

  it.each([48_000, 44_100, 16_000])("%i Hz 输入保持音高、时长和幅度", (rate) => {
    const output = resample(sine(rate, 440, 1), rate, 2048);
    expect(Math.abs(output.length - 16_000)).toBeLessThanOrEqual(2);
    let worst = 0;
    for (let index = 200; index < 15_800; index += 1) {
      worst = Math.max(worst, Math.abs(output[index] - Math.sin((2 * Math.PI * 440 * index) / 16_000)));
    }
    expect(worst).toBeLessThan(0.02);
  });

  it("分块大小不影响结果", () => {
    const input = sine(44_100, 300, 0.5);
    const whole = resample(input, 44_100, input.length);
    const pieces = resample(input, 44_100, 137);
    expect(pieces.length).toBe(whole.length);
    expect(pieces.every((value, index) => Math.abs(value - whole[index]) < 1e-3)).toBe(true);
  });

  it("滤掉会折叠进语音频段的高频声音", () => {
    const output = resample(sine(48_000, 12_000, 0.5), 48_000, 2048).slice(200, 7_800);
    expect(Math.max(...output.map(Math.abs))).toBeLessThan(0.02);
  });
});

describe("本地识别开关", () => {
  it("默认关闭，非法值也视为关闭", () => {
    expect(readLocalSpeechEnabled()).toBe(false);
    localStorage.setItem("memoisle_local_speech_enabled", "true");
    expect(readLocalSpeechEnabled()).toBe(false);
  });

  it("保存后可读回", () => {
    expect(saveLocalSpeechEnabled(true)).toBe(true);
    expect(readLocalSpeechEnabled()).toBe(true);
    expect(saveLocalSpeechEnabled(false)).toBe(false);
    expect(readLocalSpeechEnabled()).toBe(false);
  });

  it("存储不可用时如实返回关闭", () => {
    const fail = (): never => { throw new Error("denied"); };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, clear: () => undefined });
    expect(readLocalSpeechEnabled()).toBe(false);
    expect(saveLocalSpeechEnabled(true)).toBe(false);
  });
});
