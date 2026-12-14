import React, { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AppWindow,
  Check,
  Loader2,
  Monitor,
  MonitorUp,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { isTauriEnv } from "../hooks/useTauriApi";
import type { CaptureSource, ScreenShareOptions } from "../types/protocol";

interface ScreenShareModalProps {
  open: boolean;
  onClose: () => void;
  onStart: (options: ScreenShareOptions) => Promise<void> | void;
}

type PresetId = "qhd2k" | "cinema60" | "ultra60" | "text";

const RESOLUTIONS = [
  { label: "720p", width: 1280, height: 720 },
  { label: "1080p", width: 1920, height: 1080 },
  { label: "2K QHD", width: 2560, height: 1440 },
] as const;

const FPS_OPTIONS = [15, 30, 60] as const;

const PRESETS: Array<{
  id: PresetId;
  emoji: string;
  title: string;
  subtitle: string;
  width: number;
  height: number;
  fps: number;
  maxBitrateKbps: number;
  quality: number;
  includeAudio: boolean;
}> = [
  {
    id: "qhd2k",
    emoji: "✨",
    title: "2K Ultra",
    subtitle: "2560×1440 · 30fps · Q88",
    width: 2560,
    height: 1440,
    fps: 30,
    maxBitrateKbps: 12000,
    quality: 88,
    includeAudio: true,
  },
  {
    id: "cinema60",
    emoji: "🎬",
    title: "Кино Full HD",
    subtitle: "1080p · 30fps · Q86",
    width: 1920,
    height: 1080,
    fps: 30,
    maxBitrateKbps: 8500,
    quality: 86,
    includeAudio: true,
  },
  {
    id: "ultra60",
    emoji: "🚀",
    title: "Ультра 60 FPS",
    subtitle: "1080p · 60fps · Q82",
    width: 1920,
    height: 1080,
    fps: 60,
    maxBitrateKbps: 10000,
    quality: 82,
    includeAudio: true,
  },
  {
    id: "text",
    emoji: "🖥️",
    title: "Чёткий текст",
    subtitle: "1080p · 15fps · Q90",
    width: 1920,
    height: 1080,
    fps: 15,
    maxBitrateKbps: 6000,
    quality: 90,
    includeAudio: false,
  },
];

export const ScreenShareModal: React.FC<ScreenShareModalProps> = ({
  open,
  onClose,
  onStart,
}) => {
  const tauri = isTauriEnv();
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [loadingSources, setLoadingSources] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [sourceTab, setSourceTab] = useState<"monitor" | "window">("monitor");
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);

  const [presetId, setPresetId] = useState<PresetId>("cinema60");
  const [width, setWidth] = useState(1920);
  const [height, setHeight] = useState(1080);
  const [fps, setFps] = useState(30);
  const [maxBitrateKbps, setMaxBitrateKbps] = useState(8500);
  const [quality, setQuality] = useState(84);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [starting, setStarting] = useState(false);

  const fetchSources = useCallback(async () => {
    if (!tauri) return;
    setLoadingSources(true);
    setSourcesError(null);
    try {
      const list = await invoke<CaptureSource[]>("list_capture_sources");
      const safeList = Array.isArray(list) ? list : [];
      setSources(safeList);
      setSelectedSourceId((prev) => {
        if (prev && safeList.some((s) => s.id === prev)) return prev;
        const firstMonitor = safeList.find((s) => s.source_type === "monitor");
        return firstMonitor?.id ?? safeList[0]?.id ?? null;
      });
    } catch (err) {
      setSourcesError(
        err instanceof Error
          ? err.message
          : "Не удалось получить список экранов и окон"
      );
    } finally {
      setLoadingSources(false);
    }
  }, [tauri]);

  useEffect(() => {
    if (!open) return;
    if (tauri) {
      void fetchSources();
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !starting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, starting, onClose, tauri, fetchSources]);

  const monitors = useMemo(
    () => sources.filter((s) => s.source_type === "monitor"),
    [sources]
  );
  const windows = useMemo(
    () => sources.filter((s) => s.source_type === "window"),
    [sources]
  );
  const visibleSources = sourceTab === "monitor" ? monitors : windows;
  const selectedSource =
    sources.find((s) => s.id === selectedSourceId) ?? null;

  if (!open) return null;

  const applyPreset = (id: PresetId) => {
    const p = PRESETS.find((item) => item.id === id);
    if (!p) return;
    setPresetId(id);
    setWidth(p.width);
    setHeight(p.height);
    setFps(p.fps);
    setMaxBitrateKbps(p.maxBitrateKbps);
    setQuality(p.quality);
    setIncludeAudio(p.includeAudio);
  };

  const handleStartNative = async () => {
    setStarting(true);
    try {
      await onStart({
        width,
        height,
        fps,
        maxBitrateKbps,
        includeAudio,
        quality,
        sourceId: selectedSource?.id,
        sourceType: selectedSource?.source_type,
        useBrowserPicker: !tauri,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  const handleStartBrowserPicker = async () => {
    setStarting(true);
    try {
      await onStart({
        width,
        height,
        fps,
        maxBitrateKbps,
        includeAudio,
        quality,
        useBrowserPicker: true,
      });
      onClose();
    } finally {
      setStarting(false);
    }
  };

  const qualityPct = `${Math.round(((quality - 60) / (92 - 60)) * 100)}%`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-md"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !starting) onClose();
      }}
    >
      <div className="glass-panel glow-border w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-modal-in">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl velvet-gradient flex items-center justify-center shadow-lg">
              <MonitorUp className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>Демонстрация экрана VelvetSync</span>
                {tauri && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold accent-pill">
                    Native Capture
                  </span>
                )}
              </h2>
              <p className="text-xs text-zinc-400">
                Выберите экран или окно прямо здесь — без системных окон браузера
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

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1 min-h-0">
          {/* Capture Sources Picker (Tauri Native) */}
          {tauri && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex items-center p-1 rounded-2xl bg-black/35 border border-white/[0.08] gap-1">
                  <button
                    type="button"
                    onClick={() => setSourceTab("monitor")}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                      sourceTab === "monitor"
                        ? "accent-pill-active"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span>Экраны ({monitors.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceTab("window")}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                      sourceTab === "window"
                        ? "accent-pill-active"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    <AppWindow className="w-3.5 h-3.5" />
                    <span>Окна ({windows.length})</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void fetchSources()}
                  disabled={loadingSources}
                  className="glass-btn px-3 py-1.5 text-xs rounded-xl"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loadingSources ? "animate-spin" : ""}`}
                  />
                  <span>Обновить превью</span>
                </button>
              </div>

              {loadingSources && sources.length === 0 ? (
                <div className="py-10 flex flex-col items-center justify-center gap-2.5 text-xs text-zinc-400 glass-card">
                  <Loader2 className="w-6 h-6 animate-spin accent-text" />
                  <span>Захват живых миниатюр экранов и окон...</span>
                </div>
              ) : sourcesError ? (
                <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-200 flex items-center justify-between gap-3">
                  <span>{sourcesError}</span>
                  <button
                    type="button"
                    onClick={() => void fetchSources()}
                    className="glass-btn px-3 py-1.5 text-xs shrink-0"
                  >
                    Повторить
                  </button>
                </div>
              ) : visibleSources.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-400 glass-card">
                  {sourceTab === "monitor"
                    ? "Экраны не найдены. Нажмите «Обновить превью»."
                    : "Открытые окна не найдены. Попробуйте вкладку «Экраны»."}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-60 overflow-y-auto pr-1">
                  {visibleSources.map((src) => {
                    const active = src.id === selectedSourceId;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        onClick={() => setSelectedSourceId(src.id)}
                        className={`group liquid-sheen text-left rounded-2xl overflow-hidden border transition-all duration-150 ${
                          active
                            ? "glow-border bg-white/[0.08] scale-[1.01]"
                            : "border-white/[0.09] bg-black/35 hover:border-white/25 hover:bg-white/[0.05]"
                        }`}
                      >
                        <div className="relative aspect-video bg-[#080A0F] overflow-hidden">
                          {src.thumbnail_b64 && src.thumbnail_b64.trim().length > 0 ? (
                            <img
                              src={`data:image/jpeg;base64,${src.thumbnail_b64}`}
                              alt={src.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-white/[0.06] via-white/[0.02] to-black/60">
                              <div className="w-10 h-10 rounded-xl bg-white/[0.07] border border-white/[0.12] flex items-center justify-center text-zinc-300 shadow-inner">
                                {src.source_type === "monitor" ? (
                                  <Monitor className="w-5 h-5 accent-text" />
                                ) : (
                                  <AppWindow className="w-5 h-5 accent-text" />
                                )}
                              </div>
                              <span className="text-[10px] font-medium text-zinc-400">
                                {src.source_type === "monitor"
                                  ? "Экран"
                                  : "Окно"}
                              </span>
                            </div>
                          )}
                          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/75 text-[10px] font-mono text-zinc-200 border border-white/10">
                            {src.width}×{src.height}
                          </span>
                          {active && (
                            <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full velvet-gradient flex items-center justify-center shadow">
                              <Check className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        <div className="px-2.5 py-2">
                          <div className="text-xs font-semibold text-white truncate">
                            {src.name}
                          </div>
                          <div className="text-[10px] text-zinc-400 mt-0.5">
                            {src.source_type === "monitor" ? "Экран" : "Окно"}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Quick Presets */}
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300 mb-2.5">
              <Sparkles className="w-3.5 h-3.5 accent-text" />
              <span>Быстрые пресеты качества</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {PRESETS.map((p) => {
                const active = presetId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className={`liquid-sheen text-left rounded-2xl p-3 border transition-all ${
                      active
                        ? "accent-pill-active"
                        : "bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]"
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-white">
                      <span>{p.emoji}</span>
                      <span>{p.title}</span>
                    </div>
                    <div className="text-[11px] text-zinc-300/80 mt-1">
                      {p.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* JPEG Quality Slider + WASAPI Audio Toggle */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-2xl p-3.5 bg-white/[0.04] border border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
                  <SlidersHorizontal className="w-3.5 h-3.5 accent-text" />
                  <span>Качество кадра (JPEG)</span>
                </span>
                <span className="font-mono font-semibold accent-text">
                  {quality}%
                </span>
              </div>
              <input
                type="range"
                min={60}
                max={92}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                style={{ "--slider-pct": qualityPct } as React.CSSProperties}
                className="velvet-slider w-full"
              />
              <div className="flex items-center justify-between text-[10px] text-zinc-400">
                <span>60% · Быстрее</span>
                <span>{width}×{height} · {fps} FPS</span>
                <span>92% · Чётче</span>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.07]">
                <span className="text-[11px] font-medium text-zinc-300">
                  Разрешение
                </span>
                <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-black/35 border border-white/[0.08]">
                  {RESOLUTIONS.map((res) => {
                    const activeRes =
                      width === res.width && height === res.height;
                    return (
                      <button
                        key={res.label}
                        type="button"
                        onClick={() => {
                          setWidth(res.width);
                          setHeight(res.height);
                        }}
                        className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold transition-all ${
                          activeRes
                            ? "accent-pill-active"
                            : "text-zinc-400 hover:text-white"
                        }`}
                      >
                        {res.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.07]">
                <span className="text-[11px] font-medium text-zinc-300">
                  Частота кадров (FPS)
                </span>
                <div className="inline-flex items-center gap-1 p-0.5 rounded-xl bg-black/35 border border-white/[0.08]">
                  {FPS_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setFps(opt)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold transition-all ${
                        fps === opt
                          ? "accent-pill-active"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setIncludeAudio((v) => !v)}
                className={`flex items-center justify-between gap-3 rounded-2xl p-3.5 border transition-all text-left flex-1 ${
                  includeAudio
                    ? "accent-pill-active"
                    : "bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      includeAudio
                        ? "velvet-gradient"
                        : "bg-white/5 text-zinc-400"
                    }`}
                  >
                    {includeAudio ? (
                      <Volume2 className="w-4 h-4" />
                    ) : (
                      <VolumeX className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">
                      🔊 Передавать системный звук (WASAPI)
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      Звук фильмов, игр и музыки в реальном времени
                    </div>
                  </div>
                </div>

                <div
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    includeAudio ? "velvet-gradient" : "bg-white/15"
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      includeAudio ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </div>
              </button>

              {includeAudio && (
                <div className="px-3 py-1.5 rounded-xl bg-emerald-500/12 border border-emerald-500/30 text-[11px] font-medium text-emerald-200 flex items-center gap-1.5">
                  <span>🛡️ Анти-эхо активно (голос друзей исключён)</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/[0.08] flex items-center justify-between gap-3 flex-wrap shrink-0 bg-black/20">
          <button
            type="button"
            disabled={starting}
            onClick={() => void handleStartBrowserPicker()}
            className="text-[11px] text-zinc-400 hover:text-zinc-200 underline underline-offset-4 transition-colors disabled:opacity-40"
          >
            Или выбрать через окно браузера
          </button>

          <div className="flex items-center gap-2.5">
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
              onClick={() => void handleStartNative()}
              disabled={starting || (tauri && !selectedSource && sources.length > 0)}
              className="velvet-btn liquid-sheen px-5 py-2.5"
            >
              {starting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Zap className="w-4 h-4" />
              )}
              <span>
                {starting
                  ? "Запуск трансляции..."
                  : selectedSource
                    ? `Стримить: ${selectedSource.name.slice(0, 22)}`
                    : "Начать демонстрацию"}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
