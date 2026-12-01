/** 共享图片预览的缩放/平移纯函数，范围 1–5 倍。 */

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 5;
export const ZOOM_STEP = 1.25;

export type ZoomOffset = { x: number; y: number };
export type ZoomSize = { width: number; height: number };

export function clampZoomScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return scale === Number.POSITIVE_INFINITY ? ZOOM_MAX : ZOOM_MIN;
  }
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
}

/** delta > 0 放大、delta < 0 缩小，每步乘/除 ZOOM_STEP。 */
export function nextZoomScale(current: number, delta: number): number {
  const base = clampZoomScale(current);
  if (!Number.isFinite(delta) || delta === 0) return base;
  const factor = delta > 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
  return clampZoomScale(base * factor);
}

/**
 * 限制拖动：1 倍时位移归零；放大后图片边缘不能拖进可视区内部。
 * 某一边未超出容器时，该方向位移为 0。
 */
export function clampPan(
  offset: ZoomOffset,
  scale: number,
  containerSize: ZoomSize,
  imageSize: ZoomSize,
): ZoomOffset {
  if (!Number.isFinite(scale) || scale <= ZOOM_MIN) return { x: 0, y: 0 };
  const imageWidth = Number.isFinite(imageSize.width) ? imageSize.width : 0;
  const imageHeight = Number.isFinite(imageSize.height) ? imageSize.height : 0;
  const containerWidth = Number.isFinite(containerSize.width) ? containerSize.width : 0;
  const containerHeight = Number.isFinite(containerSize.height) ? containerSize.height : 0;
  const maxX = Math.max(0, (imageWidth * scale - containerWidth) / 2);
  const maxY = Math.max(0, (imageHeight * scale - containerHeight) / 2);
  const x = Number.isFinite(offset.x) ? offset.x : 0;
  const y = Number.isFinite(offset.y) ? offset.y : 0;
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

export function previewTransform(scale: number, offset: ZoomOffset): string {
  return `translate(${offset.x}px, ${offset.y}px) scale(${scale})`;
}
