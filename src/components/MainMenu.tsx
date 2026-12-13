import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Dices,
  Download,
  ExternalLink,
  Film,
  Gamepad2,
  Globe,
  Home,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Music,
  Play,
  Radio,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Star,
  Users,
  Wifi,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomSocket } from "../hooks/useRoomSocket";
import {
  checkDependencies,
  checkForUpdates,
  getServerStatus,
  installUpdate,
  startLocalServer,
  stopLocalServer,
  type UpdateInfo,
} from "../hooks/useTauriApi";
import type { DependenciesStatus, RoomMode } from "../types/protocol";
import {
  AVATAR_SWATCHES,
  saveAuthSession,
  wsToHttpOrigin,
  type AuthSession,
} from "./AuthScreen";
import { MiniGame } from "./MiniGame";

const logoUrl = new URL("../assets/velvetsync-logo.png", import.meta.url).href;
const cinemaBgUrl = new URL("../assets/cinema-bg.png", import.meta.url).href;
const musicBgUrl = new URL("../assets/music-bg.png", import.meta.url).href;

interface ActiveRoomSummary {
  room_id: string;
  mode: RoomMode;
  peer_count: number;
  current_title?: string | null;
}

type NavTab = "home" | "cinema" | "music" | "game" | "settings";

type RouletteGenre =
  | "Любой"
  | "Фантастика"
  | "Комедия"
  | "Триллер"
  | "Аниме"
  | "Сериалы";

interface MoviePick {
  title: string;
  year: number;
  genre: Exclude<RouletteGenre, "Любой">;
  rating: string;
  hook: string;
}

const ROULETTE_GENRES: RouletteGenre[] = [
  "Любой",
  "Фантастика",
  "Комедия",
  "Триллер",
  "Аниме",
  "Сериалы",
];

const CURATED_PICKS: MoviePick[] = [
  {
    title: "Интерстеллар",
    year: 2014,
    genre: "Фантастика",
    rating: "8.7",
    hook: "Эпическое путешествие сквозь кротовую нору под музыку Ханса Циммера.",
  },
  {
    title: "Дюна: Часть вторая",
    year: 2024,
    genre: "Фантастика",
    rating: "8.5",
    hook: "Масштабная песчаная сага с потрясающим звуком и визуалом.",
  },
  {
    title: "Бегущий по лезвию 2049",
    year: 2017,
    genre: "Фантастика",
    rating: "8.0",
    hook: "Гипнотический нео-нуар будущего, где каждый кадр — картина.",
  },
  {
    title: "Начало",
    year: 2010,
    genre: "Фантастика",
    rating: "8.8",
    hook: "Многослойное ограбление внутри снов — идеально обсуждать с друзьями.",
  },
  {
    title: "1+1 (Неприкасаемые)",
    year: 2011,
    genre: "Комедия",
    rating: "8.8",
    hook: "Тёплая, искренняя и очень смешная история о настоящей дружбе.",
  },
  {
    title: "Джентльмены",
    year: 2019,
    genre: "Комедия",
    rating: "8.5",
    hook: "Стильный криминальный балаган Гая Ричи с блестящими диалогами.",
  },
  {
    title: "Достать ножи",
    year: 2019,
    genre: "Комедия",
    rating: "8.1",
    hook: "Уютный и остроумный детектив, где подозреваешь абсолютно всех.",
  },
  {
    title: "Отель «Гранд Будапешт»",
    year: 2014,
    genre: "Комедия",
    rating: "8.1",
    hook: "Безупречно красивая авантюрная комедия Уэса Андерсона.",
  },
  {
    title: "Остров проклятых",
    year: 2010,
    genre: "Триллер",
    rating: "8.5",
    hook: "Мрачная головоломка с финалом, который перевернёт всё с ног на голову.",
  },
  {
    title: "Паразиты",
    year: 2019,
    genre: "Триллер",
    rating: "8.5",
    hook: "Остроумная социальная сатира, внезапно превращающаяся в напряжённый триллер.",
  },
  {
    title: "Исчезнувшая",
    year: 2014,
    genre: "Триллер",
    rating: "8.1",
    hook: "Холодный и закрученный детектив Дэвида Финчера, от которого не оторваться.",
  },
  {
    title: "Семь",
    year: 1995,
    genre: "Триллер",
    rating: "8.6",
    hook: "Классический дождливый нуар-триллер с незабываемой развязкой.",
  },
  {
    title: "Твоё имя",
    year: 2016,
    genre: "Аниме",
    rating: "8.4",
    hook: "Трогательная история о связи сквозь время и невероятное небо Макото Синкая.",
  },
  {
    title: "Унесённые призраками",
    year: 2001,
    genre: "Аниме",
    rating: "8.6",
    hook: "Волшебная классика Миядзаки, в которую хочется возвращаться снова.",
  },
  {
    title: "Атака титанов",
    year: 2013,
    genre: "Аниме",
    rating: "9.0",
    hook: "Безумный драйв, интриги и сюжетные повороты в каждой серии.",
  },
  {
    title: "Киберпанк: Бегущие по краю",
    year: 2022,
    genre: "Аниме",
    rating: "8.3",
    hook: "Молниеносный неоновый экшен Найт-Сити, который смотрится на одном дыхании.",
  },
  {
    title: "Во все тяжкие",
    year: 2008,
    genre: "Сериалы",
    rating: "9.5",
    hook: "Эталонная драма о том, как учитель химии стал легендой преступного мира.",
  },
  {
    title: "Аркейн",
    year: 2021,
    genre: "Сериалы",
    rating: "9.0",
    hook: "Шедевр анимации, мощная драма и саундтрек, пробирающий до мурашек.",
  },
  {
    title: "Разделение (Severance)",
    year: 2022,
    genre: "Сериалы",
    rating: "8.7",
    hook: "Стильная офисная антиутопия с интригой, от которой невозможно оторваться.",
  },
  {
    title: "Очень странные дела",
    year: 2016,
    genre: "Сериалы",
    rating: "8.7",
    hook: "Атмосфера 80-х, дружба, тайны и монстры Изнанки.",
  },
];

