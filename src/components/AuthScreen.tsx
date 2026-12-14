import React, { useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  Cloud,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Radio,
  Server,
  Sparkles,
  User,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";

const logoUrl = new URL("../assets/velvetsync-logo.png", import.meta.url).href;

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  avatar_color: string;
  avatar_url?: string | null;
  status_text?: string | null;
  created_at_ms: number;
}

export interface SavedAuthCreds {
  username: string;
  password: string;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
  remember?: boolean;
  savedCreds?: SavedAuthCreds;
}

const AUTH_STORAGE_KEY = "velvetsync_auth_v1";
const AUTH_SESSION_STORAGE_KEY = "velvetsync_auth_session_v1";

export const AVATAR_SWATCHES = [
  { color: "#FF4D4D", gradient: "linear-gradient(135deg, #FF4D4D 0%, #FF6B4A 100%)" },
  { color: "#F5A623", gradient: "linear-gradient(135deg, #F5A623 0%, #FF6B4A 100%)" },
  { color: "#22C55E", gradient: "linear-gradient(135deg, #22C55E 0%, #10B981 100%)" },
  { color: "#E11D48", gradient: "linear-gradient(135deg, #E11D48 0%, #FB7185 100%)" },
  { color: "#3B82F6", gradient: "linear-gradient(135deg, #3B82F6 0%, #2563EB 100%)" },
  { color: "#14B8A6", gradient: "linear-gradient(135deg, #14B8A6 0%, #0D9488 100%)" },
  { color: "#F97316", gradient: "linear-gradient(135deg, #F97316 0%, #EA580C 100%)" },
  { color: "#A1A1AA", gradient: "linear-gradient(135deg, #71717A 0%, #3F3F46 100%)" },
];

