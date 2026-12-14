import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import Hls from "hls.js";
import {
  Bookmark,
  CheckCircle2,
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
  RotateCw,
  Settings2,
  Star,
  Trash2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  computeExpectedPosition,
  useRoomStore,
} from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomSocket } from "../hooks/useRoomSocket";
import {
  closeCinemaWebview,
  controlCinemaBrowser,
  embedCinemaWebview,
  isTauriEnv,
  resizeCinemaWebview,
  resolveMedia,
} from "../hooks/useTauriApi";
import type { UseWebRTCReturn } from "../hooks/useWebRTC";
import type {
  CaptureSource,
  MediaQuality,
  NativeScreenFrame,
} from "../types/protocol";

interface VideoPlayerProps {
  webrtc: UseWebRTCReturn;
  onOpenScreenShare: () => void;
  hasOpenModal?: boolean;
}

type SinkableMediaElement = HTMLMediaElement & {
  setSinkId?: (id: string) => Promise<void>;
};

/* Minimal YouTube IFrame Player API typings */
interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getPlaybackRate: () => number;
  setPlaybackRate: (rate: number) => void;
  getPlayerState: () => number;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    el: HTMLElement | string,
    opts: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (ev: { target: YTPlayerInstance }) => void;
        onStateChange?: (ev: {
          target: YTPlayerInstance;
          data: number;
        }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState?: {
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    ENDED: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("No window"));
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      try {
        prevCallback?.();
      } catch {
        // Ignore previous callback errors
      }
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        reject(new Error("YouTube IFrame API недоступен"));
      }
    };

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        ytApiPromise = null;
        reject(new Error("Не удалось загрузить YouTube IFrame API"));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

