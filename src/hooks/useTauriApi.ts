import { invoke } from "@tauri-apps/api/core";
import type {
  DependenciesStatus,
  MediaItem,
  MediaSourceType,
  ResolvedMediaResult,
  RoomMode,
  ServerInfo,
} from "../types/protocol";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriEnv(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.__TAURI_INTERNALS__ !== "undefined"
  );
}

function browserFallbackResolve(
  rawUrl: string,
  _mode: RoomMode
): ResolvedMediaResult {
  const url = rawUrl.trim();
  const lower = url.toLowerCase();

  let sourceType: MediaSourceType = "direct";
  let resolvedUrl = url;
  let title = url;

  const ytMatch = url.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
  );
  if (ytMatch) {
    sourceType = "embed";
    resolvedUrl = `https://www.youtube.com/embed/${ytMatch[1]}?enablejsapi=1`;
    title = `YouTube (${ytMatch[1]})`;
  } else if (lower.includes(".m3u8")) {
    sourceType = "hls";
    title = url.split("/").pop()?.split("?")[0] || "HLS Stream";
  } else {
    try {
      const parsed = new URL(url);
      title = decodeURIComponent(
        parsed.pathname.split("/").pop() || parsed.hostname
      );
    } catch {
      // Keep raw url as title
    }
  }

  const item: MediaItem = {
    id: `browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url: resolvedUrl,
    original_url: url,
    title,
    artist: null,
    thumbnail: null,
    duration_sec: null,
    source_type: sourceType,
    qualities: [
      {
        label: "Оригинал",
        url: resolvedUrl,
        source_type: sourceType,
        height: null,
      },
    ],
    needs_proxy: false,
  };

  return {
    items: [item],
    resolved_via: "browser-fallback",
  };
}

export async function startLocalServer(port = 7878): Promise<ServerInfo> {
  if (!isTauriEnv()) {
    return {
      ws_url: `ws://127.0.0.1:${port}/ws`,
      local_ips: ["127.0.0.1"],
      port,
      running: false,
    };
  }
  return invoke<ServerInfo>("start_local_server", { port });
}

export async function stopLocalServer(): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("stop_local_server");
}

export async function getServerStatus(): Promise<ServerInfo> {
  if (!isTauriEnv()) {
    return {
      ws_url: "ws://127.0.0.1:7878/ws",
      local_ips: ["127.0.0.1"],
      port: 7878,
      running: false,
    };
  }
  return invoke<ServerInfo>("get_server_status");
}

export async function resolveMedia(
  url: string,
  mode: RoomMode
): Promise<ResolvedMediaResult> {
  if (!isTauriEnv()) {
    return browserFallbackResolve(url, mode);
  }
  return invoke<ResolvedMediaResult>("resolve_media", { url, mode });
}

export async function checkDependencies(): Promise<DependenciesStatus> {
  if (!isTauriEnv()) {
    return {
      yt_dlp_available: false,
      ffmpeg_available: false,
    };
  }
  return invoke<DependenciesStatus>("check_dependencies");
}

export async function openCinemaBrowser(
  url: string,
  title?: string
): Promise<void> {
  if (!isTauriEnv()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke<void>("open_cinema_browser", {
    url,
    title: title ?? null,
  });
}

export async function controlCinemaBrowser(
  action: string,
  positionSec?: number
): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("control_cinema_browser", {
    action,
    positionSec: positionSec ?? null,
  });
}

export async function closeCinemaBrowser(): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("close_cinema_browser");
}

export async function embedCinemaWebview(
  url: string,
  x: number,
  y: number,
  width: number,
  height: number
): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("embed_cinema_webview", { url, x, y, width, height });
}

export async function resizeCinemaWebview(
  x: number,
  y: number,
  width: number,
  height: number
): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("resize_cinema_webview", { x, y, width, height });
}

export async function closeCinemaWebview(): Promise<void> {
  if (!isTauriEnv()) {
    return;
  }
  await invoke<void>("close_cinema_webview");
}

export async function resolveTrackStream(target: string): Promise<MediaItem> {
  if (!isTauriEnv()) {
    const fallbackUrl = target.replace(/^lazy:/, "");
    return {
      id: `lazy-${Date.now()}`,
      url: fallbackUrl,
      original_url: fallbackUrl,
      title: fallbackUrl,
      artist: null,
      thumbnail: null,
      duration_sec: null,
      source_type: fallbackUrl.includes(".m3u8") ? "hls" : "direct",
      qualities: [],
      needs_proxy: false,
    };
  }
  return invoke<MediaItem>("resolve_track_stream", { target });
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_notes: string;
  download_url?: string | null;
  release_page_url: string;
}

export async function checkForUpdates(): Promise<UpdateInfo | null> {
  if (!isTauriEnv()) {
    return null;
  }
  return invoke<UpdateInfo>("check_for_updates");
}

export async function installUpdate(downloadUrl: string): Promise<void> {
  if (!isTauriEnv()) {
    window.open(downloadUrl, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke<void>("install_update", { downloadUrl });
}

export function useTauriApi() {
  return {
    isTauri: isTauriEnv(),
    startLocalServer,
    stopLocalServer,
    getServerStatus,
    resolveMedia,
    checkDependencies,
    openCinemaBrowser,
    controlCinemaBrowser,
    closeCinemaBrowser,
    embedCinemaWebview,
    resizeCinemaWebview,
    closeCinemaWebview,
    resolveTrackStream,
    checkForUpdates,
    installUpdate,
  };
}
