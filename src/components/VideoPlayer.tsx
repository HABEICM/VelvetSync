import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Hls from "hls.js";
import {
  ExternalLink,
  Film,
  Gauge,
  Globe,
  Link2,
  Loader2,
  Maximize,
  Minimize,
  Monitor,
  MonitorUp,
  Pause,
  Play,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  computeExpectedPosition,
  useRoomStore,
} from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomSocket } from "../hooks/useRoomSocket";
import {
  closeCinemaBrowser,
  controlCinemaBrowser,
  openCinemaBrowser,
  resolveMedia,
} from "../hooks/useTauriApi";
import type { UseWebRTCReturn } from "../hooks/useWebRTC";
import type { MediaQuality } from "../types/protocol";

interface VideoPlayerProps {
  webrtc: UseWebRTCReturn;
  onOpenScreenShare: () => void;
}

type SinkableMediaElement = HTMLMediaElement & {
  setSinkId?: (id: string) => Promise<void>;
};

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const QUICK_REACTIONS = ["🔥", "😂", "😱", "💀", "❤️", "🍿", "👑", "👏"];
const PAUSE_PRESETS = [
  "🍿 Отошёл за попкорном",
  "☕ Пошёл за чаем",
  "📞 Секунду, звонят",
  "⚡ Скоро вернусь",
];

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function buildProxyUrl(serverWsUrl: string, targetUrl: string): string {
  try {
    const httpBase = serverWsUrl
      .replace(/^wss:\/\//i, "https://")
      .replace(/^ws:\/\//i, "http://");
    const origin = new URL(httpBase).origin;
    return `${origin}/proxy?url=${encodeURIComponent(targetUrl)}`;
  } catch {
    return targetUrl;
  }
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  webrtc,
  onOpenScreenShare,
}) => {
  const media = useRoomStore((s) => s.media);
  const reactions = useRoomStore((s) => s.reactions);
  const lastPauseReason = useRoomStore((s) => s.lastPauseReason);
  const serverUrl = useRoomStore((s) => s.serverUrl);
  const clockOffsetMs = useRoomStore((s) => s.clockOffsetMs);
  const lastSyncEventId = useRoomStore((s) => s.lastSyncEventId);
  const pushToast = useRoomStore((s) => s.pushToast);

  const masterMediaVolume = useSettingsStore((s) => s.masterMediaVolume);
  const setMasterMediaVolume = useSettingsStore((s) => s.setMasterMediaVolume);
  const screenShareVolume = useSettingsStore((s) => s.screenShareVolume);
  const setScreenShareVolume = useSettingsStore((s) => s.setScreenShareVolume);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const deafened = useSettingsStore((s) => s.deafened);

  const { sendMediaLoad, sendMediaControl, sendReaction } = useRoomSocket();

  const [urlInput, setUrlInput] = useState("");
  const [resolving, setResolving] = useState(false);
  const [cinemaBrowserOpen, setCinemaBrowserOpen] = useState(false);

  // Screen share view state
  const availableScreens = useMemo(() => {
    const list: Array<{
      id: string;
      label: string;
      stream: MediaStream;
      isLocal: boolean;
    }> = [];
    for (const remote of Object.values(webrtc.remoteScreenStreams)) {
      list.push({
        id: remote.peerId,
        label: remote.nickname,
        stream: remote.stream,
        isLocal: false,
      });
    }
    if (webrtc.localScreenStream) {
      list.push({
        id: "local",
        label: "Ваш экран",
        stream: webrtc.localScreenStream,
        isLocal: true,
      });
    }
    return list;
  }, [webrtc.remoteScreenStreams, webrtc.localScreenStream]);

  const [activeScreenId, setActiveScreenId] = useState<string | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const screenContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (availableScreens.length === 0) {
      setActiveScreenId(null);
      return;
    }
    if (activeScreenId && !availableScreens.some((s) => s.id === activeScreenId)) {
      setActiveScreenId(availableScreens[0].id);
    } else if (!activeScreenId && !media.current) {
      const remoteFirst = availableScreens.find((s) => !s.isLocal);
      if (remoteFirst) setActiveScreenId(remoteFirst.id);
    }
  }, [availableScreens, activeScreenId, media.current]);

  const activeScreen =
    availableScreens.find((s) => s.id === activeScreenId) ?? null;

  useEffect(() => {
    const el = screenVideoRef.current;
    if (!el || !activeScreen) return;
    el.srcObject = activeScreen.stream;
    el.muted = activeScreen.isLocal || deafened;
    el.volume = activeScreen.isLocal || deafened ? 0 : screenShareVolume / 100;
    if (selectedSpeakerId) {
      void (el as SinkableMediaElement).setSinkId?.(selectedSpeakerId).catch(() => {});
    }
    el.play().catch(() => {});
  }, [activeScreen, screenShareVolume, deafened, selectedSpeakerId]);

  // Video player refs & state
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ytIframeRef = useRef<HTMLIFrameElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const suppressSyncUntilRef = useRef<number>(0);

  const [selectedQualityIdx, setSelectedQualityIdx] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreview, setSeekPreview] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState<"quality" | "speed" | "away" | null>(
    null
  );
  const [localMuted, setLocalMuted] = useState(false);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const item = media.current;

  const autoOpenedCinemaIdRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedQualityIdx(0);
    setOpenMenu(null);
    if (
      item &&
      item.source_type === "embed" &&
      !item.url.includes("youtube.com/embed/") &&
      !item.url.includes("youtube-nocookie.com/embed/") &&
      autoOpenedCinemaIdRef.current !== item.id
    ) {
      autoOpenedCinemaIdRef.current = item.id;
      void handleOpenCinemaBrowser(item.original_url, item.title);
    }
  }, [item?.id]);

  const activeQuality: MediaQuality | null =
    item && item.qualities.length > 0
      ? item.qualities[selectedQualityIdx] ?? item.qualities[0]
      : null;

  const rawPlayUrl = activeQuality?.url || item?.url || "";
  const activeSourceType =
    activeQuality?.source_type || item?.source_type || "direct";
  const isYoutubeEmbed =
    rawPlayUrl.includes("youtube-nocookie.com/embed/") ||
    rawPlayUrl.includes("youtube.com/embed/");
  const isEmbedMode = activeSourceType === "embed" || isYoutubeEmbed;

  const effectiveUrl = useMemo(() => {
    if (!rawPlayUrl || !item) return "";
    if (isEmbedMode) return rawPlayUrl;
    return item.needs_proxy ? buildProxyUrl(serverUrl, rawPlayUrl) : rawPlayUrl;
  }, [rawPlayUrl, item, isEmbedMode, serverUrl]);

  // Attach HLS or direct source to <video>
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !effectiveUrl || isEmbedMode || activeScreen) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    const preserveTime = video.currentTime > 0 ? video.currentTime : 0;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const applyInitialSync = () => {
      const state = useRoomStore.getState();
      const expected =
        preserveTime > 0 && state.media.current?.id === item?.id
          ? preserveTime
          : computeExpectedPosition(state.media, state.clockOffsetMs);
      suppressSyncUntilRef.current = Date.now() + 450;
      if (Number.isFinite(expected) && expected > 0) {
        try {
          video.currentTime = expected;
        } catch {
          // Ignore before metadata
        }
      }
      video.playbackRate = state.media.playback_rate || 1;
      if (state.media.is_playing) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    };

    if (activeSourceType === "hls" && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;
      hls.loadSource(effectiveUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        applyInitialSync();
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        }
      });
    } else {
      video.src = effectiveUrl;
      video.load();
      const onLoaded = () => applyInitialSync();
      video.addEventListener("loadedmetadata", onLoaded, { once: true });
      return () => {
        video.removeEventListener("loadedmetadata", onLoaded);
      };
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [effectiveUrl, activeSourceType, isEmbedMode, activeScreen, item?.id]);

  // Apply local volume, deafen, and speaker sinkId
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = localMuted || deafened;
    video.volume = localMuted || deafened ? 0 : masterMediaVolume / 100;
    if (selectedSpeakerId) {
      void (video as SinkableMediaElement)
        .setSinkId?.(selectedSpeakerId)
        .catch(() => {});
    }
  }, [masterMediaVolume, localMuted, deafened, selectedSpeakerId]);

  // React to remote sync events (video + cinema browser)
  useEffect(() => {
    const expected = computeExpectedPosition(media, clockOffsetMs);

    if (cinemaBrowserOpen) {
      void controlCinemaBrowser(
        media.is_playing ? "play" : "pause",
        expected
      ).catch(() => {});
    }

    const video = videoRef.current;
    if (!video || !item || isEmbedMode || activeScreen) return;

    suppressSyncUntilRef.current = Date.now() + 350;
    const targetRate = media.playback_rate || 1;

    if (Math.abs(video.playbackRate - targetRate) > 0.01) {
      video.playbackRate = targetRate;
    }

    if (
      Number.isFinite(expected) &&
      video.readyState >= 1 &&
      Math.abs(video.currentTime - expected) > 0.45
    ) {
      try {
        video.currentTime = expected;
      } catch {
        // Ignore
      }
    }

    if (media.is_playing && video.paused) {
      video.play().catch(() => {});
    } else if (!media.is_playing && !video.paused) {
      video.pause();
    }
  }, [
    lastSyncEventId,
    media,
    clockOffsetMs,
    item,
    isEmbedMode,
    activeScreen,
    cinemaBrowserOpen,
  ]);

  // Periodic gentle drift correction while playing
  useEffect(() => {
    if (!media.is_playing || !item || isEmbedMode || activeScreen) {
      return;
    }
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || video.readyState < 2 || isSeeking) return;
      const state = useRoomStore.getState();
      if (!state.media.is_playing) return;
      const expected = computeExpectedPosition(state.media, state.clockOffsetMs);
      if (Math.abs(video.currentTime - expected) > 1.0) {
        suppressSyncUntilRef.current = Date.now() + 350;
        video.currentTime = expected;
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [media.is_playing, item, isEmbedMode, activeScreen, isSeeking]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
    }
    hideControlsTimerRef.current = setTimeout(() => {
      if (useRoomStore.getState().media.is_playing) {
        setControlsVisible(false);
        setOpenMenu(null);
      }
    }, 3000);
  }, []);

  const handleLoadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;

    setResolving(true);
    try {
      const result = await resolveMedia(trimmed, "video");
      if (result.items.length === 0) {
        pushToast("Не удалось найти видео по этой ссылке", "warning");
        return;
      }
      sendMediaLoad(result.items[0], true);
      setActiveScreenId(null);
      setUrlInput("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка загрузки видео: ${msg}`, "error");
    } finally {
      setResolving(false);
    }
  };

  const handleOpenCinemaBrowser = async (targetUrl: string, title?: string) => {
    if (!targetUrl) return;
    try {
      await openCinemaBrowser(targetUrl, title);
      setCinemaBrowserOpen(true);
      pushToast("Встроенный кино-браузер открыт", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Не удалось открыть кино-браузер: ${msg}`, "error");
    }
  };

  const handleCloseCinemaBrowser = async () => {
    setCinemaBrowserOpen(false);
    await closeCinemaBrowser().catch(() => {});
  };

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video || !item) return;
    const pos = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const rate = video.playbackRate || 1;
    if (media.is_playing) {
      video.pause();
      sendMediaControl("pause", pos, rate);
    } else {
      video.play().catch(() => {});
      sendMediaControl("play", pos, rate);
    }
  };

  const handleAwayPause = (presetText: string) => {
    const video = videoRef.current;
    const pos = video && Number.isFinite(video.currentTime) ? video.currentTime : currentTime;
    const rate = video?.playbackRate || media.playback_rate || 1;
    video?.pause();
    setOpenMenu(null);
    sendMediaControl("pause", pos, rate, presetText);
  };

  const handleSeekCommit = (targetSec: number) => {
    const video = videoRef.current;
    if (!video || !item) return;
    suppressSyncUntilRef.current = Date.now() + 350;
    video.currentTime = targetSec;
    setCurrentTime(targetSec);
    setIsSeeking(false);
    sendMediaControl("seek", targetSec, video.playbackRate || 1);
  };

  const handleSpeedChange = (rate: number) => {
    const video = videoRef.current;
    if (!video || !item) return;
    suppressSyncUntilRef.current = Date.now() + 350;
    video.playbackRate = rate;
    setOpenMenu(null);
    sendMediaControl("rate", video.currentTime || 0, rate);
  };

  const toggleFullscreen = async (target: HTMLElement | null) => {
    if (!target) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const effectiveDuration = duration || item?.duration_sec || 0;
  const displayedTime = isSeeking ? seekPreview : currentTime;
  const seekPct =
    effectiveDuration > 0
      ? `${Math.min(100, (displayedTime / effectiveDuration) * 100)}%`
      : "0%";
  const volPct = `${localMuted || deafened ? 0 : masterMediaVolume}%`;
  const screenVolPct = `${deafened ? 0 : screenShareVolume}%`;

  const browserTargetUrl = urlInput.trim() || item?.original_url || "";

  const renderReactionsOverlay = () => (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
      {reactions.map((r) => (
        <div
          key={r.id}
          style={{ left: `${Math.min(88, Math.max(8, r.x))}%`, bottom: "16%" }}
          className="absolute -translate-x-1/2 flex flex-col items-center animate-reaction-float"
        >
          <span className="text-3xl drop-shadow-[0_4px_12px_rgba(0,0,0,0.75)]">
            {r.emoji}
          </span>
          <span className="mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#14161B]/90 border border-white/10 text-zinc-200 whitespace-nowrap shadow">
            {r.nickname}
          </span>
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3">
      {/* Top Sleek URL Bar */}
      <form
        onSubmit={handleLoadUrl}
        className="glass-panel rounded-2xl p-2 flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Link2 className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Вставьте ссылку (YouTube, VK Видео, Zona, LordFilm, Kinogo, .m3u8, .mp4)..."
            className="glass-input pl-10 pr-3 py-2 text-xs sm:text-sm rounded-xl"
          />
        </div>
        {browserTargetUrl && (
          <button
            type="button"
            onClick={() =>
              void handleOpenCinemaBrowser(browserTargetUrl, item?.title)
            }
            className="glass-btn px-3 py-2 text-xs rounded-xl shrink-0 border-[#FF4D4D]/30 hover:border-[#FF4D4D]/60 text-zinc-200"
            title="Открыть во встроенном кино-браузере (для Zona / LordFilm / Kinogo)"
          >
            <Globe className="w-3.5 h-3.5 text-[#FF6B4A]" />
            <span className="hidden lg:inline">Кино-браузер</span>
          </button>
        )}
        <button
          type="submit"
          disabled={resolving || !urlInput.trim()}
          className="velvet-btn px-4 py-2 text-xs sm:text-sm rounded-xl shrink-0"
        >
          {resolving ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Поиск...</span>
            </>
          ) : (
            <span>Загрузить</span>
          )}
        </button>
      </form>

      {/* Cinema Browser Active Banner */}
      {cinemaBrowserOpen && (
        <div className="glass-card border-[#F5A623]/40 bg-[#F5A623]/10 rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap animate-fade-slide-up">
          <div className="flex items-center gap-2.5 min-w-0">
            <Globe className="w-4 h-4 text-[#F5A623] shrink-0" />
            <span className="text-xs text-amber-100 leading-snug">
              Кино-браузер открыт — пауза и перемотка синхронизируются, либо
              нажмите «Показать окно друзьям» для трансляции со звуком!
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenScreenShare}
              className="velvet-btn px-3 py-1.5 text-xs rounded-xl"
            >
              <MonitorUp className="w-3.5 h-3.5" />
              <span>Показать окно друзьям</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCloseCinemaBrowser()}
              className="p-1.5 rounded-xl text-amber-200/80 hover:text-white hover:bg-white/10 transition-colors"
              title="Закрыть кино-браузер"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Screen Share Switcher Pills */}
      {availableScreens.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap px-1">
          {availableScreens.map((sc) => {
            const active = activeScreen?.id === sc.id;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => setActiveScreenId(active ? null : sc.id)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-all border ${
                  active
                    ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/60 text-white"
                    : "bg-[#1A1D24] border-white/10 text-zinc-300 hover:bg-[#222630]"
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-[#FF4D4D] animate-pulse" />
                <Monitor className="w-3.5 h-3.5" />
                <span>Экран: {sc.label}</span>
              </button>
            );
          })}
          {activeScreen && item && (
            <button
              type="button"
              onClick={() => setActiveScreenId(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-white/10 border border-white/15 text-zinc-200 hover:bg-white/15 transition-all"
            >
              <Film className="w-3.5 h-3.5" />
              <span>Вернуться к видео</span>
            </button>
          )}
        </div>
      )}

      {/* Main Stage */}
      {activeScreen ? (
        <div
          ref={screenContainerRef}
          className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-black border border-white/[0.08] shadow-lg group"
        >
          <video
            ref={screenVideoRef}
            autoPlay
            playsInline
            className="w-full h-full object-contain bg-black"
          />

          {renderReactionsOverlay()}

          {/* Top Live Badge */}
          <div className="absolute top-4 left-4 flex items-center gap-2 px-3 py-1.5 rounded-full glass-panel text-xs font-medium text-white">
            <span className="w-2 h-2 rounded-full bg-[#FF4D4D] animate-pulse" />
            <span>Демонстрация экрана · {activeScreen.label}</span>
          </div>

          {/* Bottom Screen Controls + Quick Reactions */}
          <div className="absolute bottom-4 left-4 right-4 glass-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap opacity-95 group-hover:opacity-100 transition-opacity">
            <div className="flex items-center gap-2.5">
              {!activeScreen.isLocal ? (
                <>
                  <Volume2 className="w-4 h-4 text-[#FF6B4A] shrink-0" />
                  <span className="text-xs text-zinc-300 hidden sm:inline">
                    Звук экрана
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={deafened ? 0 : screenShareVolume}
                    onChange={(e) => setScreenShareVolume(Number(e.target.value))}
                    style={{ "--slider-pct": screenVolPct } as React.CSSProperties}
                    className="velvet-slider w-24 sm:w-28"
                  />
                  <span className="text-[11px] font-mono text-zinc-400 w-8">
                    {deafened ? "0%" : `${screenShareVolume}%`}
                  </span>
                </>
              ) : (
                <span className="text-xs text-zinc-400">
                  Локальный предпросмотр (звук приглушён)
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              {QUICK_REACTIONS.slice(0, 6).map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => sendReaction(emoji)}
                  className="w-7 h-7 rounded-lg hover:bg-white/10 active:scale-90 transition-transform text-sm"
                  title="Отправить реакцию"
                >
                  {emoji}
                </button>
              ))}
              <button
                type="button"
                onClick={() => toggleFullscreen(screenContainerRef.current)}
                className="ml-1 p-2 rounded-xl text-zinc-200 hover:text-white hover:bg-white/10 transition-colors"
                title="На весь экран"
              >
                {isFullscreen ? (
                  <Minimize className="w-4 h-4" />
                ) : (
                  <Maximize className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      ) : !item ? (
        /* Empty Cinema State */
        <div className="relative flex-1 min-h-0 rounded-3xl glass-card border border-white/[0.08] flex flex-col items-center justify-center p-8 text-center overflow-hidden">
          {renderReactionsOverlay()}
          <div className="w-20 h-20 rounded-3xl bg-[#FF4D4D]/15 border border-[#FF4D4D]/30 flex items-center justify-center mb-4">
            <Film className="w-9 h-9 text-[#FF6B4A]" />
          </div>
          <h3 className="text-lg font-semibold text-white">
            Кинозал готов к просмотру
          </h3>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-md mt-1.5 leading-relaxed">
            Вставьте ссылку на YouTube, VK Видео, Zona, LordFilm, Kinogo, прямой
            .mp4 / .m3u8 — или запустите демонстрацию экрана.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onOpenScreenShare}
              className="glass-btn px-4 py-2.5 text-xs sm:text-sm border-white/15 hover:border-[#FF4D4D]/50"
            >
              <MonitorUp className="w-4 h-4 text-[#FF6B4A]" />
              <span>Показать экран участникам</span>
            </button>
          </div>
        </div>
      ) : isEmbedMode ? (
        /* Embed / YouTube IFrame View */
        <div className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-black border border-white/[0.08] shadow-lg flex flex-col">
          {renderReactionsOverlay()}

          <div className="glass-panel px-4 py-2.5 flex items-center justify-between gap-2.5 border-b border-white/[0.08] flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <ExternalLink className="w-4 h-4 text-[#F5A623] shrink-0" />
              <span className="text-xs text-zinc-200 truncate font-medium">
                {item.title}
              </span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() =>
                  void handleOpenCinemaBrowser(item.original_url, item.title)
                }
                className="velvet-btn px-3 py-1.5 text-xs rounded-xl shrink-0"
              >
                <Globe className="w-3.5 h-3.5" />
                <span>Открыть во встроенном кино-браузере</span>
              </button>
              <button
                type="button"
                onClick={onOpenScreenShare}
                className="glass-btn px-3 py-1.5 text-xs rounded-xl shrink-0"
              >
                <MonitorUp className="w-3.5 h-3.5 text-[#F5A623]" />
                <span>Экран</span>
              </button>
            </div>
          </div>

          {isYoutubeEmbed ? (
            <iframe
              ref={ytIframeRef}
              src={effectiveUrl}
              title={item.title}
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
              allowFullScreen
              className="w-full flex-1 border-0 bg-black"
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#0C0D10]">
              <div className="w-16 h-16 rounded-2xl bg-[#FF4D4D]/15 border border-[#FF4D4D]/30 flex items-center justify-center mb-4">
                <Globe className="w-8 h-8 text-[#FF6B4A]" />
              </div>
              <h3 className="text-lg font-semibold text-white max-w-lg">
                {item.title}
              </h3>
              <p className="text-xs sm:text-sm text-zinc-400 max-w-md mt-2 leading-relaxed">
                Этот сайт блокирует обычный iframe, поэтому VelvetSync открывает его в
                отдельном окне <strong className="text-zinc-200">Кино-браузера</strong> — там
                работают все сезоны, серии и плееры. Управляйте паузой для всех отсюда или
                покажите окно друзьям со звуком.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    void handleOpenCinemaBrowser(item.original_url, item.title)
                  }
                  className="velvet-btn px-5 py-2.5 text-sm rounded-xl"
                >
                  <Globe className="w-4 h-4" />
                  <span>Открыть окно Кино-браузера</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenScreenShare}
                  className="glass-btn px-4 py-2.5 text-sm rounded-xl border-white/15 hover:border-[#F5A623]/50"
                >
                  <MonitorUp className="w-4 h-4 text-[#F5A623]" />
                  <span>Показать окно друзьям со звуком</span>
                </button>
              </div>
              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void controlCinemaBrowser("play", 0);
                    sendMediaControl("play", 0, 1);
                  }}
                  className="glass-btn px-3.5 py-2 text-xs rounded-xl"
                >
                  <Play className="w-3.5 h-3.5 text-[#22C55E]" />
                  <span>Старт всем</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void controlCinemaBrowser("pause", 0);
                    sendMediaControl("pause", 0, 1);
                  }}
                  className="glass-btn px-3.5 py-2 text-xs rounded-xl"
                >
                  <Pause className="w-3.5 h-3.5 text-[#FF6B4A]" />
                  <span>Пауза всем</span>
                </button>
              </div>
            </div>
          )}

          {/* Compact sync & reaction strip at bottom of embed */}
          <div className="glass-panel px-3 py-1.5 border-t border-white/[0.07] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              {isYoutubeEmbed && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      ytIframeRef.current?.contentWindow?.postMessage(
                        JSON.stringify({ event: "command", func: "playVideo", args: [] }),
                        "*"
                      );
                      sendMediaControl("play", 0, 1);
                    }}
                    className="glass-btn px-2.5 py-1 text-[11px] rounded-lg"
                  >
                    <Play className="w-3 h-3 text-[#22C55E]" />
                    <span>Старт всем</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      ytIframeRef.current?.contentWindow?.postMessage(
                        JSON.stringify({ event: "command", func: "pauseVideo", args: [] }),
                        "*"
                      );
                      sendMediaControl("pause", 0, 1);
                    }}
                    className="glass-btn px-2.5 py-1 text-[11px] rounded-lg"
                  >
                    <Pause className="w-3 h-3 text-[#FF6B4A]" />
                    <span>Пауза всем</span>
                  </button>
                </>
              )}
              <span className="text-[11px] text-zinc-400 hidden sm:inline">Реакции зала:</span>
            </div>
            <div className="flex items-center gap-1">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => sendReaction(emoji)}
                  className="w-7 h-7 rounded-lg hover:bg-white/10 active:scale-90 transition-transform text-sm"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Synced HLS / HTML5 Video Player */
        <div
          ref={containerRef}
          onMouseMove={revealControls}
          onMouseLeave={() => {
            if (media.is_playing) {
              setControlsVisible(false);
              setOpenMenu(null);
            }
          }}
          className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-black border border-white/[0.08] shadow-lg select-none"
        >
          <video
            ref={videoRef}
            playsInline
            onClick={handleTogglePlay}
            onTimeUpdate={(e) => {
              if (!isSeeking) {
                setCurrentTime(e.currentTarget.currentTime);
              }
            }}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration || item.duration_sec || 0);
            }}
            onDurationChange={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) {
                setDuration(e.currentTarget.duration);
              }
            }}
            onEnded={() => {
              if (Date.now() > suppressSyncUntilRef.current && media.is_playing) {
                sendMediaControl("pause", effectiveDuration, media.playback_rate);
              }
            }}
            className="w-full h-full object-contain bg-black cursor-pointer"
          />

          {renderReactionsOverlay()}

          {/* Top Title & Pause Actor / Away Reason Badge */}
          <div
            className={`absolute top-0 inset-x-0 p-4 bg-gradient-to-b from-black/80 via-black/30 to-transparent flex items-start justify-between gap-3 transition-opacity duration-200 pointer-events-none ${
              controlsVisible || !media.is_playing ? "opacity-100" : "opacity-0"
            }`}
          >
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate drop-shadow">
                {item.title}
              </div>
              {item.artist && (
                <div className="text-xs text-zinc-300/80 truncate">
                  {item.artist}
                </div>
              )}
            </div>

            {!media.is_playing && (media.last_actor || lastPauseReason) && (
              <div className="shrink-0 px-3 py-1 rounded-full glass-panel border border-[#F5A623]/40 text-xs font-medium text-amber-200 flex items-center gap-1.5">
                <Pause className="w-3 h-3 text-[#F5A623]" />
                <span>
                  {lastPauseReason
                    ? `${media.last_actor ? `${media.last_actor}: ` : ""}${lastPauseReason}`
                    : `На паузе: ${media.last_actor}`}
                </span>
              </div>
            )}
          </div>

          {/* Center Play Indicator when Paused */}
          {!media.is_playing && (
            <button
              type="button"
              onClick={handleTogglePlay}
              className="absolute inset-0 m-auto w-16 h-16 rounded-full glass-panel glow-border flex items-center justify-center text-white hover:scale-105 transition-transform"
              aria-label="Воспроизвести"
            >
              <Play className="w-7 h-7 fill-white ml-0.5" />
            </button>
          )}

          {/* Bottom Custom Overlay Controls */}
          <div
            className={`absolute bottom-3 left-3 right-3 glass-panel rounded-2xl px-4 py-3 transition-all duration-200 z-30 ${
              controlsVisible || !media.is_playing
                ? "opacity-100 translate-y-0"
                : "opacity-0 translate-y-2 pointer-events-none"
            }`}
          >
            {/* Seekbar */}
            <div className="flex items-center gap-3 mb-2">
              <span className="text-[11px] font-mono text-zinc-300 w-11 text-right shrink-0">
                {formatTime(displayedTime)}
              </span>
              <input
                type="range"
                min={0}
                max={effectiveDuration || 100}
                step={0.1}
                value={Math.min(displayedTime, effectiveDuration || 100)}
                onMouseDown={() => {
                  setIsSeeking(true);
                  setSeekPreview(currentTime);
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSeekPreview(val);
                  if (!isSeeking) {
                    handleSeekCommit(val);
                  }
                }}
                onMouseUp={(e) =>
                  handleSeekCommit(Number((e.target as HTMLInputElement).value))
                }
                onTouchEnd={(e) =>
                  handleSeekCommit(Number((e.target as HTMLInputElement).value))
                }
                style={{ "--slider-pct": seekPct } as React.CSSProperties}
                className="velvet-slider flex-1"
              />
              <span className="text-[11px] font-mono text-zinc-400 w-11 shrink-0">
                {formatTime(effectiveDuration)}
              </span>
            </div>

            {/* Controls Row */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="p-2 rounded-xl bg-[#FF4D4D]/25 hover:bg-[#FF4D4D]/40 text-white border border-[#FF4D4D]/45 transition-colors"
                  title={media.is_playing ? "Пауза" : "Воспроизвести"}
                >
                  {media.is_playing ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 fill-white" />
                  )}
                </button>

                {/* Fun Pause Presets ("🍿 Отошёл") */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenMenu((m) => (m === "away" ? null : "away"))
                    }
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                      openMenu === "away"
                        ? "bg-[#F5A623]/20 border-[#F5A623]/50 text-amber-200"
                        : "bg-white/[0.06] border-white/10 text-zinc-200 hover:bg-white/[0.12]"
                    }`}
                    title="Поставить на паузу со статусом"
                  >
                    <span>🍿</span>
                    <span className="hidden sm:inline">Отошёл</span>
                  </button>

                  {openMenu === "away" && (
                    <div className="absolute bottom-full left-0 mb-2 w-56 glass-panel glow-border rounded-2xl p-1.5 space-y-1 z-40 animate-modal-in">
                      <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                        Пауза со статусом
                      </div>
                      {PAUSE_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => handleAwayPause(preset)}
                          className="w-full text-left px-2.5 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/10 hover:text-white transition-colors"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Local Volume */}
                <div className="flex items-center gap-1.5 ml-1">
                  <button
                    type="button"
                    onClick={() => setLocalMuted((m) => !m)}
                    className="p-1.5 rounded-xl text-zinc-300 hover:text-white hover:bg-white/10 transition-colors"
                    title="Громкость видео"
                  >
                    {localMuted || deafened || masterMediaVolume === 0 ? (
                      <VolumeX className="w-4 h-4 text-[#FF4D4D]" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={localMuted || deafened ? 0 : masterMediaVolume}
                    onChange={(e) => {
                      if (localMuted) setLocalMuted(false);
                      setMasterMediaVolume(Number(e.target.value));
                    }}
                    style={{ "--slider-pct": volPct } as React.CSSProperties}
                    className="velvet-slider w-16 sm:w-22"
                  />
                </div>
              </div>

              {/* Compact Live Reactions Bar */}
              <div className="hidden xl:flex items-center gap-0.5 px-2 py-0.5 rounded-xl bg-black/35 border border-white/[0.06]">
                {QUICK_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => sendReaction(emoji)}
                    className="w-7 h-7 rounded-lg hover:bg-white/10 hover:scale-115 active:scale-90 transition-transform text-sm"
                    title="Отправить реакцию"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 relative">
                {/* Speed Dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenMenu((m) => (m === "speed" ? null : "speed"))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-mono text-zinc-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 transition-colors"
                    title="Скорость воспроизведения"
                  >
                    <Gauge className="w-3.5 h-3.5 text-[#F5A623]" />
                    <span>{media.playback_rate}x</span>
                  </button>

                  {openMenu === "speed" && (
                    <div className="absolute bottom-full right-0 mb-2 glass-panel rounded-2xl p-1.5 w-28 space-y-0.5 z-40">
                      {SPEED_OPTIONS.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          onClick={() => handleSpeedChange(rate)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs font-mono transition-colors ${
                            media.playback_rate === rate
                              ? "bg-[#FF4D4D]/25 text-white"
                              : "text-zinc-300 hover:bg-white/10"
                          }`}
                        >
                          {rate}x
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Quality Dropdown */}
                {item.qualities.length > 1 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenMenu((m) => (m === "quality" ? null : "quality"))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium text-zinc-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 transition-colors"
                      title="Качество видео"
                    >
                      <Settings2 className="w-3.5 h-3.5 text-[#FF6B4A]" />
                      <span>{activeQuality?.label || "Авто"}</span>
                    </button>

                    {openMenu === "quality" && (
                      <div className="absolute bottom-full right-0 mb-2 glass-panel rounded-2xl p-1.5 w-36 max-h-48 overflow-y-auto space-y-0.5 z-40">
                        {item.qualities.map((q, idx) => (
                          <button
                            key={`${q.label}-${idx}`}
                            type="button"
                            onClick={() => {
                              setSelectedQualityIdx(idx);
                              setOpenMenu(null);
                            }}
                            className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs transition-colors ${
                              idx === selectedQualityIdx
                                ? "bg-[#FF4D4D]/25 text-white font-semibold"
                                : "text-zinc-300 hover:bg-white/10"
                            }`}
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Fullscreen */}
                <button
                  type="button"
                  onClick={() => toggleFullscreen(containerRef.current)}
                  className="p-2 rounded-xl text-zinc-200 hover:text-white hover:bg-white/10 transition-colors"
                  title="На весь экран"
                >
                  {isFullscreen ? (
                    <Minimize className="w-4 h-4" />
                  ) : (
                    <Maximize className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
