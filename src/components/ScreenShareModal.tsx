import React, { useEffect, useState } from "react";
import { MonitorUp, Volume2, VolumeX, X, Sparkles, Gauge, Tv, Film } from "lucide-react";
import type { ScreenShareOptions } from "../types/protocol";

interface ScreenShareModalProps {
  open: boolean;
  onClose: () => void;
  onStart: (options: ScreenShareOptions) => Promise<void> | void;
}

const RESOLUTIONS = [
  { id: "720p", label: "720p", desc: "HD · Экономия сети", width: 1280, height: 720 },
  { id: "1080p", label: "1080p", desc: "Full HD · Оптимально", width: 1920, height: 1080 },
  { id: "1440p", label: "1440p", desc: "2K QHD · Чёткий текст", width: 2560, height: 1440 },
  { id: "4k", label: "Исходное (4K)", desc: "Максимум деталей", width: 3840, height: 2160 },
] as const;

const FPS_OPTIONS = [15, 30, 60] as const;

const BITRATE_OPTIONS = [
  { label: "Стандарт", sub: "3 Мбит/с", kbps: 3000 },
  { label: "Высокое", sub: "6 Мбит/с", kbps: 6000 },
  { label: "Ультра", sub: "10 Мбит/с", kbps: 10000 },
] as const;