function extractYoutubeVideoId(url: string): string | null {
  if (!url) return null;
  const patterns = [
    /(?:youtube-nocookie\.com|youtube\.com)\/embed\/([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = url.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const QUICK_REACTIONS = ["🔥", "😂", "😱", "💀", "❤️", "🍿", "👑", "👏"];
const SOUNDBOARD_ITEMS = [
  { id: "badumtss", emoji: "🥁", label: "Ба-дум-тсс" },
  { id: "applause", emoji: "👏", label: "Аплодисменты" },
  { id: "fanfare", emoji: "🎺", label: "Фанфары" },
  { id: "drama", emoji: "😱", label: "Драма" },
  { id: "airhorn", emoji: "📢", label: "Горн" },
  { id: "crickets", emoji: "🦗", label: "Сверчки" },
] as const;

interface BookmarkEntry {
  id: string;
  title: string;
  url: string;
  kind: "video" | "music";
  addedAt?: number;
}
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

function isMusicServiceUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes("spotify.com") ||
    lower.includes("music.yandex") ||
    lower.includes("vk.com/music") ||
    lower.includes("vk.ru/music") ||
    lower.includes("soundcloud.com")
  );
}

function isAudioOnlyMedia(
  item: { url?: string; original_url?: string } | null | undefined
): boolean {
  if (!item) return false;
  const url = (item.url || "").toLowerCase();
  const orig = (item.original_url || "").toLowerCase();
  if (url.includes("/api/audio-stream") || url.startsWith("lazy:")) {
    return true;
  }
  return (
    orig.includes("spotify") ||
    orig.includes("music.yandex") ||
    orig.includes("vk.com/music") ||
    orig.includes("vk.ru/music") ||
    orig.includes("soundcloud.com")
  );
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
  hasOpenModal = false,
}) => {
  const media = useRoomStore((s) => s.media);
  const peers = useRoomStore((s) => s.peers);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const readiness = useRoomStore((s) => s.readiness);
  const mediaRatings = useRoomStore((s) => s.mediaRatings);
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
  const screenAudioVolume = useSettingsStore((s) => s.screenAudioVolume);
  const setScreenAudioVolume = useSettingsStore((s) => s.setScreenAudioVolume);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const deafened = useSettingsStore((s) => s.deafened);
  const savePersonalRating = useSettingsStore((s) => s.savePersonalRating);
  const bookmarks = useSettingsStore(
    (s) =>
      (s as typeof s & { bookmarks?: BookmarkEntry[] }).bookmarks ?? []
  );
  const addBookmark = useSettingsStore(
    (s) =>
      (
        s as typeof s & {
          addBookmark?: (entry: {
            title: string;
            url: string;
            kind: "video" | "music";
          }) => void;
        }
      ).addBookmark
  );
  const removeBookmark = useSettingsStore(
    (s) =>
      (s as typeof s & { removeBookmark?: (id: string) => void }).removeBookmark
  );

  const socket = useRoomSocket();
  const {
    sendMediaLoad,
    sendMediaControl,
    sendReaction,
    sendMediaReady,
    sendRateMedia,
  } = socket;
  const sendSoundboard = (
    socket as typeof socket & {
      sendSoundboard?: (soundId: string) => boolean;
    }
  ).sendSoundboard;

  const [urlInput, setUrlInput] = useState("");
  const [resolving, setResolving] = useState(false);

  // Bookmarks & Soundboard popovers
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [soundboardOpen, setSoundboardOpen] = useState(false);
  const bookmarksRef = useRef<HTMLDivElement>(null);
  const soundboardRef = useRef<HTMLDivElement>(null);

  // Rating popover state
  const [ratingOpen, setRatingOpen] = useState(false);
  const [ratingScore, setRatingScore] = useState(9);
  const [ratingHover, setRatingHover] = useState<number | null>(null);
  const [ratingComment, setRatingComment] = useState("");

  // Inline Embedded Cinema WebView state
  const [manualInlineUrl, setManualInlineUrl] = useState<string | null>(null);
  const [dismissedInlineItemId, setDismissedInlineItemId] = useState<
    string | null
  >(null);
  const [inlineReloadNonce, setInlineReloadNonce] = useState(0);
  const embedSlotRef = useRef<HTMLDivElement>(null);

  // Screen share view state (supports both Native WS frames and WebRTC streams)
  const availableScreens = useMemo(() => {
    const byId = new Map<
      string,
      {
        id: string;
        label: string;
        stream: MediaStream | null;
        nativeFrame: NativeScreenFrame | null;
        isLocal: boolean;
      }
    >();

    for (const remote of Object.values(webrtc.remoteScreenStreams)) {
      byId.set(remote.peerId, {
        id: remote.peerId,
        label: remote.nickname,
        stream: remote.stream,
        nativeFrame: webrtc.remoteNativeScreens[remote.peerId] ?? null,
        isLocal: false,
      });
    }

    for (const frame of Object.values(webrtc.remoteNativeScreens)) {
      const existing = byId.get(frame.peerId);
      if (existing) {
        existing.nativeFrame = frame;
      } else {
        byId.set(frame.peerId, {
          id: frame.peerId,
          label: frame.nickname,
          stream: null,
          nativeFrame: frame,
          isLocal: false,
        });
      }
    }

    for (const peer of peers) {
      if (!peer.screen_sharing || peer.peer_id === selfPeerId) continue;
      if (!byId.has(peer.peer_id)) {
        byId.set(peer.peer_id, {
          id: peer.peer_id,
          label: peer.nickname,
          stream: null,
          nativeFrame: null,
          isLocal: false,
        });
      }
    }

    if (webrtc.localScreenStream || webrtc.localNativeScreenFrame) {
      byId.set("local", {
        id: "local",
        label: "Ваш экран",
        stream: webrtc.localScreenStream,
        nativeFrame: webrtc.localNativeScreenFrame,
        isLocal: true,
      });
    }

    return Array.from(byId.values());
  }, [
    webrtc.remoteScreenStreams,
    webrtc.remoteNativeScreens,
    webrtc.localScreenStream,
    webrtc.localNativeScreenFrame,
    peers,
    selfPeerId,
  ]);

  const [activeScreenId, setActiveScreenId] = useState<string | null>(null);
  const [screenAudioBlocked, setScreenAudioBlocked] = useState(false);
  const prevRemoteScreenIdsRef = useRef<Set<string>>(new Set());
  const [screenZoom, setScreenZoom] = useState(1);
  const [screenPan, setScreenPan] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{
    mouseX: number;
    mouseY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement>(null);
  const screenContainerRef = useRef<HTMLDivElement>(null);

  const clampScreenPan = useCallback(
    (x: number, y: number, zoom: number): { x: number; y: number } => {
      if (zoom <= 1) return { x: 0, y: 0 };
      const rect = screenContainerRef.current?.getBoundingClientRect();
      const maxX = rect ? ((zoom - 1) * rect.width) / 2 : 400;
      const maxY = rect ? ((zoom - 1) * rect.height) / 2 : 250;
      return {
        x: Math.min(maxX, Math.max(-maxX, x)),
        y: Math.min(maxY, Math.max(-maxY, y)),
      };
    },
    []
  );

  const updateScreenZoom = useCallback(
    (nextZoom: number) => {
      const clamped = Math.round(Math.min(4, Math.max(1, nextZoom)) * 100) / 100;
      setScreenZoom(clamped);
      if (clamped <= 1) {
        setScreenPan({ x: 0, y: 0 });
        setIsPanning(false);
        panStartRef.current = null;
      } else {
        setScreenPan((prev) => clampScreenPan(prev.x, prev.y, clamped));
      }
    },
    [clampScreenPan]
  );

  const resetScreenZoom = useCallback(() => {
    setScreenZoom(1);
    setScreenPan({ x: 0, y: 0 });
    setIsPanning(false);
    panStartRef.current = null;
  }, []);

  useEffect(() => {
    resetScreenZoom();
  }, [activeScreenId, resetScreenZoom]);

  useEffect(() => {
    const el = screenContainerRef.current;
    if (!el || !activeScreenId) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setScreenZoom((prev) => {
        const next = Math.round(Math.min(4, Math.max(1, prev + delta)) * 100) / 100;
        if (next <= 1) {
          setScreenPan({ x: 0, y: 0 });
          setIsPanning(false);
          panStartRef.current = null;
        } else {
          setScreenPan((p) => clampScreenPan(p.x, p.y, next));
        }
        return next;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [activeScreenId, clampScreenPan]);

  useEffect(() => {
    if (!isPanning) return;
    const onWindowUp = () => {
      setIsPanning(false);
      panStartRef.current = null;
    };
    window.addEventListener("mouseup", onWindowUp);
    return () => window.removeEventListener("mouseup", onWindowUp);
  }, [isPanning]);

  const handleScreenMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (screenZoom <= 1 || e.button !== 0) return;
    e.preventDefault();
    setIsPanning(true);
    panStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      panX: screenPan.x,
      panY: screenPan.y,
    };
  };

  const handleScreenMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !panStartRef.current || screenZoom <= 1) return;
    const dx = e.clientX - panStartRef.current.mouseX;
    const dy = e.clientY - panStartRef.current.mouseY;
    setScreenPan(
      clampScreenPan(
        panStartRef.current.panX + dx,
        panStartRef.current.panY + dy,
        screenZoom
      )
    );
  };

  const handleScreenMouseUp = () => {
    if (!isPanning) return;
    setIsPanning(false);
    panStartRef.current = null;
  };

  useEffect(() => {
    const currentRemoteIds = new Set(
      availableScreens.filter((s) => !s.isLocal).map((s) => s.id)
    );
    const newlyStartedRemote = availableScreens.find(
      (s) => !s.isLocal && !prevRemoteScreenIdsRef.current.has(s.id)
    );
    prevRemoteScreenIdsRef.current = currentRemoteIds;

    if (availableScreens.length === 0) {
      setActiveScreenId(null);
      return;
    }

    // Auto-switch remote viewers to activeScreen whenever a remote peer starts sharing
    if (newlyStartedRemote) {
      setActiveScreenId(newlyStartedRemote.id);
      return;
    }

    if (
      activeScreenId &&
      !availableScreens.some((s) => s.id === activeScreenId)
    ) {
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
    if (!el || !activeScreen || !activeScreen.stream || activeScreen.nativeFrame) {
      setScreenAudioBlocked(false);
      return;
    }
    if (el.srcObject !== activeScreen.stream) {
      el.srcObject = activeScreen.stream;
    }
    el.muted = activeScreen.isLocal || deafened;
    el.volume = activeScreen.isLocal || deafened ? 0 : screenShareVolume / 100;
    if (selectedSpeakerId) {
      void (el as SinkableMediaElement)
        .setSinkId?.(selectedSpeakerId)
        .catch(() => {});
    }
    el.play()
      .then(() => {
        setScreenAudioBlocked(false);
      })
      .catch(() => {
        if (!activeScreen.isLocal) {
          el.muted = true;
          el.play().catch(() => {});
          setScreenAudioBlocked(true);
        }
      });
  }, [activeScreen, screenShareVolume, deafened, selectedSpeakerId]);

  const handleUnlockScreenAudio = useCallback(() => {
    const el = screenVideoRef.current;
    if (!el || !activeScreen || activeScreen.isLocal) return;
    el.muted = deafened;
    el.volume = deafened ? 0 : screenShareVolume / 100;
    el.play()
      .then(() => {
        setScreenAudioBlocked(false);
        pushToast("Звук стрима включён", "success");
      })
      .catch(() => {
        setScreenAudioBlocked(true);
      });
  }, [activeScreen, deafened, screenShareVolume, pushToast]);

  // Close bookmarks / soundboard popovers on outside click or Escape
  useEffect(() => {
    if (!bookmarksOpen && !soundboardOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        bookmarksOpen &&
        bookmarksRef.current &&
        !bookmarksRef.current.contains(e.target as Node)
      ) {
        setBookmarksOpen(false);
      }
      if (
        soundboardOpen &&
        soundboardRef.current &&
        !soundboardRef.current.contains(e.target as Node)
      ) {
        setSoundboardOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBookmarksOpen(false);
        setSoundboardOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [bookmarksOpen, soundboardOpen]);

  // Video & YouTube player refs
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const ytContainerRef = useRef<HTMLDivElement>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const ytReadyRef = useRef(false);
  const suppressSyncUntilRef = useRef<number>(0);
  const readySentMediaIdRef = useRef<string | null>(null);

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
  const [ytApiError, setYtApiError] = useState(false);
  const hideControlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const item = media.current;

  useEffect(() => {
    setSelectedQualityIdx(0);
    setOpenMenu(null);
    setRatingOpen(false);
    setRatingComment("");
    setManualInlineUrl(null);
    setDismissedInlineItemId(null);
    setYtApiError(false);
    readySentMediaIdRef.current = null;
  }, [item?.id]);

  const activeQuality: MediaQuality | null =
    item && item.qualities.length > 0
      ? item.qualities[selectedQualityIdx] ?? item.qualities[0]
      : null;

  const rawPlayUrl = activeQuality?.url || item?.url || "";
  const activeSourceType =
    activeQuality?.source_type || item?.source_type || "direct";

  const isAudioOnly = isAudioOnlyMedia(item);

  const youtubeVideoId = useMemo(() => {
    if (!item || isAudioOnly) return null;
    const fromPlay = extractYoutubeVideoId(rawPlayUrl);
    if (fromPlay) return fromPlay;
    if (
      activeSourceType === "embed" &&
      (item.original_url.includes("youtube.com") ||
        item.original_url.includes("youtu.be"))
    ) {
      return extractYoutubeVideoId(item.original_url);
    }
    return null;
  }, [item, isAudioOnly, rawPlayUrl, activeSourceType]);

  const isYoutubeEmbed = Boolean(youtubeVideoId);
  const isNonYoutubeEmbed =
    Boolean(item) && !isAudioOnly && activeSourceType === "embed" && !isYoutubeEmbed;

  const inlineCinemaUrl =
    manualInlineUrl ||
    (isNonYoutubeEmbed && item && dismissedInlineItemId !== item.id
      ? item.original_url
      : null);

  const showInlineCinema = Boolean(inlineCinemaUrl) && !activeScreen;

  const effectiveUrl = useMemo(() => {
    if (!rawPlayUrl || !item || isAudioOnly) return "";
    if (isYoutubeEmbed || activeSourceType === "embed") return rawPlayUrl;
    return item.needs_proxy ? buildProxyUrl(serverUrl, rawPlayUrl) : rawPlayUrl;
  }, [rawPlayUrl, item, isAudioOnly, isYoutubeEmbed, activeSourceType, serverUrl]);

  // Mount YouTube IFrame Player API when a YouTube video is active
  useEffect(() => {
    if (!isYoutubeEmbed || !youtubeVideoId || !item || showInlineCinema || activeScreen) {
      ytReadyRef.current = false;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore destroy errors
        }
        ytPlayerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    ytReadyRef.current = false;

    const mountYt = async () => {
      try {
        const YT = await loadYouTubeIframeApi();
        if (cancelled || !ytContainerRef.current) return;

        // Clean container and insert mount target div so React owns outer wrapper
        ytContainerRef.current.innerHTML = "";
        const mountDiv = document.createElement("div");
        mountDiv.style.width = "100%";
        mountDiv.style.height = "100%";
        ytContainerRef.current.appendChild(mountDiv);

        const mediaId = item.id;

        const player = new YT.Player(mountDiv, {
          videoId: youtubeVideoId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: 0,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              ytPlayerRef.current = ev.target;
              ytReadyRef.current = true;
              readySentMediaIdRef.current = mediaId;
              sendMediaReady(mediaId, true);

              // Apply local volume settings
              const settings = useSettingsStore.getState();
              try {
                if (settings.deafened) {
                  ev.target.mute();
                } else {
                  ev.target.unMute();
                  ev.target.setVolume(settings.masterMediaVolume);
                }
              } catch {
                // Ignore
              }

              // Apply current room sync state
              const state = useRoomStore.getState();
              const expected = computeExpectedPosition(
                state.media,
                state.clockOffsetMs
              );
              suppressSyncUntilRef.current = Date.now() + 650;
              try {
                if (expected > 0.7) {
                  ev.target.seekTo(expected, true);
                }
                const rate = state.media.playback_rate || 1;
                ev.target.setPlaybackRate(rate);
                if (state.media.is_playing) {
                  ev.target.playVideo();
                } else {
                  ev.target.pauseVideo();
                }
              } catch {
                // Ignore initial YT sync errors
              }
            },
            onStateChange: (ev) => {
              if (cancelled || !ytReadyRef.current) return;
              if (Date.now() <= suppressSyncUntilRef.current) return;

              const playingState = YT.PlayerState?.PLAYING ?? 1;
              const pausedState = YT.PlayerState?.PAUSED ?? 2;

              if (ev.data === playingState) {
                const pos = ev.target.getCurrentTime?.() ?? 0;
                const rate = ev.target.getPlaybackRate?.() ?? 1;
                sendMediaControl("play", pos, rate);
              } else if (ev.data === pausedState) {
                const pos = ev.target.getCurrentTime?.() ?? 0;
                const rate = ev.target.getPlaybackRate?.() ?? 1;
                sendMediaControl("pause", pos, rate);
              }
            },
          },
        });

        ytPlayerRef.current = player;
      } catch {
        if (!cancelled) {
          setYtApiError(true);
        }
      }
    };

    void mountYt();

    return () => {
      cancelled = true;
      ytReadyRef.current = false;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
    };
  }, [
    isYoutubeEmbed,
    youtubeVideoId,
    item?.id,
    showInlineCinema,
    activeScreen,
    sendMediaReady,
    sendMediaControl,
  ]);

  // Sync volume/mute changes to active YouTube player
  useEffect(() => {
    const yt = ytPlayerRef.current;
    if (!yt || !ytReadyRef.current) return;
    try {
      if (localMuted || deafened) {
        yt.mute();
      } else {
        yt.unMute();
        yt.setVolume(masterMediaVolume);
      }
    } catch {
      // Ignore
    }
  }, [masterMediaVolume, localMuted, deafened]);

  // Mount / resize / cleanup native inline Cinema WebView inside embedSlotRef
  useEffect(() => {
    if (
      !showInlineCinema ||
      !inlineCinemaUrl ||
      hasOpenModal ||
      ratingOpen ||
      bookmarksOpen ||
      soundboardOpen
    ) {
      void closeCinemaWebview().catch(() => {});
      return;
    }

    if (!isTauriEnv()) {
      return;
    }

    const slot = embedSlotRef.current;
    if (!slot) return;

    let cancelled = false;
    let embedded = false;

    const syncRect = (initial: boolean) => {
      if (cancelled || !embedSlotRef.current) return;
      const rect = embedSlotRef.current.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;

      if (initial || !embedded) {
        embedded = true;
        void embedCinemaWebview(
          inlineCinemaUrl,
          rect.left,
          rect.top,
          rect.width,
          rect.height
        ).catch((err) => {
          if (!cancelled) {
            const msg = err instanceof Error ? err.message : String(err);
            pushToast(`Ошибка кино-браузера: ${msg}`, "error");
          }
        });
      } else {
        void resizeCinemaWebview(
          rect.left,
          rect.top,
          rect.width,
          rect.height
        ).catch(() => {});
      }
    };

    const rafId = requestAnimationFrame(() => syncRect(true));

    const observer = new ResizeObserver(() => {
      syncRect(false);
    });
    observer.observe(slot);

    const onWinResize = () => syncRect(false);
    window.addEventListener("resize", onWinResize);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", onWinResize);
      void closeCinemaWebview().catch(() => {});
    };
  }, [
    showInlineCinema,
    inlineCinemaUrl,
    hasOpenModal,
    ratingOpen,
    bookmarksOpen,
    soundboardOpen,
    inlineReloadNonce,
    pushToast,
  ]);

  // Attach HLS or direct source to <video>
  useEffect(() => {
    const video = videoRef.current;
    if (
      !video ||
      !effectiveUrl ||
      isAudioOnly ||
      isYoutubeEmbed ||
      showInlineCinema ||
      activeScreen
    ) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (video && (isAudioOnly || !effectiveUrl)) {
        video.pause();
        if (video.getAttribute("src")) {
          video.removeAttribute("src");
          video.load();
        }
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
  }, [
    effectiveUrl,
    activeSourceType,
    isAudioOnly,
    isYoutubeEmbed,
    showInlineCinema,
    activeScreen,
    item?.id,
  ]);

  // Apply local volume, deafen, and speaker sinkId to HTML5 <video>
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

  // React to remote sync events (YouTube IFrame API + HTML5 <video> + inline cinema webview)
  useEffect(() => {
    if (isAudioOnly) {
      const video = videoRef.current;
      if (video && !video.paused) {
        video.pause();
      }
      return;
    }

    const expected = computeExpectedPosition(media, clockOffsetMs);

    if (showInlineCinema && !hasOpenModal) {
      void controlCinemaBrowser(
        media.is_playing ? "play" : "pause",
        expected
      ).catch(() => {});
    }

    // YouTube IFrame API sync
    if (isYoutubeEmbed && ytPlayerRef.current && ytReadyRef.current) {
      const yt = ytPlayerRef.current;
      suppressSyncUntilRef.current = Date.now() + 500;
      try {
        const cur = yt.getCurrentTime?.() ?? 0;
        if (Number.isFinite(expected) && Math.abs(cur - expected) > 0.7) {
          yt.seekTo(expected, true);
        }
        const targetRate = media.playback_rate || 1;
        if (Math.abs((yt.getPlaybackRate?.() ?? 1) - targetRate) > 0.01) {
          yt.setPlaybackRate(targetRate);
        }
        if (media.is_playing) {
          yt.playVideo();
        } else {
          yt.pauseVideo();
        }
      } catch {
        // Ignore YT sync errors
      }
      return;
    }

    // HTML5 / HLS <video> sync
    const video = videoRef.current;
    if (!video || !item || isYoutubeEmbed || showInlineCinema || activeScreen) {
      return;
    }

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
    isAudioOnly,
    isYoutubeEmbed,
    showInlineCinema,
    hasOpenModal,
    activeScreen,
  ]);

  // Periodic gentle drift correction while playing
  useEffect(() => {
    if (
      !media.is_playing ||
      !item ||
      isAudioOnly ||
      showInlineCinema ||
      activeScreen
    ) {
      return;
    }
    const timer = setInterval(() => {
      const state = useRoomStore.getState();
      if (!state.media.is_playing) return;
      const expected = computeExpectedPosition(state.media, state.clockOffsetMs);

      if (isYoutubeEmbed) {
        const yt = ytPlayerRef.current;
        if (!yt || !ytReadyRef.current) return;
        try {
          const cur = yt.getCurrentTime?.() ?? 0;
          if (Math.abs(cur - expected) > 1.2) {
            suppressSyncUntilRef.current = Date.now() + 500;
            yt.seekTo(expected, true);
          }
        } catch {
          // Ignore
        }
        return;
      }

      const video = videoRef.current;
      if (!video || video.paused || video.readyState < 2 || isSeeking) return;
      if (Math.abs(video.currentTime - expected) > 1.0) {
        suppressSyncUntilRef.current = Date.now() + 350;
        video.currentTime = expected;
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [
    media.is_playing,
    item,
    isYoutubeEmbed,
    showInlineCinema,
    activeScreen,
    isSeeking,
  ]);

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

  const loadVideoUrl = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;

    if (isMusicServiceUrl(trimmed)) {
      setUrlInput("");
      window.dispatchEvent(
        new CustomEvent("velvetsync:import-music-url", {
          detail: { url: trimmed },
        })
      );
      pushToast("Переключаемся в Музыку и загружаем трек/плейлист...", "info");
      return;
    }

    setResolving(true);
    try {
      const result = await resolveMedia(trimmed, "video");
      if (result.items.length === 0) {
        pushToast("Не удалось найти видео по этой ссылке", "warning");
        return;
      }
      sendMediaLoad(result.items[0], true);
      setActiveScreenId(null);
      setManualInlineUrl(null);
      setUrlInput("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка загрузки видео: ${msg}`, "error");
    } finally {
      setResolving(false);
    }
  };

  const handleLoadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    await loadVideoUrl(urlInput);
  };

  const videoBookmarks = useMemo(
    () => bookmarks.filter((b) => b.kind === "video"),
    [bookmarks]
  );

  const currentBookmarkUrl =
    urlInput.trim() || manualInlineUrl || item?.original_url || "";
  const isCurrentBookmarked = Boolean(
    currentBookmarkUrl &&
      videoBookmarks.some((b) => b.url === currentBookmarkUrl)
  );

  const handleSaveVideoBookmark = () => {
    if (!currentBookmarkUrl) {
      pushToast("Сначала откройте видео или вставьте ссылку", "warning");
      return;
    }
    const title =
      (item && item.original_url === currentBookmarkUrl && item.title) ||
      currentBookmarkUrl.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 60);
    addBookmark?.({
      title,
      url: currentBookmarkUrl,
      kind: "video",
    });
    pushToast("Добавлено в закладки ⭐", "success");
  };

  const handleTriggerSoundboard = (soundId: string) => {
    sendSoundboard?.(soundId);
    setSoundboardOpen(false);
  };

  const renderSoundboardButton = (popoverPositionClass = "bottom-full right-0 mb-2") => (
    <div className="relative" ref={soundboardRef}>
      <button
        type="button"
        onClick={() => {
          setRatingOpen(false);
          setOpenMenu(null);
          setSoundboardOpen((v) => !v);
        }}
        className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm transition-all border ${
          soundboardOpen
            ? "accent-pill-active"
            : "bg-white/[0.06] border-white/10 hover:bg-white/15 active:scale-90"
        }`}
        title="Саундборд комнаты (звуки для всех)"
        aria-label="Саундборд"
      >
        🎺
      </button>

      {soundboardOpen && (
        <div
          className={`absolute ${popoverPositionClass} w-64 glass-panel glow-border rounded-2xl p-2.5 z-50 animate-modal-in space-y-2`}
        >
          <div className="flex items-center justify-between px-1 pb-1.5 border-b border-white/[0.08]">
            <span className="text-[11px] font-semibold text-white">
              🎺 Саундборд комнаты
            </span>
            <button
              type="button"
              onClick={() => setSoundboardOpen(false)}
              className="p-0.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {SOUNDBOARD_ITEMS.map((snd) => (
              <button
                key={snd.id}
                type="button"
                onClick={() => handleTriggerSoundboard(snd.id)}
                className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.12] border border-white/[0.08] hover:border-[var(--accent-border)] text-[11px] font-medium text-zinc-100 transition-all active:scale-95 text-left"
              >
                <span className="text-sm shrink-0">{snd.emoji}</span>
                <span className="truncate">{snd.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const handleOpenInlineCinema = (targetUrl: string) => {
    const trimmed = (targetUrl || "").trim();
    if (!trimmed) return;
    if (isMusicServiceUrl(trimmed)) {
      setUrlInput("");
      window.dispatchEvent(
        new CustomEvent("velvetsync:import-music-url", {
          detail: { url: trimmed },
        })
      );
      pushToast("Переключаемся в Музыку и загружаем трек/плейлист...", "info");
      return;
    }
    setActiveScreenId(null);
    setDismissedInlineItemId(null);
    setManualInlineUrl(trimmed);
  };

  const handleCloseInlineCinema = () => {
    setManualInlineUrl(null);
    if (item) {
      setDismissedInlineItemId(item.id);
    }
    void closeCinemaWebview().catch(() => {});
  };

  const handleQuickShareCinemaBrowser = useCallback(async () => {
    if (!isTauriEnv()) {
      onOpenScreenShare();
      return;
    }

    try {
      const sources = await invoke<CaptureSource[]>("list_capture_sources");
      const safeSources = Array.isArray(sources) ? sources : [];

      const target =
        safeSources.find(
          (s) =>
            s.source_type === "window" &&
            (s.is_cinema_window === true ||
              (s.name || "").toLowerCase().includes("кино"))
        ) ??
        safeSources.find(
          (s) =>
            s.source_type === "window" &&
            (s.name || "").toLowerCase().includes("velvetsync")
        ) ??
        safeSources.find((s) => s.source_type === "monitor");

      if (target) {
        await webrtc.startScreenShare({
          width: 1920,
          height: 1080,
          fps: 30,
          maxBitrateKbps: 8500,
          includeAudio: true,
          sourceId: target.id,
          sourceType: target.source_type,
          quality: 84,
        });
        return;
      }

      pushToast(
        "Источники захвата не найдены — выберите окно или экран вручную",
        "info"
      );
      onOpenScreenShare();
    } catch {
      pushToast(
        "Не удалось автоматически запустить захват — выберите источник вручную",
        "info"
      );
      onOpenScreenShare();
    }
  }, [onOpenScreenShare, pushToast, webrtc]);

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
    const pos =
      video && Number.isFinite(video.currentTime)
        ? video.currentTime
        : currentTime;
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

  const handleSubmitRating = (e: React.FormEvent) => {
    e.preventDefault();
    if (!item) return;
    const trimmed = ratingComment.trim();
    sendRateMedia(item.id, item.title, ratingScore, trimmed || undefined);
    savePersonalRating({
      id: item.id,
      title: item.title,
      score: ratingScore,
      comment: trimmed || undefined,
      ratedAt: Date.now(),
    });
    pushToast(`Ваша оценка ${ratingScore}/10 сохранена!`, "success");
    setRatingComment("");
    setRatingOpen(false);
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
  const effectiveScreenVol = activeScreen?.nativeFrame
    ? screenAudioVolume
    : screenShareVolume;
  const screenVolPct = `${deafened ? 0 : effectiveScreenVol}%`;

  const browserTargetUrl = urlInput.trim() || item?.original_url || "";
  const currentRatingSummary = item ? mediaRatings[item.id] : undefined;
  const showReadinessBarrier =
    Boolean(readiness) &&
    readiness!.media_id === item?.id &&
    !readiness!.all_ready &&
    readiness!.total_peers > 1;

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

  const renderSyncReadyOverlay = () => {
    if (!showReadinessBarrier || !readiness) return null;
    const readySet = new Set(readiness.ready_peer_ids);
    return (
      <div className="absolute inset-0 z-30 bg-[#0B0D12]/72 backdrop-blur-md flex items-center justify-center p-4 animate-fade-in">
        <div className="glass-panel glow-border rounded-3xl p-5 max-w-md w-full text-center space-y-4 animate-modal-in">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full accent-pill text-xs font-semibold">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>
              Синхронизация загрузки: {readiness.ready_peer_ids.length} /{" "}
              {readiness.total_peers} готовы
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {peers.map((peer) => {
              const isReady = readySet.has(peer.peer_id);
              const initials = (peer.nickname || "?").slice(0, 2).toUpperCase();
              return (
                <div
                  key={peer.peer_id}
                  className={`flex items-center gap-2 px-2.5 py-1.5 rounded-2xl border text-xs ${
                    isReady
                      ? "bg-[#22C55E]/12 border-[#22C55E]/35 text-emerald-100"
                      : "bg-white/[0.04] border-white/10 text-zinc-300"
                  }`}
                >
                  <div
                    className="w-6 h-6 rounded-full overflow-hidden flex items-center justify-center text-[10px] font-bold text-white shrink-0"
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
                  <span className="max-w-[96px] truncate font-medium">
                    {peer.nickname}
                  </span>
                  {isReady ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                  ) : (
                    <Loader2 className="w-3.5 h-3.5 text-zinc-400 animate-spin shrink-0" />
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => sendMediaControl("play", 0, 1)}
            className="velvet-btn px-5 py-2 text-xs rounded-xl"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Запустить сейчас</span>
          </button>
        </div>
      </div>
    );
  };

  const renderRatingPopover = (positionClass: string) => {
    if (!ratingOpen || !item) return null;
    const displayStar = ratingHover ?? ratingScore;
    return (
      <div
        className={`absolute ${positionClass} w-80 glass-panel glow-border rounded-2xl p-4 z-50 animate-modal-in space-y-3 text-left`}
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
          <div className="min-w-0">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <Star className="w-3.5 h-3.5 text-[#F5A623] fill-[#F5A623]" />
              <span>Оценить просмотр</span>
            </div>
            <div className="text-[11px] text-zinc-400 truncate mt-0.5">
              {item.title}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRatingOpen(false)}
            className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <form onSubmit={handleSubmitRating} className="space-y-2.5">
          {/* 1-10 Interactive Stars */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">Ваша оценка:</span>
              <span className="font-mono font-bold text-[#F5A623]">
                {displayStar} / 10
              </span>
            </div>
            <div className="flex items-center justify-between gap-0.5 py-1">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((star) => {
                const filled = star <= displayStar;
                return (
                  <button
                    key={star}
                    type="button"
                    onMouseEnter={() => setRatingHover(star)}
                    onMouseLeave={() => setRatingHover(null)}
                    onClick={() => setRatingScore(star)}
                    className="p-0.5 transition-transform hover:scale-125 active:scale-95"
                    title={`${star} из 10`}
                  >
                    <Star
                      className={`w-5 h-5 transition-colors ${
                        filled
                          ? "text-[#F5A623] fill-[#F5A623]"
                          : "text-zinc-600 hover:text-zinc-400"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <input
            type="text"
            value={ratingComment}
            onChange={(e) => setRatingComment(e.target.value)}
            placeholder="Короткий отзыв (необязательно)..."
            maxLength={140}
            className="glass-input py-1.5 px-3 text-xs rounded-xl"
          />

          <button
            type="submit"
            className="velvet-btn w-full py-2 text-xs rounded-xl"
          >
            Сохранить оценку ({ratingScore}/10)
          </button>
        </form>

        {/* Room Friends' Ratings */}
        {currentRatingSummary && currentRatingSummary.ratings.length > 0 && (
          <div className="pt-2.5 border-t border-white/[0.08] space-y-1.5 max-h-36 overflow-y-auto">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400 font-medium">
                Оценки комнаты ({currentRatingSummary.ratings.length})
              </span>
              <span className="font-mono font-bold text-[#F5A623]">
                Средняя: ★ {currentRatingSummary.average.toFixed(1)}
              </span>
            </div>
            {currentRatingSummary.ratings.map((entry) => (
              <div
                key={entry.peer_id}
                className="rounded-xl px-2.5 py-1.5 bg-[#0F1219] border border-white/[0.06] text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-200 truncate">
                    {entry.nickname}
                  </span>
                  <span className="font-mono font-bold text-[#F5A623] shrink-0">
                    ★ {entry.score}
                  </span>
                </div>
                {entry.comment && (
                  <p className="text-zinc-400 mt-0.5 leading-snug break-words">
                    {entry.comment}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3">
      {/* Top Sleek URL Bar */}
      <form
        onSubmit={handleLoadUrl}
        className="relative z-30 glass-panel rounded-2xl p-2 flex items-center gap-2"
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

        {/* Save Bookmark Button */}
        <button
          type="button"
          onClick={handleSaveVideoBookmark}
          disabled={!currentBookmarkUrl}
          className={`glass-btn px-2.5 py-2 text-xs rounded-xl shrink-0 transition-all disabled:opacity-40 disabled:pointer-events-none ${
            isCurrentBookmarked
              ? "bg-[#F5A623]/20 border-[#F5A623]/45 text-[#F5A623]"
              : "text-zinc-300 hover:text-[#F5A623]"
          }`}
          title={
            isCurrentBookmarked
              ? "Уже в закладках (нажмите, чтобы обновить)"
              : "Сохранить текущее видео/сайт в закладки"
          }
          aria-label="Добавить в закладки"
        >
          <Star
            className={`w-4 h-4 ${
              isCurrentBookmarked ? "fill-[#F5A623] text-[#F5A623]" : ""
            }`}
          />
        </button>

        {/* Bookmarks Popover Button */}
        <div className="relative shrink-0" ref={bookmarksRef}>
          <button
            type="button"
            onClick={() => setBookmarksOpen((v) => !v)}
            className={`glass-btn px-2.5 py-2 text-xs rounded-xl ${
              bookmarksOpen ? "accent-pill-active" : "text-zinc-200"
            }`}
            title="Сохранённые закладки видео и сериалов"
          >
            <Bookmark className="w-3.5 h-3.5 text-[#F5A623]" />
            <span className="hidden xl:inline">Закладки</span>
            {videoBookmarks.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-white/10 text-zinc-200 leading-none">
                {videoBookmarks.length}
              </span>
            )}
          </button>

          {bookmarksOpen && (
            <div className="absolute top-full right-0 mt-2 w-80 glass-panel glow-border rounded-2xl p-3 z-50 animate-modal-in space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
                <span className="text-xs font-semibold text-white">
                  📚 Закладки ({videoBookmarks.length})
                </span>
                <button
                  type="button"
                  onClick={() => setBookmarksOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {videoBookmarks.length === 0 ? (
                <div className="py-5 text-center text-xs text-zinc-400">
                  <p>Закладок пока нет</p>
                  <p className="text-[10px] text-zinc-500 mt-1">
                    Нажмите ⭐ рядом со строкой ссылки, чтобы сохранить фильм или сериал
                  </p>
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto space-y-1.5 pr-0.5">
                  {videoBookmarks.map((b) => (
                    <div
                      key={b.id}
                      onClick={() => {
                        setBookmarksOpen(false);
                        setUrlInput(b.url);
                        void loadVideoUrl(b.url);
                      }}
                      className="group flex items-center justify-between gap-2 p-2 rounded-xl bg-[#0F1219] hover:bg-white/[0.08] border border-white/[0.07] hover:border-[var(--accent-border)] cursor-pointer transition-all"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-zinc-100 truncate">
                          {b.title}
                        </div>
                        <div className="text-[10px] text-zinc-500 truncate font-mono">
                          {b.url}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeBookmark?.(b.id);
                          pushToast("Закладка удалена", "info");
                        }}
                        className="p-1.5 rounded-lg text-zinc-500 hover:text-[#FF6B6B] hover:bg-[#FF4D4D]/15 transition-colors shrink-0"
                        title="Удалить закладку"
                        aria-label="Удалить закладку"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {browserTargetUrl && (
          <button
            type="button"
            onClick={() => handleOpenInlineCinema(browserTargetUrl)}
            className="glass-btn px-3 py-2 text-xs rounded-xl shrink-0 text-zinc-200"
            title="Открыть сайт прямо внутри окна плеера (Zona, LordFilm, Kinogo, Rezka)"
          >
            <Globe className="w-3.5 h-3.5 accent-text" />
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
                    ? "accent-pill-active"
                    : "bg-[#1A1D26] border-white/10 text-zinc-300 hover:bg-[#222633]"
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
          className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-black border border-white/[0.08] shadow-lg group select-none"
        >
          <div
            onMouseDown={handleScreenMouseDown}
            onMouseMove={handleScreenMouseMove}
            onMouseUp={handleScreenMouseUp}
            onMouseLeave={handleScreenMouseUp}
            className={`w-full h-full overflow-hidden ${
              screenZoom > 1
                ? isPanning
                  ? "cursor-grabbing"
                  : "cursor-grab"
                : "cursor-default"
            }`}
          >
            {activeScreen.nativeFrame ? (
              <img
                src={activeScreen.nativeFrame.dataUrl}
                alt={`Экран ${activeScreen.label}`}
                draggable={false}
                style={{
                  transform: `translate(${screenPan.x}px, ${screenPan.y}px) scale(${screenZoom})`,
                  transformOrigin: "center center",
                }}
                className={`w-full h-full object-contain bg-black pointer-events-none select-none ${
                  isPanning ? "" : "transition-transform duration-100 ease-out"
                }`}
              />
            ) : activeScreen.stream ? (
              <video
                ref={screenVideoRef}
                autoPlay
                playsInline
                draggable={false}
                style={{
                  transform: `translate(${screenPan.x}px, ${screenPan.y}px) scale(${screenZoom})`,
                  transformOrigin: "center center",
                }}
                className={`w-full h-full object-contain bg-black pointer-events-none ${
                  isPanning ? "" : "transition-transform duration-100 ease-out"
                }`}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-zinc-300 bg-[#07090F]">
                <Loader2 className="w-8 h-8 animate-spin accent-text" />
                <div className="text-sm font-semibold text-white">
                  Подключение к трансляции {activeScreen.label}...
                </div>
                <div className="text-xs text-zinc-400">
                  Ожидание первого кадра от стримера
                </div>
              </div>
            )}
          </div>

          {renderReactionsOverlay()}

          <div className="absolute top-4 left-4 flex items-center gap-2 px-3 py-1.5 rounded-full glass-panel text-xs font-medium text-white pointer-events-none">
            <span className="w-2 h-2 rounded-full bg-[#FF4D4D] animate-pulse" />
            <span>Демонстрация экрана · {activeScreen.label}</span>
          </div>

          {/* Floating Screen Share Audio Unlock Button */}
          {!activeScreen.isLocal && !deafened && screenAudioBlocked && (
            <button
              type="button"
              onClick={handleUnlockScreenAudio}
              className="absolute top-4 right-4 z-30 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-[#FF4D4D] to-[#FF6B4A] hover:brightness-110 text-white text-xs font-semibold shadow-xl shadow-[#FF4D4D]/35 border border-white/20 animate-bounce transition-all"
              title="Нажмите, чтобы разблокировать звук демонстрации экрана"
            >
              <span>🔊 Включить звук стрима</span>
            </button>
          )}

          <div className="absolute bottom-4 left-4 right-4 glass-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap opacity-95 group-hover:opacity-100 transition-opacity">
            <div className="flex items-center gap-2.5">
              {!activeScreen.isLocal ? (
                <>
                  <Volume2 className="w-4 h-4 accent-text shrink-0" />
                  <span className="text-xs text-zinc-300 hidden sm:inline">
                    Звук экрана
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={deafened ? 0 : effectiveScreenVol}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setScreenAudioVolume(val);
                      setScreenShareVolume(val);
                    }}
                    style={{ "--slider-pct": screenVolPct } as React.CSSProperties}
                    className="velvet-slider w-24 sm:w-28"
                  />
                  <span className="text-[11px] font-mono text-zinc-400 w-8">
                    {deafened ? "0%" : `${effectiveScreenVol}%`}
                  </span>
                  {!deafened && !activeScreen.nativeFrame && (
                    <button
                      type="button"
                      onClick={handleUnlockScreenAudio}
                      className="px-2.5 py-1 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-[11px] font-medium text-zinc-200 hover:text-white transition-colors"
                      title="Перезапустить звук стрима (если не слышно)"
                    >
                      🔊 Включить звук стрима
                    </button>
                  )}
                </>
              ) : (
                <span className="text-xs text-zinc-400">
                  Локальный предпросмотр (звук приглушён)
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Screen Share Zoom Controls (100% – 400%) */}
              <div className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded-xl bg-black/40 border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => updateScreenZoom(screenZoom - 0.25)}
                  disabled={screenZoom <= 1}
                  className="p-1.5 rounded-lg text-zinc-200 hover:text-white hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none transition-colors"
                  title="Уменьшить масштаб (−25%)"
                  aria-label="Уменьшить масштаб"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={resetScreenZoom}
                  className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold transition-colors min-w-[46px] ${
                    screenZoom > 1
                      ? "accent-text hover:bg-white/10"
                      : "text-zinc-300 hover:bg-white/10"
                  }`}
                  title="Сбросить масштаб и позицию (100%)"
                >
                  {Math.round(screenZoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => updateScreenZoom(screenZoom + 0.25)}
                  disabled={screenZoom >= 4}
                  className="p-1.5 rounded-lg text-zinc-200 hover:text-white hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none transition-colors"
                  title="Увеличить масштаб (+25%)"
                  aria-label="Увеличить масштаб"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="hidden sm:flex items-center gap-0.5">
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
                {renderSoundboardButton("bottom-full right-0 mb-2")}
              </div>

              <button
                type="button"
                onClick={() => toggleFullscreen(screenContainerRef.current)}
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
      ) : showInlineCinema && inlineCinemaUrl ? (
        /* INLINE EMBEDDED CINEMA WEBVIEW (Zona, LordFilm, Kinogo, Rezka, AnimeGO) */
        <div className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-[#0B0D12] border border-white/[0.08] shadow-lg flex flex-col">
          <div className="glass-panel px-3.5 py-2 flex items-center justify-between gap-2 border-b border-white/[0.08] flex-wrap shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Globe className="w-4 h-4 accent-text shrink-0" />
              <span className="text-xs font-medium text-zinc-200 truncate max-w-[180px] sm:max-w-[260px]">
                {item?.title || inlineCinemaUrl}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  sendMediaControl("play", 0, 1);
                  void controlCinemaBrowser("play").catch(() => {});
                }}
                className="glass-btn px-2.5 py-1.5 text-xs rounded-xl text-emerald-300 border-[#22C55E]/30 hover:bg-[#22C55E]/15"
                title="Запустить видео у всех"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span className="hidden sm:inline">Старт всем</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  sendMediaControl("pause", 0, 1);
                  void controlCinemaBrowser("pause").catch(() => {});
                }}
                className="glass-btn px-2.5 py-1.5 text-xs rounded-xl text-amber-200 border-[#F5A623]/30 hover:bg-[#F5A623]/15"
                title="Поставить на паузу у всех"
              >
                <Pause className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Пауза всем</span>
              </button>

              <button
                type="button"
                onClick={() => void handleQuickShareCinemaBrowser()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-xl bg-gradient-to-r from-[#FF4D4D] to-[#FF6B4A] hover:brightness-110 text-white shadow-lg shadow-[#FF4D4D]/25 border border-white/15 transition-all active:scale-95"
                title="Показать этот фильм друзьям напрямую со звуком — вы управляете паузой, сериями и громкостью"
              >
                <span>📺 Показать этот фильм друзьям (Стрим со звуком)</span>
              </button>

              <button
                type="button"
                onClick={() => setInlineReloadNonce((n) => n + 1)}
                className="glass-btn p-1.5 rounded-xl"
                title="Перезагрузить страницу"
                aria-label="Перезагрузить"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={handleCloseInlineCinema}
                className="glass-btn p-1.5 rounded-xl text-zinc-400 hover:text-red-300 hover:bg-[#FF4D4D]/15"
                title="Закрыть встроенный браузер"
                aria-label="Закрыть"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div
            ref={embedSlotRef}
            className="relative flex-1 min-h-0 w-full bg-[#090A0D] flex items-center justify-center"
          >
            {isTauriEnv() ? (
              <div className="flex flex-col items-center gap-2 text-zinc-500 text-xs select-none pointer-events-none">
                <Loader2 className="w-5 h-5 animate-spin accent-text" />
                <span>
                  {hasOpenModal || ratingOpen || bookmarksOpen || soundboardOpen
                    ? "Встроенный кино-браузер временно скрыт..."
                    : "Загрузка встроенного кино-браузера..."}
                </span>
              </div>
            ) : (
              <iframe
                src={inlineCinemaUrl}
                title={item?.title || "Кино-браузер"}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
                className="w-full h-full border-0 bg-black"
              />
            )}
          </div>
        </div>
      ) : !item ? (
        /* Empty Cinema State */
        <div className="relative flex-1 min-h-0 rounded-3xl glass-card border border-white/[0.08] flex flex-col items-center justify-center p-8 text-center overflow-hidden">
          {renderReactionsOverlay()}
          <div className="w-20 h-20 rounded-3xl accent-pill flex items-center justify-center mb-4">
            <Film className="w-9 h-9" />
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
              className="glass-btn px-4 py-2.5 text-xs sm:text-sm border-white/15"
            >
              <MonitorUp className="w-4 h-4 accent-text" />
              <span>Показать экран участникам</span>
            </button>
          </div>
        </div>
      ) : isYoutubeEmbed ? (
        /* TRUE YOUTUBE IFRAME PLAYER API SYNC VIEW */
        <div className="relative flex-1 min-h-0 rounded-3xl overflow-hidden bg-black border border-white/[0.08] shadow-lg flex flex-col">
          {renderReactionsOverlay()}
          {renderSyncReadyOverlay()}

          <div className="glass-panel px-4 py-2.5 flex items-center justify-between gap-2.5 border-b border-white/[0.08] flex-wrap relative z-30">
            <div className="flex items-center gap-2 min-w-0">
              <ExternalLink className="w-4 h-4 text-[#F5A623] shrink-0" />
              <span className="text-xs text-zinc-200 truncate font-medium max-w-[220px] sm:max-w-[360px]">
                {item.title}
              </span>
              <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#22C55E]/15 border border-[#22C55E]/35 text-emerald-300">
                YT API Sync
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap relative">
              {/* Movie Rating Button */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setRatingOpen((v) => !v)}
                  className={`glass-btn px-2.5 py-1.5 text-xs rounded-xl shrink-0 ${
                    ratingOpen
                      ? "accent-pill-active"
                      : "text-amber-200 border-[#F5A623]/30 hover:border-[#F5A623]/60"
                  }`}
                >
                  <Star className="w-3.5 h-3.5 text-[#F5A623] fill-[#F5A623]" />
                  <span>
                    {currentRatingSummary && currentRatingSummary.ratings.length > 0
                      ? currentRatingSummary.average.toFixed(1)
                      : "Оценить"}
                  </span>
                </button>
                {renderRatingPopover("top-full right-0 mt-2")}
              </div>

              <button
                type="button"
                onClick={() => handleOpenInlineCinema(item.original_url)}
                className="glass-btn px-2.5 py-1.5 text-xs rounded-xl shrink-0"
              >
                <Globe className="w-3.5 h-3.5 accent-text" />
                <span className="hidden sm:inline">В кино-браузере</span>
              </button>
              <button
                type="button"
                onClick={onOpenScreenShare}
                className="glass-btn px-2.5 py-1.5 text-xs rounded-xl shrink-0"
              >
                <MonitorUp className="w-3.5 h-3.5 text-[#F5A623]" />
                <span className="hidden sm:inline">Экран</span>
              </button>
            </div>
          </div>

          {/* YouTube IFrame API Mount Slot (fallback iframe if API blocked) */}
          <div className="relative flex-1 min-h-0 w-full bg-black">
            {ytApiError ? (
              <iframe
                src={effectiveUrl}
                title={item.title}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
                className="w-full h-full border-0 bg-black"
              />
            ) : (
              <div ref={ytContainerRef} className="w-full h-full" />
            )}
          </div>

          <div className="glass-panel px-3 py-1.5 border-t border-white/[0.07] flex items-center justify-between gap-2">
            <span className="text-[11px] text-zinc-400">Реакции зала:</span>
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
              {renderSoundboardButton("bottom-full right-0 mb-2")}
            </div>
          </div>
        </div>
      ) : (
        /* Synced HLS / HTML5 Video Player */
        <div
          ref={containerRef}
          onMouseMove={revealControls}
          onMouseLeave={() => {
            if (media.is_playing && !ratingOpen && !soundboardOpen) {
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
            onCanPlay={() => {
              if (item && readySentMediaIdRef.current !== item.id) {
                readySentMediaIdRef.current = item.id;
                sendMediaReady(item.id, true);
              }
            }}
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
              if (
                Date.now() > suppressSyncUntilRef.current &&
                media.is_playing
              ) {
                sendMediaControl("pause", effectiveDuration, media.playback_rate);
              }
            }}
            className="w-full h-full object-contain bg-black cursor-pointer"
          />

          {renderReactionsOverlay()}
          {renderSyncReadyOverlay()}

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
          {!media.is_playing && !showReadinessBarrier && (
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
              controlsVisible || !media.is_playing || ratingOpen || soundboardOpen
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
                  className="p-2 rounded-xl accent-pill-active transition-colors"
                  title={media.is_playing ? "Пауза" : "Воспроизвести"}
                >
                  {media.is_playing ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4 fill-current" />
                  )}
                </button>

                {/* Fun Pause Presets ("🍿 Отошёл") */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setRatingOpen(false);
                      setOpenMenu((m) => (m === "away" ? null : "away"));
                    }}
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

              {/* Compact Live Reactions Bar + Soundboard */}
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
                {renderSoundboardButton("bottom-full right-0 mb-2")}
              </div>

              <div className="flex items-center gap-1.5 relative">
                {/* Movie Rating Button */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      setRatingOpen((v) => !v);
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                      ratingOpen
                        ? "accent-pill-active"
                        : "bg-white/[0.06] hover:bg-white/[0.12] border-[#F5A623]/30 text-amber-200"
                    }`}
                    title="Оценить фильм / видео"
                  >
                    <Star className="w-3.5 h-3.5 text-[#F5A623] fill-[#F5A623]" />
                    <span>
                      {currentRatingSummary &&
                      currentRatingSummary.ratings.length > 0
                        ? currentRatingSummary.average.toFixed(1)
                        : "Оценить"}
                    </span>
                  </button>
                  {renderRatingPopover("bottom-full right-0 mb-2")}
                </div>

                {/* Speed Dropdown */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setRatingOpen(false);
                      setOpenMenu((m) => (m === "speed" ? null : "speed"));
                    }}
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
                              ? "accent-pill-active"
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
                      onClick={() => {
                        setRatingOpen(false);
                        setOpenMenu((m) => (m === "quality" ? null : "quality"));
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium text-zinc-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 transition-colors"
                      title="Качество видео"
                    >
                      <Settings2 className="w-3.5 h-3.5 accent-text" />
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
                                ? "accent-pill-active font-semibold"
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
