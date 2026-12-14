import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Film,
  Gamepad2,
  Globe,
  Home,
  Loader2,
  Lock,
  MessageCircle,
  Minimize2,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Send,
  Trash2,
  Tv,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useRoomStore } from "./store/roomStore";
import { useSettingsStore } from "./store/settingsStore";
import { useRoomSocket } from "./hooks/useRoomSocket";
import {
  useUserSocket,
  type WsCallEndedDetail,
  type WsDmReceivedDetail,
  type WsIncomingCallDetail,
} from "./hooks/useUserSocket";
import { useWebRTC } from "./hooks/useWebRTC";
import {
  closeCinemaWebview,
  getServerStatus,
  isTauriEnv,
  startLocalServer,
} from "./hooks/useTauriApi";
import {
  AuthScreen,
  autoRestoreSession,
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
  wsToHttpOrigin,
  type AuthSession,
  type AuthUser,
} from "./components/AuthScreen";
import { SplashScreen } from "./components/SplashScreen";
import { MainMenu } from "./components/MainMenu";
import { MiniGame } from "./components/MiniGame";
import { VideoPlayer } from "./components/VideoPlayer";
import { MusicRoom } from "./components/MusicRoom";
import { VoicePanel } from "./components/VoicePanel";
import { ChatPanel } from "./components/ChatPanel";
import { BottomDock } from "./components/BottomDock";
import { ScreenShareModal } from "./components/ScreenShareModal";
import { ToastContainer } from "./components/ToastContainer";
import { AnimatedBackground } from "./components/AnimatedBackground";
import { DesktopPet } from "./components/DesktopPet";
import { FriendsPanel, type FriendItem } from "./components/FriendsPanel";
import { ProfileModal } from "./components/ProfileModal";
import { IncomingCallOverlay } from "./components/IncomingCallOverlay";
import type { IncomingCall, RoomMode } from "./types/protocol";

interface NotificationsResponse {
  incoming_calls?: IncomingCall[];
  recent_dms?: Array<{
    id: string;
    from_username: string;
    to_username: string;
    text: string;
    timestamp_ms: number;
  }>;
}

interface DmNotificationBanner {
  id: string;
  fromUsername: string;
  fromDisplayName?: string;
  text: string;
  timestampMs: number;
}

const DEFAULT_CLOUD_SERVER_URL = "wss://89-208-199-117.sslip.io/ws";

function playDiscordDmSound(): void {
  if (useSettingsStore.getState().deafened) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (
      freq: number,
      startOffset: number,
      duration: number,
      peakGain: number
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(
        peakGain,
        now + startOffset + 0.018
      );
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + startOffset + duration
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Soft Discord-style 2-tone "ding-dong"
    playTone(587.33, 0, 0.14, 0.11);
    playTone(880, 0.09, 0.22, 0.12);

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 500);
  } catch {
    // Ignore autoplay/WebAudio errors
  }
}

interface ClickRipple {
  id: number;
  x: number;
  y: number;
}

const ClickFxLayer: React.FC = () => {
  const clickFxEnabled = useSettingsStore(
    (s) =>
      (s as typeof s & { clickFxEnabled?: boolean }).clickFxEnabled ?? true
  );
  const [ripples, setRipples] = useState<ClickRipple[]>([]);
  const nextIdRef = useRef(0);

  useEffect(() => {
    if (!clickFxEnabled) {
      setRipples([]);
      return;
    }

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      nextIdRef.current += 1;
      const id = nextIdRef.current;
      setRipples((prev) => [...prev.slice(-6), { id, x: e.clientX, y: e.clientY }]);
      setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 390);
    };

    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [clickFxEnabled]);

  if (!clickFxEnabled || ripples.length === 0) return null;

  return (
    <>
      {ripples.map((r) => (
        <span
          key={r.id}
          className="click-fx-ring"
          style={{ left: r.x, top: r.y }}
          aria-hidden="true"
        />
      ))}
    </>
  );
};