export function wsToHttpOrigin(wsUrl: string): string {
  const trimmed = (wsUrl || "ws://127.0.0.1:7878/ws").trim();
  try {
    const normalized = trimmed
      .replace(/^wss:\/\//i, "https://")
      .replace(/^ws:\/\//i, "http://");
    const withProto = /^https?:\/\//i.test(normalized)
      ? normalized
      : `http://${normalized}`;
    return new URL(withProto).origin;
  } catch {
    return "http://127.0.0.1:7878";
  }
}

function parseStoredSession(
  raw: string | null,
  fromLocal: boolean
): AuthSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AuthSession & { isGuest?: boolean };
    // Reject legacy guest sessions now that account auth is required
    if (parsed && !parsed.isGuest && parsed.token && parsed.user?.display_name) {
      const savedCreds =
        parsed.savedCreds &&
        typeof parsed.savedCreds.username === "string" &&
        typeof parsed.savedCreds.password === "string"
          ? {
              username: parsed.savedCreds.username,
              password: parsed.savedCreds.password,
            }
          : undefined;
      return {
        token: parsed.token,
        user: parsed.user,
        remember: fromLocal ? parsed.remember !== false : false,
        ...(savedCreds ? { savedCreds } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function loadAuthSession(): AuthSession | null {
  try {
    const localSession = parseStoredSession(
      localStorage.getItem(AUTH_STORAGE_KEY),
      true
    );
    if (localSession) return localSession;
  } catch {
    // Ignore localStorage access errors
  }

  try {
    const tabSession = parseStoredSession(
      sessionStorage.getItem(AUTH_SESSION_STORAGE_KEY),
      false
    );
    if (tabSession) return tabSession;
  } catch {
    // Ignore sessionStorage access errors
  }

  return null;
}

export function saveAuthSession(session: AuthSession): void {
  const shouldRemember = session.remember !== false;
  if (shouldRemember) {
    const payload: AuthSession = {
      token: session.token,
      user: session.user,
      remember: true,
      ...(session.savedCreds ? { savedCreds: session.savedCreds } : {}),
    };
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
    try {
      sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
  } else {
    const payload: AuthSession = {
      token: session.token,
      user: session.user,
      remember: false,
    };
    try {
      sessionStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
  try {
    sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export async function autoRestoreSession(
  serverUrl: string,
  session: AuthSession
): Promise<AuthSession | null> {
  const origin = wsToHttpOrigin(serverUrl || "ws://127.0.0.1:7878/ws");

  try {
    const meRes = await fetch(`${origin}/api/auth/me`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });

    if (meRes.ok) {
      const user = (await meRes.json().catch(() => null)) as AuthUser | null;
      if (user && user.id) {
        const refreshed: AuthSession = {
          ...session,
          user,
        };
        saveAuthSession(refreshed);
        return refreshed;
      }
      return session;
    }

    // Transient server error (e.g. Render cold start 502/503/504): keep cached session
    if (meRes.status !== 401) {
      return session;
    }

    // 401 Unauthorized — attempt silent restore if remembered with saved credentials
    if (!session.remember || !session.savedCreds?.username || !session.savedCreds?.password) {
      clearAuthSession();
      return null;
    }

    const { username, password } = session.savedCreds;

    // 1. Try silent login first
    const loginRes = await fetch(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });

    if (loginRes.ok) {
      const loginData = (await loginRes.json().catch(() => ({}))) as {
        token?: string;
        user?: AuthUser;
      };
      if (loginData.token && loginData.user) {
        const restored: AuthSession = {
          token: loginData.token,
          user: loginData.user,
          remember: true,
          savedCreds: session.savedCreds,
        };
        saveAuthSession(restored);
        return restored;
      }
      return session;
    }

    // Transient error during silent login — keep cached session
    if (loginRes.status >= 500) {
      return session;
    }

    // 2. If login returned 401 (e.g. Render free tier wiped ephemeral disk), silently re-register
    if (loginRes.status === 401) {
      const regRes = await fetch(`${origin}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username,
          password,
          display_name: session.user.display_name || username,
          avatar_color: session.user.avatar_color || AVATAR_SWATCHES[0].color,
        }),
      });

      if (regRes.status >= 500) {
        return session;
      }

      if (regRes.ok) {
        const regData = (await regRes.json().catch(() => ({}))) as {
          token?: string;
          user?: AuthUser;
        };
        if (regData.token && regData.user) {
          let finalUser: AuthUser = regData.user;

          // Restore avatar_url and status_text if the user had them
          if (session.user.avatar_url || session.user.status_text) {
            try {
              const profileRes = await fetch(`${origin}/api/auth/profile`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${regData.token}`,
                },
                body: JSON.stringify({
                  display_name: session.user.display_name || finalUser.display_name,
                  avatar_color: session.user.avatar_color || finalUser.avatar_color,
                  avatar_url: session.user.avatar_url ?? "",
                  status_text: session.user.status_text ?? "",
                }),
              });

              if (profileRes.ok) {
                const profilePayload = (await profileRes.json().catch(() => null)) as
                  | AuthUser
                  | { user?: AuthUser }
                  | null;
                const resolvedUser =
                  profilePayload && "user" in profilePayload && profilePayload.user
                    ? profilePayload.user
                    : (profilePayload as AuthUser | null);
                if (resolvedUser && resolvedUser.id) {
                  finalUser = resolvedUser;
                } else {
                  finalUser = {
                    ...finalUser,
                    avatar_url: session.user.avatar_url ?? finalUser.avatar_url,
                    status_text: session.user.status_text ?? finalUser.status_text,
                  };
                }
              }
            } catch {
              // Keep re-registered user even if profile restore fails temporarily
              finalUser = {
                ...finalUser,
                avatar_url: session.user.avatar_url ?? finalUser.avatar_url,
                status_text: session.user.status_text ?? finalUser.status_text,
              };
            }
          }

          const restored: AuthSession = {
            token: regData.token,
            user: finalUser,
            remember: true,
            savedCreds: session.savedCreds,
          };
          saveAuthSession(restored);
          return restored;
        }
      }
    }

    // Credentials no longer valid and could not be re-registered (e.g. 409/400)
    clearAuthSession();
    return null;
  } catch {
    // Network error / server cold-starting: never clear a remembered session
    return session;
  }
}

interface AuthScreenProps {
  onAuthenticated: (session: AuthSession) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const lastServerUrl = useSettingsStore((s) => s.lastServerUrl);
  const setLastServerUrl = useSettingsStore((s) => s.setLastServerUrl);
  const setLastNickname = useSettingsStore((s) => s.setLastNickname);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [avatarColor, setAvatarColor] = useState(AVATAR_SWATCHES[0].color);
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  const [serverOpen, setServerOpen] = useState(false);
  const [serverInput, setServerInput] = useState(
    lastServerUrl || "ws://127.0.0.1:7878/ws"
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isLocalServerUrl =
    serverInput.includes("127.0.0.1") || serverInput.includes("localhost");

  const handleServerPreset = (kind: "local" | "cloud") => {
    if (kind === "local") {
      const url = localServerInfo?.ws_url || "ws://127.0.0.1:7878/ws";
      setServerInput(url);
      setLastServerUrl(url);
    } else {
      const cloudUrl = "wss://89-208-199-117.sslip.io/ws";
      if (isLocalServerUrl || !serverInput.trim()) {
        setServerInput(cloudUrl);
        setLastServerUrl(cloudUrl);
      }
      setServerOpen(true);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanUser = username.trim();
    if (cleanUser.length < 2) {
      setErrorMsg("Логин должен содержать минимум 2 символа");
      return;
    }
    if (password.length < 4) {
      setErrorMsg("Пароль должен содержать минимум 4 символа");
      return;
    }

    const activeWsUrl = serverInput.trim() || "ws://127.0.0.1:7878/ws";
    setLastServerUrl(activeWsUrl);
    const origin = wsToHttpOrigin(activeWsUrl);

    setLoading(true);
    try {
      const endpoint =
        mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body =
        mode === "register"
          ? {
              username: cleanUser,
              password,
              display_name: displayName.trim() || cleanUser,
              avatar_color: avatarColor,
            }
          : {
              username: cleanUser,
              password,
            };

      const res = await fetch(`${origin}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        user?: AuthUser;
        error?: string;
      };

      if (!res.ok || !data.token || !data.user) {
        setErrorMsg(
          data.error ||
            (mode === "register"
              ? "Не удалось зарегистрироваться"
              : "Неверный логин или пароль")
        );
        return;
      }

      const session: AuthSession = rememberMe
        ? {
            token: data.token,
            user: data.user,
            remember: true,
            savedCreds: { username: cleanUser, password },
          }
        : {
            token: data.token,
            user: data.user,
            remember: false,
          };
      saveAuthSession(session);
      setLastNickname(data.user.display_name);
      pushToast(
        mode === "register"
          ? `Добро пожаловать в VelvetSync, ${data.user.display_name}!`
          : `С возвращением, ${data.user.display_name}!`,
        "success"
      );
      onAuthenticated(session);
    } catch {
      setErrorMsg(
        "Сервер недоступен. Убедитесь, что сервер запущен, или укажите адрес облачного сервера ниже."
      );
    } finally {
      setLoading(false);
    }
  };

  const previewInitials = (displayName.trim() || username.trim() || "VS")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="relative h-full w-full overflow-y-auto flex items-center justify-center p-4 sm:p-6 studio-backdrop">
      {/* Centered Matte Carbon Auth Card */}
      <div className="relative z-10 w-full max-w-md glass-panel rounded-3xl p-6 sm:p-8 my-auto animate-fade-slide-up">
        {/* Brand Mark */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="relative mb-3.5">
            <div className="w-16 h-16 rounded-2xl overflow-hidden bg-[#1A1D24] border border-white/10 shadow-lg">
              <img
                src={logoUrl}
                alt="VelvetSync"
                className="w-full h-full object-cover"
              />
            </div>
            {localServerInfo?.running && (
              <span
                className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-[#22C55E] ring-4 ring-[#14161B]"
                title="Встроенный сервер активен"
              />
            )}
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Velvet<span className="accent-solid-text">Sync</span>
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            Войдите или создайте аккаунт для совместного просмотра
          </p>
        </div>

        {/* Animated Segmented Tab Switch */}
        <div className="relative grid grid-cols-2 p-1 rounded-2xl bg-[#0C0D10] border border-white/[0.07] mb-5">
          <div
            className="absolute top-1 bottom-1 w-[calc(50%-4px)] rounded-xl bg-[#1E222B] border border-white/10 shadow-sm transition-transform duration-200 ease-out"
            style={{
              transform:
                mode === "login"
                  ? "translateX(0%)"
                  : "translateX(calc(100% + 4px))",
            }}
          />
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setErrorMsg(null);
            }}
            className={`relative z-10 py-2 text-xs font-semibold rounded-xl transition-colors ${
              mode === "login"
                ? "text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Вход
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setErrorMsg(null);
            }}
            className={`relative z-10 py-2 text-xs font-semibold rounded-xl transition-colors ${
              mode === "register"
                ? "text-white"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Регистрация
          </button>
        </div>

        {/* Auth Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
              Логин
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="например, alex_cinema"
                autoComplete="username"
                maxLength={32}
                className="glass-input pl-10 py-2.5 text-sm rounded-2xl"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
              Пароль
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete={
                  mode === "register" ? "new-password" : "current-password"
                }
                className="glass-input pl-10 pr-10 py-2.5 text-sm rounded-2xl"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-white transition-colors"
                aria-label="Показать пароль"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {/* Registration-only fields */}
          {mode === "register" && (
            <div className="space-y-3.5 pt-1 animate-fade-slide-up">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                  Отображаемое имя
                </label>
                <div className="flex items-center gap-2.5">
                  <div
                    className="w-10 h-10 rounded-2xl flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-md transition-all"
                    style={{
                      background:
                        AVATAR_SWATCHES.find((s) => s.color === avatarColor)
                          ?.gradient || avatarColor,
                    }}
                  >
                    {previewInitials}
                  </div>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Как вас видят друзья"
                    maxLength={24}
                    className="glass-input py-2.5 text-sm rounded-2xl"
                  />
                </div>
              </div>

              <div className="glass-card rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400">Цвет аватара</span>
                <div className="flex items-center gap-1.5">
                  {AVATAR_SWATCHES.map((swatch) => {
                    const active = swatch.color === avatarColor;
                    return (
                      <button
                        key={swatch.color}
                        type="button"
                        onClick={() => setAvatarColor(swatch.color)}
                        className={`w-6 h-6 rounded-full transition-all duration-150 ${
                          active
                            ? "scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#1A1D24]"
                            : "opacity-80 hover:opacity-100 hover:scale-110"
                        }`}
                        style={{ background: swatch.gradient }}
                        aria-label={`Цвет ${swatch.color}`}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div className="rounded-2xl px-3.5 py-2.5 text-xs bg-[#FF4D4D]/15 border border-[#FF4D4D]/35 text-red-200 flex items-center gap-2 animate-fade-in">
              <AlertCircle className="w-4 h-4 text-[#FF4D4D] shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Remember Me Checkbox */}
          <label className="group flex items-center gap-2.5 px-3 py-2.5 rounded-2xl bg-[#0F1219]/80 hover:bg-[#131722] border border-white/[0.07] hover:border-white/[0.12] cursor-pointer select-none transition-all duration-150">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="sr-only"
            />
            <span
              className={`w-5 h-5 rounded-lg flex items-center justify-center shrink-0 border transition-all duration-150 ${
                rememberMe
                  ? "velvet-gradient border-transparent shadow-sm"
                  : "bg-[#1A1D26] border-white/15 group-hover:border-white/30"
              }`}
            >
              {rememberMe && <Check className="w-3.5 h-3.5 stroke-[3]" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-zinc-200 group-hover:text-white transition-colors">
                Запомнить меня на этом устройстве
              </div>
              <div className="text-[10px] text-zinc-500">
                {rememberMe
                  ? "Автовход после перезапуска и обновлений"
                  : "Выход при закрытии приложения"}
              </div>
            </div>
          </label>

          {/* Primary Submit */}
          <button
            type="submit"
            disabled={loading}
            className="velvet-btn w-full py-3 text-sm rounded-2xl mt-1"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {mode === "register" ? "Создание аккаунта..." : "Вход..."}
                </span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>
                  {mode === "register"
                    ? "Создать аккаунт"
                    : "Войти в VelvetSync"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>

        {/* Collapsible Server Selector Pill */}
        <div className="mt-5 pt-4 border-t border-white/[0.07]">
          <button
            type="button"
            onClick={() => setServerOpen((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-2xl bg-[#1A1D24] hover:bg-[#20242D] border border-white/[0.07] text-xs text-zinc-300 transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              {isLocalServerUrl ? (
                <Server className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
              ) : (
                <Cloud className="w-3.5 h-3.5 text-[#F5A623] shrink-0" />
              )}
              <span className="truncate">
                {isLocalServerUrl ? "Локальный сервер" : "Облачный сервер"}
              </span>
              {localServerInfo?.running && isLocalServerUrl && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#22C55E]/15 text-[#22C55E] text-[10px] font-medium">
                  <Radio className="w-2.5 h-2.5" />
                  Онлайн
                </span>
              )}
            </div>
            <ChevronDown
              className={`w-3.5 h-3.5 text-zinc-400 transition-transform duration-200 ${
                serverOpen ? "rotate-180" : ""
              }`}
            />
          </button>

          {serverOpen && (
            <div className="mt-2.5 space-y-2.5 animate-fade-slide-up">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => handleServerPreset("local")}
                  className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] font-medium border transition-all ${
                    isLocalServerUrl
                      ? "bg-[#FF4D4D]/15 border-[#FF4D4D]/50 text-white"
                      : "bg-[#1A1D24] border-white/[0.07] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Server className="w-3 h-3" />
                  <span>Локальный</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleServerPreset("cloud")}
                  className={`flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-xl text-[11px] font-medium border transition-all ${
                    !isLocalServerUrl
                      ? "bg-[#F5A623]/15 border-[#F5A623]/50 text-white"
                      : "bg-[#1A1D24] border-white/[0.07] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <Cloud className="w-3 h-3" />
                  <span>Облако (VK Cloud)</span>
                </button>
              </div>
              <input
                type="text"
                value={serverInput}
                onChange={(e) => {
                  setServerInput(e.target.value);
                  setLastServerUrl(e.target.value);
                }}
                placeholder="wss://89-208-199-117.sslip.io/ws"
                className="glass-input py-2 px-3 text-xs font-mono rounded-xl"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
