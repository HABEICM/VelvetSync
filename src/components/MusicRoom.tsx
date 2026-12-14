import React, { useEffect, useMemo, useRef, useState } from "react";
import Hls from "hls.js";
import {
  Bookmark,
  Disc3,
  ListMusic,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Star,
  Trash2,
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
import { resolveMedia, resolveTrackStream } from "../hooks/useTauriApi";
import type { MediaItem } from "../types/protocol";
import { wsToHttpOrigin } from "./AuthScreen";

const musicBgUrl = new URL("../assets/music-bg.png", import.meta.url).href;
const QUICK_REACTIONS = ["🔥", "😂", "❤️", "🍿", "👑", "👏"];
const DEFAULT_CLOUD_SERVER_URL = "wss://89-208-199-117.sslip.io/ws";
const EU_MEDIA_ORIGIN = "https://velvetsync-server.onrender.com";

type RepeatMode = "off" | "all" | "one";

type SinkableMediaElement = HTMLMediaElement & {
  setSinkId?: (id: string) => Promise<void>;
};

interface BookmarkEntry {
  id: string;
  title: string;
  url: string;
  kind: "video" | "music";
  addedAt?: number;
}

function buildCloudAudioQuery(item: {
  title: string;
  artist?: string | null;
  original_url?: string;
  url?: string;
}): string {
  const artistTitle = `${item.artist ? `${item.artist} ` : ""}${item.title}`.trim();
  if (artistTitle) return artistTitle;
  if (item.url && item.url.toLowerCase().startsWith("lazy:")) {
    const lazyQ = item.url.slice(5).trim();
    if (lazyQ) return lazyQ;
  }
  if (item.original_url) return item.original_url;
  return item.url || "";
}

function resolvePrimaryApiOrigin(serverUrl: string): string {
  const targetWs =
    serverUrl ||
    useSettingsStore.getState().lastServerUrl ||
    DEFAULT_CLOUD_SERVER_URL;
  return wsToHttpOrigin(targetWs);
}

function buildCloudAudioStreamUrl(serverUrl: string, q: string): string {
  return `${resolvePrimaryApiOrigin(serverUrl)}/api/audio-stream?q=${encodeURIComponent(q)}`;
}

function shouldForceCloudStream(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (lower.startsWith("lazy:")) return true;
  return (
    lower.includes("googlevideo.com") ||
    lower.includes("youtube.com") ||
    lower.includes("youtu.be") ||
    lower.includes("sndcdn.com") ||
    lower.includes("soundcloud.com") ||
    lower.includes("vkuseraudio") ||
    lower.includes("vk.com") ||
    lower.includes("vk.ru") ||
    lower.includes("spotify.com") ||
    lower.includes("music.yandex")
  );
}

function isAudioSeekable(audio: HTMLAudioElement): boolean {
  return (
    Number.isFinite(audio.duration) &&
    audio.duration > 0 &&
    audio.seekable.length > 0
  );
}

function isSpotifyPlaylistUrl(input: string): boolean {
  const lower = input.toLowerCase();
  return (
    lower.includes("spotify.com/playlist") ||
    lower.includes("spotify.com/album")
  );
}

function isCloudPlaylistUrl(input: string): boolean {
  const lower = input.toLowerCase();
  return (
    isSpotifyPlaylistUrl(lower) ||
    lower.includes("music.yandex") ||
    lower.includes("vk.com/music/playlist") ||
    lower.includes("vk.ru/music/playlist")
  );
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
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

function isAudioTrackForLounge(item: MediaItem | null | undefined): boolean {
  if (!item) return false;
  const url = (item.url || "").toLowerCase();
  const orig = (item.original_url || "").toLowerCase();
  if (url.includes("/api/audio-stream") || url.startsWith("lazy:")) {
    return true;
  }
  if (
    orig.includes("spotify") ||
    orig.includes("music.yandex") ||
    orig.includes("vk.com/music") ||
    orig.includes("vk.ru/music") ||
    orig.includes("soundcloud.com")
  ) {
    return true;
  }
  if (item.source_type === "embed" || item.source_type === "hls") {
    return false;
  }
  if (/\.(mp3|m4a|ogg|opus|wav|flac|aac)(\?|$)/i.test(url)) {
    return true;
  }
  return false;
}

export const MusicRoom: React.FC = () => {
  const media = useRoomStore((s) => s.media);
  const roomMode = useRoomStore((s) => s.roomMode);
  const reactions = useRoomStore((s) => s.reactions);
  const serverUrl = useRoomStore((s) => s.serverUrl);
  const clockOffsetMs = useRoomStore((s) => s.clockOffsetMs);
  const lastSyncEventId = useRoomStore((s) => s.lastSyncEventId);
  const pushToast = useRoomStore((s) => s.pushToast);

  const masterMediaVolume = useSettingsStore((s) => s.masterMediaVolume);
  const setMasterMediaVolume = useSettingsStore((s) => s.setMasterMediaVolume);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const deafened = useSettingsStore((s) => s.deafened);
  const bookmarks = useSettingsStore(
    (s) => (s as typeof s & { bookmarks?: BookmarkEntry[] }).bookmarks ?? []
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

  const {
    sendMediaLoad,
    sendQueueAdd,
    sendQueueSelect,
    sendQueueRemove,
    sendMediaControl,
    sendReaction,
  } = useRoomSocket();

  const [query, setQuery] = useState("");
  const [resolvingQuery, setResolvingQuery] = useState(false);
  const [resolvingStream, setResolvingStream] = useState(false);
  const [bufferingTrack, setBufferingTrack] = useState(false);
  const [resolvedDirectUrl, setResolvedDirectUrl] = useState<string>("");
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const bookmarksRef = useRef<HTMLDivElement>(null);

  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreview, setSeekPreview] = useState(0);
  const [localMuted, setLocalMuted] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastLoadedSrcRef = useRef<string>("");
  const suppressSyncUntilRef = useRef<number>(0);
  const resolvedCacheRef = useRef<Map<string, string>>(new Map());
  const resolvedUrlsRef = useRef<Map<string, string>>(new Map());
  const retriedTrackIdsRef = useRef<Set<string>>(new Set());
  const cloudFallbackTrackIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!bookmarksOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        bookmarksRef.current &&
        !bookmarksRef.current.contains(e.target as Node)
      ) {
        setBookmarksOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBookmarksOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [bookmarksOpen]);

  const item = media.current;
  const queue = media.queue;
  const queueIndex = media.queue_index;
  const skipPlaybackInLounge =
    roomMode === "lounge" && Boolean(item) && !isAudioTrackForLounge(item);

  const tryPlayAudio = (audio: HTMLAudioElement) => {
    audio
      .play()
      .then(() => {
        setAudioBlocked(false);
      })
      .catch(() => {
        setAudioBlocked(true);
      });
  };

  // Auto-unlock audio playback on first user click/interaction if blocked by autoplay policy
  useEffect(() => {
    if (!audioBlocked) return;
    const onUnlock = () => {
      const audio = audioRef.current;
      if (!audio) return;
      if (useRoomStore.getState().media.is_playing) {
        audio
          .play()
          .then(() => setAudioBlocked(false))
          .catch(() => {});
      } else {
        setAudioBlocked(false);
      }
    };
    window.addEventListener("pointerdown", onUnlock, { passive: true });
    window.addEventListener("keydown", onUnlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onUnlock);
      window.removeEventListener("keydown", onUnlock);
    };
  }, [audioBlocked]);

  // Route IP-bound / platform URLs directly through VK Cloud streamer (with SSD cache) so ALL participants hear music fast
  useEffect(() => {
    setAudioBlocked(false);
    if (!item?.url || skipPlaybackInLounge) {
      setResolvedDirectUrl("");
      setResolvingStream(false);
      return;
    }

    const localOverride = resolvedUrlsRef.current.get(item.id);
    if (localOverride) {
      setResolvedDirectUrl(localOverride);
      setResolvingStream(false);
      return;
    }

    if (item.url.includes("/api/audio-stream")) {
      setResolvedDirectUrl(item.url);
      setResolvingStream(false);
      return;
    }

    if (
      shouldForceCloudStream(item.url) ||
      shouldForceCloudStream(item.original_url || "")
    ) {
      const cloudQuery = buildCloudAudioQuery(item);
      const cloudUrl = buildCloudAudioStreamUrl(serverUrl, cloudQuery);
      cloudFallbackTrackIdsRef.current.add(item.id);
      resolvedCacheRef.current.set(item.url, cloudUrl);
      resolvedUrlsRef.current.set(item.id, cloudUrl);
      setResolvedDirectUrl(cloudUrl);
      setResolvingStream(false);
      return;
    }

    setResolvedDirectUrl(item.url);
    setResolvingStream(false);
  }, [
    item?.id,
    item?.url,
    item?.title,
    item?.artist,
    item?.original_url,
    serverUrl,
    skipPlaybackInLounge,
  ]);

  const effectiveUrl = useMemo(() => {
    if (!resolvedDirectUrl || !item) return "";
    const hasLocalOverride = resolvedUrlsRef.current.get(item.id) === resolvedDirectUrl;
    if (hasLocalOverride) return resolvedDirectUrl;
    return item.needs_proxy
      ? buildProxyUrl(serverUrl, resolvedDirectUrl)
      : resolvedDirectUrl;
  }, [resolvedDirectUrl, item, serverUrl]);

  // Load audio source (supports direct chunked MP3 + HLS) with 9-second cloud-fallback watchdog
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !effectiveUrl || !item || skipPlaybackInLounge) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (audio && (!effectiveUrl || skipPlaybackInLounge)) {
        lastLoadedSrcRef.current = "";
        audio.pause();
        if (audio.getAttribute("src")) {
          audio.removeAttribute("src");
          audio.load();
        }
      }
      setBufferingTrack(false);
      return;
    }

    const isHlsStream =
      item.source_type === "hls" || effectiveUrl.toLowerCase().includes(".m3u8");

    // Never reset audio.src if the exact same direct stream URL is already loaded
    if (!isHlsStream && lastLoadedSrcRef.current === effectiveUrl) {
      const state = useRoomStore.getState();
      if (state.media.is_playing && audio.paused) {
        tryPlayAudio(audio);
      }
      return;
    }

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const currentItem = item;
    let watchdogFired = false;
    let initialSynced = false;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const applyInitialSync = () => {
      if (initialSynced) return;
      initialSynced = true;
      clearWatchdog();
      setBufferingTrack(false);

      const state = useRoomStore.getState();
      const expected = computeExpectedPosition(state.media, state.clockOffsetMs);
      suppressSyncUntilRef.current = Date.now() + 400;
      const isSeekable = isAudioSeekable(audio);
      if (isSeekable && Number.isFinite(expected) && expected > 0) {
        try {
          audio.currentTime = expected;
        } catch {
          // Ignore
        }
      }
      if (state.media.is_playing) {
        tryPlayAudio(audio);
      } else {
        audio.pause();
      }
    };

    let watchdogTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (watchdogFired) return;
      if (audio.readyState >= 2) return;
      if (useRoomStore.getState().media.current?.id !== currentItem.id) return;
      watchdogFired = true;

      const cloudQuery = buildCloudAudioQuery(currentItem);
      const baseCloudUrl = buildCloudAudioStreamUrl(serverUrl, cloudQuery);
      const nextUrl = effectiveUrl.includes("/api/audio-stream")
        ? `${baseCloudUrl}&retry=${Date.now()}`
        : baseCloudUrl;

      cloudFallbackTrackIdsRef.current.add(currentItem.id);
      resolvedUrlsRef.current.set(currentItem.id, nextUrl);
      setResolvedDirectUrl(nextUrl);
      lastLoadedSrcRef.current = nextUrl;
      audio.src = nextUrl;
      audio.load();

      let retryHandled = false;
      const onRetryReady = () => {
        if (retryHandled) return;
        retryHandled = true;
        audio.removeEventListener("loadeddata", onRetryReady);
        audio.removeEventListener("canplay", onRetryReady);
        const st = useRoomStore.getState();
        const exp = computeExpectedPosition(st.media, st.clockOffsetMs);
        suppressSyncUntilRef.current = Date.now() + 400;
        const isSeekable = isAudioSeekable(audio);
        if (isSeekable && Number.isFinite(exp) && exp > 0) {
          try {
            audio.currentTime = exp;
          } catch {
            // Ignore
          }
        }
        if (st.media.is_playing) {
          tryPlayAudio(audio);
        }
      };
      audio.addEventListener("loadeddata", onRetryReady);
      audio.addEventListener("canplay", onRetryReady);
    }, 9000);

    const onReadyClear = () => {
      clearWatchdog();
      setBufferingTrack(false);
    };
    audio.addEventListener("canplay", onReadyClear);
    audio.addEventListener("loadeddata", onReadyClear);
    audio.addEventListener("playing", onReadyClear);

    setBufferingTrack(true);
    if (isHlsStream && Hls.isSupported()) {
      lastLoadedSrcRef.current = effectiveUrl;
      const hls = new Hls({ enableWorker: true });
      hlsRef.current = hls;
      hls.loadSource(effectiveUrl);
      hls.attachMedia(audio);
      hls.on(Hls.Events.MANIFEST_PARSED, applyInitialSync);
    } else {
      lastLoadedSrcRef.current = effectiveUrl;
      audio.src = effectiveUrl;
      audio.load();
      audio.addEventListener("loadeddata", applyInitialSync);
      audio.addEventListener("canplay", applyInitialSync);
      return () => {
        clearWatchdog();
        audio.removeEventListener("canplay", onReadyClear);
        audio.removeEventListener("loadeddata", onReadyClear);
        audio.removeEventListener("playing", onReadyClear);
        audio.removeEventListener("loadeddata", applyInitialSync);
        audio.removeEventListener("canplay", applyInitialSync);
      };
    }

    return () => {
      clearWatchdog();
      audio.removeEventListener("canplay", onReadyClear);
      audio.removeEventListener("loadeddata", onReadyClear);
      audio.removeEventListener("playing", onReadyClear);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [effectiveUrl, item?.id, item?.source_type, serverUrl, skipPlaybackInLounge]);

  // Apply volume, deafen, and speaker sinkId
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = localMuted || deafened;
    audio.volume = localMuted || deafened ? 0 : masterMediaVolume / 100;
    if (selectedSpeakerId) {
      void (audio as SinkableMediaElement)
        .setSinkId?.(selectedSpeakerId)
        .catch(() => {});
    }
  }, [masterMediaVolume, localMuted, deafened, selectedSpeakerId]);

  // Sync playback state on server sync events
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !item || !effectiveUrl || skipPlaybackInLounge) return;

    suppressSyncUntilRef.current = Date.now() + 350;
    const expected = computeExpectedPosition(media, clockOffsetMs);

    const isSeekable = isAudioSeekable(audio);
    if (
      isSeekable &&
      Number.isFinite(expected) &&
      audio.readyState >= 1 &&
      Math.abs(audio.currentTime - expected) > 0.45
    ) {
      try {
        audio.currentTime = expected;
      } catch {
        // Ignore
      }
    }

    if (media.is_playing && audio.paused) {
      tryPlayAudio(audio);
    } else if (!media.is_playing && !audio.paused) {
      audio.pause();
    }
  }, [lastSyncEventId, media, clockOffsetMs, item, effectiveUrl, skipPlaybackInLounge]);

  // Real-time HTML5 Canvas Audio Visualizer (Warm Coral -> Amber gradient)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    const barCount = 36;
    const heights = new Float32Array(barCount);

    const draw = (time: number) => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const isPlaying = useRoomStore.getState().media.is_playing;
      const t = time * 0.004;
      const gap = 4;
      const barWidth = (width - gap * (barCount - 1)) / barCount;

      const style = getComputedStyle(document.documentElement);
      const c1 = style.getPropertyValue("--accent-1").trim() || "#FF4D4D";
      const c2 = style.getPropertyValue("--accent-2").trim() || "#FF6B4A";
      const grad = ctx.createLinearGradient(0, height, width, 0);
      grad.addColorStop(0, c1);
      grad.addColorStop(0.55, c2);
      grad.addColorStop(1, "#F5A623");
      ctx.fillStyle = grad;

      for (let i = 0; i < barCount; i++) {
        const centerWeight = 1 - Math.abs(i - barCount / 2) / (barCount / 2);
        const target = isPlaying
          ? (0.22 +
              0.55 *
                centerWeight *
                (0.5 +
                  0.5 *
                    Math.sin(t * 1.7 + i * 0.52) *
                    Math.cos(t * 0.9 - i * 0.27))) *
            height
          : 4 + 3 * centerWeight;

        heights[i] += (target - heights[i]) * 0.16;
        const barH = Math.max(4, heights[i]);
        const x = i * (barWidth + gap);
        const y = height - barH;
        const radius = Math.min(4, barWidth / 2);

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, [radius, radius, 2, 2]);
        ctx.fill();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const addMusicFromQuery = async (rawQuery: string, forcePlay = false) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;

    setResolvingQuery(true);
    try {
      let resolvedItems: MediaItem[] = [];

      // 1. Try local/Tauri resolver first
      try {
        const res = await resolveMedia(trimmed, "music");
        if (Array.isArray(res?.items) && res.items.length > 0) {
          resolvedItems = res.items;
        }
      } catch {
        // Fallback to cloud API below
      }

      // 2. If empty or failed and it's a playlist link -> Spotify via EU_MEDIA_ORIGIN (15s timeout), others directly via VK Cloud
      if (resolvedItems.length === 0 && isCloudPlaylistUrl(trimmed)) {
        try {
          const isSpotify = isSpotifyPlaylistUrl(trimmed);
          const playlistOrigin = isSpotify
            ? EU_MEDIA_ORIGIN
            : resolvePrimaryApiOrigin(serverUrl);
          const playlistUrl = `${playlistOrigin}/api/playlist?url=${encodeURIComponent(trimmed)}`;
          const controller = new AbortController();
          const timeoutId = setTimeout(
            () => controller.abort(),
            isSpotify ? 15_000 : 20_000
          );
          try {
            const resp = await fetch(playlistUrl, { signal: controller.signal });
            if (resp.ok) {
              const data = (await resp.json()) as { items?: MediaItem[] };
              if (Array.isArray(data?.items) && data.items.length > 0) {
                resolvedItems = data.items;
              }
            }
          } finally {
            clearTimeout(timeoutId);
          }
        } catch {
          // Fall through to direct VK Cloud audio-stream below
        }
      }

      // 3. Guaranteed fallback for any single track URL or plain text query -> cloud /api/audio-stream
      if (resolvedItems.length === 0) {
        const cleanTitle = /^https?:\/\//i.test(trimmed)
          ? trimmed
              .replace(/^https?:\/\/(www\.)?/i, "")
              .split("?")[0]
              .slice(0, 64)
          : trimmed;
        resolvedItems = [
          {
            id: `cloud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            url: buildCloudAudioStreamUrl(serverUrl, trimmed),
            original_url: trimmed,
            title: cleanTitle || trimmed,
            artist: null,
            thumbnail: null,
            duration_sec: null,
            source_type: "direct",
            qualities: [],
            needs_proxy: false,
          },
        ];
      }

      // Normalize lazy: and music service URLs to cloud audio-stream so ALL participants hear music immediately
      const normalizedItems = resolvedItems.map((it) => {
        if (
          !it.url.includes("/api/audio-stream") &&
          (shouldForceCloudStream(it.url) ||
            shouldForceCloudStream(it.original_url || ""))
        ) {
          const cloudUrl = buildCloudAudioStreamUrl(
            serverUrl,
            buildCloudAudioQuery(it)
          );
          return {
            ...it,
            url: cloudUrl,
            source_type: "direct" as const,
            needs_proxy: false,
          };
        }
        return it;
      });

      const wasEmpty = !useRoomStore.getState().media.current;
      sendQueueAdd(normalizedItems);

      if (wasEmpty || forcePlay) {
        sendMediaLoad(normalizedItems[0], true);
      }

      pushToast(
        normalizedItems.length > 1
          ? `Добавлено треков в очередь: ${normalizedItems.length}`
          : `Добавлено в очередь: ${normalizedItems[0].title}`,
        "success"
      );
      setQuery("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка добавления: ${msg}`, "error");
    } finally {
      setResolvingQuery(false);
    }
  };

  const addMusicFromQueryRef = useRef(addMusicFromQuery);
  addMusicFromQueryRef.current = addMusicFromQuery;
  const lastAutoImportRef = useRef<{ url: string; at: number }>({
    url: "",
    at: 0,
  });

  // Subscribe to velvetsync:import-music-url and consume pending URL on mount
  useEffect(() => {
    const triggerImport = (url: string) => {
      const trimmed = (url || "").trim();
      if (!trimmed) return;
      const now = Date.now();
      if (
        lastAutoImportRef.current.url === trimmed &&
        now - lastAutoImportRef.current.at < 1500
      ) {
        return;
      }
      lastAutoImportRef.current = { url: trimmed, at: now };
      (
        window as unknown as { __velvetsyncPendingMusicUrl?: string }
      ).__velvetsyncPendingMusicUrl = undefined;
      setQuery(trimmed);
      void addMusicFromQueryRef.current(trimmed, true);
    };

    const pendingUrl = (
      window as unknown as { __velvetsyncPendingMusicUrl?: string }
    ).__velvetsyncPendingMusicUrl;
    if (pendingUrl) {
      triggerImport(pendingUrl);
    }

    const onImportEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string }>).detail;
      if (detail?.url) {
        triggerImport(detail.url);
      }
    };

    window.addEventListener("velvetsync:import-music-url", onImportEvent);
    return () => {
      window.removeEventListener("velvetsync:import-music-url", onImportEvent);
    };
  }, []);

  const handleAddTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    await addMusicFromQuery(query);
  };

  const musicBookmarks = useMemo(
    () => bookmarks.filter((b) => b.kind === "music"),
    [bookmarks]
  );

  const currentBookmarkTarget = query.trim() || item?.original_url || "";
  const isCurrentMusicBookmarked = Boolean(
    currentBookmarkTarget &&
      musicBookmarks.some((b) => b.url === currentBookmarkTarget)
  );

  const handleSaveMusicBookmark = () => {
    if (!currentBookmarkTarget) {
      pushToast("Вставьте ссылку на плейлист или включите трек", "warning");
      return;
    }
    const title =
      (item && item.original_url === currentBookmarkTarget
        ? `${item.artist ? `${item.artist} — ` : ""}${item.title}`
        : currentBookmarkTarget.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 60)) ||
      "Плейлист";
    addBookmark?.({
      title,
      url: currentBookmarkTarget,
      kind: "music",
    });
    pushToast("Плейлист сохранён в закладки ⭐", "success");
  };

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !item) return;
    const pos = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    if (media.is_playing) {
      audio.pause();
      sendMediaControl("pause", pos, 1);
    } else {
      audio.play().catch(() => {});
      sendMediaControl("play", pos, 1);
    }
  };

  const handleSeekCommit = (targetSec: number) => {
    const audio = audioRef.current;
    if (!audio || !item) return;
    if (!isAudioSeekable(audio)) {
      setIsSeeking(false);
      return;
    }
    suppressSyncUntilRef.current = Date.now() + 350;
    try {
      audio.currentTime = targetSec;
    } catch {
      // Ignore unseekable stream errors
    }
    setCurrentTime(targetSec);
    setIsSeeking(false);
    sendMediaControl("seek", targetSec, 1);
  };

  const pickNextIndex = (): number | null => {
    if (queue.length === 0) return null;
    if (shuffle && queue.length > 1) {
      let rand = Math.floor(Math.random() * queue.length);
      if (rand === queueIndex) {
        rand = (rand + 1) % queue.length;
      }
      return rand;
    }
    if (queueIndex + 1 < queue.length) {
      return queueIndex + 1;
    }
    if (repeatMode === "all") {
      return 0;
    }
    return null;
  };

  const handlePrev = () => {
    if (queue.length === 0) return;
    if (currentTime > 3 && audioRef.current) {
      handleSeekCommit(0);
      return;
    }
    const prevIdx = queueIndex > 0 ? queueIndex - 1 : queue.length - 1;
    sendQueueSelect(prevIdx);
  };

  const handleNext = () => {
    if (queue.length === 0) return;
    const nextIdx =
      pickNextIndex() ?? (queue.length > 1 ? 0 : queueIndex);
    if (nextIdx !== null) {
      sendQueueSelect(nextIdx);
    }
  };

  const handleTrackEnded = () => {
    if (repeatMode === "one" && audioRef.current) {
      suppressSyncUntilRef.current = Date.now() + 350;
      if (isAudioSeekable(audioRef.current)) {
        try {
          audioRef.current.currentTime = 0;
        } catch {
          // Ignore
        }
        tryPlayAudio(audioRef.current);
      } else {
        audioRef.current.load();
        tryPlayAudio(audioRef.current);
      }
      sendMediaControl("seek", 0, 1);
      sendMediaControl("play", 0, 1);
      return;
    }

    const nextIdx = pickNextIndex();
    if (nextIdx !== null) {
      sendQueueSelect(nextIdx);
    } else if (media.is_playing) {
      sendMediaControl("pause", effectiveDuration, 1);
    }
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  const handleClearQueue = () => {
    for (let i = queue.length - 1; i >= 0; i--) {
      sendQueueRemove(i);
    }
    pushToast("Очередь очищена", "info");
  };

  const effectiveDuration = duration || item?.duration_sec || 0;
  const displayedTime = isSeeking ? seekPreview : currentTime;
  const seekPct =
    effectiveDuration > 0
      ? `${Math.min(100, (displayedTime / effectiveDuration) * 100)}%`
      : "0%";
  const volPct = `${localMuted || deafened ? 0 : masterMediaVolume}%`;

  const applyFallbackAudioUrl = (trackId: string, nextUrl: string) => {
    resolvedUrlsRef.current.set(trackId, nextUrl);
    const currentState = useRoomStore.getState();
    if (currentState.media.current?.id !== trackId) return;
    setResolvedDirectUrl(nextUrl);
    const audio = audioRef.current;
    if (audio) {
      const expected = computeExpectedPosition(
        currentState.media,
        currentState.clockOffsetMs
      );
      lastLoadedSrcRef.current = nextUrl;
      setBufferingTrack(true);
      audio.src = nextUrl;
      audio.load();
      let readyHandled = false;
      const onReady = () => {
        if (readyHandled) return;
        readyHandled = true;
        setBufferingTrack(false);
        audio.removeEventListener("loadeddata", onReady);
        audio.removeEventListener("canplay", onReady);
        suppressSyncUntilRef.current = Date.now() + 400;
        if (isAudioSeekable(audio) && Number.isFinite(expected) && expected > 0) {
          try {
            audio.currentTime = expected;
          } catch {
            // Ignore seek before metadata
          }
        }
        if (useRoomStore.getState().media.is_playing) {
          tryPlayAudio(audio);
        }
      };
      audio.addEventListener("loadeddata", onReady);
      audio.addEventListener("canplay", onReady);
    }
  };

  const handleAudioError = () => {
    if (!item || !effectiveUrl) return;
    const trackId = item.id;
    const cloudQuery = buildCloudAudioQuery(item);
    const cloudUrl = buildCloudAudioStreamUrl(serverUrl, cloudQuery);

    // Always prefer European Render cloud streamer on any playback error
    if (!effectiveUrl.includes("/api/audio-stream")) {
      cloudFallbackTrackIdsRef.current.add(trackId);
      applyFallbackAudioUrl(trackId, cloudUrl);
      return;
    }

    // If cloud stream itself errored once, retry once with cache-busting param
    if (!retriedTrackIdsRef.current.has(trackId)) {
      retriedTrackIdsRef.current.add(trackId);
      applyFallbackAudioUrl(trackId, `${cloudUrl}&retry=${Date.now()}`);
      return;
    }

    // Last resort: try local resolveTrackStream
    const fallbackQuery =
      item.original_url ||
      `ytsearch1:${item.artist ? `${item.artist} ` : ""}${item.title}`;

    setResolvingStream(true);
    void resolveTrackStream(fallbackQuery)
      .then((resolved) => {
        if (resolved?.url && !shouldForceCloudStream(resolved.url)) {
          applyFallbackAudioUrl(trackId, resolved.url);
        }
      })
      .catch(() => {})
      .finally(() => {
        setResolvingStream(false);
      });
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 gap-3">
      {/* Hidden synced audio element */}
      <audio
        ref={audioRef}
        onError={() => {
          setBufferingTrack(false);
          handleAudioError();
        }}
        onWaiting={() => setBufferingTrack(true)}
        onCanPlay={(e) => {
          setBufferingTrack(false);
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration(d);
          }
        }}
        onPlaying={() => {
          setBufferingTrack(false);
          setAudioBlocked(false);
        }}
        onPlay={() => setAudioBlocked(false)}
        onTimeUpdate={(e) => {
          if (!isSeeking) setCurrentTime(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          setDuration(
            Number.isFinite(d) && d > 0 ? d : item?.duration_sec || 0
          );
        }}
        onDurationChange={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onEnded={handleTrackEnded}
      />

      {/* Top Search / Playlist URL Bar */}
      <form
        onSubmit={handleAddTrack}
        className="relative z-30 glass-panel rounded-2xl p-2 flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ссылка на плейлист (Spotify, VK, YouTube, Яндекс) или название песни..."
            className="glass-input pl-10 pr-3 py-2 text-xs sm:text-sm rounded-xl"
          />
        </div>

        {/* Save Music Bookmark */}
        <button
          type="button"
          onClick={handleSaveMusicBookmark}
          disabled={!currentBookmarkTarget}
          className={`glass-btn px-2.5 py-2 text-xs rounded-xl shrink-0 transition-all disabled:opacity-40 disabled:pointer-events-none ${
            isCurrentMusicBookmarked
              ? "bg-[#F5A623]/20 border-[#F5A623]/45 text-[#F5A623]"
              : "text-zinc-300 hover:text-[#F5A623]"
          }`}
          title="Сохранить плейлист или трек в закладки"
        >
          <Star
            className={`w-3.5 h-3.5 ${
              isCurrentMusicBookmarked ? "fill-[#F5A623] text-[#F5A623]" : ""
            }`}
          />
          <span className="hidden xl:inline">В закладки</span>
        </button>

        {/* Music Bookmarks Popover */}
        <div className="relative shrink-0" ref={bookmarksRef}>
          <button
            type="button"
            onClick={() => setBookmarksOpen((v) => !v)}
            className={`glass-btn px-2.5 py-2 text-xs rounded-xl ${
              bookmarksOpen ? "accent-pill-active" : "text-zinc-200"
            }`}
            title="Сохранённые плейлисты и треки"
          >
            <Bookmark className="w-3.5 h-3.5 text-[#F5A623]" />
            <span className="hidden lg:inline">Закладки</span>
            {musicBookmarks.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono bg-white/10 text-zinc-200 leading-none">
                {musicBookmarks.length}
              </span>
            )}
          </button>

          {bookmarksOpen && (
            <div className="absolute top-full right-0 mt-2 w-80 glass-panel glow-border rounded-2xl p-3 z-50 animate-modal-in space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
                <span className="text-xs font-semibold text-white">
                  📚 Закладки плейлистов ({musicBookmarks.length})
                </span>
                <button
                  type="button"
                  onClick={() => setBookmarksOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {musicBookmarks.length === 0 ? (
                <div className="py-5 text-center text-xs text-zinc-400">
                  <p>Закладок плейлистов пока нет</p>
                  <p className="text-[10px] text-zinc-500 mt-1">
                    Вставьте ссылку и нажмите «⭐ В закладки», чтобы быстро запускать любимые плейлисты
                  </p>
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto space-y-1.5 pr-0.5">
                  {musicBookmarks.map((b) => (
                    <div
                      key={b.id}
                      onClick={() => {
                        setBookmarksOpen(false);
                        void addMusicFromQuery(b.url);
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

        <button
          type="submit"
          disabled={resolvingQuery || !query.trim()}
          className="velvet-btn px-4 py-2 text-xs sm:text-sm rounded-xl shrink-0"
        >
          {resolvingQuery ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Импорт...</span>
            </>
          ) : (
            <>
              <Plus className="w-4 h-4" />
              <span>Добавить</span>
            </>
          )}
        </button>
      </form>

      {/* Main Split Stage: Now Playing + Shared Queue */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Now Playing Card */}
        <div className="lg:col-span-7 glass-panel rounded-3xl p-6 flex flex-col justify-between relative overflow-hidden min-h-0">
          {/* Ambient Background Artwork */}
          <div
            className="absolute inset-0 bg-cover bg-center opacity-15 blur-2xl scale-110 pointer-events-none transition-all duration-700"
            style={{
              backgroundImage: `url(${item?.thumbnail || musicBgUrl})`,
            }}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#0C0D10]/95 via-[#14161B]/80 to-[#14161B]/65 pointer-events-none" />

          {/* Floating Live Reactions Overlay */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden z-20">
            {reactions.map((r) => (
              <div
                key={r.id}
                style={{
                  left: `${Math.min(86, Math.max(10, r.x))}%`,
                  bottom: "18%",
                }}
                className="absolute -translate-x-1/2 flex flex-col items-center animate-reaction-float"
              >
                <span className="text-3xl drop-shadow-[0_4px_12px_rgba(0,0,0,0.75)]">
                  {r.emoji}
                </span>
                <span className="mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#14161B]/90 border border-white/10 text-zinc-200 whitespace-nowrap">
                  {r.nickname}
                </span>
              </div>
            ))}
          </div>

          {/* Artwork & Track Meta */}
          <div className="relative z-10 flex flex-col items-center text-center my-auto py-2">
            <div className="relative mb-5">
              <div
                className={`w-44 h-44 sm:w-52 sm:h-52 rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-[#1A1D24] flex items-center justify-center transition-transform duration-500 ${
                  media.is_playing ? "scale-100" : "scale-95 opacity-90"
                }`}
              >
                {item?.thumbnail ? (
                  <img
                    src={item.thumbnail}
                    alt={item.title}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-[#FF4D4D]/20 via-[#1A1D24] to-[#F5A623]/15 flex items-center justify-center">
                    <Disc3
                      className={`w-20 h-20 text-[#FF6B4A]/85 ${
                        media.is_playing ? "animate-spin" : ""
                      }`}
                      style={{ animationDuration: "8s" }}
                    />
                  </div>
                )}
              </div>

              {resolvingStream || bufferingTrack ? (
                <span className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-3 py-0.5 rounded-full glass-panel border border-[#FF4D4D]/45 text-[11px] text-[#FF8585] inline-flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Загрузка трека...</span>
                </span>
              ) : (
                !media.is_playing &&
                media.last_actor &&
                item && (
                  <span className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap px-3 py-0.5 rounded-full glass-panel border border-[#F5A623]/40 text-[11px] text-amber-200">
                    На паузе: {media.last_actor}
                  </span>
                )
              )}
            </div>

            <h2 className="text-lg sm:text-xl font-bold text-white max-w-md truncate">
              {item ? item.title : "Очередь пуста"}
            </h2>
            <p className="text-xs sm:text-sm text-zinc-400 mt-1 max-w-sm truncate">
              {item
                ? item.artist || "Синхронное воспроизведение VelvetSync"
                : "Вставьте ссылку на трек или плейлист до 50 треков сверху"}
            </p>

            {audioBlocked && item && (
              <button
                type="button"
                onClick={() => {
                  const audio = audioRef.current;
                  if (audio) {
                    tryPlayAudio(audio);
                  }
                }}
                className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-[#FF4D4D] to-[#FF6B4A] hover:brightness-110 text-white text-xs font-semibold shadow-xl shadow-[#FF4D4D]/35 border border-white/20 animate-bounce transition-all"
              >
                <span>🔊 Включить звук плеера</span>
              </button>
            )}

            {/* Real-time Audio Visualizer Canvas */}
            <div className="w-full max-w-md mt-4">
              <canvas
                ref={canvasRef}
                width={420}
                height={52}
                className="w-full h-13 opacity-95"
              />
            </div>

            {/* Quick Reactions Row */}
            <div className="mt-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/35 border border-white/[0.07]">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => sendReaction(emoji)}
                  className="w-7 h-7 rounded-full hover:bg-white/10 hover:scale-115 active:scale-90 transition-transform text-sm"
                  title="Отправить реакцию"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          {/* Playback Controls */}
          <div className="relative z-10 space-y-3 pt-2">
            {/* Seekbar */}
            <div className="flex items-center gap-3">
              <span className="text-[11px] font-mono text-zinc-300 w-10 text-right shrink-0">
                {formatTime(displayedTime)}
              </span>
              <input
                type="range"
                min={0}
                max={effectiveDuration || 100}
                step={0.1}
                disabled={!item || resolvingStream}
                value={Math.min(displayedTime, effectiveDuration || 100)}
                onMouseDown={() => {
                  setIsSeeking(true);
                  setSeekPreview(currentTime);
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSeekPreview(val);
                  if (!isSeeking) handleSeekCommit(val);
                }}
                onMouseUp={(e) =>
                  handleSeekCommit(Number((e.target as HTMLInputElement).value))
                }
                style={{ "--slider-pct": seekPct } as React.CSSProperties}
                className="velvet-slider flex-1"
              />
              <span className="text-[11px] font-mono text-zinc-400 w-10 shrink-0">
                {formatTime(effectiveDuration)}
              </span>
            </div>

            {/* Transport & Volume */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              {/* Volume */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setLocalMuted((m) => !m)}
                  className="p-2 rounded-xl text-zinc-300 hover:text-white hover:bg-white/10 transition-colors"
                  title="Громкость музыки"
                >
                  {localMuted || deafened || masterMediaVolume === 0 ? (
                    <VolumeX className="w-4 h-4 text-[#FF4D4D]" />
                  ) : (
                    <Volume2 className="w-4 h-4 text-[#F5A623]" />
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
                  className="velvet-slider w-20 sm:w-24"
                />
              </div>

              {/* Shuffle · Prev · Play/Pause · Next · Repeat */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShuffle((s) => !s)}
                  className={`p-2 rounded-xl border transition-colors ${
                    shuffle
                      ? "accent-pill-active"
                      : "bg-white/[0.04] border-transparent text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                  }`}
                  title={shuffle ? "Перемешивание вкл." : "Перемешивание выкл."}
                >
                  <Shuffle className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handlePrev}
                  disabled={queue.length === 0}
                  className="glass-btn p-2.5 rounded-2xl"
                  title="Предыдущий трек"
                >
                  <SkipBack className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={!item || resolvingStream}
                  className="velvet-btn w-12 h-12 rounded-2xl p-0"
                  title={media.is_playing ? "Пауза" : "Играть"}
                >
                  {resolvingStream ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : media.is_playing ? (
                    <Pause className="w-5 h-5" />
                  ) : (
                    <Play className="w-5 h-5 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleNext}
                  disabled={queue.length === 0}
                  className="glass-btn p-2.5 rounded-2xl"
                  title="Следующий трек"
                >
                  <SkipForward className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={cycleRepeat}
                  className={`p-2 rounded-xl border transition-colors ${
                    repeatMode !== "off"
                      ? "bg-[#F5A623]/20 border-[#F5A623]/45 text-[#F5A623]"
                      : "bg-white/[0.04] border-transparent text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                  }`}
                  title={
                    repeatMode === "off"
                      ? "Повтор выкл."
                      : repeatMode === "all"
                      ? "Повтор всей очереди"
                      : "Повтор одного трека"
                  }
                >
                  {repeatMode === "one" ? (
                    <Repeat1 className="w-4 h-4" />
                  ) : (
                    <Repeat className="w-4 h-4" />
                  )}
                </button>
              </div>

              <div className="hidden sm:block w-24 text-right text-[11px] font-mono text-zinc-500">
                {queue.length > 0
                  ? `${Math.max(1, queueIndex + 1)} / ${queue.length}`
                  : "0 треков"}
              </div>
            </div>
          </div>
        </div>

        {/* Shared Queue List */}
        <div className="lg:col-span-5 glass-panel rounded-3xl flex flex-col min-h-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
              <ListMusic className="w-4 h-4 text-[#FF6B4A]" />
              <span>Общая очередь</span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-white/5 text-zinc-400">
                {queue.length}
              </span>
            </div>

            {queue.length > 0 && (
              <button
                type="button"
                onClick={handleClearQueue}
                className="text-[11px] text-zinc-400 hover:text-[#FF6B6B] transition-colors"
                title="Очистить всю очередь"
              >
                Очистить
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {queue.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-zinc-500">
                <Music className="w-8 h-8 mb-2 opacity-30" />
                <p className="text-xs">Очередь треков пока пуста</p>
                <p className="text-[11px] text-zinc-500/80 mt-1">
                  Любой участник может добавить трек или плейлист до 50 треков
                </p>
              </div>
            ) : (
              queue.map((track, idx) => {
                const isCurrent =
                  idx === queueIndex || (item && track.id === item.id);
                return (
                  <div
                    key={`${track.id}-${idx}`}
                    onClick={() => sendQueueSelect(idx)}
                    className={`group flex items-center gap-3 p-2.5 rounded-2xl cursor-pointer transition-all border ${
                      isCurrent
                        ? "bg-[#FF4D4D]/15 border-[#FF4D4D]/45"
                        : "bg-[#1A1D24] border-transparent hover:bg-[#222630] hover:border-white/[0.08]"
                    }`}
                  >
                    <div className="relative w-10 h-10 rounded-xl overflow-hidden bg-[#101217] border border-white/10 shrink-0 flex items-center justify-center">
                      {track.thumbnail ? (
                        <img
                          src={track.thumbnail}
                          alt={track.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music className="w-4 h-4 text-[#FF6B4A]" />
                      )}
                      {isCurrent && media.is_playing && (
                        <div className="absolute inset-0 bg-black/55 flex items-end justify-center gap-[2px] pb-2">
                          <span className="w-[3px] h-3 bg-[#FF4D4D] rounded-full animate-pulse" />
                          <span
                            className="w-[3px] h-4 bg-[#FF6B4A] rounded-full animate-pulse"
                            style={{ animationDelay: "0.2s" }}
                          />
                          <span
                            className="w-[3px] h-2.5 bg-[#F5A623] rounded-full animate-pulse"
                            style={{ animationDelay: "0.4s" }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div
                        className={`text-xs font-semibold truncate ${
                          isCurrent ? "text-white" : "text-zinc-200"
                        }`}
                      >
                        {track.title}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate mt-0.5 flex items-center gap-1.5">
                        <span className="truncate">
                          {track.artist || "Аудио"}
                        </span>
                        {track.duration_sec ? (
                          <span className="font-mono text-zinc-500 shrink-0">
                            · {formatTime(track.duration_sec)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        sendQueueRemove(idx);
                      }}
                      className="p-1.5 rounded-xl text-zinc-400 opacity-0 group-hover:opacity-100 hover:text-[#FF6B6B] hover:bg-[#FF4D4D]/15 transition-all shrink-0"
                      title="Удалить из очереди"
                      aria-label="Удалить из очереди"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
