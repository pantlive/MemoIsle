import type { Memo } from "../types";
import { t } from "../i18n";
import {
  API_BASE_URL,
  ApiError,
  clearAccessToken,
  getAccessToken,
  request,
} from "./client";
import { createMemo } from "./memos";

export async function uploadMemoAudio(
  memoId: string,
  expectedVersion: number,
  audio: Blob,
  durationMs: number,
): Promise<Memo> {
  const accessToken = getAccessToken();
  const response = await fetch(
    `${API_BASE_URL}/memos/${memoId}/audio?expected_version=${expectedVersion}`,
    {
      method: "POST",
      headers: {
        "Content-Type": audio.type || "audio/webm",
        "X-Audio-Duration-Ms": String(durationMs),
        "X-MemoIsle-Client": "web",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: audio,
    },
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | { message?: string };
    } | null;
    const detail = payload?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : detail?.message ?? t("录音上传失败（{status}）", { status: response.status });
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as Memo;
}

export async function loadMemoAudioUrl(memoId: string): Promise<string> {
  const accessToken = getAccessToken();
  const response = await fetch(`${API_BASE_URL}/memos/${memoId}/audio`, {
    headers: {
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
  if (!response.ok) {
    clearAccessToken();
    throw new ApiError(t("录音读取失败（{status}）", { status: response.status }), response.status);
  }
  const audio = await response.blob();
  return URL.createObjectURL(audio);
}

export async function createImageMemo(
  title?: string,
  body = "",
  clientId: string = crypto.randomUUID(),
): Promise<Memo> {
  // 图片收藏允许正文为空，标题留空时由服务端回退为“图片收藏”。
  return createMemo(
    {
      type: "image",
      title: title?.trim() || undefined,
      body,
      tags: [],
    },
    clientId,
  );
}

export interface UploadedImage {
  memo: Memo;
  /** 同账号已有内容完全相同的图片时，为那条图片收藏的 ID。 */
  duplicateOf: string | null;
}

export async function uploadMemoImage(
  memoId: string,
  file: File | Blob,
  expectedVersion: number,
): Promise<UploadedImage> {
  return postImageBytes(`/memos/${memoId}/image`, file, expectedVersion);
}

/** 多图：给图片收藏追加一张；没有图片时这张成为封面。 */
export async function appendMemoImage(
  memoId: string,
  file: File | Blob,
  expectedVersion: number,
): Promise<UploadedImage> {
  return postImageBytes(`/memos/${memoId}/images`, file, expectedVersion);
}

export async function deleteMemoImage(
  memoId: string,
  imageId: string,
  expectedVersion: number,
): Promise<Memo> {
  return request<Memo>(
    `/memos/${memoId}/images/${imageId}?expected_version=${expectedVersion}`,
    { method: "DELETE" },
  );
}

/** 调整图片顺序或封面，两项都可以只传一项。 */
export async function reorderMemoImages(
  memoId: string,
  expectedVersion: number,
  changes: { order?: string[]; coverId?: string },
): Promise<Memo> {
  return request<Memo>(`/memos/${memoId}/images/order`, {
    method: "PUT",
    body: JSON.stringify({
      expected_version: expectedVersion,
      ...(changes.order ? { order: changes.order } : {}),
      ...(changes.coverId ? { cover_id: changes.coverId } : {}),
    }),
  });
}

/** 读取多图里某一张的缩略图或原图，返回对象 URL。 */
export async function loadMemoImageItemUrl(
  memoId: string,
  imageId: string,
  variant: "thumbnail" | "original" = "thumbnail",
): Promise<string> {
  const accessToken = getAccessToken();
  const suffix = variant === "original" ? "" : "/thumbnail";
  const response = await fetch(`${API_BASE_URL}/memos/${memoId}/images/${imageId}${suffix}`, {
    headers: {
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    throw new ApiError(
      variant === "original"
        ? t("原图读取失败（{status}）", { status: response.status })
        : t("缩略图读取失败（{status}）", { status: response.status }),
      response.status,
    );
  }
  return URL.createObjectURL(await response.blob());
}

async function postImageBytes(
  path: string,
  file: File | Blob,
  expectedVersion: number,
): Promise<UploadedImage> {
  // 图片接口接收原始二进制，不使用 multipart。
  const accessToken = getAccessToken();
  const response = await fetch(
    `${API_BASE_URL}${path}?expected_version=${expectedVersion}`,
    {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-MemoIsle-Client": "web",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: file,
    },
  );
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | { message?: string; code?: string; current?: Memo };
    } | null;
    const detail = payload?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : detail?.message ?? t("图片上传失败（{status}）", { status: response.status });
    const code = typeof detail === "object" ? detail?.code : undefined;
    const current = typeof detail === "object" ? detail?.current : undefined;
    throw new ApiError(message, response.status, code, current);
  }
  return {
    memo: (await response.json()) as Memo,
    duplicateOf: response.headers.get("X-MemoIsle-Duplicate-Of"),
  };
}

export async function loadMemoImageUrl(
  memoId: string,
  variant: "thumbnail" | "original" = "thumbnail",
): Promise<string> {
  // 图片接口需要 Bearer 头，因此先读取 Blob 再生成对象 URL。
  const accessToken = getAccessToken();
  const suffix = variant === "original" ? "" : "/thumbnail";
  const response = await fetch(`${API_BASE_URL}/memos/${memoId}/image${suffix}`, {
    headers: {
      "X-MemoIsle-Client": "web",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
  });
  if (!response.ok) {
    if (response.status === 401) {
      clearAccessToken();
    }
    throw new ApiError(
      variant === "original"
        ? t("原图读取失败（{status}）", { status: response.status })
        : t("缩略图读取失败（{status}）", { status: response.status }),
      response.status,
    );
  }
  const image = await response.blob();
  return URL.createObjectURL(image);
}
