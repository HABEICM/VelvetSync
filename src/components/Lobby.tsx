import React, { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Film,
  Loader2,
  Music,
  RefreshCw,
  Server,
  Sparkles,
  Wifi,
  AlertTriangle,
  ArrowRight,
  Radio,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomSocket } from "../hooks/useRoomSocket";
import {
  checkDependencies,
  getServerStatus,
  startLocalServer,
  stopLocalServer,
} from "../hooks/useTauriApi";
import type { DependenciesStatus, RoomMode } from "../types/protocol";
const logoUrl = new URL("../assets/velvetsync-logo.png", import.meta.url).href;
const cinemaBgUrl = new URL("../assets/cinema-bg.png", import.meta.url).href;
const musicBgUrl = new URL("../assets/music-bg.png", import.meta.url).href;

const AVATAR_COLORS = [
  "#7C5CFF",
  "#38BDF8",
  "#EC4899",
  "#10B981",
  "#F59E0B",
  "#EF4444",
  "#8B5CF6",
  "#06B6D4",
];

function generateRoomCode(mode: RoomMode): string {
  const prefix = mode === "video" ? "KINO" : "BEAT";
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${num}`;
}

export const Lobby: React.FC = () => {
  const connecting = useRoomStore((s) => s.connecting);
  const error = useRoomStore((s) => s.error);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const setLocalServerInfo = useRoomStore((s) => s.setLocalServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const lastNickname = useSettingsStore((s) => s.lastNickname);
  const lastServerUrl = useSettingsStore((s) => s.lastServerUrl);

  const { connect } = useRoomSocket();

  const [tab, setTab] = useState<"create" | "join">("create");
  const [roomMode, setRoomMode] = useState<RoomMode>("video");
  const [nickname, setNickname] = useState(lastNickname || "Гость");
  const [avatarColor, setAvatarColor] = useState(AVATAR_COLORS[0]);
  const [createCode, setCreateCode] = useState(() => generateRoomCode("video"));
  const [joinCode, setJoinCode] = useState("");
  const [serverUrl, setServerUrl] = useState(
    lastServerUrl || "ws://127.0.0.1:7878/ws"
  );

  const [useEmbeddedServer, setUseEmbeddedServer] = useState(true);
  const [serverPort, setServerPort] = useState(7878);
  const [serverBusy, setServerBusy] = useState(false);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const [deps, setDeps] = useState<DependenciesStatus | null>(null);

  useEffect(() => {
    let active = true;
    checkDependencies()
      .then((res) => {
        if (active) setDeps(res);
      })
      .catch(() => {
        if (active) setDeps({ yt_dlp_available: false, ffmpeg_available: false });
      });

    getServerStatus()
      .then((info) => {
        if (active && info) {
          setLocalServerInfo(info);
          if (info.running && info.port) {
            setServerPort(info.port);
          }
        }
      })
      .catch(() => {
        // Not running in Tauri or server not started
      });

    return () => {
      active = false;
    };
  }, [setLocalServerInfo]);

  const handleModeChange = (nextMode: RoomMode) => {
    setRoomMode(nextMode);
    setCreateCode((prev) => {
      const digits = prev.split("-")[1] || String(Math.floor(1000 + Math.random() * 9000));
      return `${nextMode === "video" ? "KINO" : "BEAT"}-${digits}`;
    });
  };

  const handleStartServer = async () => {
    setServerBusy(true);
    try {
      const info = await startLocalServer(serverPort);
      setLocalServerInfo(info);
      setServerUrl(info.ws_url || `ws://127.0.0.1:${info.port}/ws`);
      pushToast(`Сервер запущен на порту ${info.port}`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Не удалось запустить сервер: ${msg}`, "error");
    } finally {
      setServerBusy(false);
    }
  };

  const handleStopServer = async () => {
    setServerBusy(true);
    try {
      await stopLocalServer();
      setLocalServerInfo(null);
      pushToast("Встроенный сервер остановлен", "info");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка остановки сервера: ${msg}`, "error");
    } finally {
      setServerBusy(false);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIp(text);
      pushToast("Адрес скопирован в буфер обмена", "success");
      setTimeout(() => setCopiedIp((c) => (c === text ? null : c)), 1800);
    } catch {
      pushToast("Не удалось скопировать адрес", "warning");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNick = nickname.trim() || "Гость";
    const targetRoom = (tab === "create" ? createCode : joinCode).trim().toUpperCase();

    if (!targetRoom) {
      pushToast("Введите код комнаты", "warning");
      return;
    }

    let targetWsUrl = serverUrl.trim() || `ws://127.0.0.1:${serverPort}/ws`;

    if (tab === "create" && useEmbeddedServer) {
      if (!localServerInfo?.running) {
        setServerBusy(true);
        try {
          const info = await startLocalServer(serverPort);
          setLocalServerInfo(info);
          targetWsUrl = info.ws_url || `ws://127.0.0.1:${info.port}/ws`;
          setServerUrl(targetWsUrl);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          pushToast(`Не удалось запустить локальный сервер: ${msg}`, "error");
          setServerBusy(false);
          return;
        } finally {
          setServerBusy(false);
        }
      } else {
        targetWsUrl =
          localServerInfo.ws_url || `ws://127.0.0.1:${localServerInfo.port}/ws`;
      }
    }

    connect({
      serverUrl: targetWsUrl,
      roomId: targetRoom,
      mode: roomMode,
      nickname: cleanNick,
      avatarColor,
    });
  };

  const bgImage = roomMode === "video" ? cinemaBgUrl : musicBgUrl;
  const initials = (nickname.trim() || "Г").slice(0, 2).toUpperCase();

  return (
    <div className="relative h-full w-full overflow-y-auto flex items-center justify-center p-4 sm:p-6">
      {/* Atmospheric Backdrop */}
      <div
        className="fixed inset-0 bg-cover bg-center transition-all duration-700 scale-105 opacity-35"
        style={{ backgroundImage: `url(${bgImage})` }}
      />
      <div className="fixed inset-0 bg-gradient-to-br from-[#0B0D12]/90 via-[#0B0D12]/80 to-[#12151E]/95" />
      <div className="fixed -top-40 -left-40 w-[34rem] h-[34rem] rounded-full bg-velvet-500/20 blur-[120px] pointer-events-none" />
      <div className="fixed -bottom-40 -right-40 w-[32rem] h-[32rem] rounded-full bg-cyanGlow-400/15 blur-[120px] pointer-events-none" />

      {/* Main Centered Glass Card */}
      <div className="relative z-10 w-full max-w-xl glass-panel glow-border rounded-3xl p-6 sm:p-8 my-auto">
        {/* Brand Header */}
        <div className="flex items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl overflow-hidden bg-obsidian-800 border border-white/15 shadow-glow flex items-center justify-center shrink-0">
              <img
                src={logoUrl}
                alt="VelvetSync"
                className="w-full h-full object-cover"
              />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight velvet-gradient-text">
                VelvetSync
              </h1>
              <p className="text-xs text-slate-400">
                Синхронное кино, музыка и голосовой чат
              </p>
            </div>
          </div>

          {/* Dependency Status Pill */}
          <div
            className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] bg-white/[0.04] border border-white/10"
            title="Статус локальных модулей извлечения потоков"
          >
            {deps === null ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin text-slate-400" />
                <span className="text-slate-400">Проверка...</span>
              </>
            ) : deps.yt_dlp_available && deps.ffmpeg_available ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-300 font-medium">
                  yt-dlp · ffmpeg готовы
                </span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                <span className="text-amber-300">
                  {deps.yt_dlp_available ? "yt-dlp ОК" : "нет yt-dlp"} ·{" "}
                  {deps.ffmpeg_available ? "ffmpeg ОК" : "нет ffmpeg"}
                </span>
              </>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Nickname & Avatar Picker */}
          <div className="glass-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-3">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center text-sm font-bold text-white shadow-lg shrink-0 transition-colors"
                style={{ backgroundColor: avatarColor }}
              >
                {initials}
              </div>
              <div className="flex-1">
                <label className="block text-[11px] font-medium text-slate-400 mb-1">
                  Ваш никнейм
                </label>
                <input
                  type="text"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="Введите имя..."
                  maxLength={24}
                  className="glass-input py-2 px-3 text-sm rounded-xl"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-400">Цвет аватара</span>
              <div className="flex items-center gap-1.5">
                {AVATAR_COLORS.map((color) => {
                  const selected = color === avatarColor;
                  return (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setAvatarColor(color)}
                      className={`w-6 h-6 rounded-full transition-transform ${
                        selected
                          ? "scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#12151E]"
                          : "opacity-75 hover:opacity-100 hover:scale-105"
                      }`}
                      style={{ backgroundColor: color }}
                      aria-label={`Выбрать цвет ${color}`}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {/* Room Mode Selector */}
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-2">
              Режим комнаты
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleModeChange("video")}
                className={`flex items-center gap-3 rounded-2xl p-3.5 border text-left transition-all duration-200 ${
                  roomMode === "video"
                    ? "bg-velvet-500/20 border-velvet-400/70 shadow-glow"
                    : "bg-white/[0.03] border-white/10 hover:bg-white/[0.06]"
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    roomMode === "video"
                      ? "velvet-gradient text-white"
                      : "bg-white/5 text-slate-400"
                  }`}
                >
                  <Film className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">
                    Кинозал (Видео)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    YouTube, VK, HLS, экран
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleModeChange("music")}
                className={`flex items-center gap-3 rounded-2xl p-3.5 border text-left transition-all duration-200 ${
                  roomMode === "music"
                    ? "bg-cyanGlow-400/20 border-cyanGlow-400/70 shadow-glow-cyan"
                    : "bg-white/[0.03] border-white/10 hover:bg-white/[0.06]"
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    roomMode === "music"
                      ? "bg-gradient-to-br from-cyanGlow-400 to-velvet-500 text-white"
                      : "bg-white/5 text-slate-400"
                  }`}
                >
                  <Music className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">
                    Музыкальная комната
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Очередь, плейлисты, бит
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* Create / Join Tabs */}
          <div className="p-1 rounded-2xl bg-black/35 border border-white/[0.08] grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setTab("create")}
              className={`py-2 rounded-xl text-xs font-semibold transition-all ${
                tab === "create"
                  ? "bg-velvet-500/30 text-white border border-velvet-400/40 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Создать комнату
            </button>
            <button
              type="button"
              onClick={() => setTab("join")}
              className={`py-2 rounded-xl text-xs font-semibold transition-all ${
                tab === "join"
                  ? "bg-velvet-500/30 text-white border border-velvet-400/40 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Войти в комнату
            </button>
          </div>

          {/* Tab Content */}
          {tab === "create" ? (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Код новой комнаты
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={createCode}
                    onChange={(e) => setCreateCode(e.target.value.toUpperCase())}
                    className="glass-input font-mono text-sm tracking-wider uppercase"
                  />
                  <button
                    type="button"
                    onClick={() => setCreateCode(generateRoomCode(roomMode))}
                    className="glass-btn p-2.5 shrink-0"
                    title="Сгенерировать другой код"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Embedded Rust Server Toggle */}
              <div className="glass-card rounded-2xl p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-xl bg-velvet-500/20 text-velvet-300 flex items-center justify-center shrink-0">
                      <Server className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Запустить встроенный Rust-сервер на этом ПК
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Друзья смогут подключиться по LAN / Radmin VPN
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUseEmbeddedServer((v) => !v)}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      useEmbeddedServer ? "bg-velvet-500" : "bg-white/15"
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        useEmbeddedServer ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>
                </div>

                {useEmbeddedServer ? (
                  <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-slate-400 shrink-0">
                        Порт:
                      </label>
                      <input
                        type="number"
                        min={1024}
                        max={65535}
                        value={serverPort}
                        disabled={Boolean(localServerInfo?.running)}
                        onChange={(e) =>
                          setServerPort(Number(e.target.value) || 7878)
                        }
                        className="glass-input py-1.5 px-3 w-28 font-mono text-xs"
                      />

                      {localServerInfo?.running ? (
                        <button
                          type="button"
                          onClick={handleStopServer}
                          disabled={serverBusy}
                          className="ml-auto glass-btn py-1.5 px-3 text-xs text-rose-300 border-rose-400/30 hover:bg-rose-500/20"
                        >
                          {serverBusy ? "..." : "Остановить"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleStartServer}
                          disabled={serverBusy}
                          className="ml-auto glass-btn py-1.5 px-3 text-xs text-emerald-300 border-emerald-400/30 hover:bg-emerald-500/20"
                        >
                          {serverBusy ? "Запуск..." : "Запустить сейчас"}
                        </button>
                      )}
                    </div>

                    {localServerInfo?.running && (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center gap-1.5 text-[11px] text-emerald-300 font-medium">
                          <Radio className="w-3 h-3 animate-pulse" />
                          <span>
                            Сервер активен · передайте адрес друзьям:
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(localServerInfo.local_ips.length > 0
                            ? localServerInfo.local_ips.map(
                                (ip) => `ws://${ip}:${localServerInfo.port}/ws`
                              )
                            : [localServerInfo.ws_url]
                          ).map((addr) => (
                            <button
                              key={addr}
                              type="button"
                              onClick={() => handleCopy(addr)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-mono bg-black/40 border border-white/10 hover:border-cyanGlow-400/50 text-cyanGlow-400 transition-colors"
                            >
                              <span>{addr}</span>
                              {copiedIp === addr ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3 opacity-70" />
                              )}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="pt-2 border-t border-white/[0.07]">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Адрес внешнего сервера (WebSocket)
                    </label>
                    <input
                      type="text"
                      value={serverUrl}
                      onChange={(e) => setServerUrl(e.target.value)}
                      placeholder="ws://26.x.x.x:7878/ws"
                      className="glass-input py-2 px-3 font-mono text-xs"
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Код комнаты
                </label>
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="Например: KINO-4821"
                  className="glass-input font-mono text-sm tracking-wider uppercase"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Адрес сервера (WebSocket URL)
                </label>
                <div className="relative">
                  <Wifi className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    placeholder="ws://127.0.0.1:7878/ws"
                    className="glass-input pl-10 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Error Notice */}
          {error && (
            <div className="rounded-2xl px-3.5 py-2.5 text-xs bg-rose-500/15 border border-rose-400/35 text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={connecting || serverBusy}
            className="velvet-btn w-full py-3.5 text-sm font-semibold rounded-2xl"
          >
            {connecting || serverBusy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {serverBusy ? "Запуск сервера..." : "Подключение к комнате..."}
                </span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>
                  {tab === "create"
                    ? "Создать и войти в комнату"
                    : "Подключиться к комнате"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