const logoUrl = new URL("./assets/velvetsync-logo.png", import.meta.url).href;

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }
  return null;
}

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
  const themePreset = useSettingsStore((s) => s.themePreset);
  const glassOpacity = useSettingsStore((s) => s.glassOpacity);
  const glassBlur = useSettingsStore((s) => s.glassBlur);
  const glassGlow = useSettingsStore((s) => s.glassGlow);
  const uiRadius = useSettingsStore((s) => s.uiRadius);
  const uiScale = useSettingsStore((s) => s.uiScale);
  const customAccentColor = useSettingsStore((s) => s.customAccentColor);
  const animationsSpeed = useSettingsStore((s) => s.animationsSpeed);

  const { connect, disconnect, sendCloseRoom } = useRoomSocket();
  const webrtc = useWebRTC();

  const [session, setSession] = useState<AuthSession | null>(() =>
    loadAuthSession()
  );
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [theaterMode, setTheaterMode] = useState(false);
  const [screenModalOpen, setScreenModalOpen] = useState(false);
  const [miniGameOpen, setMiniGameOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [roomOverlay, setRoomOverlay] = useState<"none" | "menu" | "friends">(
    "none"
  );
  const [overlayDmUsername, setOverlayDmUsername] = useState<string | null>(
    null
  );
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [dmBanners, setDmBanners] = useState<DmNotificationBanner[]>([]);
  const [unreadDmCount, setUnreadDmCount] = useState(0);

  const seenDmIdsRef = useRef<Set<string>>(new Set());
  const seenCallIdsRef = useRef<Set<string>>(new Set());
  const dismissedCallIdsRef = useRef<Set<string>>(new Set());
  const notifInitializedRef = useRef(false);
  const restoringSessionRef = useRef(false);
  const roomOverlayRef = useRef(roomOverlay);
  roomOverlayRef.current = roomOverlay;

  // All-in-One Lounge scene switcher ("video" | "music")
  const [loungeScene, setLoungeScene] = useState<"video" | "music">("video");

  // Invite Friend Popover state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteFriends, setInviteFriends] = useState<FriendItem[]>([]);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [invitingUsername, setInvitingUsername] = useState<string | null>(null);
  const [invitedUsernames, setInvitedUsernames] = useState<Record<string, boolean>>({});
  const invitePopoverRef = useRef<HTMLDivElement>(null);

  // Auto-join voice when entering a CALL-XXXX room
  const pendingAutoVoiceRef = useRef(false);

  // Apply dynamic CSS variable theme & Liquid Glass tokens to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = themePreset || "cinema-coral";
    root.style.setProperty("--glass-alpha", String(glassOpacity));
    root.style.setProperty("--glass-blur", `${glassBlur}px`);
    root.style.setProperty("--glass-glow", String(glassGlow / 100));
    root.style.setProperty("--ui-radius", `${uiRadius}px`);
    root.style.setProperty("--ui-scale", `${uiScale}%`);
    root.style.setProperty("--ui-scale-num", String(uiScale));

    root.classList.toggle("anim-reduced", animationsSpeed === "reduced");
    root.classList.toggle("anim-snappy", animationsSpeed === "snappy");

    const rgb = customAccentColor ? hexToRgb(customAccentColor) : null;
    if (rgb) {
      const { r, g, b } = rgb;
      const r2 = Math.min(255, Math.round(r * 0.86 + 32));
      const g2 = Math.min(255, Math.round(g * 0.86 + 22));
      const b2 = Math.min(255, Math.round(b * 0.86 + 38));
      const rt = Math.min(255, Math.round(r + (255 - r) * 0.32));
      const gt = Math.min(255, Math.round(g + (255 - g) * 0.32));
      const bt = Math.min(255, Math.round(b + (255 - b) * 0.32));
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

      root.style.setProperty("--accent", customAccentColor);
      root.style.setProperty("--accent-rgb", `${r}, ${g}, ${b}`);
      root.style.setProperty("--accent-1", customAccentColor);
      root.style.setProperty("--accent-2", `rgb(${r2}, ${g2}, ${b2})`);
      root.style.setProperty("--accent-glow", `rgba(${r}, ${g}, ${b}, 0.38)`);
      root.style.setProperty("--accent-soft", `rgba(${r}, ${g}, ${b}, 0.16)`);
      root.style.setProperty("--accent-border", `rgba(${r}, ${g}, ${b}, 0.46)`);
      root.style.setProperty("--accent-text", `rgb(${rt}, ${gt}, ${bt})`);
      root.style.setProperty(
        "--accent-on-primary",
        luminance > 0.68 ? "#050608" : "#ffffff"
      );
    } else {
      const overrideKeys = [
        "--accent",
        "--accent-rgb",
        "--accent-1",
        "--accent-2",
        "--accent-glow",
        "--accent-soft",
        "--accent-border",
        "--accent-text",
        "--accent-on-primary",
      ];
      for (const k of overrideKeys) {
        root.style.removeProperty(k);
      }
    }
  }, [
    themePreset,
    glassOpacity,
    glassBlur,
    glassGlow,
    uiRadius,
    uiScale,
    customAccentColor,
    animationsSpeed,
  ]);

  // Reset lounge scene when entering a room, and trigger auto-voice if requested
  useEffect(() => {
    if (!connected) {
      setInviteOpen(false);
      setInvitedUsernames({});
      setTheaterMode(false);
      setRoomOverlay("none");
      setOverlayDmUsername(null);
      return;
    }
    setRoomOverlay("none");
    setLoungeScene("video");
    if (pendingAutoVoiceRef.current) {
      pendingAutoVoiceRef.current = false;
      if (!webrtc.voiceActive) {
        void webrtc.startVoice();
      }
    }
  }, [connected, roomId, webrtc.voiceActive, webrtc.startVoice]);

  // Immediately dismiss & accept incoming call overlay once user enters the call room (or any CALL-* room)
  useEffect(() => {
    if (!connected || !roomId || !incomingCall) return;
    const matchesRoom =
      incomingCall.room_id.toLowerCase() === roomId.toLowerCase() ||
      roomId.toUpperCase().startsWith("CALL-");
    if (!matchesRoom) return;

    dismissedCallIdsRef.current.add(incomingCall.id);
    setIncomingCall(null);

    const currentSess = sessionRef.current;
    if (!currentSess?.token) return;
    const targetWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
    const origin = wsToHttpOrigin(targetWs);
    void fetch(`${origin}/api/call/signal`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentSess.token}`,
      },
      body: JSON.stringify({
        token: currentSess.token,
        to_username: incomingCall.from_username,
        action: "accept",
        room_id: incomingCall.room_id,
      }),
    }).catch(() => {});
  }, [connected, roomId, incomingCall, serverUrl, lastServerUrl]);

  // Reset unread DM counter when opening Friends/Chats overlay
  useEffect(() => {
    if (roomOverlay === "friends") {
      setUnreadDmCount(0);
    }
  }, [roomOverlay]);

  // Listen to global velvetsync:import-music-url -> stash URL and switch to Music scene
  useEffect(() => {
    const onImportMusicUrl = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string }>).detail;
      const url = detail?.url?.trim();
      if (!url) return;
      (
        window as unknown as { __velvetsyncPendingMusicUrl?: string }
      ).__velvetsyncPendingMusicUrl = url;
      setLoungeScene("music");
    };
    window.addEventListener("velvetsync:import-music-url", onImportMusicUrl);
    return () =>
      window.removeEventListener(
        "velvetsync:import-music-url",
        onImportMusicUrl
      );
  }, []);

  // Listen to global velvetsync:open-dm while inside a room -> switch to in-room Friends overlay without leaving!
  useEffect(() => {
    const onOpenDm = (e: Event) => {
      if (!connected) return;
      const detail = (e as CustomEvent<{ username?: string }>).detail;
      setOverlayDmUsername(detail?.username || null);
      setRoomOverlay("friends");
      setUnreadDmCount(0);
    };
    window.addEventListener("velvetsync:open-dm", onOpenDm);
    return () => window.removeEventListener("velvetsync:open-dm", onOpenDm);
  }, [connected]);

  // Persistent realtime User WebSocket (/ws/user) for instant DMs, deletions, and calls
  const targetUserWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
  useUserSocket(session?.token, targetUserWs);

  useEffect(() => {
    if (!session?.token) return;

    const onWsDmReceived = (e: Event) => {
      const currentSess = sessionRef.current;
      if (!currentSess?.token) return;
      const detail = (e as CustomEvent<WsDmReceivedDetail>).detail;
      const msg = detail?.message;
      if (!msg?.id || seenDmIdsRef.current.has(msg.id)) return;
      seenDmIdsRef.current.add(msg.id);

      const isFromSelf =
        msg.from_username.toLowerCase() ===
        currentSess.user.username.toLowerCase();
      if (isFromSelf) return;

      playDiscordDmSound();

      if (roomOverlayRef.current !== "friends") {
        setUnreadDmCount((c) => c + 1);
      }

      const displayName = detail.from_display_name || msg.from_username;
      const banner: DmNotificationBanner = {
        id: msg.id,
        fromUsername: msg.from_username,
        fromDisplayName: displayName,
        text: msg.text || "Новое сообщение",
        timestampMs: msg.timestamp_ms || Date.now(),
      };
      setDmBanners((prev) => [...prev.slice(-2), banner]);
      setTimeout(() => {
        setDmBanners((prev) => prev.filter((b) => b.id !== banner.id));
      }, 7500);

      window.dispatchEvent(
        new CustomEvent("velvetsync:pet-event", {
          detail: {
            type: "dm",
            title: displayName,
            text: msg.text || "Новое сообщение",
            fromUsername: msg.from_username,
          },
        })
      );
    };

    const onWsIncomingCall = (e: Event) => {
      const detail = (e as CustomEvent<WsIncomingCallDetail>).detail;
      const call = detail?.call;
      if (!call?.id || dismissedCallIdsRef.current.has(call.id)) return;
      const roomState = useRoomStore.getState();
      if (
        roomState.connected &&
        roomState.roomId.toLowerCase() === call.room_id.toLowerCase()
      ) {
        dismissedCallIdsRef.current.add(call.id);
        return;
      }

      setIncomingCall((prev) => (prev?.id === call.id ? prev : call));
      if (!seenCallIdsRef.current.has(call.id)) {
        seenCallIdsRef.current.add(call.id);
        window.dispatchEvent(
          new CustomEvent("velvetsync:pet-event", {
            detail: {
              type: "call",
              title: call.from_display_name || call.from_username,
              text: "📞 Входящий звонок VelvetSync!",
              fromUsername: call.from_username,
            },
          })
        );
      }
    };

    const onWsCallEnded = (e: Event) => {
      const detail = (e as CustomEvent<WsCallEndedDetail>).detail;
      const callId = detail?.call_id;
      const endedRoomId = detail?.room_id;
      if (callId) {
        dismissedCallIdsRef.current.add(callId);
      }
      setIncomingCall((prev) => {
        if (!prev) return null;
        if (
          (callId && prev.id === callId) ||
          (endedRoomId && prev.room_id === endedRoomId)
        ) {
          return null;
        }
        return prev;
      });
    };

    window.addEventListener("velvetsync:ws-dm-received", onWsDmReceived);
    window.addEventListener("velvetsync:ws-incoming-call", onWsIncomingCall);
    window.addEventListener("velvetsync:ws-call-ended", onWsCallEnded);
    return () => {
      window.removeEventListener("velvetsync:ws-dm-received", onWsDmReceived);
      window.removeEventListener("velvetsync:ws-incoming-call", onWsIncomingCall);
      window.removeEventListener("velvetsync:ws-call-ended", onWsCallEnded);
    };
  }, [session?.token]);

  // Lightweight fallback poller for notifications (recent DMs + incoming calls) every 15s (survives server restarts)
  useEffect(() => {
    if (!session?.token) {
      seenDmIdsRef.current.clear();
      seenCallIdsRef.current.clear();
      dismissedCallIdsRef.current.clear();
      notifInitializedRef.current = false;
      setIncomingCall(null);
      setDmBanners([]);
      setUnreadDmCount(0);
      return;
    }

    let active = true;
    const pollNotifications = async () => {
      try {
        const currentSess = sessionRef.current;
        if (!currentSess?.token) return;

        const targetWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
        const origin = wsToHttpOrigin(targetWs);
        const res = await fetch(
          `${origin}/api/notifications?token=${encodeURIComponent(currentSess.token)}`,
          {
            headers: { Authorization: `Bearer ${currentSess.token}` },
          }
        );

        if (res.status === 401) {
          if (!restoringSessionRef.current) {
            restoringSessionRef.current = true;
            try {
              const restored = await autoRestoreSession(targetWs, currentSess);
              if (!active) return;
              if (restored === null) {
                clearAuthSession();
                setSession(null);
              } else {
                const mergedRestored: AuthSession = {
                  ...restored,
                  user: {
                    ...restored.user,
                    avatar_url:
                      restored.user.avatar_url ||
                      currentSess.user.avatar_url ||
                      null,
                    status_text:
                      restored.user.status_text ||
                      currentSess.user.status_text ||
                      null,
                  },
                };
                if (
                  mergedRestored.token !== currentSess.token ||
                  JSON.stringify(mergedRestored.user) !==
                    JSON.stringify(currentSess.user)
                ) {
                  saveAuthSession(mergedRestored);
                  setSession(mergedRestored);
                }
              }
            } finally {
              restoringSessionRef.current = false;
            }
          }
          return;
        }

        if (!res.ok || !active) return;
        const data = (await res.json()) as NotificationsResponse;

        // 1. Recent DMs -> Discord-style sound + banner + badge + DesktopPet event
        if (Array.isArray(data.recent_dms)) {
          const now = Date.now();
          let playedSoundThisTick = false;

          for (const dm of data.recent_dms) {
            if (!dm?.id || seenDmIdsRef.current.has(dm.id)) continue;
            seenDmIdsRef.current.add(dm.id);

            const isFromSelf =
              dm.from_username.toLowerCase() ===
              currentSess.user.username.toLowerCase();
            if (isFromSelf) continue;

            // On very first poll, skip old DMs (> 15s old) to avoid startup spam
            if (
              !notifInitializedRef.current &&
              dm.timestamp_ms &&
              now - dm.timestamp_ms > 15000
            ) {
              continue;
            }

            if (!playedSoundThisTick) {
              playDiscordDmSound();
              playedSoundThisTick = true;
            }

            if (roomOverlayRef.current !== "friends") {
              setUnreadDmCount((c) => c + 1);
            }

            const banner: DmNotificationBanner = {
              id: dm.id,
              fromUsername: dm.from_username,
              text: dm.text || "Новое сообщение",
              timestampMs: dm.timestamp_ms || now,
            };
            setDmBanners((prev) => [...prev.slice(-2), banner]);
            setTimeout(() => {
              setDmBanners((prev) => prev.filter((b) => b.id !== banner.id));
            }, 7500);

            window.dispatchEvent(
              new CustomEvent("velvetsync:pet-event", {
                detail: {
                  type: "dm",
                  title: dm.from_username,
                  text: dm.text,
                  fromUsername: dm.from_username,
                },
              })
            );
          }
        }
        notifInitializedRef.current = true;

        // 2. Incoming calls -> immediately show IncomingCallOverlay on top of ANY screen
        const calls = Array.isArray(data.incoming_calls)
          ? data.incoming_calls
          : [];
        const roomState = useRoomStore.getState();
        const activeCall =
          calls.find(
            (c) =>
              c &&
              c.id &&
              !dismissedCallIdsRef.current.has(c.id) &&
              !(
                roomState.connected &&
                roomState.roomId.toLowerCase() === (c.room_id || "").toLowerCase()
              )
          ) ?? null;

        if (activeCall) {
          setIncomingCall((prev) =>
            prev?.id === activeCall.id ? prev : activeCall
          );
          if (!seenCallIdsRef.current.has(activeCall.id)) {
            seenCallIdsRef.current.add(activeCall.id);
            window.dispatchEvent(
              new CustomEvent("velvetsync:pet-event", {
                detail: {
                  type: "call",
                  title: activeCall.from_display_name || activeCall.from_username,
                  text: "📞 Входящий звонок VelvetSync!",
                  fromUsername: activeCall.from_username,
                },
              })
            );
          }
        } else {
          setIncomingCall(null);
        }
      } catch {
        // Ignore transient offline errors
      }
    };

    void pollNotifications();
    const timer = setInterval(() => void pollNotifications(), 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session?.token, session?.user.username, serverUrl, lastServerUrl]);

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

  // Startup account auto-restore & profile/avatar sync to VK Cloud (survives server migration & restarts)
  const sessionRef = useRef<AuthSession | null>(session);
  sessionRef.current = session;
  const profileSyncedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const currentSession = sessionRef.current;
    if (!currentSession || !currentSession.token) {
      profileSyncedKeyRef.current = null;
      return;
    }

    const targetWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
    const origin = wsToHttpOrigin(targetWs);
    const syncKey = `${currentSession.user.username.toLowerCase()}@${origin}`;
    if (profileSyncedKeyRef.current === syncKey) return;

    let active = true;

    const syncAccountAndProfile = async () => {
      const localAvatarUrl = currentSession.user.avatar_url || null;
      const localStatusText = currentSession.user.status_text || "";
      const localDisplayName = currentSession.user.display_name;
      const localAvatarColor = currentSession.user.avatar_color || "#FF4D4D";

      let activeSession: AuthSession = currentSession;

      try {
        const meRes = await fetch(
          `${origin}/api/auth/me?token=${encodeURIComponent(currentSession.token)}`,
          {
            headers: { Authorization: `Bearer ${currentSession.token}` },
          }
        );
        if (!active) return;

        if (meRes.status === 401) {
          const restored = await autoRestoreSession(origin, currentSession);
          if (!active) return;

          if (restored === null) {
            clearAuthSession();
            setSession(null);
            return;
          }

          activeSession = {
            ...restored,
            user: {
              ...restored.user,
              avatar_url: restored.user.avatar_url || localAvatarUrl,
              status_text:
                restored.user.status_text || localStatusText || null,
            },
          };
          saveAuthSession(activeSession);
          setSession(activeSession);
        } else if (meRes.ok) {
          const meUser = (await meRes.json().catch(() => null)) as
            | AuthUser
            | null;
          if (!active) return;

          if (meUser && meUser.id) {
            activeSession = {
              ...currentSession,
              user: {
                ...meUser,
                avatar_url: meUser.avatar_url || localAvatarUrl,
                status_text: meUser.status_text || localStatusText || null,
              },
            };
            if (
              JSON.stringify(activeSession.user) !==
              JSON.stringify(currentSession.user)
            ) {
              saveAuthSession(activeSession);
              setSession(activeSession);
            }
          }
        } else {
          return;
        }

        profileSyncedKeyRef.current = syncKey;

        const settings = useSettingsStore.getState();
        const effectiveAvatarUrl =
          activeSession.user.avatar_url || localAvatarUrl || "";
        const effectiveStatus = (
          settings.profileStatus ||
          activeSession.user.status_text ||
          localStatusText ||
          ""
        ).trim();
        const effectiveBio = (settings.profileBio || "").trim();
        const effectiveBanner = (settings.profileBannerColor || "").trim();
        const effectiveFavoriteMovie = (
          settings.profileFavoriteMovie || ""
        ).trim();

        if (
          effectiveAvatarUrl ||
          effectiveStatus ||
          effectiveBio ||
          effectiveBanner ||
          effectiveFavoriteMovie
        ) {
          await fetch(`${origin}/api/profile`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${activeSession.token}`,
            },
            body: JSON.stringify({
              token: activeSession.token,
              display_name: activeSession.user.display_name || localDisplayName,
              avatar_color: activeSession.user.avatar_color || localAvatarColor,
              avatar_url: effectiveAvatarUrl,
              status_text: effectiveStatus,
              bio: effectiveBio,
              banner_color: effectiveBanner || "#f43f5e",
              favorite_movie: effectiveFavoriteMovie,
            }),
          }).catch(() => {});
        }
      } catch {
        // Ignore transient offline errors; will retry on next session/server change
      }
    };

    const timer = setTimeout(() => void syncAccountAndProfile(), 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [serverUrl, lastServerUrl, session?.token, session?.user.username]);

  // Theater Mode keyboard shortcut: Shift+T outside inputs
  useEffect(() => {
    if (!connected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.code !== "KeyT" && e.key.toLowerCase() !== "t") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setTheaterMode((v) => !v);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [connected]);

  // Close MiniGame modal or Invite popover on Escape / outside click
  useEffect(() => {
    if (!miniGameOpen && !inviteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMiniGameOpen(false);
        setInviteOpen(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (
        inviteOpen &&
        invitePopoverRef.current &&
        !invitePopoverRef.current.contains(e.target as Node)
      ) {
        setInviteOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [miniGameOpen, inviteOpen]);

  const fetchFriendsForInvite = useCallback(async () => {
    if (!session?.token) return;
    setInviteLoading(true);
    try {
      const origin = wsToHttpOrigin(serverUrl || lastServerUrl);
      const res = await fetch(`${origin}/api/friends`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { friends?: FriendItem[] };
        setInviteFriends(Array.isArray(data.friends) ? data.friends : []);
      }
    } catch {
      setInviteFriends([]);
    } finally {
      setInviteLoading(false);
    }
  }, [session?.token, serverUrl, lastServerUrl]);

  const handleToggleInvitePopover = () => {
    const next = !inviteOpen;
    setInviteOpen(next);
    if (next) {
      void fetchFriendsForInvite();
    }
  };

  const handleInviteFriend = async (friend: FriendItem) => {
    if (!session?.token) return;
    setInvitingUsername(friend.username);
    try {
      const origin = wsToHttpOrigin(serverUrl || lastServerUrl);
      const res = await fetch(
        `${origin}/api/dm/${encodeURIComponent(friend.username)}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({
            text: "Залетай ко мне в комнату!",
            room_invite_code: roomId,
            room_invite_mode: roomMode,
          }),
        }
      );
      if (res.ok) {
        setInvitedUsernames((prev) => ({ ...prev, [friend.username]: true }));
        pushToast(
          `Приглашение отправлено ${friend.display_name} в личный чат`,
          "success"
        );
      } else {
        pushToast("Не удалось отправить приглашение", "error");
      }
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setInvitingUsername(null);
    }
  };

  const cleanupMediaAndWebviews = () => {
    setMiniGameOpen(false);
    setScreenModalOpen(false);
    setInviteOpen(false);
    setTheaterMode(false);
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

  const handleAcceptCall = useCallback(
    async (call: IncomingCall) => {
      dismissedCallIdsRef.current.add(call.id);
      setIncomingCall(null);
      if (!session) return;

      const targetWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
      const origin = wsToHttpOrigin(targetWs);

      try {
        await fetch(`${origin}/api/call/signal`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({
            token: session.token,
            to_username: call.from_username,
            action: "accept",
            room_id: call.room_id,
          }),
        });
      } catch {
        // Proceed to join room anyway
      }

      pendingAutoVoiceRef.current = true;
      setRoomOverlay("none");
      connect({
        serverUrl: targetWs,
        roomId: call.room_id,
        mode: "lounge",
        nickname: session.user.display_name,
        avatarColor: session.user.avatar_color || "#FF4D4D",
        avatarUrl: session.user.avatar_url ?? null,
        statusText: session.user.status_text ?? null,
        isPublic: false,
      });
    },
    [session, serverUrl, lastServerUrl, connect]
  );

  const handleDeclineCall = useCallback(
    async (call: IncomingCall) => {
      dismissedCallIdsRef.current.add(call.id);
      setIncomingCall(null);
      if (!session) return;

      const targetWs = serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL;
      const origin = wsToHttpOrigin(targetWs);
      try {
        await fetch(`${origin}/api/call/signal`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({
            token: session.token,
            to_username: call.from_username,
            action: "decline",
            room_id: call.room_id,
          }),
        });
      } catch {
        // Ignore network errors on decline
      }
    },
    [session, serverUrl, lastServerUrl]
  );

  const handleJoinRoomFromOverlay = useCallback(
    (
      targetRoomId: string,
      mode: RoomMode,
      nextIsPublic: boolean,
      autoVoice = false
    ) => {
      if (!session) return;
      const cleanCode = targetRoomId.trim().toUpperCase();
      if (!cleanCode) return;
      if (autoVoice) {
        pendingAutoVoiceRef.current = true;
      }
      setRoomOverlay("none");
      connect({
        serverUrl: serverUrl || lastServerUrl || DEFAULT_CLOUD_SERVER_URL,
        roomId: cleanCode,
        mode,
        nickname: session.user.display_name,
        avatarColor: session.user.avatar_color || "#FF4D4D",
        avatarUrl: session.user.avatar_url ?? null,
        statusText: session.user.status_text ?? null,
        isPublic: nextIsPublic,
      });
    },
    [session, serverUrl, lastServerUrl, connect]
  );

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

  const handleReplyToDmBanner = useCallback(
    (banner: DmNotificationBanner) => {
      setDmBanners((prev) => prev.filter((b) => b.id !== banner.id));
      setUnreadDmCount(0);
      if (connected) {
        setOverlayDmUsername(banner.fromUsername);
        setRoomOverlay("friends");
      } else {
        window.dispatchEvent(
          new CustomEvent("velvetsync:open-dm", {
            detail: { username: banner.fromUsername },
          })
        );
      }
    },
    [connected]
  );

  const renderDmBanners = () => {
    if (dmBanners.length === 0) return null;
    return (
      <div className="fixed bottom-5 right-5 z-[85] flex flex-col gap-2.5 w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
        {dmBanners.map((banner) => (
          <div
            key={banner.id}
            className="pointer-events-auto glass-panel glow-border rounded-2xl p-3.5 border border-[var(--accent-border)] shadow-2xl animate-toast-in flex flex-col gap-2.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-white truncate">
                  💬 {banner.fromDisplayName || banner.fromUsername}
                </div>
                <p className="text-xs text-zinc-200 leading-snug mt-0.5 line-clamp-2 break-words">
                  {banner.text}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDmBanners((prev) => prev.filter((b) => b.id !== banner.id))
                }
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
                aria-label="Закрыть уведомление"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleReplyToDmBanner(banner)}
                className="velvet-btn px-3 py-1.5 text-xs rounded-xl"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>Ответить</span>
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  // 1. Auth Screen
  if (!session) {
    return (
      <>
        <AnimatedBackground />
        <ClickFxLayer />
        <SplashScreen />
        <div className="relative z-10 h-screen w-screen overflow-hidden bg-transparent">
          <AuthScreen onAuthenticated={(s) => setSession(s)} />
          <ToastContainer />
        </div>
      </>
    );
  }

  // 2. Main Menu Hub
  if (!connected) {
    return (
      <>
        <AnimatedBackground />
        <ClickFxLayer />
        <SplashScreen />
        <div className="relative z-10 h-screen w-screen overflow-hidden bg-transparent">
          <MainMenu
            session={session}
            onLogout={handleLogout}
            onUpdateProfile={(next) => setSession(next)}
            onRequestAutoVoice={() => {
              pendingAutoVoiceRef.current = true;
            }}
          />
          <DesktopPet />
          <ProfileModal
            session={session}
            serverWsUrl={serverUrl || lastServerUrl}
          />
          <IncomingCallOverlay
            call={incomingCall}
            onAccept={(c) => void handleAcceptCall(c)}
            onDecline={(c) => void handleDeclineCall(c)}
          />
          {renderDmBanners()}
          <ToastContainer />
        </div>
      </>
    );
  }

  // 3. Active Room View
  const canDeleteRoom =
    (selfPeerId !== null && selfPeerId === hostPeerId) || peers.length <= 1;

  const isLounge = roomMode === "lounge";
  const hasOverlayModal =
    roomOverlay !== "none" ||
    screenModalOpen ||
    miniGameOpen ||
    inviteOpen ||
    (isLounge && loungeScene !== "video");

  return (
    <>
      <AnimatedBackground />
      <ClickFxLayer />
      <SplashScreen />

      {/* In-Room Navigation Overlay (Home or Friends/DM without disconnecting!) */}
      {roomOverlay !== "none" && (
        <div className="fixed inset-0 z-40 flex flex-col bg-transparent animate-fade-in">
          {/* Bright Floating Return-to-Room Bar */}
          <div className="shrink-0 px-3 pt-2.5 pb-1 z-50">
            <div className="glass-panel glow-border px-4 py-2 flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="text-xs sm:text-sm font-bold text-white truncate">
                  🎬 Вы в комнате{" "}
                  <span className="font-mono accent-text">{roomId}</span>
                </span>
                <span className="hidden md:inline text-[11px] text-zinc-400">
                  · Голос, музыка и стрим работают в фоне
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRoomOverlay("menu")}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-1.5 ${
                    roomOverlay === "menu"
                      ? "accent-pill-active"
                      : "glass-btn py-1.5 px-3 text-xs"
                  }`}
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>Главная</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRoomOverlay("friends");
                    setUnreadDmCount(0);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-1.5 ${
                    roomOverlay === "friends"
                      ? "accent-pill-active"
                      : "glass-btn py-1.5 px-3 text-xs"
                  }`}
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Чаты</span>
                  {unreadDmCount > 0 && (
                    <span className="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#FF3B30] text-white text-[10px] font-bold leading-none shadow-[0_0_10px_rgba(255,59,48,0.65)] animate-pulse">
                      {unreadDmCount > 99 ? "99+" : unreadDmCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setRoomOverlay("none")}
                  className="velvet-btn px-3.5 py-1.5 text-xs"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Вернуться в комнату</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            {roomOverlay === "menu" ? (
              <MainMenu
                session={session}
                onLogout={handleLogout}
                onUpdateProfile={(next) => setSession(next)}
                onRequestAutoVoice={() => {
                  pendingAutoVoiceRef.current = true;
                }}
                embeddedInRoom
              />
            ) : (
              <div className="h-full w-full p-3">
                <div className="h-full w-full glass-panel p-5 overflow-hidden">
                  <FriendsPanel
                    session={session}
                    serverWsUrl={serverUrl || lastServerUrl}
                    onJoinRoom={handleJoinRoomFromOverlay}
                    initialSelectedUsername={overlayDmUsername}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div
        className={`relative z-10 h-screen w-screen overflow-hidden studio-backdrop flex flex-col animate-fade-in transition-all duration-200 ${
          theaterMode ? "p-1.5 gap-1.5" : "p-3 gap-3"
        } ${roomOverlay !== "none" ? "hidden" : ""}`}
      >
      {/* Top Header Bar */}
      <header
        className={`relative z-30 shrink-0 glass-panel flex items-center justify-between gap-2 transition-all duration-200 ${
          theaterMode ? "rounded-xl px-3 py-1.5" : "rounded-2xl px-3.5 py-2"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-xl overflow-hidden bg-[#1A1D26] border border-white/10 shrink-0">
            <img
              src={logoUrl}
              alt="VelvetSync"
              className="w-full h-full object-cover"
            />
          </div>

          {/* Room Code Pill */}
          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-mono font-semibold text-white transition-colors"
            title="Нажмите, чтобы скопировать код комнаты"
          >
            <span>{roomId}</span>
            {copiedCode ? (
              <Check className="w-3.5 h-3.5 text-[#22C55E]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {/* Subtle Privacy Indicator */}
          <span
            className={`hidden md:inline-flex items-center justify-center w-7 h-7 rounded-xl border ${
              isPublic
                ? "bg-[#22C55E]/10 border-[#22C55E]/25 text-[#22C55E]"
                : "bg-[#F5A623]/10 border-[#F5A623]/25 text-[#F5A623]"
            }`}
            title={isPublic ? "Открытая комната" : "Закрытая комната (только по коду)"}
          >
            {isPublic ? (
              <Globe className="w-3.5 h-3.5" />
            ) : (
              <Lock className="w-3.5 h-3.5" />
            )}
          </span>

          {/* All-in-One Lounge Scene Switcher OR Mode Badge */}
          {isLounge ? (
            <div className="inline-flex items-center p-0.5 rounded-xl bg-[#0B0D12]/85 border border-white/[0.08] gap-0.5">
              <button
                type="button"
                onClick={() => setLoungeScene("video")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  loungeScene === "video"
                    ? "accent-pill-active"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Film className="w-3.5 h-3.5" />
                <span>Видео и Экран</span>
              </button>
              <button
                type="button"
                onClick={() => setLoungeScene("music")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all ${
                  loungeScene === "music"
                    ? "accent-pill-active"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Music className="w-3.5 h-3.5" />
                <span>Музыка</span>
              </button>
            </div>
          ) : (
            <span
              className={`hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-medium border ${
                roomMode === "video"
                  ? "accent-pill"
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
                  <span>Музыка</span>
                </>
              )}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Compact Home & Chats Overlay Buttons (keep room alive!) */}
          <button
            type="button"
            onClick={() => setRoomOverlay("menu")}
            className="glass-btn p-2 rounded-xl"
            title="Главная (без выхода из комнаты)"
            aria-label="Главная"
          >
            <Home className="w-4 h-4 text-zinc-200" />
          </button>

          <button
            type="button"
            onClick={() => {
              setRoomOverlay("friends");
              setUnreadDmCount(0);
            }}
            className="glass-btn p-2 rounded-xl relative"
            title="Личные чаты и друзья"
            aria-label="Чаты"
          >
            <MessageCircle className="w-4 h-4 text-zinc-200" />
            {unreadDmCount > 0 && (
              <span className="absolute -top-1 -right-1 inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[9px] font-bold leading-none shadow-[0_0_8px_rgba(255,59,48,0.65)]">
                {unreadDmCount > 99 ? "99+" : unreadDmCount}
              </span>
            )}
          </button>

          {/* Invite Friend Popover Button */}
          <div className="relative" ref={invitePopoverRef}>
            <button
              type="button"
              onClick={handleToggleInvitePopover}
              className={`glass-btn px-2.5 py-1.5 text-xs rounded-xl ${
                inviteOpen
                  ? "accent-pill-active"
                  : "border-white/12 hover:border-[var(--accent-border)] text-zinc-100"
              }`}
              title="Позвать друга в комнату"
            >
              <UserPlus className="w-3.5 h-3.5 accent-text" />
              <span className="hidden lg:inline">Позвать</span>
            </button>

            {inviteOpen && (
              <div className="absolute top-full right-0 mt-2 w-80 glass-panel glow-border rounded-2xl p-3.5 z-50 animate-modal-in space-y-2.5">
                <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                    <Users className="w-3.5 h-3.5 accent-text" />
                    <span>Позвать в {roomId}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInviteOpen(false)}
                    className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {inviteLoading ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="w-4 h-4 animate-spin accent-text" />
                    <span>Загрузка друзей...</span>
                  </div>
                ) : inviteFriends.length === 0 ? (
                  <div className="py-5 text-center text-xs text-zinc-400">
                    <p>Список друзей пуст</p>
                    <p className="text-[10px] text-zinc-500 mt-1">
                      Добавьте друзей во вкладке «Друзья и Чат» в главном меню
                    </p>
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto space-y-1.5 pr-0.5">
                    {inviteFriends.map((friend) => {
                      const sent = Boolean(invitedUsernames[friend.username]);
                      const busy = invitingUsername === friend.username;
                      const initials = (friend.display_name || "?")
                        .slice(0, 2)
                        .toUpperCase();
                      return (
                        <div
                          key={friend.username}
                          className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[#0F1219] border border-white/[0.07]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <div
                              className="relative w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0"
                              style={{
                                backgroundColor:
                                  friend.avatar_color || "#FF4D4D",
                              }}
                            >
                              {friend.avatar_url ? (
                                <img
                                  src={friend.avatar_url}
                                  alt={friend.display_name}
                                  className="w-full h-full object-cover rounded-full"
                                />
                              ) : (
                                initials
                              )}
                              <span
                                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[#0F1219] ${
                                  friend.online
                                    ? "bg-[#22C55E]"
                                    : "bg-zinc-600"
                                }`}
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">
                                {friend.display_name}
                              </div>
                              <div className="text-[10px] text-zinc-400 truncate">
                                @{friend.username}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={busy || sent}
                            onClick={() => void handleInviteFriend(friend)}
                            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition-all ${
                              sent
                                ? "bg-[#22C55E]/15 border border-[#22C55E]/35 text-emerald-300"
                                : "velvet-btn py-1.5 px-2.5 text-[11px]"
                            }`}
                          >
                            {busy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : sent ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>Позван</span>
                              </>
                            ) : (
                              <>
                                <Send className="w-3 h-3" />
                                <span>Позвать</span>
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Play Mini-Game Button */}
          <button
            type="button"
            onClick={() => setMiniGameOpen(true)}
            className="glass-btn px-2.5 py-1.5 text-xs rounded-xl border-[#F5A623]/25 hover:border-[#F5A623]/55 text-amber-200"
            title="Мини-игры"
          >
            <Gamepad2 className="w-3.5 h-3.5 text-[#F5A623]" />
            <span className="hidden lg:inline">Играть</span>
          </button>

          {/* Delete Room Button (Host or solo) */}
          {canDeleteRoom && (
            <button
              type="button"
              onClick={handleDeleteRoom}
              className="glass-btn p-2 rounded-xl text-red-300 border-[#FF4D4D]/25 hover:bg-[#FF4D4D]/20 hover:text-white"
              title="Закрыть и удалить комнату для всех"
              aria-label="Удалить комнату"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Theater Mode Toggle (Shift+T) */}
          <button
            type="button"
            onClick={() => setTheaterMode((v) => !v)}
            className={`glass-btn p-2 rounded-xl transition-all ${
              theaterMode
                ? "accent-pill-active"
                : "border-white/12 hover:border-[var(--accent-border)] text-zinc-200"
            }`}
            title={
              theaterMode
                ? "Обычный вид (Shift+T)"
                : "Режим кинотеатра (Shift+T)"
            }
            aria-label="Режим кинотеатра"
          >
            {theaterMode ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Tv className="w-4 h-4 accent-text" />
            )}
          </button>

          {/* Toggle Sidebar */}
          {!theaterMode && (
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
          )}
        </div>
      </header>

      {/* Main Content + Collapsible Right Sidebar */}
      <div
        className={`relative z-10 flex-1 min-h-0 flex ${
          theaterMode ? "gap-1.5" : "gap-3"
        }`}
      >
        <main className="flex-1 min-w-0 min-h-0 flex flex-col">
          {isLounge ? (
            <>
              {/* Keep both mounted in Lounge mode so Music keeps playing in background while watching Screen Share! */}
              <div
                className={
                  loungeScene === "video"
                    ? "flex-1 min-h-0 flex flex-col"
                    : "hidden"
                }
              >
                <VideoPlayer
                  webrtc={webrtc}
                  onOpenScreenShare={() => setScreenModalOpen(true)}
                  hasOpenModal={hasOverlayModal}
                />
              </div>
              <div
                className={
                  loungeScene === "music"
                    ? "flex-1 min-h-0 flex flex-col"
                    : "hidden"
                }
              >
                <MusicRoom />
              </div>
            </>
          ) : roomMode === "video" ? (
            <VideoPlayer
              webrtc={webrtc}
              onOpenScreenShare={() => setScreenModalOpen(true)}
              hasOpenModal={hasOverlayModal}
            />
          ) : (
            <MusicRoom />
          )}
        </main>

        {sidebarOpen && !theaterMode && (
          <aside className="w-80 shrink-0 glass-panel rounded-3xl flex flex-col min-h-0 overflow-hidden">
            <VoicePanel />
            <ChatPanel />
          </aside>
        )}
      </div>

      {/* Bottom Floating Dock */}
      <div className="relative z-20">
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
            <MiniGame
              compact
              session={session}
              serverWsUrl={serverUrl || lastServerUrl}
            />
          </div>
        </div>
      )}

      </div>

      {/* Interactive Desktop Pet (collapses cleanly in Theater Mode) */}
      <DesktopPet hidden={theaterMode} />

      {/* Global Toasts & Discord-style DM Banners */}
      <ToastContainer />
      {renderDmBanners()}

      {/* Global Profile Modal & Incoming Call Overlay (accessible even when roomOverlay is open) */}
      <ProfileModal
        session={session}
        serverWsUrl={serverUrl || lastServerUrl}
      />
      <IncomingCallOverlay
        call={incomingCall}
        onAccept={(c) => void handleAcceptCall(c)}
        onDecline={(c) => void handleDeclineCall(c)}
      />
    </>
  );
};

export default App;
