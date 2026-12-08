import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

import Icon from "./Icon";
import { useI18n } from "./I18nProvider";
import {
  clampPan, clampZoomScale, nextZoomScale, previewTransform, ZOOM_MAX, ZOOM_MIN,
  type ZoomOffset, type ZoomSize,
} from "./imageZoom";

const DOUBLE_ZOOM = 2;
const PAN_THRESHOLD_PX = 4;
const CLOSE_SUPPRESS_MS = 400;

type PointerPoint = { x: number; y: number };

function distanceBetween(a: PointerPoint, b: PointerPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function emptySize(): ZoomSize {
  return { width: 0, height: 0 };
}

/**
 * 传输页收到图片后的全屏预览。复制和下载由面板负责，保留原条目直到到期或忽略。
 * 缩放只作用在预览层，不带动背后的列表。
 */
export default function RelayImagePreview({
  src,
  filename,
  busy,
  onCopy,
  onDownload,
  onClose,
}: {
  src: string;
  filename: string;
  busy: boolean;
  onCopy: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [scale, setScale] = useState(ZOOM_MIN);
  const [offset, setOffset] = useState<ZoomOffset>({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  const sizes = useRef<{ container: ZoomSize; image: ZoomSize }>({
    container: emptySize(), image: emptySize(),
  });
  const pointers = useRef(new Map<number, PointerPoint>());
  const panOrigin = useRef<{ x: number; y: number; offset: ZoomOffset } | null>(null);
  const pinchOrigin = useRef<{ distance: number; scale: number } | null>(null);
  const ignoreCloseUntil = useRef(0);
  scaleRef.current = scale;
  offsetRef.current = offset;

  const measure = useCallback(() => {
    const stage = stageRef.current;
    const image = imageRef.current;
    if (!stage || !image) return;
    sizes.current = {
      container: { width: stage.clientWidth, height: stage.clientHeight },
      image: { width: image.offsetWidth, height: image.offsetHeight },
    };
  }, []);

  const commit = useCallback((nextScale: number, nextOffset: ZoomOffset) => {
    measure();
    const clampedScale = clampZoomScale(nextScale);
    const clampedOffset = clampPan(
      nextOffset, clampedScale, sizes.current.container, sizes.current.image,
    );
    setScale(clampedScale);
    setOffset(clampedOffset);
  }, [measure]);

  const resetView = useCallback(() => {
    setScale(ZOOM_MIN);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    resetView();
    pointers.current.clear();
    panOrigin.current = null;
    pinchOrigin.current = null;
    setPanning(false);
  }, [src, resetView]);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure();
      const current = offsetRef.current;
      const next = clampPan(current, scaleRef.current, sizes.current.container, sizes.current.image);
      if (next.x !== current.x || next.y !== current.y) setOffset(next);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => {
    const node = overlayRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
      if (delta === 0) return;
      commit(nextZoomScale(scaleRef.current, -delta), offsetRef.current);
    };
    const onTouchMove = (event: TouchEvent) => {
      event.preventDefault();
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchmove", onTouchMove);
    };
  }, [commit]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        commit(nextZoomScale(scaleRef.current, 1), offsetRef.current);
        return;
      }
      if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        commit(nextZoomScale(scaleRef.current, -1), offsetRef.current);
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        resetView();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [commit, onClose, resetView]);

  function capturePointer(target: HTMLDivElement, pointerId: number): void {
    if (typeof target.setPointerCapture !== "function") return;
    try { target.setPointerCapture(pointerId); } catch { /* 测试环境或不支持捕获 */ }
  }

  function releasePointer(target: HTMLDivElement, pointerId: number): void {
    if (typeof target.releasePointerCapture !== "function") return;
    try { target.releasePointerCapture(pointerId); } catch { /* 已释放或不支持 */ }
  }

  function markInteracted(): void {
    ignoreCloseUntil.current = Date.now() + CLOSE_SUPPRESS_MS;
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    capturePointer(event.currentTarget, event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2) {
      const [first, second] = [...pointers.current.values()];
      pinchOrigin.current = {
        distance: distanceBetween(first, second),
        scale: scaleRef.current,
      };
      panOrigin.current = null;
      setPanning(false);
      return;
    }
    if (scaleRef.current > ZOOM_MIN) {
      panOrigin.current = { x: event.clientX, y: event.clientY, offset: offsetRef.current };
      setPanning(true);
    }
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2 && pinchOrigin.current) {
      const [first, second] = [...pointers.current.values()];
      const dist = distanceBetween(first, second);
      if (pinchOrigin.current.distance > 0) {
        markInteracted();
        commit(
          pinchOrigin.current.scale * (dist / pinchOrigin.current.distance),
          offsetRef.current,
        );
      }
      return;
    }
    const origin = panOrigin.current;
    if (!origin || scaleRef.current <= ZOOM_MIN) return;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (Math.hypot(dx, dy) > PAN_THRESHOLD_PX) markInteracted();
    commit(scaleRef.current, { x: origin.offset.x + dx, y: origin.offset.y + dy });
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>): void {
    pointers.current.delete(event.pointerId);
    releasePointer(event.currentTarget, event.pointerId);
    if (pointers.current.size < 2) pinchOrigin.current = null;
    if (pointers.current.size === 1) {
      const remaining = [...pointers.current.values()][0];
      panOrigin.current = {
        x: remaining.x, y: remaining.y, offset: offsetRef.current,
      };
      setPanning(scaleRef.current > ZOOM_MIN);
      return;
    }
    panOrigin.current = null;
    setPanning(false);
  }

  function handleDoubleClick(event: MouseEvent<HTMLDivElement>): void {
    event.preventDefault();
    const next = scaleRef.current > ZOOM_MIN ? ZOOM_MIN : DOUBLE_ZOOM;
    commit(next, { x: 0, y: 0 });
  }

  const percent = Math.round(scale * 100);
  const atMin = scale <= ZOOM_MIN;
  const atMax = scale >= ZOOM_MAX;
  const zoomed = scale > ZOOM_MIN;
  const stageClass = `relay-preview-stage${zoomed ? " is-zoomed" : ""}${panning ? " is-panning" : ""}`;

  return (
    <div
      ref={overlayRef}
      className="relay-preview-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        if (Date.now() < ignoreCloseUntil.current) return;
        onClose();
      }}
    >
      <div
        className="relay-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="relay-preview-title"
      >
        <div
          ref={stageRef}
          className={stageClass}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={handleDoubleClick}
        >
          <img
            ref={imageRef}
            className="relay-preview-image"
            src={src}
            alt={filename}
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            onLoad={measure}
            style={{ transform: previewTransform(scale, offset) }}
          />
        </div>
        <p id="relay-preview-title" className="relay-preview-name">{filename}</p>
        <div className="relay-actions">
          <button type="button" aria-label={t("放大")} disabled={atMax}
            onClick={() => commit(nextZoomScale(scale, 1), offset)}>
            <Icon name="plus" size={16} />{t("放大")}
          </button>
          <button type="button" aria-label={t("缩小")} disabled={atMin}
            onClick={() => commit(nextZoomScale(scale, -1), offset)}>
            <Icon name="minus" size={16} />{t("缩小")}
          </button>
          <button type="button" aria-label={t("还原")} disabled={atMin}
            onClick={resetView}>
            <Icon name="refresh" size={16} />{t("还原")}
          </button>
          <span className="relay-preview-scale" aria-live="polite">
            {t("{percent}%", { percent })}
          </span>
          <button type="button" className="primary" disabled={busy} onClick={onCopy}>
            <Icon name="copy" size={16} />{t(" 复制图片")}
          </button>
          <button type="button" disabled={busy} onClick={onDownload}>
            <Icon name="download" size={16} />{t(" 下载")}
          </button>
          <button type="button" ref={closeRef} onClick={onClose} aria-label={t("关闭")}>
            <Icon name="close" size={16} />{t("关闭")}
          </button>
        </div>
      </div>
    </div>
  );
}
