import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, Volume2, VolumeX, X } from "lucide-react";
import type { PeerInfo } from "../types/protocol";

interface UserVolumeMenuProps {
  peer: PeerInfo;
  x: number;
  y: number;
  volume: number;
  muted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onReset: () => void;
  onClose: () => void;
}

const MENU_WIDTH = 296;
const MENU_HEIGHT = 292;
const VOLUME_PRESETS = [50, 100, 150, 200];

export const UserVolumeMenu: React.FC<UserVolumeMenuProps> = ({
  peer,
  x,
  y,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  onReset,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const clampedX = Math.max(
    12,
    Math.min(
      x,
      (typeof window !== "undefined" ? window.innerWidth : 1280) -
        MENU_WIDTH -
        12
    )
  );
  const clampedY = Math.max(
    12,
    Math.min(
      y,
      (typeof window !== "undefined" ? window.innerHeight : 800) -
        MENU_HEIGHT -
        12
    )
  );

  const effectiveVol = muted ? 0 : volume;
  const sliderPct = `${(effectiveVol / 200) * 100}%`;
  const initials = (peer.nickname || "?").slice(0, 2).toUpperCase();

  const applyPreset = (preset: number) => {
    if (muted && preset > 0) {
      onToggleMute();
    }
    onVolumeChange(preset);
  };

  const handleSliderValue = (next: number) => {
    if (muted && next > 0) {
      onToggleMute();
    }
    onVolumeChange(next);
  };

  const menuContent = (
    <div
      ref={menuRef}
      style={{ left: clampedX, top: clampedY, width: MENU_WIDTH }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[9999] glass-panel glow-border rounded-2xl p-4 animate-modal-in select-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2.5 pb-3 border-b border-white/[0.08]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-md ring-1 ring-white/15"
            style={{ backgroundColor: peer.avatar_color || "#FF4D4D" }}
          >
            {peer.avatar_url ? (
              <img
                src={peer.avatar_url}
                alt={peer.nickname}
                className="w-full h-full object-cover rounded-full"
              />
            ) : (
              initials
            )}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">
              {peer.nickname}
            </div>
            <div className="text-[11px] text-zinc-400 truncate">
              {peer.status_text || "Индивидуальная громкость"}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
          aria-label="Закрыть"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Volume Slider */}
      <div className="mt-3.5 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="text-zinc-300 font-medium">
            Громкость пользователя
          </span>
          <span
            className={`font-mono font-semibold px-2 py-0.5 rounded-lg ${
              muted
                ? "bg-[#FF4D4D]/20 text-[#FF8585]"
                : volume > 100
                ? "bg-[#F5A623]/20 text-[#F5A623]"
                : "bg-white/10 text-zinc-100"
            }`}
          >
            {muted ? "Заглушен" : `${volume}%`}
          </span>
        </div>

        <div className="relative pt-1 pb-1">
          <input
            type="range"
            min={0}
            max={200}
            step={1}
            value={effectiveVol}
            onChange={(e) => handleSliderValue(Number(e.target.value))}
            onInput={(e) =>
              handleSliderValue(Number((e.target as HTMLInputElement).value))
            }
            style={{ "--slider-pct": sliderPct } as React.CSSProperties}
            className="velvet-slider w-full"
          />
          <div className="flex justify-between text-[10px] text-zinc-500 mt-1 px-0.5 font-mono">
            <span>0%</span>
            <span className="text-zinc-400">100%</span>
            <span>200%</span>
          </div>
        </div>

        {/* Quick Preset Buttons */}
        <div className="grid grid-cols-4 gap-1.5 pt-0.5">
          {VOLUME_PRESETS.map((preset) => {
            const active = !muted && volume === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => applyPreset(preset)}
                className={`py-1.5 rounded-xl text-[11px] font-mono font-semibold border transition-all ${
                  active
                    ? "accent-pill-active"
                    : "bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.1] hover:text-white"
                }`}
              >
                {preset}%
              </button>
            );
          })}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onToggleMute}
          className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium transition-all duration-150 border ${
            muted
              ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/45 text-red-200 hover:bg-[#FF4D4D]/30"
              : "bg-white/5 border-white/10 text-zinc-200 hover:bg-white/10 hover:text-white"
          }`}
        >
          {muted ? (
            <>
              <Volume2 className="w-3.5 h-3.5" />
              <span>Вкл. звук</span>
            </>
          ) : (
            <>
              <VolumeX className="w-3.5 h-3.5" />
              <span>Заглушить</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onReset}
          disabled={!muted && volume === 100}
          className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium bg-white/5 border border-white/10 text-zinc-200 hover:bg-white/10 hover:text-white transition-all duration-150 disabled:opacity-40 disabled:pointer-events-none"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Сбросить</span>
        </button>
      </div>
    </div>
  );

  if (typeof document === "undefined") {
    return menuContent;
  }

  return createPortal(menuContent, document.body);
};
