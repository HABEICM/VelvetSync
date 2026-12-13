import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Loader2,
  Move,
  RotateCcw,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

interface AvatarCropModalProps {
  open: boolean;
  file: File | null;
  onClose: () => void;
  onConfirm: (dataUrl: string) => Promise<void> | void;
}

const PREVIEW_SIZE = 240;
const OUTPUT_SIZE = 192;

export const AvatarCropModal: React.FC<AvatarCropModalProps> = ({
  open,
  file,
  onClose,
  onConfirm,
}) => {
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const imgElRef = useRef<HTMLImageElement | null>(null);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
  } | null>(null);

  // Load selected file into data URL and Image element
  useEffect(() => {
    if (!open || !file) {
      setImgSrc(null);
      setImgSize(null);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setLoadError(null);

    const reader = new FileReader();
    reader.onerror = () => {
      if (!cancelled) setLoadError("Не удалось прочитать файл изображения");
    };
    reader.onload = () => {
      if (cancelled) return;
      const src = String(reader.result);
      const img = new Image();
      img.onerror = () => {
        if (!cancelled) setLoadError("Неподдерживаемый формат изображения");
      };
      img.onload = () => {
        if (cancelled) return;
        imgElRef.current = img;
        setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
        setImgSrc(src);
      };
      img.src = src;
    };
    reader.readAsDataURL(file);

    return () => {
      cancelled = true;
    };
  }, [open, file]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, saving, onClose]);

  const computeBaseScale = useCallback(() => {
    if (!imgSize) return 1;
    const isRotated = rotation % 180 !== 0;
    const effW = isRotated ? imgSize.h : imgSize.w;
    const effH = isRotated ? imgSize.w : imgSize.h;
    const minSide = Math.min(effW, effH);
    return minSide > 0 ? PREVIEW_SIZE / minSide : 1;
  }, [imgSize, rotation]);

  const clampPan = useCallback(
    (nextX: number, nextY: number, nextZoom: number, nextRot: number) => {
      if (!imgSize) return { x: 0, y: 0 };
      const isRotated = nextRot % 180 !== 0;
      const effW = isRotated ? imgSize.h : imgSize.w;
      const effH = isRotated ? imgSize.w : imgSize.h;
      const minSide = Math.min(effW, effH);
      const baseScale = minSide > 0 ? PREVIEW_SIZE / minSide : 1;
      const drawnW = effW * baseScale * nextZoom;
      const drawnH = effH * baseScale * nextZoom;
      const maxX = Math.max(0, (drawnW - PREVIEW_SIZE) / 2);
      const maxY = Math.max(0, (drawnH - PREVIEW_SIZE) / 2);
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [imgSize]
  );

  const handleZoomChange = (nextZoom: number) => {
    const clamped = Math.max(1, Math.min(3, Math.round(nextZoom * 100) / 100));
    setZoom(clamped);
    setPan((prev) => clampPan(prev.x, prev.y, clamped, rotation));
  };

  const handleRotate = () => {
    const nextRot = (rotation + 90) % 360;
    setRotation(nextRot);
    setPan((prev) => clampPan(prev.x, prev.y, zoom, nextRot));
  };

  const handleReset = () => {
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!imgSrc) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    setPan(
      clampPan(
        dragStartRef.current.panX + dx,
        dragStartRef.current.panY + dy,
        zoom,
        rotation
      )
    );
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if already released
      }
      setDragging(false);
      dragStartRef.current = null;
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = -e.deltaY * 0.0018;
    handleZoomChange(zoom + delta);
  };

  const handleConfirm = async () => {
    const img = imgElRef.current;
    if (!img || !imgSize) return;
    setSaving(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas недоступен");

      const ratio = OUTPUT_SIZE / PREVIEW_SIZE;
      const baseScale = computeBaseScale();
      const totalScale = baseScale * zoom * ratio;

      ctx.save();
      ctx.fillStyle = "#0B0D12";
      ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);

      // Clip to exact circle
      ctx.beginPath();
      ctx.arc(
        OUTPUT_SIZE / 2,
        OUTPUT_SIZE / 2,
        OUTPUT_SIZE / 2,
        0,
        Math.PI * 2
      );
      ctx.closePath();
      ctx.clip();

      ctx.translate(
        OUTPUT_SIZE / 2 + pan.x * ratio,
        OUTPUT_SIZE / 2 + pan.y * ratio
      );
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.scale(totalScale, totalScale);
      ctx.drawImage(img, -imgSize.w / 2, -imgSize.h / 2, imgSize.w, imgSize.h);
      ctx.restore();

      const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
      await onConfirm(dataUrl);
      onClose();
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Не удалось сохранить аватар"
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const baseScale = computeBaseScale();
  const zoomPct = ((zoom - 1) / 2) * 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="glass-panel glow-border rounded-3xl w-full max-w-md p-6 animate-modal-in space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-white/[0.08]">
          <div>
            <h2 className="text-base font-bold text-white">
              Редактор аватара
            </h2>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Перетащите фото, приблизьте колёсиком или поверните на 90°
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Interactive 240x240 Circular Preview */}
        <div className="flex flex-col items-center gap-3">
          {loadError ? (
            <div className="w-[240px] h-[240px] rounded-full bg-[#0F1219] border border-[#FF4D4D]/40 flex items-center justify-center p-6 text-center text-xs text-red-300">
              {loadError}
            </div>
          ) : !imgSrc || !imgSize ? (
            <div className="w-[240px] h-[240px] rounded-full bg-[#0F1219] border border-white/10 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin accent-text" />
            </div>
          ) : (
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onWheel={handleWheel}
              className={`relative w-[240px] h-[240px] rounded-full overflow-hidden bg-[#0B0D12] select-none touch-none ring-2 ring-[var(--accent-border)] shadow-[0_0_36px_-10px_var(--accent-glow)] ${
                dragging ? "cursor-grabbing" : "cursor-grab"
              }`}
              style={{ width: PREVIEW_SIZE, height: PREVIEW_SIZE }}
            >
              <img
                src={imgSrc}
                alt="Предпросмотр аватара"
                draggable={false}
                className="pointer-events-none select-none max-w-none absolute left-1/2 top-1/2 origin-center"
                style={{
                  width: imgSize.w,
                  height: imgSize.h,
                  transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${
                    baseScale * zoom
                  })`,
                }}
              />

              {/* Subtle inner guide ring & drag crosshair */}
              <div className="pointer-events-none absolute inset-0 rounded-full ring-1 ring-inset ring-white/25" />
              {dragging && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-full h-px bg-white/15" />
                  <div className="h-full w-px bg-white/15 absolute" />
                </div>
              )}
            </div>
          )}

          <div className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Move className="w-3.5 h-3.5 accent-text" />
            <span>Тяните мышью для кадрирования · Колёсико — масштаб</span>
          </div>
        </div>

        {/* Zoom & Rotate Controls */}
        <div className="rounded-2xl p-3.5 bg-[#0F1219] border border-white/[0.08] space-y-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => handleZoomChange(zoom - 0.15)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
              title="Отдалить"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <input
              type="range"
              min={1}
              max={3}
              step={0.01}
              value={zoom}
              onChange={(e) => handleZoomChange(Number(e.target.value))}
              className="velvet-slider flex-1"
              style={
                {
                  "--slider-pct": `${zoomPct}%`,
                } as React.CSSProperties
              }
              aria-label="Масштаб аватара"
            />
            <button
              type="button"
              onClick={() => handleZoomChange(zoom + 0.15)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
              title="Приблизить"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <span className="text-xs font-mono text-zinc-300 w-10 text-right shrink-0">
              {zoom.toFixed(1)}x
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={handleRotate}
              className="glass-btn px-3 py-1.5 text-xs rounded-xl"
            >
              <RotateCw className="w-3.5 h-3.5 accent-text" />
              <span>Повернуть 90°</span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              className="glass-btn px-3 py-1.5 text-xs rounded-xl text-zinc-400 hover:text-white"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Сбросить</span>
            </button>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="glass-btn px-4 py-2 text-xs rounded-xl"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving || !imgSrc || !imgSize}
            onClick={() => void handleConfirm()}
            className="velvet-btn px-5 py-2 text-xs rounded-xl"
          >
            {saving ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Сохранение...</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Сохранить аватар</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