export const ScreenShareModal: React.FC<ScreenShareModalProps> = ({
  open,
  onClose,
  onStart,
}) => {
  const [resId, setResId] = useState<(typeof RESOLUTIONS)[number]["id"]>("1080p");
  const [fps, setFps] = useState<(typeof FPS_OPTIONS)[number]>(30);
  const [bitrateKbps, setBitrateKbps] = useState<number>(6000);
  const [includeAudio, setIncludeAudio] = useState<boolean>(true);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !starting) onClose();
    };
    window.addEventListener("keydown", onKey);
    const handleBrowserMoviePreset = async () => {
    setResId("1080p");
    setFps(60);
    setBitrateKbps(10000);
    setIncludeAudio(true);
    setStarting(true);
    try {
      await onStart({
        width: 1920,
        height: 1080,
        fps: 60,
        maxBitrateKbps: 10000,
        includeAudio: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return () => window.removeEventListener("keydown", onKey);
  }, [open, starting, onClose]);

  if (!open) return null;

  const handleStart = async () => {
    const res = RESOLUTIONS.find((r) => r.id === resId) ?? RESOLUTIONS[1];
    setStarting(true);
    try {
      await onStart({
        width: res.width,
        height: res.height,
        fps,
        maxBitrateKbps: bitrateKbps,
        includeAudio,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  const handleBrowserMoviePreset = async () => {
    setResId("1080p");
    setFps(60);
    setBitrateKbps(10000);
    setIncludeAudio(true);
    setStarting(true);
    try {
      await onStart({
        width: 1920,
        height: 1080,
        fps: 60,
        maxBitrateKbps: 10000,
        includeAudio: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !starting) onClose();
      }}
    >
      <div className="glass-panel glow-border rounded-3xl w-full max-w-lg p-6 animate-modal-in">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl velvet-gradient flex items-center justify-center shadow-md">
              <MonitorUp className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Демонстрация экрана
              </h2>
              <p className="text-xs text-zinc-400">
                Выберите качество трансляции для участников комнаты
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={starting}
            className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5">
          {/* 1-Click Browser Movie Stream Preset Banner */}
          <button
            type="button"
            disabled={starting}
            onClick={() => void handleBrowserMoviePreset()}
            className="w-full text-left rounded-2xl p-3.5 border transition-all duration-150 glow-border bg-white/[0.05] hover:bg-white/[0.09] active:scale-[0.98] disabled:opacity-50"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shrink-0 shadow-md mt-0.5">
                  <Film className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white leading-snug">
                    🎬 Смотрим фильм из браузера (1080p · 60 FPS · 10 Мбит/с · Звук ВКЛ)
                  </div>
                  <p className="text-[11px] text-zinc-300/90 mt-1 leading-relaxed">
                    Откройте фильм в Chrome/Edge (Zona, LordFilm и др.), выберите вкладку или весь экран и отметьте галочку звука
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded-xl text-[10px] font-bold velvet-gradient shrink-0">
                1 клик
              </span>
            </div>
          </button>

          {/* Resolution */}
          <div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-2.5">
              <Tv className="w-3.5 h-3.5 text-[#FF6B4A]" />
              <span>Разрешение</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {RESOLUTIONS.map((r) => {
                const active = r.id === resId;
                const handleBrowserMoviePreset = async () => {
    setResId("1080p");
    setFps(60);
    setBitrateKbps(10000);
    setIncludeAudio(true);
    setStarting(true);
    try {
      await onStart({
        width: 1920,
        height: 1080,
        fps: 60,
        maxBitrateKbps: 10000,
        includeAudio: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setResId(r.id)}
                    className={`text-left rounded-2xl p-3 transition-all duration-150 border ${
                      active
                        ? "bg-[#FF4D4D]/15 border-[#FF4D4D]/65"
                        : "bg-[#1A1D24] border-white/[0.07] hover:bg-[#222630]"
                    }`}
                  >
                    <div className="text-sm font-semibold text-white">
                      {r.label}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {r.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* FPS */}
          <div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-2.5">
              <Gauge className="w-3.5 h-3.5 text-[#F5A623]" />
              <span>Частота кадров</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {FPS_OPTIONS.map((value) => {
                const active = value === fps;
                const handleBrowserMoviePreset = async () => {
    setResId("1080p");
    setFps(60);
    setBitrateKbps(10000);
    setIncludeAudio(true);
    setStarting(true);
    try {
      await onStart({
        width: 1920,
        height: 1080,
        fps: 60,
        maxBitrateKbps: 10000,
        includeAudio: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setFps(value)}
                    className={`rounded-2xl py-2.5 text-sm font-semibold transition-all duration-150 border ${
                      active
                        ? "bg-[#F5A623]/15 border-[#F5A623]/65 text-white"
                        : "bg-[#1A1D24] border-white/[0.07] text-zinc-300 hover:bg-[#222630]"
                    }`}
                  >
                    {value} FPS
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bitrate / Quality */}
          <div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-2.5">
              <Sparkles className="w-3.5 h-3.5 text-[#FF6B4A]" />
              <span>Качество и битрейт</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {BITRATE_OPTIONS.map((b) => {
                const active = b.kbps === bitrateKbps;
                const handleBrowserMoviePreset = async () => {
    setResId("1080p");
    setFps(60);
    setBitrateKbps(10000);
    setIncludeAudio(true);
    setStarting(true);
    try {
      await onStart({
        width: 1920,
        height: 1080,
        fps: 60,
        maxBitrateKbps: 10000,
        includeAudio: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  return (
                  <button
                    key={b.kbps}
                    type="button"
                    onClick={() => setBitrateKbps(b.kbps)}
                    className={`rounded-2xl py-2.5 px-2 text-center transition-all duration-150 border ${
                      active
                        ? "bg-[#FF4D4D]/15 border-[#FF4D4D]/65 text-white"
                        : "bg-[#1A1D24] border-white/[0.07] text-zinc-300 hover:bg-[#222630]"
                    }`}
                  >
                    <div className="text-xs font-semibold">{b.label}</div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {b.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Audio Toggle */}
          <button
            type="button"
            onClick={() => setIncludeAudio((v) => !v)}
            className={`w-full flex items-center justify-between gap-3 rounded-2xl p-3.5 border transition-all duration-150 ${
              includeAudio
                ? "bg-[#FF4D4D]/12 border-[#FF4D4D]/45"
                : "bg-[#1A1D24] border-white/[0.07] hover:bg-[#222630]"
            }`}
          >
            <div className="flex items-center gap-3 text-left">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                  includeAudio
                    ? "bg-[#FF4D4D]/25 text-[#FF8066]"
                    : "bg-white/5 text-zinc-400"
                }`}
              >
                {includeAudio ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4" />
                )}
              </div>
              <div>
                <div className="text-sm font-medium text-white">
                  Передавать звук с экрана / приложения
                </div>
                <div className="text-[11px] text-zinc-400">
                  Участники услышат системный звук или звук выбранного окна
                </div>
              </div>
            </div>

            <div
              className={`w-11 h-6 rounded-full p-0.5 transition-colors duration-200 shrink-0 ${
                includeAudio ? "bg-[#FF4D4D]" : "bg-white/15"
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${
                  includeAudio ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </div>
          </button>
        </div>

        {/* Footer */}
        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={starting}
            className="glass-btn px-4 py-2.5"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={handleStart}
            disabled={starting}
            className="velvet-btn px-5 py-2.5"
          >
            <MonitorUp className="w-4 h-4" />
            <span>{starting ? "Запуск..." : "Начать демонстрацию"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
