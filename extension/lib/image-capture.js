const IMAGE_MENU_ID = "memoisle-capture-image";
// 图片相关的独立通知 ID，避免与「撤销 / 查看资料」按钮状态互相干扰。
const IMAGE_NOTIFICATION_ID = "memoisle-image-notice";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_SIDE = 12000;
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_IMAGE_TITLE_LENGTH = 200;
const MAX_IMAGE_NOTICE_LENGTH = 300;
const DEFAULT_IMAGE_TITLE = "网页图片";
const ACCEPTED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const IMAGE_MIME_LABELS = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/gif": "GIF",
};
// 压缩时先按画质递减，再整体缩小，直到满足字节上限。
const IMAGE_COMPRESS_QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.55];
const IMAGE_COMPRESS_SHRINK = 0.75;
const IMAGE_COMPRESS_MAX_ROUNDS = 5;

function isHttpUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(String(value || "")).protocol);
  } catch {
    return false;
  }
}

// 以下图片相关函数保持纯粹、无 chrome/DOM 依赖，便于评审与单元测试。

function isImageOverLimits(byteCount, width = null, height = null) {
  if (Number.isFinite(byteCount) && byteCount > MAX_IMAGE_BYTES) {
    return true;
  }
  const widthKnown = Number.isFinite(width) && width > 0;
  const heightKnown = Number.isFinite(height) && height > 0;
  if (widthKnown && width > MAX_IMAGE_SIDE) {
    return true;
  }
  if (heightKnown && height > MAX_IMAGE_SIDE) {
    return true;
  }
  if (widthKnown && heightKnown && width * height > MAX_IMAGE_PIXELS) {
    return true;
  }
  return false;
}

