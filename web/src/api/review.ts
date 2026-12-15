import type {
  Memo,
  MemoType,
  ReviewFeedback,
  ReviewQueueResponse,
  ReviewSettings,
  WeeklySummary,
  WordLookupResponse,
} from "../types";
import { t } from "../i18n";
import {
  API_BASE_URL,
  ApiError,
  clearAccessToken,
  getAccessToken,
  request,
} from "./client";

export async function lookupWord(word: string): Promise<WordLookupResponse> {
  return request<WordLookupResponse>("/words/lookup", {
    method: "POST",
    body: JSON.stringify({ word }),
  });
}

export async function synthesizeSpeech(
  text: string,
  voice?: string,
): Promise<Blob> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}/speech/tts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "audio/wav",
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ text, voice }),
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | { message?: string };
    } | null;
    const detail = payload?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : detail?.message ?? t("语音合成失败（{status}）", { status: response.status });
    throw new ApiError(message, response.status);
  }
  return response.blob();
}

export async function mergeWord(
  memoId: string,
  payload: {
    expectedVersion: number;
    wordPhonetic?: string;
    wordMeaning?: string;
    wordExample?: string;
    sourceUrl?: string;
    sourceTitle?: string;
  },
): Promise<Memo> {
  return request<Memo>(`/words/${memoId}/merge`, {
    method: "POST",
    body: JSON.stringify({
      expected_version: payload.expectedVersion,
      word_phonetic: payload.wordPhonetic,
      word_meaning: payload.wordMeaning,
      word_example: payload.wordExample,
      source_url: payload.sourceUrl,
      source_title: payload.sourceTitle,
    }),
  });
}

export async function reviewWord(
  memoId: string,
  expectedVersion: number,
  feedback: ReviewFeedback,
): Promise<Memo> {
  return request<Memo>(`/words/${memoId}/reviews`, {
    method: "POST",
    body: JSON.stringify({
      expected_version: expectedVersion,
      feedback,
    }),
  });
}

export async function getWeeklySummary(): Promise<WeeklySummary> {
  return request<WeeklySummary>("/review/weekly-summary");
}

/** 随机漫游：随机抽一条条目；exclude 传最近看过的 ID，避免连着抽到同一条。 */
export async function getRandomMemo(options: {
  type?: MemoType;
  exclude?: string[];
} = {}): Promise<Memo | null> {
  const searchParams = new URLSearchParams();
  if (options.type) {
    searchParams.set("type", options.type);
  }
  for (const id of options.exclude ?? []) {
    searchParams.append("exclude", id);
  }
  const suffix = searchParams.toString();
  const response = await request<{ item: Memo | null }>(
    `/review/random${suffix ? `?${suffix}` : ""}`,
  );
  return response.item;
}

export async function getReviewQueue(options: {
  type?: MemoType;
  limit?: number;
} = {}): Promise<ReviewQueueResponse> {
  const searchParams = new URLSearchParams();
  if (options.type) {
    searchParams.set("type", options.type);
  }
  if (options.limit) {
    searchParams.set("limit", String(options.limit));
  }
  const suffix = searchParams.toString();
  return request<ReviewQueueResponse>(
    `/review-queue${suffix ? `?${suffix}` : ""}`,
  );
}

export async function getReviewSettings(): Promise<ReviewSettings> {
  return request<ReviewSettings>("/review-settings");
}

export async function updateReviewSettings(payload: {
  daily_limit?: number;
  intervals_days?: number[];
}): Promise<ReviewSettings> {
  return request<ReviewSettings>("/review-settings", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function skipReview(
  memoId: string,
  expectedVersion: number,
): Promise<Memo> {
  return request<Memo>(`/review-queue/${memoId}/skip`, {
    method: "POST",
    body: JSON.stringify({ expected_version: expectedVersion }),
  });
}