function generateRoomCode(mode: RoomMode): string {
  const prefix = mode === "video" ? "KINO" : "BEAT";
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${num}`;
}

interface MainMenuProps {
  session: AuthSession;
  onLogout: () => void;
  onUpdateProfile: (next: AuthSession) => void;
}

export const MainMenu: React.FC<MainMenuProps> = ({
  session,
  onLogout,
  onUpdateProfile,
}) => {
  const connecting = useRoomStore((s) => s.connecting);
  const error = useRoomStore((s) => s.error);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const setLocalServerInfo = useRoomStore((s) => s.setLocalServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const lastServerUrl = useSettingsStore((s) => s.lastServerUrl);
  const setLastServerUrl = useSettingsStore((s) => s.setLastServerUrl);
  const setLastNickname = useSettingsStore((s) => s.setLastNickname);

  const { connect } = useRoomSocket();

  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [cinemaCode, setCinemaCode] = useState(() => generateRoomCode("video"));
  const [musicCode, setMusicCode] = useState(() => generateRoomCode("music"));
  // Default to PRIVATE rooms (isPublic = false) so random people cannot join
  const [createIsPublic, setCreateIsPublic] = useState(false);

  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinMode, setJoinMode] = useState<RoomMode>("video");

  const [rooms, setRooms] = useState<ActiveRoomSummary[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);

  // Movie Roulette state
  const [rouletteGenre, setRouletteGenre] = useState<RouletteGenre>("Любой");
  const [roulettePick, setRoulettePick] = useState<MoviePick | null>(null);
  const [rouletteSpinning, setRouletteSpinning] = useState(false);
  const rouletteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [serverUrlDraft, setServerUrlDraft] = useState(
    lastServerUrl || "ws://127.0.0.1:7878/ws"
  );
  const [serverPort, setServerPort] = useState(localServerInfo?.port || 7878);
  const [serverBusy, setServerBusy] = useState(false);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [deps, setDeps] = useState<DependenciesStatus | null>(null);

  // Auto-Updater state
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateCheckedOnce, setUpdateCheckedOnce] = useState(false);

  const [editName, setEditName] = useState(session.user.display_name);

  const activeWsUrl = (lastServerUrl || "ws://127.0.0.1:7878/ws").trim();
  const isLocalTarget =
    activeWsUrl.includes("127.0.0.1") || activeWsUrl.includes("localhost");

  useEffect(() => {
    return () => {
      if (rouletteTimerRef.current) {
        clearTimeout(rouletteTimerRef.current);
      }
    };
  }, []);

  const fetchRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const origin = wsToHttpOrigin(activeWsUrl);
      const res = await fetch(`${origin}/api/rooms`);
      if (res.ok) {
        const data = (await res.json()) as ActiveRoomSummary[];
        if (Array.isArray(data)) {
          setRooms(data);
        }
      }
    } catch {
      setRooms([]);
    } finally {
      setRoomsLoading(false);
    }
  }, [activeWsUrl]);

  useEffect(() => {
    let mounted = true;
    void fetchRooms();

    checkDependencies()
      .then((d) => {
        if (mounted) setDeps(d);
      })
      .catch(() => {
        if (mounted)
          setDeps({ yt_dlp_available: false, ffmpeg_available: false });
      });

    getServerStatus()
      .then((info) => {
        if (mounted && info) {
          setLocalServerInfo(info);
          if (info.port) setServerPort(info.port);
        }
      })
      .catch(() => {});

    // Silent background check for GitHub Releases updates
    checkForUpdates()
      .then((info) => {
        if (mounted && info) {
          setUpdateInfo(info);
          setUpdateCheckedOnce(true);
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
    };
  }, [fetchRooms, setLocalServerInfo]);

  const handleManualCheckUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const info = await checkForUpdates();
      setUpdateCheckedOnce(true);
      if (!info) {
        pushToast("Проверка обновлений доступна в десктоп-версии", "info");
        return;
      }
      setUpdateInfo(info);
      if (info.has_update) {
        pushToast(`Доступна новая версия v${info.latest_version}!`, "success");
      } else {
        pushToast("У вас установлена последняя версия VelvetSync", "info");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Не удалось проверить обновления: ${msg}`, "warning");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateInfo) return;
    if (!updateInfo.download_url) {
      window.open(updateInfo.release_page_url, "_blank", "noopener,noreferrer");
      return;
    }
    setInstallingUpdate(true);
    try {
      await installUpdate(updateInfo.download_url);
      pushToast("Обновление скачано — запускаем установщик...", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка установки обновления: ${msg}`, "error");
      setInstallingUpdate(false);
    }
  };

  const ensureServerAndConnect = async (
    roomId: string,
    mode: RoomMode,
    isPublic: boolean
  ) => {
    const cleanCode = roomId.trim().toUpperCase();
    if (!cleanCode) {
      pushToast("Введите код комнаты", "warning");
      return;
    }

    let targetUrl = activeWsUrl;

    if (isLocalTarget && !localServerInfo?.running) {
      setServerBusy(true);
      try {
        const info = await startLocalServer(serverPort);
        setLocalServerInfo(info);
        targetUrl = info.ws_url || `ws://127.0.0.1:${info.port}/ws`;
        setLastServerUrl(targetUrl);
        setServerUrlDraft(targetUrl);
      } catch {
        // Might be running outside Tauri or server already bound externally
      } finally {
        setServerBusy(false);
      }
    }

    connect({
      serverUrl: targetUrl,
      roomId: cleanCode,
      mode,
      nickname: session.user.display_name,
      avatarColor: session.user.avatar_color || "#FF4D4D",
      isPublic,
    });
  };

  const handleSpinRoulette = () => {
    if (rouletteSpinning) return;
    const pool =
      rouletteGenre === "Любой"
        ? CURATED_PICKS
        : CURATED_PICKS.filter((m) => m.genre === rouletteGenre);
    if (pool.length === 0) return;

    setRouletteSpinning(true);
    let step = 0;
    const totalSteps = 14;

    const tick = () => {
      const candidate = pool[Math.floor(Math.random() * pool.length)];
      setRoulettePick(candidate);
      step += 1;
      if (step < totalSteps) {
        const delay = 55 + step * 14;
        rouletteTimerRef.current = setTimeout(tick, delay);
      } else {
        setRouletteSpinning(false);
      }
    };

    tick();
  };

  const handleStartLocalServer = async () => {
    setServerBusy(true);
    try {
      const info = await startLocalServer(serverPort);
      setLocalServerInfo(info);
      const url = info.ws_url || `ws://127.0.0.1:${info.port}/ws`;
      setLastServerUrl(url);
      setServerUrlDraft(url);
      pushToast(`Локальный сервер запущен на порту ${info.port}`, "success");
      setTimeout(() => void fetchRooms(), 400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка запуска сервера: ${msg}`, "error");
    } finally {
      setServerBusy(false);
    }
  };

  const handleStopLocalServer = async () => {
    setServerBusy(true);
    try {
      await stopLocalServer();
      setLocalServerInfo(null);
      pushToast("Встроенный сервер остановлен", "info");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushToast(`Ошибка остановки: ${msg}`, "error");
    } finally {
      setServerBusy(false);
    }
  };

  const handleApplyServerUrl = () => {
    const clean = serverUrlDraft.trim();
    if (!clean) return;
    setLastServerUrl(clean);
    pushToast("Адрес сервера сохранён", "success");
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      pushToast("Скопировано в буфер обмена", "success");
      setTimeout(() => setCopiedText((c) => (c === text ? null : c)), 1800);
    } catch {
      pushToast("Не удалось скопировать", "warning");
    }
  };

  const handleSaveProfile = (nextName?: string, nextColor?: string) => {
    const updated: AuthSession = {
      ...session,
      user: {
        ...session.user,
        display_name: (nextName ?? editName).trim() || session.user.display_name,
        avatar_color: nextColor ?? session.user.avatar_color,
      },
    };
    saveAuthSession(updated);
    setLastNickname(updated.user.display_name);
    onUpdateProfile(updated);
  };

  const avatarGradient =
    AVATAR_SWATCHES.find((s) => s.color === session.user.avatar_color)
      ?.gradient || session.user.avatar_color;
  const initials = (session.user.display_name || "VS")
    .slice(0, 2)
    .toUpperCase();

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: "home", label: "Главная", icon: <Home className="w-4 h-4" /> },
    { id: "cinema", label: "Кинозал", icon: <Film className="w-4 h-4" /> },
    { id: "music", label: "Музыка", icon: <Music className="w-4 h-4" /> },
    { id: "game", label: "Мини-игра", icon: <Gamepad2 className="w-4 h-4" /> },
    {
      id: "settings",
      label: "Профиль и Сервер",
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  const renderPrivacyToggle = () => (
    <div className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 bg-[#101217] border border-white/[0.08]">
      <div className="flex items-center gap-2.5 min-w-0">
        {createIsPublic ? (
          <Globe className="w-4 h-4 text-[#22C55E] shrink-0" />
        ) : (
          <Lock className="w-4 h-4 text-[#F5A623] shrink-0" />
        )}
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white truncate">
            {createIsPublic
              ? "🌐 Открытая комната (видна в списке)"
              : "🔒 Закрытая комната (вход только по коду)"}
          </div>
          <div className="text-[11px] text-zinc-400">
            {createIsPublic
              ? "Любой пользователь на сервере увидит комнату и сможет войти"
              : "Скрыта из общего списка — посторонние не зайдут"}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setCreateIsPublic((v) => !v)}
        className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
          createIsPublic ? "bg-[#22C55E]" : "bg-[#FF4D4D]"
        }`}
        aria-label="Переключить приватность комнаты"
      >
        <div
          className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
            createIsPublic ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );

  return (
    <div className="relative h-screen w-screen overflow-hidden studio-backdrop flex p-3 gap-3">
      {/* Left Matte Carbon Sidebar */}
      <aside className="relative z-10 w-64 shrink-0 glass-panel rounded-3xl flex flex-col justify-between p-4">
        <div className="space-y-6">
          {/* Brand Header */}
          <div className="flex items-center gap-3 px-1">
            <div className="relative w-10 h-10 rounded-2xl overflow-hidden bg-[#1A1D24] border border-white/10 shadow-md shrink-0">
              <img
                src={logoUrl}
                alt="VelvetSync"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <div className="text-base font-bold tracking-tight text-white leading-tight">
                Velvet<span className="text-[#FF4D4D]">Sync</span>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="relative flex h-2 w-2">
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${
                      localServerInfo?.running || !isLocalTarget
                        ? "bg-[#22C55E]"
                        : "bg-[#F5A623]"
                    }`}
                  />
                </span>
                <span className="text-[11px] text-zinc-400 truncate">
                  {isLocalTarget
                    ? localServerInfo?.running
                      ? `Сервер :${localServerInfo.port}`
                      : "Локальный режим"
                    : "Облачный сервер"}
                </span>
              </div>
            </div>
          </div>

          {/* Navigation Items */}
          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-all duration-150 ${
                    active
                      ? "bg-[#FF4D4D]/15 text-white border border-[#FF4D4D]/40"
                      : "text-zinc-400 hover:text-white hover:bg-white/[0.05] border border-transparent"
                  }`}
                >
                  <span className={active ? "text-[#FF6B4A]" : "text-zinc-500"}>
                    {item.icon}
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Mini-Profile Bar */}
        <div className="glass-card rounded-2xl p-2.5 flex items-center gap-2.5">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-md"
            style={{ background: avatarGradient }}
          >
            {initials}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-white truncate">
              {session.user.display_name}
            </div>
            <div className="text-[11px] text-zinc-400 truncate">
              @{session.user.username}
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="p-2 rounded-xl text-zinc-400 hover:text-[#FF6B6B] hover:bg-[#FF4D4D]/15 transition-colors shrink-0"
            title="Выйти из аккаунта"
            aria-label="Выйти из аккаунта"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Right Main Content Canvas */}
      <main className="relative z-10 flex-1 min-w-0 glass-panel rounded-3xl overflow-y-auto p-6 sm:p-8">
        {/* Auto-Update Available Banner */}
        {updateInfo?.has_update && (
          <div className="mb-5 rounded-2xl px-4 py-3.5 bg-gradient-to-r from-[#FF4D4D]/15 via-[#1A1D24] to-[#F5A623]/12 border border-[#FF4D4D]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-slide-up">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shrink-0 shadow-md mt-0.5">
                <Download className="w-4 h-4 text-white" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-white flex items-center gap-2 flex-wrap">
                  <span>
                    Доступно обновление VelvetSync v{updateInfo.latest_version}
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-mono bg-white/10 text-zinc-300">
                    текущая v{updateInfo.current_version}
                  </span>
                </div>
                {updateInfo.release_notes && (
                  <p className="text-xs text-zinc-300/90 mt-0.5 line-clamp-2">
                    {updateInfo.release_notes}
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={installingUpdate}
              onClick={() => void handleInstallUpdate()}
              className="velvet-btn px-4 py-2 text-xs rounded-xl shrink-0"
            >
              {installingUpdate ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Скачивание и перезапуск...</span>
                </>
              ) : updateInfo.download_url ? (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Обновить сейчас</span>
                </>
              ) : (
                <>
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Открыть релиз</span>
                </>
              )}
            </button>
          </div>
        )}

        {error && (
          <div className="mb-5 rounded-2xl px-4 py-3 text-xs bg-[#FF4D4D]/15 border border-[#FF4D4D]/35 text-red-200 flex items-center gap-2.5 animate-fade-in">
            <AlertTriangle className="w-4 h-4 text-[#FF4D4D] shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* TAB 1: HOME */}
        {activeTab === "home" && (
          <div
            key="home"
            className="space-y-6 animate-fade-slide-up max-w-5xl mx-auto"
          >
            {/* Hero Greeting */}
            <div className="relative overflow-hidden rounded-3xl p-6 sm:p-7 border border-white/[0.08] bg-gradient-to-br from-[#1C1E26] via-[#15171D] to-[#1A1617]">
              <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#FF4D4D]/15 border border-[#FF4D4D]/25 text-[#FF8066] mb-2.5">
                    <Sparkles className="w-3 h-3" />
                    <span>Вечерний киносеанс готов</span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                    Привет, {session.user.display_name}!
                  </h1>
                  <p className="text-xs sm:text-sm text-zinc-400 mt-1">
                    Выберите кинозал, музыкальную комнату или подключитесь к
                    друзьям.
                  </p>
                </div>

                {connecting && (
                  <div className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl glass-card text-xs text-[#FF8066]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Подключение...</span>
                  </div>
                )}
              </div>
            </div>

            {/* 3 Interactive Action Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Create Cinema */}
              <button
                type="button"
                disabled={connecting || serverBusy}
                onClick={() =>
                  void ensureServerAndConnect(
                    generateRoomCode("video"),
                    "video",
                    createIsPublic
                  )
                }
                className="group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[168px] relative overflow-hidden"
              >
                <div
                  className="absolute inset-0 bg-cover bg-center opacity-20 group-hover:opacity-30 group-hover:scale-105 transition-all duration-500"
                  style={{ backgroundImage: `url(${cinemaBgUrl})` }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#14161B] via-[#14161B]/75 to-transparent" />
                <div className="relative z-10 flex items-center justify-between">
                  <div className="w-11 h-11 rounded-2xl velvet-gradient flex items-center justify-center shadow-md">
                    <Film className="w-5 h-5 text-white" />
                  </div>
                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-black/50 border border-white/10 text-zinc-300">
                    {createIsPublic ? "🌐 Открытая" : "🔒 Закрытая"}
                  </span>
                </div>
                <div className="relative z-10 mt-6">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Создать Кинозал</span>
                    <ArrowRight className="w-4 h-4 text-[#FF6B4A] group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">
                    YouTube, VK, Zona, LordFilm, HLS и экран
                  </p>
                </div>
              </button>

              {/* Create Music Room */}
              <button
                type="button"
                disabled={connecting || serverBusy}
                onClick={() =>
                  void ensureServerAndConnect(
                    generateRoomCode("music"),
                    "music",
                    createIsPublic
                  )
                }
                className="group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[168px] relative overflow-hidden"
              >
                <div
                  className="absolute inset-0 bg-cover bg-center opacity-20 group-hover:opacity-30 group-hover:scale-105 transition-all duration-500"
                  style={{ backgroundImage: `url(${musicBgUrl})` }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#14161B] via-[#14161B]/75 to-transparent" />
                <div className="relative z-10 flex items-center justify-between">
                  <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#F5A623] to-[#FF6B4A] flex items-center justify-center shadow-md">
                    <Music className="w-5 h-5 text-white" />
                  </div>
                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-medium bg-black/50 border border-white/10 text-zinc-300">
                    {createIsPublic ? "🌐 Открытая" : "🔒 Закрытая"}
                  </span>
                </div>
                <div className="relative z-10 mt-6">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Музыкальная комната</span>
                    <ArrowRight className="w-4 h-4 text-[#F5A623] group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">
                    Плейлисты до 50 треков и живой визуализатор
                  </p>
                </div>
              </button>

              {/* Join by Code */}
              <button
                type="button"
                onClick={() => setJoinOpen((v) => !v)}
                className={`group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[168px] relative overflow-hidden ${
                  joinOpen ? "border-[#FF4D4D]/55" : ""
                }`}
              >
                <div className="relative z-10 w-11 h-11 rounded-2xl bg-white/[0.07] border border-white/10 flex items-center justify-center text-zinc-200 group-hover:text-white transition-colors">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div className="relative z-10 mt-6">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Войти по коду</span>
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">
                    Подключиться к закрытой комнате друга по коду
                  </p>
                </div>
              </button>
            </div>

            {/* Inline Quick Join Bar */}
            {joinOpen && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void ensureServerAndConnect(joinCode, joinMode, false);
                }}
                className="glass-card glow-border rounded-3xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 animate-fade-slide-up"
              >
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="Код комнаты (например, KINO-4821)"
                  className="glass-input font-mono text-sm uppercase tracking-wider flex-1"
                  autoFocus
                />
                <div className="flex items-center gap-1.5 p-1 rounded-2xl bg-[#0C0D10] border border-white/[0.08] shrink-0">
                  <button
                    type="button"
                    onClick={() => setJoinMode("video")}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                      joinMode === "video"
                        ? "bg-[#FF4D4D]/25 text-white"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    Видео
                  </button>
                  <button
                    type="button"
                    onClick={() => setJoinMode("music")}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                      joinMode === "music"
                        ? "bg-[#F5A623]/25 text-white"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    Музыка
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={!joinCode.trim() || connecting}
                  className="velvet-btn px-5 py-2.5 text-sm shrink-0"
                >
                  <span>Войти</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {/* 🎲 Кино-рулетка: что посмотреть? */}
            <section className="glass-card rounded-3xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#F5A623]/15 border border-[#F5A623]/30 text-[#F5A623] flex items-center justify-center shrink-0">
                    <Dices className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      🎲 Кино-рулетка: что посмотреть?
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Не можете выбрать фильм на вечер? Крутите рулетку!
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleSpinRoulette}
                  disabled={rouletteSpinning}
                  className="velvet-btn px-4 py-2 text-xs rounded-xl shrink-0"
                >
                  <Dices
                    className={`w-4 h-4 ${rouletteSpinning ? "animate-spin" : ""}`}
                  />
                  <span>
                    {rouletteSpinning ? "Выбираем..." : "Крутить рулетку"}
                  </span>
                </button>
              </div>

              {/* Genre / Mood Pills */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {ROULETTE_GENRES.map((genre) => {
                  const active = genre === rouletteGenre;
                  return (
                    <button
                      key={genre}
                      type="button"
                      onClick={() => setRouletteGenre(genre)}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        active
                          ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/50 text-white"
                          : "bg-[#101217] border-white/[0.07] text-zinc-400 hover:text-zinc-200 hover:border-white/15"
                      }`}
                    >
                      {genre}
                    </button>
                  );
                })}
              </div>

              {/* Roulette Result Card */}
              {roulettePick && (
                <div
                  className={`rounded-2xl p-4 bg-[#101217] border transition-all duration-200 ${
                    rouletteSpinning
                      ? "border-[#F5A623]/50 opacity-80"
                      : "border-[#FF4D4D]/40 shadow-md"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-base font-bold text-white">
                          {roulettePick.title}
                        </span>
                        <span className="text-xs font-mono text-zinc-400">
                          ({roulettePick.year})
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-white/[0.06] text-zinc-300">
                          {roulettePick.genre}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 mt-1.5 leading-relaxed">
                        {roulettePick.hook}
                      </p>
                    </div>
                    <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#F5A623]/15 border border-[#F5A623]/30 text-xs font-mono font-bold text-[#F5A623] shrink-0">
                      <Star className="w-3.5 h-3.5 fill-[#F5A623]" />
                      <span>{roulettePick.rating}</span>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Active Public Rooms on Server */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-[#22C55E]" />
                  <h2 className="text-sm font-semibold text-white">
                    Открытые комнаты на сервере
                  </h2>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-white/5 text-zinc-400">
                    {rooms.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchRooms()}
                  disabled={roomsLoading}
                  className="glass-btn px-3 py-1.5 text-xs rounded-xl"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${roomsLoading ? "animate-spin" : ""}`}
                  />
                  <span>Обновить</span>
                </button>
              </div>

              {rooms.length === 0 ? (
                <div className="glass-card rounded-3xl p-7 text-center text-zinc-400">
                  <Users className="w-7 h-7 mx-auto mb-2 opacity-30" />
                  <p className="text-xs sm:text-sm text-zinc-300">
                    Сейчас нет открытых комнат на сервере
                  </p>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    Закрытые комнаты не отображаются в списке — вход в них
                    только по коду
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {rooms.map((room) => (
                    <div
                      key={room.room_id}
                      className="glass-card-interactive rounded-2xl p-4 flex flex-col justify-between gap-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                              room.mode === "video"
                                ? "bg-[#FF4D4D]/20 text-[#FF6B4A]"
                                : "bg-[#F5A623]/20 text-[#F5A623]"
                            }`}
                          >
                            {room.mode === "video" ? (
                              <Film className="w-4 h-4" />
                            ) : (
                              <Music className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-mono font-bold text-white truncate">
                              {room.room_id}
                            </div>
                            <div className="text-[11px] text-zinc-400">
                              {room.mode === "video" ? "Кинозал" : "Музыка"}
                            </div>
                          </div>
                        </div>

                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/25">
                          <Users className="w-3 h-3" />
                          {room.peer_count}
                        </span>
                      </div>

                      {room.current_title && (
                        <div className="text-xs text-zinc-300 truncate bg-[#101217] rounded-xl px-2.5 py-1.5 border border-white/[0.06]">
                          ▶ {room.current_title}
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={connecting}
                        onClick={() =>
                          void ensureServerAndConnect(
                            room.room_id,
                            room.mode,
                            true
                          )
                        }
                        className="velvet-btn w-full py-2 text-xs rounded-xl"
                      >
                        <Play className="w-3.5 h-3.5 fill-white" />
                        <span>Подключиться</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: CINEMA LAUNCH */}
        {activeTab === "cinema" && (
          <div
            key="cinema"
            className="space-y-6 animate-fade-slide-up max-w-4xl mx-auto"
          >
            <div className="relative h-56 sm:h-64 rounded-3xl overflow-hidden border border-white/10 shadow-lg">
              <img
                src={cinemaBgUrl}
                alt="Кинозал"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0C0D10] via-[#0C0D10]/55 to-transparent" />
              <div className="absolute bottom-5 left-6 right-6">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#FF4D4D]/25 border border-[#FF4D4D]/45 text-red-100 mb-2">
                  <Film className="w-3.5 h-3.5" />
                  <span>Синхронный кинотеатр</span>
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold text-white">
                  Кинозал VelvetSync
                </h2>
                <p className="text-xs sm:text-sm text-zinc-300 mt-1">
                  YouTube, VK Видео, встроенный кино-браузер для Zona/LordFilm и
                  демонстрация экрана в 60 FPS.
                </p>
              </div>
            </div>

            <div className="glass-card rounded-3xl p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Код комнаты кинозала
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={cinemaCode}
                      onChange={(e) => setCinemaCode(e.target.value.toUpperCase())}
                      className="glass-input font-mono text-sm tracking-wider uppercase"
                    />
                    <button
                      type="button"
                      onClick={() => setCinemaCode(generateRoomCode("video"))}
                      className="glass-btn p-2.5 shrink-0"
                      title="Новый код"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Активный сервер
                  </label>
                  <div className="glass-input flex items-center justify-between gap-2 text-xs font-mono text-zinc-300">
                    <span className="truncate">{activeWsUrl}</span>
                    <button
                      type="button"
                      onClick={() => setActiveTab("settings")}
                      className="text-[#FF6B4A] hover:underline shrink-0"
                    >
                      Изменить
                    </button>
                  </div>
                </div>
              </div>

              {renderPrivacyToggle()}

              <button
                type="button"
                disabled={connecting || serverBusy}
                onClick={() =>
                  void ensureServerAndConnect(
                    cinemaCode,
                    "video",
                    createIsPublic
                  )
                }
                className="velvet-btn w-full sm:w-auto px-7 py-3.5 text-sm rounded-2xl"
              >
                {connecting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Запуск...</span>
                  </>
                ) : (
                  <>
                    <Film className="w-4 h-4" />
                    <span>Запустить Кинозал</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: MUSIC LAUNCH */}
        {activeTab === "music" && (
          <div
            key="music"
            className="space-y-6 animate-fade-slide-up max-w-4xl mx-auto"
          >
            <div className="relative h-56 sm:h-64 rounded-3xl overflow-hidden border border-white/10 shadow-lg">
              <img
                src={musicBgUrl}
                alt="Музыкальная комната"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0C0D10] via-[#0C0D10]/55 to-transparent" />
              <div className="absolute bottom-5 left-6 right-6">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#F5A623]/25 border border-[#F5A623]/45 text-amber-100 mb-2">
                  <Music className="w-3.5 h-3.5" />
                  <span>Музыкальная студия</span>
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold text-white">
                  Музыкальная комната
                </h2>
                <p className="text-xs sm:text-sm text-zinc-300 mt-1">
                  Общий плейлист до 50 треков, синхронный бит, живой
                  визуализатор и индивидуальная громкость.
                </p>
              </div>
            </div>

            <div className="glass-card rounded-3xl p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Код музыкальной комнаты
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={musicCode}
                      onChange={(e) => setMusicCode(e.target.value.toUpperCase())}
                      className="glass-input font-mono text-sm tracking-wider uppercase"
                    />
                    <button
                      type="button"
                      onClick={() => setMusicCode(generateRoomCode("music"))}
                      className="glass-btn p-2.5 shrink-0"
                      title="Новый код"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Активный сервер
                  </label>
                  <div className="glass-input flex items-center justify-between gap-2 text-xs font-mono text-zinc-300">
                    <span className="truncate">{activeWsUrl}</span>
                    <button
                      type="button"
                      onClick={() => setActiveTab("settings")}
                      className="text-[#F5A623] hover:underline shrink-0"
                    >
                      Изменить
                    </button>
                  </div>
                </div>
              </div>

              {renderPrivacyToggle()}

              <button
                type="button"
                disabled={connecting || serverBusy}
                onClick={() =>
                  void ensureServerAndConnect(
                    musicCode,
                    "music",
                    createIsPublic
                  )
                }
                className="velvet-btn w-full sm:w-auto px-7 py-3.5 text-sm rounded-2xl"
              >
                {connecting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Запуск...</span>
                  </>
                ) : (
                  <>
                    <Music className="w-4 h-4" />
                    <span>Запустить Музыкальную комнату</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* TAB 4: MINI-GAME */}
        {activeTab === "game" && (
          <div key="game" className="py-2">
            <MiniGame />
          </div>
        )}

        {/* TAB 5: PROFILE & SERVER */}
        {activeTab === "settings" && (
          <div
            key="settings"
            className="space-y-6 animate-fade-slide-up max-w-4xl mx-auto"
          >
            <div>
              <h2 className="text-xl font-bold text-white">Профиль и Сервер</h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Управляйте аккаунтом, встроенным Rust-сервером или подключением к
                облаку
              </p>
            </div>

            {/* User Profile Card */}
            <div className="glass-card rounded-3xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div
                    className="w-14 h-14 rounded-2xl flex items-center justify-center text-lg font-bold text-white shadow-md shrink-0"
                    style={{ background: avatarGradient }}
                  >
                    {initials}
                  </div>
                  <div>
                    <div className="text-base font-bold text-white">
                      {session.user.display_name}
                    </div>
                    <div className="text-xs text-zinc-400">
                      @{session.user.username}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onLogout}
                  className="glass-btn px-4 py-2 text-xs text-red-300 border-[#FF4D4D]/30 hover:bg-[#FF4D4D]/20"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Выйти из аккаунта</span>
                </button>
              </div>

              <div className="pt-3 border-t border-white/[0.07] grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1.5">
                    Отображаемое имя
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={24}
                      className="glass-input py-2 px-3 text-xs rounded-xl"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        handleSaveProfile(editName);
                        pushToast("Профиль обновлён", "success");
                      }}
                      className="glass-btn px-3 py-2 text-xs rounded-xl shrink-0"
                    >
                      Сохранить
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-2">
                    Цвет аватара
                  </label>
                  <div className="flex items-center gap-2">
                    {AVATAR_SWATCHES.map((sw) => {
                      const active = sw.color === session.user.avatar_color;
                      return (
                        <button
                          key={sw.color}
                          type="button"
                          onClick={() => handleSaveProfile(undefined, sw.color)}
                          className={`w-6 h-6 rounded-full transition-transform ${
                            active
                              ? "scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#1A1D24]"
                              : "opacity-75 hover:opacity-100 hover:scale-110"
                          }`}
                          style={{ background: sw.gradient }}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Local Rust Server vs Cloud Hosting Card */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Local Embedded Rust Server */}
              <div className="glass-card rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[#FF4D4D]/15 text-[#FF6B4A] flex items-center justify-center">
                      <Server className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-white">
                        Локальный Rust-сервер
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        LAN / Radmin VPN на этом ПК
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                      localServerInfo?.running
                        ? "bg-[#22C55E]/15 border-[#22C55E]/35 text-[#22C55E]"
                        : "bg-white/5 border-white/10 text-zinc-400"
                    }`}
                  >
                    {localServerInfo?.running ? "Активен" : "Остановлен"}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label className="text-xs text-zinc-400 shrink-0">Порт:</label>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={serverPort}
                    disabled={Boolean(localServerInfo?.running)}
                    onChange={(e) => setServerPort(Number(e.target.value) || 7878)}
                    className="glass-input py-1.5 px-3 w-24 font-mono text-xs"
                  />
                  {localServerInfo?.running ? (
                    <button
                      type="button"
                      onClick={handleStopLocalServer}
                      disabled={serverBusy}
                      className="ml-auto glass-btn py-1.5 px-3.5 text-xs text-red-300 border-[#FF4D4D]/30 hover:bg-[#FF4D4D]/20"
                    >
                      {serverBusy ? "..." : "Остановить"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleStartLocalServer}
                      disabled={serverBusy}
                      className="ml-auto glass-btn py-1.5 px-3.5 text-xs text-[#22C55E] border-[#22C55E]/30 hover:bg-[#22C55E]/15"
                    >
                      {serverBusy ? "Запуск..." : "Запустить"}
                    </button>
                  )}
                </div>

                {localServerInfo?.running && (
                  <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                    <div className="text-[11px] text-zinc-400">
                      Адреса для друзей (нажмите, чтобы скопировать):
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
                          onClick={() => void handleCopy(addr)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-mono bg-[#101217] border border-white/10 hover:border-[#FF4D4D]/50 text-[#FF8066] transition-colors"
                        >
                          <span>{addr}</span>
                          {copiedText === addr ? (
                            <Check className="w-3 h-3 text-[#22C55E]" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-70" />
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Cloud Hosting Server */}
              <div className="glass-card rounded-3xl p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#F5A623]/15 text-[#F5A623] flex items-center justify-center">
                    <Cloud className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-white">
                      Облачный сервер (Render / Koyeb)
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      Подключение без Radmin VPN из любой точки мира
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-[11px] text-zinc-400">
                    WebSocket URL сервера
                  </label>
                  <div className="relative">
                    <Wifi className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={serverUrlDraft}
                      onChange={(e) => setServerUrlDraft(e.target.value)}
                      placeholder="wss://velvetsync.onrender.com/ws"
                      className="glass-input pl-9 py-2 text-xs font-mono"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const localUrl =
                          localServerInfo?.ws_url || "ws://127.0.0.1:7878/ws";
                        setServerUrlDraft(localUrl);
                        setLastServerUrl(localUrl);
                        pushToast("Выбран локальный сервер", "info");
                      }}
                      className="text-[11px] text-zinc-400 hover:text-white transition-colors"
                    >
                      Сбросить на локальный
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyServerUrl}
                      className="velvet-btn px-4 py-1.5 text-xs rounded-xl"
                    >
                      Применить адрес
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* App Auto-Updater Card */}
            <div className="glass-card rounded-3xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#FF4D4D]/15 border border-[#FF4D4D]/30 text-[#FF6B4A] flex items-center justify-center shrink-0">
                  <Download className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    <span>Обновления приложения</span>
                    <span className="px-2 py-0.5 rounded-lg text-[11px] font-mono bg-[#101217] border border-white/[0.08] text-zinc-300">
                      v{updateInfo?.current_version || "0.5.0"}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400 mt-0.5">
                    {updateInfo?.has_update ? (
                      <span className="text-[#FF8066] font-medium">
                        Доступна v{updateInfo.latest_version}
                      </span>
                    ) : updateCheckedOnce ? (
                      <span className="text-[#22C55E]">
                        Установлена последняя версия
                      </span>
                    ) : (
                      "Автоматические обновления через GitHub Releases"
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={checkingUpdate || installingUpdate}
                  onClick={() => void handleManualCheckUpdates()}
                  className="glass-btn px-3.5 py-2 text-xs rounded-xl"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
                  />
                  <span>
                    {checkingUpdate ? "Проверка..." : "Проверить обновления"}
                  </span>
                </button>

                {updateInfo?.has_update && (
                  <button
                    type="button"
                    disabled={installingUpdate}
                    onClick={() => void handleInstallUpdate()}
                    className="velvet-btn px-4 py-2 text-xs rounded-xl"
                  >
                    {installingUpdate ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Скачивание...</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>Обновить</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {/* Dependencies Status */}
            <div className="glass-card rounded-3xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-zinc-300 font-medium">
                Модули извлечения видео и аудио (yt-dlp / ffmpeg)
              </div>
              <div className="flex items-center gap-2">
                {deps === null ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] bg-white/5 text-zinc-400">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Проверка...
                  </span>
                ) : (
                  <>
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium border ${
                        deps.yt_dlp_available
                          ? "bg-[#22C55E]/15 border-[#22C55E]/35 text-[#22C55E]"
                          : "bg-[#F5A623]/15 border-[#F5A623]/35 text-[#F5A623]"
                      }`}
                    >
                      {deps.yt_dlp_available ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      <span>
                        yt-dlp: {deps.yt_dlp_available ? "Готов" : "Не найден"}
                      </span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium border ${
                        deps.ffmpeg_available
                          ? "bg-[#22C55E]/15 border-[#22C55E]/35 text-[#22C55E]"
                          : "bg-[#F5A623]/15 border-[#F5A623]/35 text-[#F5A623]"
                      }`}
                    >
                      {deps.ffmpeg_available ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      <span>
                        ffmpeg: {deps.ffmpeg_available ? "Готов" : "Не найден"}
                      </span>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
