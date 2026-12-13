import React, { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Film,
  Gamepad2,
  Globe,
  Lock,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Radio,
  Trash2,
  X,
} from "lucide-react";
import { useRoomStore } from "./store/roomStore";
import { useSettingsStore } from "./store/settingsStore";
import { useRoomSocket } from "./hooks/useRoomSocket";
import { useWebRTC } from "./hooks/useWebRTC";
import {
  closeCinemaWebview,
  getServerStatus,
  isTauriEnv,
  startLocalServer,
} from "./hooks/useTauriApi";
import {
  AuthScreen,
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
  wsToHttpOrigin,
  type AuthSession,
  type AuthUser,
} from "./components/AuthScreen";
import { MainMenu } from "./components/MainMenu";
import { MiniGame } from "./components/MiniGame";
import { VideoPlayer } from "./components/VideoPlayer";
import { MusicRoom } from "./components/MusicRoom";
import { VoicePanel } from "./components/VoicePanel";
import { ChatPanel } from "./components/ChatPanel";
import { BottomDock } from "./components/BottomDock";
import { ScreenShareModal } from "./components/ScreenShareModal";
import { ToastContainer } from "./components/ToastContainer";

const logoUrl = new URL("./assets/velvetsync-logo.png", import.meta.url).href;

export const App: React.FC = () => {
  const connected = useRoomStore((s) => s.connected);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const hostPeerId = useRoomStore((s) => s.hostPeerId);
  const peers = useRoomStore((s) => s.peers);
  const roomId = useRoomStore((s) => s.roomId);
  const roomMode = useRoomStore((s) => s.roomMode);
  const isPublic = useRoomStore((s) => s.isPublic);
  const serverUrl = useRoomStore((s) => s.serverUrl);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const setLocalServerInfo = useRoomStore((s) => s.setLocalServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const lastServerUrl = useSettingsStore((s) => s.lastServerUrl);

  const { disconnect, sendCloseRoom } = useRoomSocket();
  const webrtc = useWebRTC();

  const [session, setSession] = useState<AuthSession | null>(() =>
    loadAuthSession()
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [screenModalOpen, setScreenModalOpen] = useState(false);
  const [miniGameOpen, setMiniGameOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Auto-start embedded Rust server on launch if using local server in Tauri
  useEffect(() => {
    let active = true;
    const initLocalServer = async () => {
      if (!isTauriEnv()) return;
      try {
        const status = await getServerStatus();
        if (!active) return;

        if (status?.running) {
          setLocalServerInfo(status);
          return;
        }

        const savedUrl = useSettingsStore.getState().lastServerUrl || "";
        const wantsLocal =
          !savedUrl ||
          savedUrl.includes("127.0.0.1") ||
          savedUrl.includes("localhost");

        if (wantsLocal) {
          const started = await startLocalServer(7878);
          if (active) {
            setLocalServerInfo(started);
          }
        }
      } catch {
        // Ignore auto-start errors
      }
    };

    void initLocalServer();
    return () => {
      active = false;
    };
  }, [setLocalServerInfo]);

  // Background token validation with GET /api/auth/me
  useEffect(() => {
    if (!session || !session.token) return;
    let active = true;

    const verifyToken = async () => {
      try {
        const origin = wsToHttpOrigin(
          lastServerUrl || "ws://127.0.0.1:7878/ws"
        );
        const res = await fetch(`${origin}/api/auth/me`, {
          headers: { Authorization: `Bearer ${session.token}` },
        });
        if (!active) return;

        if (res.status === 401) {
          clearAuthSession();
          setSession(null);
          return;
        }
        if (res.ok) {
          const user = (await res.json()) as AuthUser;
          if (user && user.id) {
            const refreshed: AuthSession = {
              token: session.token,
              user,
            };
            saveAuthSession(refreshed);
            setSession(refreshed);
          }
        }
      } catch {
        // Keep cached session if server is starting/offline
      }
    };

    const timer = setTimeout(() => void verifyToken(), 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [lastServerUrl, session?.token]);

  // Close MiniGame modal on Escape
  useEffect(() => {
    if (!miniGameOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMiniGameOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [miniGameOpen]);

  const cleanupMediaAndWebviews = () => {
    setMiniGameOpen(false);
    setScreenModalOpen(false);
    void closeCinemaWebview().catch(() => {});
    if (webrtc.screenSharing) {
      webrtc.stopScreenShare();
    }
    if (webrtc.voiceActive) {
      webrtc.stopVoice();
    }
  };

  const handleLeaveRoom = () => {
    cleanupMediaAndWebviews();
    disconnect();
  };

  const handleDeleteRoom = () => {
    cleanupMediaAndWebviews();
    sendCloseRoom();
    disconnect();
  };

  const handleLogout = () => {
    if (connected) {
      handleLeaveRoom();
    }
    clearAuthSession();
    setSession(null);
    pushToast("Вы вышли из аккаунта", "info");
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomId);
      setCopiedCode(true);
      pushToast(`Код комнаты «${roomId}» скопирован`, "success");
      setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      pushToast("Не удалось скопировать код", "warning");
    }
  };

  // 1. Auth Screen
  if (!session) {
    return (
      <div className="h-screen w-screen overflow-hidden bg-[#0C0D10]">
        <AuthScreen onAuthenticated={(s) => setSession(s)} />
        <ToastContainer />
      </div>
    );
  }

  // 2. Main Menu Hub
  if (!connected) {
    return (
      <div className="h-screen w-screen overflow-hidden bg-[#0C0D10]">
        <MainMenu
          session={session}
          onLogout={handleLogout}
          onUpdateProfile={(next) => setSession(next)}
        />
        <ToastContainer />
      </div>
    );
  }

  // 3. Active Room View
  let serverHost = serverUrl;
  try {
    serverHost = new URL(serverUrl.replace(/^ws/i, "http")).host;
  } catch {
    // keep raw
  }

  const canDeleteRoom =
    (selfPeerId !== null && selfPeerId === hostPeerId) || peers.length <= 1;

  return (
    <div className="relative h-screen w-screen overflow-hidden studio-backdrop flex flex-col p-3 gap-3 animate-fade-in">
      {/* Top Header Bar */}
      <header className="relative z-10 shrink-0 glass-panel rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <div className="w-8 h-8 rounded-xl overflow-hidden bg-[#1A1D24] border border-white/10 shrink-0">
            <img
              src={logoUrl}
              alt="VelvetSync"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="font-bold text-sm tracking-tight text-white hidden sm:inline">
            Velvet<span className="text-[#FF4D4D]">Sync</span>
          </span>

          {/* Room Code Pill */}
          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-mono font-semibold text-white transition-colors"
            title="Нажмите, чтобы скопировать код комнаты"
          >
            <span>{roomId}</span>
            {copiedCode ? (
              <Check className="w-3.5 h-3.5 text-[#22C55E]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {/* Privacy Pill */}
          <span
            className={`hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[11px] font-medium border ${
              isPublic
                ? "bg-[#22C55E]/12 border-[#22C55E]/30 text-[#22C55E]"
                : "bg-[#F5A623]/12 border-[#F5A623]/30 text-[#F5A623]"
            }`}
          >
            {isPublic ? (
              <>
                <Globe className="w-3 h-3" />
                <span>Открытая</span>
              </>
            ) : (
              <>
                <Lock className="w-3 h-3" />
                <span>Закрытая</span>
              </>
            )}
          </span>

          {/* Room Mode Badge */}
          <span
            className={`hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-medium border ${
              roomMode === "video"
                ? "bg-[#FF4D4D]/15 border-[#FF4D4D]/35 text-[#FF8585]"
                : "bg-[#F5A623]/15 border-[#F5A623]/35 text-[#F5A623]"
            }`}
          >
            {roomMode === "video" ? (
              <>
                <Film className="w-3.5 h-3.5" />
                <span>Кинозал</span>
              </>
            ) : (
              <>
                <Music className="w-3.5 h-3.5" />
                <span>Музыкальная комната</span>
              </>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Play Mini-Game Button */}
          <button
            type="button"
            onClick={() => setMiniGameOpen(true)}
            className="glass-btn px-3 py-1.5 text-xs rounded-xl border-[#F5A623]/30 hover:border-[#F5A623]/60 text-amber-200"
            title="Сыграть в Popcorn Rush, пока ждёте друзей"
          >
            <Gamepad2 className="w-3.5 h-3.5 text-[#F5A623]" />
            <span className="hidden sm:inline">🎮 Играть</span>
          </button>

          {/* Delete Room Button (Host or solo) */}
          {canDeleteRoom && (
            <button
              type="button"
              onClick={handleDeleteRoom}
              className="glass-btn px-3 py-1.5 text-xs rounded-xl text-red-300 border-[#FF4D4D]/30 hover:bg-[#FF4D4D]/20 hover:text-white"
              title="Закрыть и удалить комнату для всех"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Удалить комнату</span>
            </button>
          )}

          {/* Server Status Pill */}
          <div
            className="hidden xl:flex items-center gap-2 px-3 py-1 rounded-xl bg-[#101217] border border-white/[0.08] text-[11px] text-zinc-300"
            title={serverUrl}
          >
            <Radio className="w-3.5 h-3.5 text-[#22C55E]" />
            <span className="font-mono">
              {localServerInfo?.running
                ? `Локальный :${localServerInfo.port}`
                : serverHost}
            </span>
          </div>

          {/* Toggle Sidebar */}
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="glass-btn p-2 rounded-xl"
            title={
              sidebarOpen
                ? "Скрыть панель участников и чата"
                : "Показать панель участников и чата"
            }
            aria-label="Переключить боковую панель"
          >
            {sidebarOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* Main Content + Collapsible Right Sidebar */}
      <div className="relative z-10 flex-1 min-h-0 flex gap-3">
        <main className="flex-1 min-w-0 min-h-0 flex flex-col">
          {roomMode === "video" ? (
            <VideoPlayer
              webrtc={webrtc}
              onOpenScreenShare={() => setScreenModalOpen(true)}
              hasOpenModal={screenModalOpen || miniGameOpen}
            />
          ) : (
            <MusicRoom />
          )}
        </main>

        {sidebarOpen && (
          <aside className="w-80 shrink-0 glass-panel rounded-3xl flex flex-col min-h-0 overflow-hidden">
            <VoicePanel />
            <ChatPanel />
          </aside>
        )}
      </div>

      {/* Bottom Floating Dock */}
      <div className="relative z-10">
        <BottomDock
          webrtc={webrtc}
          onOpenScreenShare={() => setScreenModalOpen(true)}
          onLeaveRoom={handleLeaveRoom}
        />
      </div>

      {/* Screen Share Quality Modal */}
      <ScreenShareModal
        open={screenModalOpen}
        onClose={() => setScreenModalOpen(false)}
        onStart={webrtc.startScreenShare}
      />

      {/* In-Room Mini-Game Overlay Modal */}
      {miniGameOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMiniGameOpen(false);
          }}
        >
          <div className="glass-panel glow-border rounded-3xl w-full max-w-2xl p-5 animate-modal-in relative">
            <button
              type="button"
              onClick={() => setMiniGameOpen(false)}
              className="absolute top-4 right-4 p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors z-10"
              aria-label="Закрыть мини-игру"
            >
              <X className="w-4 h-4" />
            </button>
            <MiniGame compact />
          </div>
        </div>
      )}

      {/* Global Toasts */}
      <ToastContainer />
    </div>
  );
};

export default App;