function sniffImageMime(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const startsWith = (...signature) =>
    view.length >= signature.length &&
    signature.every((byte, index) => view[index] === byte);
  if (startsWith(0x89, 0x50, 0x4e, 0x47)) {
    return "image/png";
  }
  if (startsWith(0xff, 0xd8, 0xff)) {
    return "image/jpeg";
  }
  if (startsWith(0x47, 0x49, 0x46, 0x38)) {
    return "image/gif";
  }
  // RIFF....WEBP
  if (
    startsWith(0x52, 0x49, 0x46, 0x46) &&
    view.length >= 12 &&
    view[8] === 0x57 &&
    view[9] === 0x45 &&
    view[10] === 0x42 &&
    view[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function imageTitleFromUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    if (parsed.protocol === "data:") {
      return DEFAULT_IMAGE_TITLE;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    const rawName = segments[segments.length - 1] || "";
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      name = rawName;
    }
    const withoutExtension = name.replace(/\.[A-Za-z0-9]{1,8}$/, "").trim();
    const title = (withoutExtension || name).trim();
    return title ? title.slice(0, MAX_IMAGE_TITLE_LENGTH) : DEFAULT_IMAGE_TITLE;
  } catch {
    return DEFAULT_IMAGE_TITLE;
  }
}

function formatImageBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) {
    return "0 B";
  }
  if (value < 1024) {
    return `${Math.round(value)} B`;
  }
  const units = ["KB", "MB", "GB"];
  let size = value / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(1)} ${units[unitIndex]}`;
}

function imageMimeLabel(mime) {
  return IMAGE_MIME_LABELS[mime] || String(mime || "").replace("image/", "").toUpperCase();
}

function describeImageCompression(result) {
  if (!result) {
    return "";
  }
  const segments = [];
  if (
    Number.isFinite(result.originalBytes) &&
    Number.isFinite(result.finalBytes) &&
    result.originalBytes !== result.finalBytes
  ) {
    segments.push(`${formatImageBytes(result.originalBytes)} → ${formatImageBytes(result.finalBytes)}`);
  }
  const dimensionsChanged =
    Number.isFinite(result.originalWidth) &&
    Number.isFinite(result.originalHeight) &&
    Number.isFinite(result.finalWidth) &&
    Number.isFinite(result.finalHeight) &&
    (result.originalWidth !== result.finalWidth ||
      result.originalHeight !== result.finalHeight);
  if (dimensionsChanged) {
    segments.push(
      `尺寸 ${result.originalWidth} × ${result.originalHeight} → ${result.finalWidth} × ${result.finalHeight}`,
    );
  }
  if (
    result.originalMime &&
    result.finalMime &&
    result.originalMime !== result.finalMime
  ) {
    segments.push(
      `格式 ${imageMimeLabel(result.originalMime)} → ${imageMimeLabel(result.finalMime)}`,
    );
  }
  if (result.originalMime === "image/gif") {
    // OffscreenCanvas 只解码第一帧，压缩后的 GIF 会变成静态图。
    segments.push("动图已转为静态图，仅保留第一帧");
  }
  if (segments.length === 0) {
    return "";
  }
  return `已自动压缩后上传：${segments.join("；")}`;
}

function scaleImageDimensions(width, height) {
  let scale = 1;
  const longestSide = Math.max(width, height);
  if (longestSide > MAX_IMAGE_SIDE) {
    scale = Math.min(scale, MAX_IMAGE_SIDE / longestSide);
  }
  if (width * height * scale * scale > MAX_IMAGE_PIXELS) {
    scale = Math.min(scale, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)));
  }
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

async function probeImageDimensions(bytes, mime) {
  try {
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: mime || "application/octet-stream" }),
    );
    const width = Number(bitmap?.width) || 0;
    const height = Number(bitmap?.height) || 0;
    if (typeof bitmap?.close === "function") {
      bitmap.close();
    }
    return width > 0 && height > 0 ? { width, height } : null;
  } catch {
    return null;
  }
}

async function pickImageEncoderMime(bitmap) {
  for (const type of ["image/webp", "image/jpeg"]) {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      const context = canvas.getContext("2d");
      if (!context) {
        continue;
      }
      context.drawImage(bitmap, 0, 0, 1, 1);
      const probe = await canvas.convertToBlob({ type, quality: 0.8 });
      // 浏览器不支持目标编码时会回退到 PNG，此时继续尝试下一种格式。
      if (probe && probe.size > 0 && (!probe.type || probe.type === type)) {
        return type;
      }
    } catch {
      // 忽略探测异常，继续尝试下一种编码格式。
    }
  }
  return null;
}

async function compressImageBytes(bytes, sourceMime, sourceDimensions) {
  if (
    typeof createImageBitmap !== "function" ||
    typeof OffscreenCanvas !== "function"
  ) {
    return null;
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(
      new Blob([bytes], { type: sourceMime || "application/octet-stream" }),
    );
  } catch {
    return null;
  }
  if (!bitmap) {
    return null;
  }
  try {
    const sourceWidth = Number(bitmap.width) || Number(sourceDimensions?.width) || 0;
    const sourceHeight = Number(bitmap.height) || Number(sourceDimensions?.height) || 0;
    if (!sourceWidth || !sourceHeight) {
      return null;
    }
    const targetMime = await pickImageEncoderMime(bitmap);
    if (!targetMime) {
      return null;
    }
    let target = scaleImageDimensions(sourceWidth, sourceHeight);

    for (let round = 0; round < IMAGE_COMPRESS_MAX_ROUNDS; round += 1) {
      let canvas;
      let context;
      try {
        canvas = new OffscreenCanvas(target.width, target.height);
        context = canvas.getContext("2d");
      } catch {
        return null;
      }
      if (!context) {
        return null;
      }
      try {
        context.drawImage(bitmap, 0, 0, target.width, target.height);
      } catch {
        return null;
      }

      for (const quality of IMAGE_COMPRESS_QUALITIES) {
        let blob;
        try {
          blob = await canvas.convertToBlob({ type: targetMime, quality });
        } catch {
          return null;
        }
        if (!blob || typeof blob.size !== "number") {
          return null;
        }
        if (blob.size <= MAX_IMAGE_BYTES) {
          const mime = ACCEPTED_IMAGE_MIMES.has(blob.type) ? blob.type : targetMime;
          return {
            bytes: new Uint8Array(await blob.arrayBuffer()),
            mime,
            compression: {
              originalBytes: bytes.byteLength ?? bytes.length ?? 0,
              finalBytes: blob.size,
              originalWidth: sourceWidth,
              originalHeight: sourceHeight,
              finalWidth: target.width,
              finalHeight: target.height,
              originalMime: sourceMime || null,
              finalMime: mime,
            },
          };
        }
      }

      target = {
        width: Math.max(1, Math.floor(target.width * IMAGE_COMPRESS_SHRINK)),
        height: Math.max(1, Math.floor(target.height * IMAGE_COMPRESS_SHRINK)),
      };
    }
    return null;
  } finally {
    if (typeof bitmap.close === "function") {
      bitmap.close();
    }
  }
}

async function prepareImageForUpload(bytes, mime) {
  const byteCount = bytes?.byteLength ?? bytes?.length ?? 0;
  let dimensions = null;
  if (typeof createImageBitmap === "function") {
    dimensions = await probeImageDimensions(bytes, mime);
  }
  if (!isImageOverLimits(byteCount, dimensions?.width ?? null, dimensions?.height ?? null)) {
    // 尺寸未知但字节数在范围内时按原图上传。
    return { bytes, mime, compression: null };
  }
  // 超过服务端限制时必须压缩，压缩能力不可用则交给上层提示改用 Web 端。
  return compressImageBytes(bytes, mime, dimensions);
}

async function readImageErrorDetail(response) {
  try {
    const payload = await response.json();
    const detail = payload?.detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail.trim();
    }
    if (Array.isArray(detail)) {
      const first = detail
        .map((item) => (typeof item === "string" ? item : item?.msg))
        .find((item) => typeof item === "string" && item.trim());
      if (first) {
        return first.trim();
      }
    }
  } catch {
    // 忽略解析失败，使用默认文案。
  }
  return null;
}

function connectionFailureNotice(config) {
  // 带上实际尝试的地址，方便确认后端端口和扩展配置是否一致。
  return `无法连接 MemoIsle（${config?.apiBaseUrl || DEFAULT_CONFIG.apiBaseUrl}），请确认后端已启动，或先打开 MemoIsle 网页端后重试。`;
}

async function showImageNotice(title, message) {
  try {
    // 通知失败或系统禁用时静默降级，不影响用户操作。
    await new Promise((resolve) => {
      chrome.notifications.create(
        IMAGE_NOTIFICATION_ID,
        {
          type: "basic",
          iconUrl: chrome.runtime.getURL("icons/icon128.png"),
          title,
          message: String(message || "").slice(0, MAX_IMAGE_NOTICE_LENGTH),
        },
        resolve,
      );
    });
  } catch {
    // 忽略通知异常。
  }
}

async function captureImage(info, tab) {
  const config = await readConfig();
  const token = await readAccessToken();
  if (!token) {
    // 还没有登录凭证时不请求图片，也不创建资料，直接引导 Web 登录。
    await showImageNotice(
      "请先登录 MemoIsle",
      "还没有登录 MemoIsle，请先在网页端登录后再收藏图片。",
    );
    await openWebCapture(config, null, "not_authenticated");
    return;
  }

  const srcUrl = String(info?.srcUrl || "").trim();
  let scheme = "";
  try {
    scheme = new URL(srcUrl).protocol;
  } catch {
    scheme = "";
  }
  if (!srcUrl || !["http:", "https:", "data:"].includes(scheme)) {
    if (scheme === "blob:") {
      await showImageNotice(
        "无法收藏图片",
        "这是页面临时图片，无法直接读取，请先另存或使用 MemoIsle 网页端收藏",
      );
    } else {
      await showImageNotice(
        "无法收藏图片",
        "不支持收藏这种地址的图片，请改用 MemoIsle 网页端收藏",
      );
    }
    return;
  }

  const unreadableMessage =
    "无法读取图片（可能受站点保护），可在 MemoIsle 网页端收藏";
  let response;
  try {
    // credentials: include 让需要登录态才能访问的图片也能按当前浏览器会话读取。
    response = await fetch(srcUrl, { credentials: "include" });
  } catch {
    await showImageNotice("无法收藏图片", unreadableMessage);
    return;
  }
  if (!response?.ok) {
    await showImageNotice("无法收藏图片", unreadableMessage);
    return;
  }

  let sourceBytes;
  try {
    sourceBytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    await showImageNotice("无法收藏图片", unreadableMessage);
    return;
  }
  if (sourceBytes.byteLength === 0) {
    await showImageNotice("无法收藏图片", unreadableMessage);
    return;
  }

  // 先按魔数判断真实格式，再退回响应头，避免把伪装成图片的页面当成图片上传。
  const contentType = String(response.headers?.get?.("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const sourceMime =
    sniffImageMime(sourceBytes) ||
    (ACCEPTED_IMAGE_MIMES.has(contentType) ? contentType : null);
  if (!sourceMime) {
    await showImageNotice(
      "无法收藏图片",
      "图片格式不被支持，仅支持 PNG、JPEG、WebP、GIF，可在 MemoIsle 网页端收藏",
    );
    return;
  }

  const prepared = await prepareImageForUpload(sourceBytes, sourceMime);
  if (!prepared) {
    await showImageNotice(
      "图片过大，无法收藏",
      "图片超过 20 MB 或尺寸过大，当前浏览器无法自动压缩，请在 MemoIsle 网页端收藏",
    );
    return;
  }

  const title = imageTitleFromUrl(srcUrl);
  let memo;
  try {
    const createResponse = await fetch(`${config.apiBaseUrl}/memos`, {
      method: "POST",
      headers: await requestHeaders(),
      body: JSON.stringify({
        client_id: crypto.randomUUID(),
        type: "image",
        title,
        body: "",
        source_url: isHttpUrl(info?.pageUrl) ? info.pageUrl : undefined,
        source_title: (tab?.title || "").trim() || undefined,
        tags: [],
      }),
    });
    if (createResponse.status === 401 || createResponse.status === 403) {
      await openWebCapture(config, null, "not_authenticated");
      return;
    }
    if (!createResponse.ok) {
      await showImageNotice("无法收藏图片", `创建图片资料失败（${createResponse.status}）`);
      return;
    }
    memo = await createResponse.json();
  } catch {
    await showImageNotice("无法收藏图片", connectionFailureNotice(config));
    return;
  }
  if (!memo?.id) {
    await showImageNotice("无法收藏图片", connectionFailureNotice(config));
    return;
  }

  let uploadResponse;
  try {
    uploadResponse = await fetch(
      `${config.apiBaseUrl}/memos/${memo.id}/image?expected_version=${memo.version}`,
      {
        method: "POST",
        // 上传接口要求原始字节，不能复用 JSON 的 requestHeaders()。
        headers: {
          "Content-Type": prepared.mime,
          Authorization: `Bearer ${token}`,
        },
        body: prepared.bytes,
      },
    );
  } catch {
    await showImageNotice("图片上传失败", connectionFailureNotice(config));
    return;
  }

  if (uploadResponse.status === 401 || uploadResponse.status === 403) {
    await openWebCapture(config, null, "not_authenticated");
    return;
  }
  if (uploadResponse.status === 413) {
    await showImageNotice("图片超过 20 MB", "图片超过 20 MB，请在 MemoIsle 网页端压缩后再收藏");
    return;
  }
  if (uploadResponse.status === 409) {
    await showImageNotice("图片上传失败", "图片已在其他设备更新，请重试");
    return;
  }
  if (uploadResponse.status === 422) {
    const detail = await readImageErrorDetail(uploadResponse);
    await showImageNotice(
      "图片格式或尺寸不被支持",
      detail || "图片格式或尺寸不被支持，可在 MemoIsle 网页端收藏",
    );
    return;
  }
  if (!uploadResponse.ok) {
    await showImageNotice(
      "图片上传失败",
      `图片上传失败（${uploadResponse.status}），可在 MemoIsle 网页端收藏`,
    );
    return;
  }

  let uploaded = null;
  try {
    uploaded = await uploadResponse.json();
  } catch {
    uploaded = null;
  }
  const version = Number.isInteger(uploaded?.version)
    ? uploaded.version
    : Number.isInteger(memo.version)
      ? memo.version + 1
      : undefined;
  await showImageCaptureResult(title, prepared.compression, version, memo.id);
}

async function showImageCaptureResult(title, compression, version, memoId) {
  // 复用页面收藏的通知与撤销状态，撤销按钮可继续删除刚上传的图片资料。
  lastCapturedMemo = {
    id: memoId,
    version,
    deduplicated: false,
  };
  const reminder = describeImageCompression(compression);
  const message = reminder ? `${title}。${reminder}` : title;
  try {
    await new Promise((resolve) => {
      chrome.notifications.create(
        CAPTURE_NOTIFICATION_ID,
        {
          type: "basic",
          iconUrl: chrome.runtime.getURL("icons/icon128.png"),
          title: "已收藏图片到 MemoIsle",
          message: message.slice(0, MAX_IMAGE_NOTICE_LENGTH),
          buttons: [{ title: "撤销" }, { title: "查看资料" }],
        },
        resolve,
      );
    });
  } catch {
    // 忽略通知异常，不影响收藏结果。
  }
  await setCaptureBadge("✓");
  setTimeout(() => void setCaptureBadge(""), 3_000);
}
