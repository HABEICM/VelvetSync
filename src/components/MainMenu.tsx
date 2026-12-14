import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Crown,
  Dices,
  Download,
  ExternalLink,
  Film,
  Gamepad2,
  Globe,
  Headphones,
  Home,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  Mic,
  MicOff,
  MousePointerClick,
  Music,
  Palette,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  User,
  Users,
  Volume2,
  Wand2,
  Wifi,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomSocket } from "../hooks/useRoomSocket";
import { playUiSound } from "../hooks/useUiSounds";
import {
  checkDependencies,
  checkForUpdates,
  getServerStatus,
  installUpdate,
  startLocalServer,
  stopLocalServer,
  type UpdateInfo,
} from "../hooks/useTauriApi";
import type {
  AdBanner,
  DependenciesStatus,
  RoomMode,
  ThemePreset,
} from "../types/protocol";
import {
  AVATAR_SWATCHES,
  saveAuthSession,
  wsToHttpOrigin,
  type AuthSession,
  type AuthUser,
} from "./AuthScreen";
import { MiniGame } from "./MiniGame";
import { FriendsPanel } from "./FriendsPanel";
import { AvatarCropModal } from "./AvatarCropModal";
import { AdminPanelModal } from "./AdminPanelModal";
import type { BackgroundStyle } from "./AnimatedBackground";
import type { PetType } from "./DesktopPet";
import adPlaceholderUrl from "../assets/ad-placeholder.jpg";

const logoUrl = new URL("../assets/velvetsync-logo.png", import.meta.url).href;
const cinemaBgUrl = new URL("../assets/cinema-bg.png", import.meta.url).href;
const musicBgUrl = new URL("../assets/music-bg.png", import.meta.url).href;

interface ActiveRoomSummary {
  room_id: string;
  mode: RoomMode;
  peer_count: number;
  current_title?: string | null;
}

type NavTab =
  | "home"
  | "lounge"
  | "cinema"
  | "music"
  | "friends"
  | "game"
  | "settings";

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

const THEME_OPTIONS: Array<{
  id: ThemePreset;
  name: string;
  subtitle: string;
  c1: string;
  c2: string;
}> = [
  {
    id: "cinema-coral",
    name: "Cinema Coral",
    subtitle: "Тёплый кинотеатр",
    c1: "#FF4D4D",
    c2: "#FF6B4A",
  },
  {
    id: "habeicm-lime",
    name: "HABEICM Lime",
    subtitle: "Кислотный неон",
    c1: "#C8FF00",
    c2: "#84CC16",
  },
  {
    id: "ocean-pulse",
    name: "Ocean Pulse",
    subtitle: "Глубокий циан",
    c1: "#0EA5E9",
    c2: "#06B6D4",
  },
  {
    id: "amber-gold",
    name: "Amber Gold",
    subtitle: "Янтарный свет",
    c1: "#F59E0B",
    c2: "#EA580C",
  },
  {
    id: "midnight-rose",
    name: "Midnight Rose",
    subtitle: "Ночной рубин",
    c1: "#EC4899",
    c2: "#E11D48",
  },
];

const BACKGROUND_OPTIONS: Array<{
  id: BackgroundStyle;
  name: string;
  subtitle: string;
  preview: string;
}> = [
  {
    id: "carbon",
    name: "Carbon Studio",
    subtitle: "Матовая виньетка",
    preview:
      "radial-gradient(circle at 30% 20%, rgba(255,255,255,0.12), #0B0D12 75%)",
  },
  {
    id: "starfield",
    name: "Starfield",
    subtitle: "Звёздный параллакс",
    preview:
      "radial-gradient(circle at 22% 30%, #FFFFFF 1px, transparent 2px), radial-gradient(circle at 72% 40%, #38BDF8 1.5px, transparent 2.5px), radial-gradient(circle at 48% 72%, #FFFFFF 1px, transparent 2px), linear-gradient(135deg, #090C15 0%, #121728 100%)",
  },
  {
    id: "aurora",
    name: "Aurora",
    subtitle: "Северное сияние",
    preview:
      "linear-gradient(135deg, rgba(124,92,255,0.55) 0%, rgba(56,189,248,0.45) 55%, #0B0D12 100%)",
  },
  {
    id: "synth-grid",
    name: "Synth Grid",
    subtitle: "Кибер-перспектива",
    preview:
      "linear-gradient(transparent 45%, rgba(124,92,255,0.35) 100%), repeating-linear-gradient(90deg, rgba(255,255,255,0.12) 0 1px, transparent 1px 10px), #0B0D12",
  },
  {
    id: "cinema-bokeh",
    name: "Cinema Bokeh",
    subtitle: "Огни кинотеатра",
    preview:
      "radial-gradient(circle at 28% 35%, rgba(245,166,35,0.6) 0%, transparent 45%), radial-gradient(circle at 75% 68%, rgba(255,77,77,0.5) 0%, transparent 50%), #0E1018",
  },
  {
    id: "sakura-rain",
    name: "Sakura Rain",
    subtitle: "Лепестки сакуры",
    preview:
      "radial-gradient(circle at 30% 25%, rgba(244,114,182,0.55) 0%, transparent 52%), radial-gradient(circle at 75% 75%, rgba(251,113,133,0.45) 0%, transparent 55%), #130B14",
  },
  {
    id: "cyber-matrix",
    name: "Cyber Matrix",
    subtitle: "Цифровой дождь",
    preview:
      "repeating-linear-gradient(90deg, rgba(34,197,94,0.28) 0 2px, transparent 2px 9px), linear-gradient(180deg, #05080D 0%, #091815 100%)",
  },
  {
    id: "ocean-waves",
    name: "Ocean Waves",
    subtitle: "Жидкие волны",
    preview:
      "linear-gradient(180deg, #061022 0%, rgba(14,165,233,0.5) 68%, rgba(6,182,212,0.7) 100%)",
  },
  {
    id: "fireflies",
    name: "Fireflies",
    subtitle: "Ночные светлячки",
    preview:
      "radial-gradient(circle at 26% 62%, #FDE047 2px, transparent 10px), radial-gradient(circle at 70% 38%, #6EE7B7 2px, transparent 10px), linear-gradient(180deg, #070B12 0%, #0C261E 100%)",
  },
  {
    id: "cosmic-nebula",
    name: "Cosmic Nebula",
    subtitle: "Космическая туманность",
    preview:
      "radial-gradient(circle at 25% 30%, rgba(168,85,247,0.65) 0%, transparent 55%), radial-gradient(circle at 78% 72%, rgba(236,72,153,0.55) 0%, transparent 55%), #090814",
  },
];

const BANNER_COLOR_SWATCHES = [
  "#f43f5e",
  "#8b5cf6",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ec4899",
];

const PET_OPTIONS: Array<{
  id: PetType;
  emoji: string;
  name: string;
}> = [
  { id: "none", emoji: "🚫", name: "Без питомца" },
  { id: "cat", emoji: "🐱", name: "Кибер-Кот" },
  { id: "fox", emoji: "🦊", name: "Лисичка" },
  { id: "bot", emoji: "🤖", name: "Бот HABEICM" },
  { id: "slime", emoji: "👾", name: "Кино-Слайм" },
];

const STATUS_SUGGESTIONS = [
  "Смотрю сериалы 🍿",
  "Слушаю музыку 🎧",
  "Готов к киносеансу 🎬",
  "Чилю в голосе 🎙️",
];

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
  const prefix =
    mode === "lounge" ? "SYNC" : mode === "video" ? "KINO" : "BEAT";
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${num}`;
}

type SinkableAudioContext = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

type SinkableAudioElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

function filterMenuAudioDevices(
  devices: MediaDeviceInfo[],
  kind: "audioinput" | "audiooutput"
): MediaDeviceInfo[] {
  const byKind = devices.filter((d) => d.kind === kind);
  const realDevices = byKind.filter(
    (d) =>
      d.deviceId &&
      d.deviceId !== "default" &&
      d.deviceId !== "communications"
  );
  const source =
    realDevices.length > 0
      ? realDevices
      : byKind.filter((d) => d.deviceId !== "communications");
  const seen = new Set<string>();
  const result: MediaDeviceInfo[] = [];
  for (const d of source) {
    const key = d.deviceId || `${d.kind}:${d.label}:${result.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(d);
  }
  return result;
}

interface MainMenuProps {
  session: AuthSession;
  onLogout: () => void;
  onUpdateProfile: (next: AuthSession) => void;
  onRequestAutoVoice?: () => void;
  embeddedInRoom?: boolean;
}

export const MainMenu: React.FC<MainMenuProps> = ({
  session,
  onLogout,
  onUpdateProfile,
  onRequestAutoVoice,
  embeddedInRoom = false,
}) => {
  const connecting = useRoomStore((s) => s.connecting);
  const error = useRoomStore((s) => s.error);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const setLocalServerInfo = useRoomStore((s) => s.setLocalServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const lastServerUrl = useSettingsStore((s) => s.lastServerUrl);
  const setLastServerUrl = useSettingsStore((s) => s.setLastServerUrl);
  const setLastNickname = useSettingsStore((s) => s.setLastNickname);
  const themePreset = useSettingsStore((s) => s.themePreset);
  const setThemePreset = useSettingsStore((s) => s.setThemePreset);
  const personalRatings = useSettingsStore((s) => s.personalRatings);
  const selectedMicId = useSettingsStore((s) => s.selectedMicId);
  const setSelectedMicId = useSettingsStore((s) => s.setSelectedMicId);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const setSelectedSpeakerId = useSettingsStore((s) => s.setSelectedSpeakerId);
  const pushToTalkEnabled = useSettingsStore(
    (s) =>
      Boolean(
        (s as typeof s & { pushToTalkEnabled?: boolean }).pushToTalkEnabled
      )
  );
  const setPushToTalkEnabled = useSettingsStore(
    (s) =>
      (s as typeof s & { setPushToTalkEnabled?: (b: boolean) => void })
        .setPushToTalkEnabled
  );
  const backgroundStyle = useSettingsStore(
    (s) =>
      ((s as typeof s & { backgroundStyle?: BackgroundStyle })
        .backgroundStyle ?? "carbon") as BackgroundStyle
  );
  const setBackgroundStyle = useSettingsStore(
    (s) =>
      (s as typeof s & { setBackgroundStyle?: (b: BackgroundStyle) => void })
        .setBackgroundStyle
  );
  const petType = useSettingsStore(
    (s) =>
      ((s as typeof s & { petType?: PetType }).petType ?? "none") as PetType
  );
  const setPetType = useSettingsStore(
    (s) =>
      (s as typeof s & { setPetType?: (p: PetType) => void }).setPetType
  );
  const clickFxEnabled = useSettingsStore((s) => s.clickFxEnabled);
  const setClickFxEnabled = useSettingsStore((s) => s.setClickFxEnabled);

  // Liquid Glass & Studio Voice settings
  const glassOpacity = useSettingsStore((s) => s.glassOpacity);
  const setGlassOpacity = useSettingsStore((s) => s.setGlassOpacity);
  const glassBlur = useSettingsStore((s) => s.glassBlur);
  const setGlassBlur = useSettingsStore((s) => s.setGlassBlur);
  const glassGlow = useSettingsStore((s) => s.glassGlow);
  const setGlassGlow = useSettingsStore((s) => s.setGlassGlow);
  const uiRadius = useSettingsStore((s) => s.uiRadius);
  const setUiRadius = useSettingsStore((s) => s.setUiRadius);
  const uiScale = useSettingsStore((s) => s.uiScale);
  const setUiScale = useSettingsStore((s) => s.setUiScale);
  const customAccentColor = useSettingsStore((s) => s.customAccentColor);
  const setCustomAccentColor = useSettingsStore((s) => s.setCustomAccentColor);
  const animationsSpeed = useSettingsStore((s) => s.animationsSpeed);
  const setAnimationsSpeed = useSettingsStore((s) => s.setAnimationsSpeed);
  const petNotifications = useSettingsStore((s) => s.petNotifications);
  const setPetNotifications = useSettingsStore((s) => s.setPetNotifications);
  const applyGlassPreset = useSettingsStore((s) => s.applyGlassPreset);

  const voiceStudioMode = useSettingsStore((s) => s.voiceStudioMode);
  const setVoiceStudioMode = useSettingsStore((s) => s.setVoiceStudioMode);
  const voiceEchoCancellation = useSettingsStore(
    (s) => s.voiceEchoCancellation
  );
  const setVoiceEchoCancellation = useSettingsStore(
    (s) => s.setVoiceEchoCancellation
  );
  const voiceNoiseSuppression = useSettingsStore(
    (s) => s.voiceNoiseSuppression
  );
  const setVoiceNoiseSuppression = useSettingsStore(
    (s) => s.setVoiceNoiseSuppression
  );
  const voiceAutoGain = useSettingsStore((s) => s.voiceAutoGain);
  const setVoiceAutoGain = useSettingsStore((s) => s.setVoiceAutoGain);
  const micInputGain = useSettingsStore((s) => s.micInputGain);
  const setMicInputGain = useSettingsStore((s) => s.setMicInputGain);
  const noiseGateThreshold = useSettingsStore((s) => s.noiseGateThreshold);
  const setNoiseGateThreshold = useSettingsStore(
    (s) => s.setNoiseGateThreshold
  );

  const profileBio = useSettingsStore((s) => s.profileBio);
  const setProfileBio = useSettingsStore((s) => s.setProfileBio);
  const profileStatus = useSettingsStore((s) => s.profileStatus);
  const setProfileStatus = useSettingsStore((s) => s.setProfileStatus);
  const profileBannerColor = useSettingsStore((s) => s.profileBannerColor);
  const setProfileBannerColor = useSettingsStore(
    (s) => s.setProfileBannerColor
  );
  const profileFavoriteMovie = useSettingsStore((s) => s.profileFavoriteMovie);
  const setProfileFavoriteMovie = useSettingsStore(
    (s) => s.setProfileFavoriteMovie
  );

  const [isPrivileged, setIsPrivileged] = useState(
    () => session.user.username.toLowerCase() === "habeicm"
  );
  const [adminOpen, setAdminOpen] = useState(false);
  const [adBanner, setAdBanner] = useState<AdBanner | null>(null);
  const [pendingDmUser, setPendingDmUser] = useState<string | null>(null);

  const { connect } = useRoomSocket();

  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [settingsSubTab, setSettingsSubTab] = useState<
    "profile" | "audio" | "appearance"
  >("profile");
  const [loungeCode, setLoungeCode] = useState(() => generateRoomCode("lounge"));
  const [cinemaCode, setCinemaCode] = useState(() => generateRoomCode("video"));
  const [musicCode, setMusicCode] = useState(() => generateRoomCode("music"));
  const [createIsPublic, setCreateIsPublic] = useState(false);

  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinMode, setJoinMode] = useState<RoomMode>("lounge");

  const [rooms, setRooms] = useState<ActiveRoomSummary[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [incomingFriendsCount, setIncomingFriendsCount] = useState(0);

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

  // Profile editor state
  const [editName, setEditName] = useState(session.user.display_name);
  const [editStatus, setEditStatus] = useState(
    profileStatus || session.user.status_text || ""
  );
  const [editBio, setEditBio] = useState(profileBio);
  const [editFavoriteMovie, setEditFavoriteMovie] = useState(
    profileFavoriteMovie
  );
  const [editBannerColor, setEditBannerColor] = useState(
    profileBannerColor || "#f43f5e"
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement>(null);

  // Audio Devices & Mic/Speaker Self-Test state (in «Профиль и Сервер» tab)
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = useState<MediaDeviceInfo[]>([]);
  const [refreshingAudio, setRefreshingAudio] = useState(false);
  const [micTestActive, setMicTestActive] = useState(false);
  const [micTestLevel, setMicTestLevel] = useState(0);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const micTestStreamRef = useRef<MediaStream | null>(null);
  const micTestCtxRef = useRef<AudioContext | null>(null);
  const micTestAudioElRef = useRef<HTMLAudioElement | null>(null);
  const micTestRafRef = useRef<number | null>(null);

  const stopMicTest = useCallback(() => {
    if (micTestRafRef.current !== null) {
      cancelAnimationFrame(micTestRafRef.current);
      micTestRafRef.current = null;
    }
    if (micTestAudioElRef.current) {
      try {
        micTestAudioElRef.current.pause();
        micTestAudioElRef.current.srcObject = null;
      } catch {
        // Ignore cleanup errors
      }
      micTestAudioElRef.current = null;
    }
    if (micTestStreamRef.current) {
      for (const track of micTestStreamRef.current.getTracks()) {
        track.stop();
      }
      micTestStreamRef.current = null;
    }
    if (micTestCtxRef.current) {
      void micTestCtxRef.current.close().catch(() => {});
      micTestCtxRef.current = null;
    }
    setMicTestActive(false);
    setMicTestLevel(0);
  }, []);

  const refreshAudioDevices = useCallback(
    async (requestPermission = false) => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      setRefreshingAudio(true);
      try {
        if (requestPermission && navigator.mediaDevices.getUserMedia) {
          try {
            const tempStream = await navigator.mediaDevices.getUserMedia({
              audio: true,
            });
            for (const track of tempStream.getTracks()) {
              track.stop();
            }
          } catch {
            // Permission may be denied; still enumerate available devices
          }
        }
        const all = await navigator.mediaDevices.enumerateDevices();
        setMicDevices(filterMenuAudioDevices(all, "audioinput"));
        setSpeakerDevices(filterMenuAudioDevices(all, "audiooutput"));
      } catch {
        // Ignore enumeration errors
      } finally {
        setRefreshingAudio(false);
      }
    },
    []
  );

  const startMicTest = useCallback(
    async (overrideMicId?: string) => {
      stopMicTest();
      setMicTestError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicTestError("Браузер не поддерживает доступ к микрофону");
        return;
      }

      const targetMicId =
        overrideMicId !== undefined ? overrideMicId : selectedMicId;

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: targetMicId
              ? {
                  deviceId: { exact: targetMicId },
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                }
              : {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                },
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        }

        micTestStreamRef.current = stream;

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        const ctx = new AudioCtx();
        micTestCtxRef.current = ctx;
        if (ctx.state === "suspended") {
          await ctx.resume().catch(() => {});
        }

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.65;
        source.connect(analyser);

        const sinkableCtx = ctx as SinkableAudioContext;
        if (selectedSpeakerId && typeof sinkableCtx.setSinkId === "function") {
          await sinkableCtx.setSinkId(selectedSpeakerId).catch(() => {});
          source.connect(ctx.destination);
        } else if (
          selectedSpeakerId &&
          typeof (HTMLAudioElement.prototype as SinkableAudioElement)
            .setSinkId === "function"
        ) {
          const dest = ctx.createMediaStreamDestination();
          source.connect(dest);
          const audioEl = new Audio();
          audioEl.srcObject = dest.stream;
          audioEl.autoplay = true;
          micTestAudioElRef.current = audioEl;
          await (audioEl as SinkableAudioElement)
            .setSinkId?.(selectedSpeakerId)
            .catch(() => {});
          await audioEl.play().catch(() => {});
        } else {
          source.connect(ctx.destination);
        }

        setMicTestActive(true);
        void refreshAudioDevices(false);

        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
          if (!micTestCtxRef.current || !micTestStreamRef.current) return;
          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i += 1) {
            const norm = (data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / data.length);
          const pct = Math.min(100, Math.round(rms * 320));
          setMicTestLevel(pct);
          micTestRafRef.current = requestAnimationFrame(tick);
        };
        micTestRafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        stopMicTest();
        const msg =
          err instanceof Error
            ? err.message
            : "Не удалось получить доступ к микрофону";
        setMicTestError(msg);
        pushToast(`Ошибка микрофона: ${msg}`, "error");
      }
    },
    [selectedMicId, selectedSpeakerId, stopMicTest, refreshAudioDevices, pushToast]
  );

  // Enumerate devices when entering «Профиль и Сервер» tab & stop mic test when leaving
  useEffect(() => {
    if (activeTab === "settings") {
      void refreshAudioDevices(false);
    } else if (micTestActive) {
      stopMicTest();
    }
  }, [activeTab, refreshAudioDevices, micTestActive, stopMicTest]);

  // Listen to device plug/unplug events
  useEffect(() => {
    if (!navigator.mediaDevices?.addEventListener) return;
    const onChange = () => void refreshAudioDevices(false);
    navigator.mediaDevices.addEventListener("devicechange", onChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", onChange);
    };
  }, [refreshAudioDevices]);

  // Apply speaker change live during mic self-test
  useEffect(() => {
    if (!micTestActive) return;
    const ctx = micTestCtxRef.current as SinkableAudioContext | null;
    if (ctx && typeof ctx.setSinkId === "function") {
      void ctx.setSinkId(selectedSpeakerId || "").catch(() => {});
    }
    const audioEl = micTestAudioElRef.current as SinkableAudioElement | null;
    if (audioEl && typeof audioEl.setSinkId === "function") {
      void audioEl.setSinkId(selectedSpeakerId || "").catch(() => {});
    }
  }, [selectedSpeakerId, micTestActive]);

  // Ensure mic test tracks are always cleaned up on unmount
  useEffect(() => {
    return () => {
      stopMicTest();
    };
  }, [stopMicTest]);

  useEffect(() => {
    setEditName(session.user.display_name);
    setEditStatus(session.user.status_text || "");
  }, [session.user.display_name, session.user.status_text]);

  const activeWsUrl = (lastServerUrl || "ws://127.0.0.1:7878/ws").trim();
  const isLocalTarget =
    activeWsUrl.includes("127.0.0.1") || activeWsUrl.includes("localhost");

  // Verify privileged role via GET /api/auth/me?token=...
  useEffect(() => {
    let active = true;
    const checkMe = async () => {
      if (!session.token) return;
      try {
        const origin = wsToHttpOrigin(activeWsUrl);
        const res = await fetch(
          `${origin}/api/auth/me?token=${encodeURIComponent(session.token)}`,
          {
            headers: { Authorization: `Bearer ${session.token}` },
          }
        );
        if (res.ok && active) {
          const data = (await res.json()) as {
            is_privileged?: boolean;
            username?: string;
          };
          if (typeof data.is_privileged === "boolean") {
            setIsPrivileged(data.is_privileged);
          }
        }
      } catch {
        // Silent fallback to local check
      }
    };
    void checkMe();
    return () => {
      active = false;
    };
  }, [activeWsUrl, session.token]);

  // Fetch Ad Banner from server
  useEffect(() => {
    let active = true;
    const loadAd = async () => {
      try {
        const origin = wsToHttpOrigin(activeWsUrl);
        const res = await fetch(`${origin}/api/ads`);
        if (res.ok && active) {
          const data = (await res.json()) as AdBanner;
          if (data && typeof data === "object") {
            setAdBanner(data);
          }
        }
      } catch {
        // Ignore offline errors — fallback placeholder renders automatically
      }
    };
    void loadAd();
    return () => {
      active = false;
    };
  }, [activeWsUrl]);

  // Listen for pet DM click -> jump straight to Friends DM chat
  useEffect(() => {
    const onOpenDm = (e: Event) => {
      const detail = (e as CustomEvent<{ username?: string }>).detail;
      setActiveTab("friends");
      if (detail?.username) {
        setPendingDmUser(detail.username);
      }
    };
    window.addEventListener("velvetsync:open-dm", onOpenDm);
    return () => window.removeEventListener("velvetsync:open-dm", onOpenDm);
  }, []);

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

  // Background poll for incoming friend request badge
  const pollIncomingRequests = useCallback(async () => {
    if (!session.token) return;
    try {
      const origin = wsToHttpOrigin(activeWsUrl);
      const res = await fetch(`${origin}/api/friends`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { incoming?: unknown[] };
      if (Array.isArray(data.incoming)) {
        setIncomingFriendsCount(data.incoming.length);
      }
    } catch {
      // Ignore offline errors
    }
  }, [activeWsUrl, session.token]);

  useEffect(() => {
    let mounted = true;
    void fetchRooms();
    void pollIncomingRequests();
    const roomsTimer = setInterval(() => void fetchRooms(), 4000);
    const badgeTimer = setInterval(() => void pollIncomingRequests(), 12000);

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
      clearInterval(roomsTimer);
      clearInterval(badgeTimer);
    };
  }, [fetchRooms, pollIncomingRequests, setLocalServerInfo]);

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
    isPublic: boolean,
    autoVoice = false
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
        // Ignore if running outside Tauri
      } finally {
        setServerBusy(false);
      }
    }

    if (autoVoice) {
      onRequestAutoVoice?.();
    }

    connect({
      serverUrl: targetUrl,
      roomId: cleanCode,
      mode,
      nickname: session.user.display_name,
      avatarColor: session.user.avatar_color || "#FF4D4D",
      avatarUrl: session.user.avatar_url ?? null,
      statusText: session.user.status_text ?? null,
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

  const persistProfilePatch = async (patch: {
    display_name?: string;
    avatar_color?: string;
    avatar_url?: string | null;
    status_text?: string | null;
  }) => {
    const nextUser: AuthUser = {
      ...session.user,
      display_name:
        patch.display_name !== undefined
          ? patch.display_name.trim() || session.user.display_name
          : session.user.display_name,
      avatar_color:
        patch.avatar_color !== undefined
          ? patch.avatar_color
          : session.user.avatar_color,
      avatar_url:
        patch.avatar_url !== undefined
          ? patch.avatar_url
          : session.user.avatar_url,
      status_text:
        patch.status_text !== undefined
          ? patch.status_text
          : session.user.status_text,
    };

    const localUpdated: AuthSession = { ...session, user: nextUser };
    saveAuthSession(localUpdated);
    setLastNickname(nextUser.display_name);
    onUpdateProfile(localUpdated);

    setSavingProfile(true);
    try {
      const origin = wsToHttpOrigin(activeWsUrl);
      const authPayload = JSON.stringify({
        display_name: nextUser.display_name,
        avatar_color: nextUser.avatar_color,
        avatar_url: nextUser.avatar_url ?? "",
        status_text: nextUser.status_text ?? "",
      });
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      };

      let res = await fetch(`${origin}/api/auth/profile`, {
        method: "POST",
        headers: authHeaders,
        body: authPayload,
      });
      if (!res.ok && (res.status === 404 || res.status === 405)) {
        res = await fetch(`${origin}/api/auth/profile`, {
          method: "PUT",
          headers: authHeaders,
          body: authPayload,
        });
      }

      if (res.ok) {
        const serverUser = (await res.json().catch(() => null)) as
          | AuthUser
          | { user?: AuthUser }
          | null;
        const resolved =
          serverUser && "user" in serverUser && serverUser.user
            ? serverUser.user
            : (serverUser as AuthUser | null);
        if (resolved && resolved.id) {
          const syncedUser: AuthUser = {
            ...resolved,
            avatar_url:
              patch.avatar_url !== undefined
                ? resolved.avatar_url || nextUser.avatar_url
                : resolved.avatar_url ?? nextUser.avatar_url,
          };
          const synced: AuthSession = { ...session, user: syncedUser };
          saveAuthSession(synced);
          onUpdateProfile(synced);
        }
      }

      // Also sync extended profile + avatar_url to POST /api/profile so friends & ProfileModal see it immediately
      const st = useSettingsStore.getState();
      await fetch(`${origin}/api/profile`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          token: session.token,
          display_name: nextUser.display_name,
          avatar_color: nextUser.avatar_color,
          avatar_url: nextUser.avatar_url ?? "",
          status_text: nextUser.status_text ?? st.profileStatus ?? "",
          bio: st.profileBio || "",
          favorite_movie: st.profileFavoriteMovie || "",
          banner_color: st.profileBannerColor || "#f43f5e",
        }),
      }).catch(() => {});
    } catch {
      // Keep local profile updates even if server is temporarily unreachable
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveExtendedProfile = async () => {
    const cleanName = editName.trim() || session.user.display_name;
    const cleanStatus = editStatus.trim();
    const cleanBio = editBio.trim().slice(0, 240);
    const cleanFav = editFavoriteMovie.trim().slice(0, 100);
    const cleanBanner = editBannerColor.trim() || "#f43f5e";

    setProfileStatus(cleanStatus);
    setProfileBio(cleanBio);
    setProfileFavoriteMovie(cleanFav);
    setProfileBannerColor(cleanBanner);

    await persistProfilePatch({
      display_name: cleanName,
      status_text: cleanStatus || null,
    });

    setSavingProfile(true);
    try {
      const origin = wsToHttpOrigin(activeWsUrl);
      await fetch(`${origin}/api/profile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          token: session.token,
          display_name: cleanName,
          status_text: cleanStatus,
          bio: cleanBio,
          favorite_movie: cleanFav,
          banner_color: cleanBanner,
          avatar_color: session.user.avatar_color,
          avatar_url: session.user.avatar_url ?? "",
        }),
      });
      pushToast("Профиль сохранён!", "success");
    } catch {
      pushToast("Профиль сохранён локально", "info");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAvatarFileChange = (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCropFile(file);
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
    badge?: number;
  }> = [
    { id: "home", label: "Главная", icon: <Home className="w-4 h-4" /> },
    {
      id: "lounge",
      label: "Общая комната",
      icon: <Layers className="w-4 h-4" />,
    },
    { id: "cinema", label: "Кинозал", icon: <Film className="w-4 h-4" /> },
    { id: "music", label: "Музыка", icon: <Music className="w-4 h-4" /> },
    {
      id: "friends",
      label: "Друзья и Чат",
      icon: <MessageCircle className="w-4 h-4" />,
      badge: incomingFriendsCount,
    },
    { id: "game", label: "Мини-игры", icon: <Gamepad2 className="w-4 h-4" /> },
    {
      id: "settings",
      label: "Настройки",
      icon: <Settings className="w-4 h-4" />,
    },
  ];

  const renderPrivacyToggle = () => (
    <div className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 bg-[#0F1219] border border-white/[0.08]">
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
          createIsPublic ? "bg-[#22C55E]" : "velvet-gradient"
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
    <div
      className={`relative ${
        embeddedInRoom ? "h-full w-full" : "h-screen w-screen"
      } overflow-hidden studio-backdrop flex p-3 gap-3`}
    >
      {/* Left Obsidian Glass Sidebar */}
      <aside className="relative z-10 w-64 shrink-0 glass-panel rounded-3xl flex flex-col justify-between p-4">
        <div className="space-y-5">
          {/* Brand Header */}
          <div className="flex items-center gap-3 px-1">
            <div className="relative w-10 h-10 rounded-2xl overflow-hidden bg-[#1A1D26] border border-white/10 shadow-md shrink-0">
              <img
                src={logoUrl}
                alt="VelvetSync"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <div className="text-base font-bold tracking-tight text-white leading-tight">
                Velvet<span className="accent-solid-text">Sync</span>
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
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-sm font-medium transition-all duration-150 ${
                    active
                      ? "accent-pill-active"
                      : "text-zinc-400 hover:text-white hover:bg-white/[0.05] border border-transparent"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={active ? "accent-text" : "text-zinc-500"}>
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </div>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold velvet-gradient shrink-0">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Mini-Profile Bar */}
        <div className="glass-card rounded-2xl p-2.5 flex items-center gap-2.5">
          <div
            onClick={() => setActiveTab("settings")}
            className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold text-white shrink-0 shadow-md cursor-pointer ring-1 ring-white/15"
            style={{ background: avatarGradient }}
            title="Настройки профиля"
          >
            {session.user.avatar_url ? (
              <img
                src={session.user.avatar_url}
                alt={session.user.display_name}
                className="w-full h-full object-cover"
              />
            ) : (
              initials
            )}
          </div>
          <div
            onClick={() => setActiveTab("settings")}
            className="min-w-0 flex-1 cursor-pointer"
          >
            <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
              <span className="truncate">{session.user.display_name}</span>
              {isPrivileged && (
                <span className="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-amber-400/20 border border-amber-400/40 text-amber-300 shrink-0">
                  👑 ADMIN
                </span>
              )}
            </div>
            <div className="text-[11px] text-zinc-400 truncate">
              {session.user.status_text || `@${session.user.username}`}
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
          <div className="mb-5 rounded-2xl px-4 py-3.5 glass-card glow-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-slide-up">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shrink-0 shadow-md mt-0.5">
                <Download className="w-4 h-4" />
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
            className="flex flex-col gap-5 animate-fade-slide-up max-w-5xl mx-auto"
          >
            {/* Hero Greeting */}
            <div className="relative overflow-hidden rounded-3xl px-6 py-5 glass-card liquid-sheen">
              <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium accent-pill mb-2">
                    <Sparkles className="w-3 h-3" />
                    <span>VelvetSync v1.5.0</span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight flex items-center gap-2.5 flex-wrap">
                    <span>Привет, {session.user.display_name}!</span>
                    {isPrivileged && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-400/18 border border-amber-400/40 text-amber-300">
                        <Crown className="w-3 h-3" />
                        <span>ADMIN</span>
                      </span>
                    )}
                  </h1>
                  <p className="text-xs sm:text-sm text-zinc-400 mt-1">
                    Кино, музыка, голос и Full HD экран с друзьями в одном месте.
                  </p>
                </div>

                <div className="flex items-center gap-2.5 flex-wrap">
                  {isPrivileged && (
                    <button
                      type="button"
                      onClick={() => setAdminOpen(true)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-bold bg-gradient-to-r from-amber-400 to-orange-500 text-black shadow-lg shadow-amber-500/25 hover:brightness-110 active:scale-[0.97] transition-all"
                    >
                      <Crown className="w-4 h-4" />
                      <span>Админ-панель</span>
                    </button>
                  )}

                  {connecting && (
                    <div className="inline-flex items-center gap-2 px-4 py-2 rounded-2xl glass-card text-xs accent-text">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Подключение...</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Liquid Glass Ad Banner */}
            {adBanner?.active ? (
              <div
                className="glass-card liquid-sheen p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all"
                style={{
                  borderColor: adBanner.accent_color
                    ? `${adBanner.accent_color}55`
                    : undefined,
                }}
              >
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  {adBanner.image_url ? (
                    adBanner.media_type === "video" ? (
                      <video
                        src={adBanner.image_url}
                        autoPlay
                        loop
                        muted
                        playsInline
                        className="w-28 h-20 rounded-2xl object-cover border border-white/15 shrink-0 shadow-lg"
                      />
                    ) : (
                      <img
                        src={adBanner.image_url}
                        alt={adBanner.title}
                        className="w-28 h-20 rounded-2xl object-cover border border-white/15 shrink-0 shadow-lg"
                      />
                    )
                  ) : (
                    <div
                      className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-white shadow-md"
                      style={{
                        background:
                          adBanner.accent_color ||
                          "linear-gradient(135deg, var(--accent-1), var(--accent-2))",
                      }}
                    >
                      <Sparkles className="w-5 h-5" />
                    </div>
                  )}

                  <div className="min-w-0">
                    <span
                      className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase mb-1"
                      style={{
                        backgroundColor: adBanner.accent_color
                          ? `${adBanner.accent_color}28`
                          : "var(--accent-soft)",
                        color: adBanner.accent_color || "var(--accent-text)",
                      }}
                    >
                      {adBanner.badge || "РЕКЛАМА"}
                    </span>
                    <h3 className="text-sm sm:text-base font-bold text-white truncate">
                      {adBanner.title}
                    </h3>
                    <p className="text-xs text-zinc-300/85 mt-0.5 line-clamp-2">
                      {adBanner.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {adBanner.link_url && (
                    <button
                      type="button"
                      onClick={() =>
                        window.open(
                          adBanner.link_url,
                          "_blank",
                          "noopener,noreferrer"
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl text-xs font-bold text-white shadow-md hover:brightness-110 active:scale-[0.97] transition-all"
                      style={{
                        backgroundColor:
                          adBanner.accent_color || "var(--accent-1)",
                      }}
                    >
                      <span>{adBanner.cta_text || "Подробнее"}</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {isPrivileged && (
                    <button
                      type="button"
                      onClick={() => setAdminOpen(true)}
                      className="glass-btn p-2 rounded-xl"
                      title="Настроить рекламу"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="relative glass-card liquid-sheen overflow-hidden group shadow-[0_0_32px_-12px_var(--accent-glow)]">
                <div className="relative w-full h-36 sm:h-44 overflow-hidden">
                  <img
                    src={adPlaceholderUrl}
                    alt="Промо-баннер VelvetSync"
                    className="w-full h-full object-cover object-center group-hover:scale-[1.02] transition-transform duration-500"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0B0D12]/80 via-[#0B0D12]/20 to-transparent" />
                  {isPrivileged && (
                    <button
                      type="button"
                      onClick={() => setAdminOpen(true)}
                      className="absolute top-3 right-3 velvet-btn px-3.5 py-1.5 text-xs shadow-xl"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Настроить рекламу</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Prominent All-in-One Room Card */}
            <button
              type="button"
              disabled={connecting || serverBusy}
              onClick={() =>
                void ensureServerAndConnect(
                  generateRoomCode("lounge"),
                  "lounge",
                  createIsPublic
                )
              }
              className="w-full group glass-card-interactive glow-border rounded-3xl p-5 sm:p-6 text-left relative overflow-hidden flex flex-col sm:flex-row sm:items-center justify-between gap-5"
            >
              <div className="flex items-center gap-4 relative z-10">
                <div className="w-13 h-13 rounded-2xl velvet-gradient flex items-center justify-center shadow-lg shrink-0">
                  <Layers className="w-6 h-6" />
                </div>
                <div>
                  <div className="text-lg font-bold text-white">
                    Общая комната
                  </div>
                  <p className="text-xs sm:text-sm text-zinc-400 mt-0.5">
                    Голос, Full HD экран, кино и фоновая музыка в одном пространстве
                  </p>
                </div>
              </div>

              <div className="relative z-10 flex items-center gap-2 shrink-0">
                <span className="velvet-btn px-4 py-2.5 text-xs rounded-xl">
                  <Headphones className="w-4 h-4" />
                  <span>Создать</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                </span>
              </div>
            </button>

            {/* 3 Interactive Action Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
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
                className="group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[152px] relative overflow-hidden"
              >
                <div
                  className="absolute inset-0 bg-cover bg-center opacity-20 group-hover:opacity-30 group-hover:scale-105 transition-all duration-500"
                  style={{ backgroundImage: `url(${cinemaBgUrl})` }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#14161B] via-[#14161B]/75 to-transparent" />
                <div className="relative z-10 w-10 h-10 rounded-2xl velvet-gradient flex items-center justify-center shadow-md">
                  <Film className="w-5 h-5" />
                </div>
                <div className="relative z-10 mt-5">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Кинозал</span>
                    <ArrowRight className="w-4 h-4 accent-text group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Фильмы, YouTube и Full HD стрим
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
                className="group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[152px] relative overflow-hidden"
              >
                <div
                  className="absolute inset-0 bg-cover bg-center opacity-20 group-hover:opacity-30 group-hover:scale-105 transition-all duration-500"
                  style={{ backgroundImage: `url(${musicBgUrl})` }}
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#14161B] via-[#14161B]/75 to-transparent" />
                <div className="relative z-10 w-10 h-10 rounded-2xl bg-gradient-to-br from-[#F5A623] to-[#FF6B4A] flex items-center justify-center shadow-md text-white">
                  <Music className="w-5 h-5" />
                </div>
                <div className="relative z-10 mt-5">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Музыка</span>
                    <ArrowRight className="w-4 h-4 text-[#F5A623] group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Общие плейлисты и поиск треков
                  </p>
                </div>
              </button>

              {/* Join by Code */}
              <button
                type="button"
                onClick={() => setJoinOpen((v) => !v)}
                className={`group glass-card-interactive rounded-3xl p-5 text-left flex flex-col justify-between min-h-[152px] relative overflow-hidden ${
                  joinOpen ? "glow-border" : ""
                }`}
              >
                <div className="relative z-10 w-10 h-10 rounded-2xl bg-white/[0.07] border border-white/10 flex items-center justify-center text-zinc-200 group-hover:text-white transition-colors">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div className="relative z-10 mt-5">
                  <div className="text-base font-bold text-white flex items-center justify-between">
                    <span>Войти по коду</span>
                    <ArrowRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-1 transition-transform" />
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Подключиться к комнате друга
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
                  placeholder="Код комнаты (например, SYNC-4821)"
                  className="glass-input font-mono text-sm uppercase tracking-wider flex-1"
                  autoFocus
                />
                <div className="flex items-center gap-1 p-1 rounded-2xl bg-[#0B0D12] border border-white/[0.08] shrink-0">
                  {(
                    [
                      { id: "lounge", label: "Общая" },
                      { id: "video", label: "Видео" },
                      { id: "music", label: "Музыка" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setJoinMode(m.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                        joinMode === m.id
                          ? "accent-pill-active"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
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

            {/* 🎲 Кино-рулетка */}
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
                          ? "accent-pill-active"
                          : "bg-[#0F1219] border-white/[0.07] text-zinc-400 hover:text-zinc-200 hover:border-white/15"
                      }`}
                    >
                      {genre}
                    </button>
                  );
                })}
              </div>

              {roulettePick && (
                <div
                  className={`rounded-2xl p-4 bg-[#0F1219] border transition-all duration-200 ${
                    rouletteSpinning
                      ? "border-[#F5A623]/50 opacity-80"
                      : "glow-border"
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
                <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      roomsLoading ? "bg-amber-400 animate-pulse" : "bg-[#22C55E]"
                    }`}
                  />
                  <span>Автообновление</span>
                </span>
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
                              room.mode === "lounge"
                                ? "accent-pill"
                                : room.mode === "video"
                                ? "bg-[#FF4D4D]/20 text-[#FF6B4A]"
                                : "bg-[#F5A623]/20 text-[#F5A623]"
                            }`}
                          >
                            {room.mode === "lounge" ? (
                              <Layers className="w-4 h-4" />
                            ) : room.mode === "video" ? (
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
                              {room.mode === "lounge"
                                ? "Общая комната"
                                : room.mode === "video"
                                ? "Кинозал"
                                : "Музыка"}
                            </div>
                          </div>
                        </div>

                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono bg-[#22C55E]/15 text-[#22C55E] border border-[#22C55E]/25">
                          <Users className="w-3 h-3" />
                          {room.peer_count}
                        </span>
                      </div>

                      {room.current_title && (
                        <div className="text-xs text-zinc-300 truncate bg-[#0F1219] rounded-xl px-2.5 py-1.5 border border-white/[0.06]">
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
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Подключиться</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: ALL-IN-ONE LOUNGE LAUNCH */}
        {activeTab === "lounge" && (
          <div
            key="lounge"
            className="space-y-6 animate-fade-slide-up max-w-4xl mx-auto"
          >
            <div className="relative rounded-3xl overflow-hidden border border-white/10 shadow-lg p-7 bg-gradient-to-br from-[#1D2130] via-[#141722] to-[#0E1018]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold accent-pill mb-3">
                <Layers className="w-3.5 h-3.5" />
                <span>All-in-One · Как в Discord</span>
              </span>
              <h2 className="text-2xl sm:text-3xl font-bold text-white">
                Общая комната (Всё в одном)
              </h2>
              <p className="text-xs sm:text-sm text-zinc-300 mt-1.5 max-w-2xl leading-relaxed">
                Голосовой чат, 60 FPS демонстрация экрана, синхронный кинозал и
                музыкальный бот с плейлистами в одном пространстве. Переключайте
                сцены в шапке без потери музыки!
              </p>
            </div>

            <div className="glass-card rounded-3xl p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Код общей комнаты
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={loungeCode}
                      onChange={(e) => setLoungeCode(e.target.value.toUpperCase())}
                      className="glass-input font-mono text-sm tracking-wider uppercase"
                    />
                    <button
                      type="button"
                      onClick={() => setLoungeCode(generateRoomCode("lounge"))}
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
                      className="accent-text hover:underline shrink-0"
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
                    loungeCode,
                    "lounge",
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
                    <Layers className="w-4 h-4" />
                    <span>Запустить Общую комнату</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: CINEMA LAUNCH */}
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
              <div className="absolute inset-0 bg-gradient-to-t from-[#0B0D12] via-[#0B0D12]/55 to-transparent" />
              <div className="absolute bottom-5 left-6 right-6">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold accent-pill mb-2">
                  <Film className="w-3.5 h-3.5" />
                  <span>Синхронный кинотеатр</span>
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold text-white">
                  Кинозал VelvetSync
                </h2>
                <p className="text-xs sm:text-sm text-zinc-300 mt-1">
                  YouTube IFrame API Sync, VK Видео, встроенный кино-браузер для
                  Zona/LordFilm и демонстрация экрана в 60 FPS.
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
                      className="accent-text hover:underline shrink-0"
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

        {/* TAB 4: MUSIC LAUNCH */}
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
              <div className="absolute inset-0 bg-gradient-to-t from-[#0B0D12] via-[#0B0D12]/55 to-transparent" />
              <div className="absolute bottom-5 left-6 right-6">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#F5A623]/25 border border-[#F5A623]/45 text-amber-100 mb-2">
                  <Music className="w-3.5 h-3.5" />
                  <span>Музыкальная студия</span>
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold text-white">
                  Музыкальная комната
                </h2>
                <p className="text-xs sm:text-sm text-zinc-300 mt-1">
                  Общий плейлист до 50 треков (Spotify, VK, YouTube, Яндекс),
                  поиск песен по названию и живой визуализатор.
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

        {/* TAB 5: FRIENDS & DM */}
        {activeTab === "friends" && (
          <div key="friends" className="h-full">
            <FriendsPanel
              session={session}
              serverWsUrl={activeWsUrl}
              onJoinRoom={ensureServerAndConnect}
              onIncomingCountChange={setIncomingFriendsCount}
              initialSelectedUsername={pendingDmUser}
            />
          </div>
        )}

        {/* TAB 6: MINI-GAMES */}
        {activeTab === "game" && (
          <div key="game" className="py-2">
            <MiniGame session={session} serverWsUrl={activeWsUrl} />
          </div>
        )}

        {/* TAB 7: SETTINGS (3 clean sub-tabs: Profile / Audio / Appearance) */}
        {activeTab === "settings" && (
          <div
            key="settings"
            className="space-y-6 animate-fade-slide-up max-w-4xl mx-auto"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white">Настройки</h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Профиль, звук и оформление VelvetSync
                </p>
              </div>

              {/* 3-Tab Segmented Switcher */}
              <div className="inline-flex items-center p-1 rounded-2xl bg-[#0B0D12]/80 border border-white/[0.08] gap-1 self-start sm:self-auto">
                {(
                  [
                    {
                      id: "profile",
                      label: "Профиль",
                      icon: <User className="w-3.5 h-3.5" />,
                    },
                    {
                      id: "audio",
                      label: "Звук",
                      icon: <Headphones className="w-3.5 h-3.5" />,
                    },
                    {
                      id: "appearance",
                      label: "Внешний вид",
                      icon: <Palette className="w-3.5 h-3.5" />,
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSettingsSubTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                      settingsSubTab === tab.id
                        ? "accent-pill-active"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {settingsSubTab === "profile" && (
              <div className="space-y-5 animate-fade-in">
                {/* User Profile & Photo Upload Card */}
            <div className="glass-card rounded-3xl p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  {/* Clickable Circular Photo Avatar (single clean round container, no square box) */}
                  <button
                    type="button"
                    onClick={() => avatarFileInputRef.current?.click()}
                    className="relative group w-16 h-16 rounded-full overflow-hidden flex items-center justify-center text-lg font-bold text-white shadow-lg shrink-0 ring-2 ring-white/15 hover:ring-[var(--accent-1)] transition-all p-0 border-0"
                    style={{ background: avatarGradient }}
                    title="Нажмите, чтобы загрузить фото профиля"
                  >
                    {session.user.avatar_url ? (
                      <img
                        src={session.user.avatar_url}
                        alt={session.user.display_name}
                        className="w-full h-full object-cover rounded-full"
                      />
                    ) : (
                      initials
                    )}
                    <div className="absolute inset-0 rounded-full bg-black/55 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                      <Camera className="w-5 h-5 text-white" />
                    </div>
                  </button>
                  <input
                    ref={avatarFileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleAvatarFileChange}
                    className="hidden"
                  />

                  <div className="min-w-0">
                    <div className="text-base font-bold text-white flex items-center gap-2">
                      <span className="truncate">{session.user.display_name}</span>
                      {savingProfile && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin accent-text shrink-0" />
                      )}
                    </div>
                    <div className="text-xs text-zinc-400">
                      @{session.user.username}
                    </div>
                    <div className="flex items-center gap-2 mt-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => avatarFileInputRef.current?.click()}
                        className="glass-btn px-3 py-1 text-[11px] rounded-xl"
                      >
                        <Camera className="w-3.5 h-3.5 accent-text" />
                        <span>Загрузить фото</span>
                      </button>
                      {session.user.avatar_url && (
                        <button
                          type="button"
                          onClick={async () => {
                            await persistProfilePatch({ avatar_url: null });
                            pushToast("Фото профиля удалено", "info");
                          }}
                          className="glass-btn px-2.5 py-1 text-[11px] rounded-xl text-zinc-400 hover:text-red-300"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Убрать фото</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onLogout}
                  className="glass-btn px-4 py-2 text-xs text-red-300 border-[#FF4D4D]/30 hover:bg-[#FF4D4D]/20 self-start sm:self-center"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Выйти из аккаунта</span>
                </button>
              </div>

              <div className="pt-4 border-t border-white/[0.07] space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1.5">
                      Отображаемое имя
                    </label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={24}
                      className="glass-input py-2 px-3 text-xs rounded-xl"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1.5">
                      Статус (виден друзьям и в комнате)
                    </label>
                    <input
                      type="text"
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value)}
                      placeholder="Смотрю сериалы 🍿"
                      maxLength={60}
                      className="glass-input py-2 px-3 text-xs rounded-xl"
                    />
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      {STATUS_SUGGESTIONS.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setEditStatus(s)}
                          className="px-2 py-0.5 rounded-lg text-[10px] bg-white/[0.04] hover:bg-white/[0.1] border border-white/[0.07] text-zinc-300 transition-colors"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Extended Profile Fields: Bio, Favorite Movie/Track & Banner Color */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-[11px] text-zinc-400">
                        О себе (bio)
                      </label>
                      <span className="text-[10px] font-mono text-zinc-500">
                        {editBio.length}/240
                      </span>
                    </div>
                    <textarea
                      rows={2}
                      value={editBio}
                      onChange={(e) => setEditBio(e.target.value.slice(0, 240))}
                      maxLength={240}
                      placeholder="Расскажите о себе, любимых жанрах или играх..."
                      className="glass-input py-2 px-3 text-xs rounded-xl resize-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1.5">
                      Любимый фильм / трек
                    </label>
                    <input
                      type="text"
                      value={editFavoriteMovie}
                      onChange={(e) => setEditFavoriteMovie(e.target.value)}
                      maxLength={100}
                      placeholder="Интерстеллар / Daft Punk..."
                      className="glass-input py-2 px-3 text-xs rounded-xl"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1.5">
                      Цвет баннера профиля
                    </label>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="color"
                        value={editBannerColor}
                        onChange={(e) => setEditBannerColor(e.target.value)}
                        className="w-9 h-9 rounded-xl bg-transparent border border-white/15 cursor-pointer shrink-0"
                        title="Выбрать цвет баннера"
                      />
                      {BANNER_COLOR_SWATCHES.map((c) => {
                        const active =
                          editBannerColor.toLowerCase() === c.toLowerCase();
                        return (
                          <button
                            key={c}
                            type="button"
                            onClick={() => setEditBannerColor(c)}
                            className={`w-6 h-6 rounded-full transition-transform ${
                              active
                                ? "scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#1A1D26]"
                                : "opacity-75 hover:opacity-100 hover:scale-110"
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent("velvetsync:open-profile", {
                          detail: { username: session.user.username },
                        })
                      )
                    }
                    className="glass-btn px-3.5 py-2 text-xs rounded-xl"
                  >
                    Предпросмотр профиля
                  </button>
                  <button
                    type="button"
                    disabled={savingProfile}
                    onClick={() => void handleSaveExtendedProfile()}
                    className="velvet-btn px-4 py-2 text-xs rounded-xl"
                  >
                    {savingProfile ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>Сохранить профиль</span>
                  </button>
                </div>
              </div>

              {/* Avatar Color Swatches */}
              <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between gap-3 flex-wrap">
                <span className="text-[11px] text-zinc-400">
                  Цвет фона аватара (если нет фото)
                </span>
                <div className="flex items-center gap-2">
                  {AVATAR_SWATCHES.map((sw) => {
                    const active = sw.color === session.user.avatar_color;
                    return (
                      <button
                        key={sw.color}
                        type="button"
                        onClick={() =>
                          void persistProfilePatch({ avatar_color: sw.color })
                        }
                        className={`w-6 h-6 rounded-full transition-transform ${
                          active
                            ? "scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#1A1D26]"
                            : "opacity-75 hover:opacity-100 hover:scale-110"
                        }`}
                        style={{ background: sw.gradient }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Personal Movie Ratings Card */}
            <div className="glass-card rounded-3xl p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#F5A623]/15 border border-[#F5A623]/30 text-[#F5A623] flex items-center justify-center shrink-0">
                    <Star className="w-4 h-4 fill-[#F5A623]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Мои оценки фильмов
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      История фильмов и видео, которые вы оценили в комнатах
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-white/5 text-zinc-400">
                  {personalRatings.length}
                </span>
              </div>

              {personalRatings.length === 0 ? (
                <div className="rounded-2xl p-5 bg-[#0F1219] border border-white/[0.06] text-center text-xs text-zinc-500">
                  Вы ещё не оценивали фильмы. Нажмите «⭐ Оценить» в плеере во
                  время просмотра!
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                  {personalRatings.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-2xl p-3 bg-[#0F1219] border border-white/[0.07] flex flex-col justify-between gap-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold text-white line-clamp-2">
                          {r.title}
                        </div>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#F5A623]/15 border border-[#F5A623]/30 text-[11px] font-mono font-bold text-[#F5A623] shrink-0">
                          <Star className="w-3 h-3 fill-[#F5A623]" />
                          {r.score}/10
                        </span>
                      </div>
                      {r.comment && (
                        <p className="text-[11px] text-zinc-400 leading-snug">
                          «{r.comment}»
                        </p>
                      )}
                      <div className="text-[10px] text-zinc-500 font-mono">
                        {new Date(r.ratedAt).toLocaleDateString("ru-RU")}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
              </div>
            )}

            {settingsSubTab === "audio" && (
              <div className="space-y-5 animate-fade-in">
            {/* Audio Settings: Mic & Speaker Self-Test Card */}
            <div className="glass-card rounded-3xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl accent-pill flex items-center justify-center shrink-0">
                    <Headphones className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Звук: Микрофон и Динамики
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      Настройте и проверьте микрофон с наушниками до входа в
                      комнату
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={refreshingAudio}
                  onClick={() => void refreshAudioDevices(true)}
                  className="glass-btn px-3 py-1.5 text-xs rounded-xl self-start sm:self-center shrink-0"
                  title="Обновить список устройств (запросит доступ к микрофону, если названия скрыты)"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshingAudio ? "animate-spin" : ""
                    }`}
                  />
                  <span>Обновить устройства</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Microphone Input */}
                <div className="space-y-1.5">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                    <Mic className="w-3.5 h-3.5 accent-text" />
                    <span>Микрофон (Ввод)</span>
                  </label>
                  <select
                    value={selectedMicId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedMicId(nextId);
                      if (micTestActive) {
                        void startMicTest(nextId);
                      }
                    }}
                    className="glass-input py-2 px-3 text-xs rounded-xl bg-[#0F1219]"
                  >
                    <option value="">По умолчанию (Системный)</option>
                    {micDevices.map((dev, i) => (
                      <option key={dev.deviceId || i} value={dev.deviceId}>
                        {dev.label || `Микрофон ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Speaker / Headphones Output */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                      <Volume2 className="w-3.5 h-3.5 text-[#F5A623]" />
                      <span>Динамики / Наушники (Вывод)</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => playUiSound("test")}
                      className="text-[11px] font-semibold accent-text hover:underline transition-colors shrink-0"
                    >
                      Проверить динамики
                    </button>
                  </div>
                  <select
                    value={selectedSpeakerId}
                    onChange={(e) => setSelectedSpeakerId(e.target.value)}
                    className="glass-input py-2 px-3 text-xs rounded-xl bg-[#0F1219]"
                  >
                    <option value="">По умолчанию (Системный)</option>
                    {speakerDevices.map((dev, i) => (
                      <option key={dev.deviceId || i} value={dev.deviceId}>
                        {dev.label || `Динамики ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Mic Self-Test (Loopback + Live Meter) */}
              <div className="rounded-2xl p-4 bg-[#0F1219] border border-white/[0.07] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      micTestActive ? stopMicTest() : void startMicTest()
                    }
                    className={`inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold border transition-all ${
                      micTestActive
                        ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/45 text-red-200 hover:bg-[#FF4D4D]/30"
                        : "velvet-btn px-4 py-2 rounded-xl"
                    }`}
                  >
                    {micTestActive ? (
                      <>
                        <MicOff className="w-3.5 h-3.5" />
                        <span>Остановить проверку микрофона</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-3.5 h-3.5" />
                        <span>🎙️ Проверить микрофон (слышать себя)</span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center gap-2 text-[11px]">
                    <Activity
                      className={`w-3.5 h-3.5 ${
                        micTestActive
                          ? "text-[#22C55E] animate-pulse"
                          : "text-zinc-500"
                      }`}
                    />
                    <span className="text-zinc-400">Уровень:</span>
                    <span className="font-mono font-semibold text-zinc-200 w-9 text-right">
                      {micTestActive ? `${micTestLevel}%` : "0%"}
                    </span>
                  </div>
                </div>

                {/* Real-time Mic Volume Level Bar */}
                <div className="h-2.5 w-full rounded-full bg-white/[0.07] overflow-hidden border border-white/[0.06]">
                  <div
                    className="h-full rounded-full transition-all duration-75"
                    style={{
                      width: `${micTestActive ? micTestLevel : 0}%`,
                      background:
                        micTestLevel > 78
                          ? "linear-gradient(90deg, #22C55E 0%, #F59E0B 65%, #EF4444 100%)"
                          : "linear-gradient(90deg, #7C5CFF 0%, #38BDF8 100%)",
                    }}
                  />
                </div>

                {micTestActive && (
                  <p className="text-[11px] text-emerald-300/90">
                    Скажите что-нибудь — вы должны сразу слышать свой голос в
                    выбранных наушниках/динамиках.
                  </p>
                )}

                {micTestError && (
                  <p className="text-[11px] text-red-300">{micTestError}</p>
                )}
              </div>

              {/* Push-to-Talk Toggle & Voice Hotkeys Hint */}
              <div className="rounded-2xl p-3.5 bg-[#0F1219] border border-white/[0.07] space-y-2">
                <button
                  type="button"
                  onClick={() => setPushToTalkEnabled?.(!pushToTalkEnabled)}
                  className="w-full flex items-center justify-between gap-3 text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Radio className="w-4 h-4 accent-text shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-100">
                        Режим рации (Push-to-Talk, клавиша V)
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        Микрофон передаёт голос только пока вы удерживаете клавишу V
                      </div>
                    </div>
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      pushToTalkEnabled ? "bg-[#22C55E]" : "bg-white/15"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        pushToTalkEnabled ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </button>
                <div className="text-[10px] text-zinc-500 font-mono pl-6.5">
                  Ctrl+M — микрофон · Ctrl+D — звук
                </div>
              </div>

              {/* Studio Voice Processing Section */}
              <div className="rounded-2xl p-4 bg-[#0F1219]/80 border border-white/[0.08] space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm">🎙️</span>
                  <div>
                    <div className="text-xs font-bold text-white">
                      Студийный голос
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      Настройка чистоты голоса и аппаратной обработки микрофона
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {[
                    {
                      title: "Студийный голос (чистый EQ, без «бочки»)",
                      desc: "Мягкий HPF 85Hz + пресенс + компрессор",
                      value: voiceStudioMode,
                      toggle: () => setVoiceStudioMode(!voiceStudioMode),
                    },
                    {
                      title: "Эхоподавление (AEC)",
                      desc: "Выключите в наушниках для максимально чистого голоса",
                      value: voiceEchoCancellation,
                      toggle: () =>
                        setVoiceEchoCancellation(!voiceEchoCancellation),
                    },
                    {
                      title: "Шумоподавление",
                      desc: "Подавляет фоновый гул вентилятора и клавиатуры",
                      value: voiceNoiseSuppression,
                      toggle: () =>
                        setVoiceNoiseSuppression(!voiceNoiseSuppression),
                    },
                    {
                      title: "Автоусиление (AGC)",
                      desc: "Выравнивает громкость речи при отдалении от микрофона",
                      value: voiceAutoGain,
                      toggle: () => setVoiceAutoGain(!voiceAutoGain),
                    },
                  ].map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={item.toggle}
                      className="rounded-2xl p-3 bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.07] flex items-center justify-between gap-3 text-left transition-all"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100 leading-snug">
                          {item.title}
                        </div>
                        <div className="text-[10px] text-zinc-400 mt-0.5">
                          {item.desc}
                        </div>
                      </div>
                      <div
                        className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                          item.value ? "bg-[#22C55E]" : "bg-white/15"
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                            item.value ? "translate-x-5" : "translate-x-0"
                          }`}
                        />
                      </div>
                    </button>
                  ))}
                </div>

                {/* Mic Input Gain & Noise Gate Threshold Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-white/[0.06]">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">Усиление микрофона</span>
                      <span className="font-mono accent-text">
                        {micInputGain}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      value={micInputGain}
                      onChange={(e) => setMicInputGain(Number(e.target.value))}
                      style={{
                        "--slider-pct": `${Math.round((micInputGain / 200) * 100)}%`,
                      } as React.CSSProperties}
                      className="velvet-slider w-full"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">Порог шумового гейта</span>
                      <span className="font-mono accent-text">
                        {noiseGateThreshold}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={noiseGateThreshold}
                      onChange={(e) =>
                        setNoiseGateThreshold(Number(e.target.value))
                      }
                      style={{
                        "--slider-pct": `${noiseGateThreshold}%`,
                      } as React.CSSProperties}
                      className="velvet-slider w-full"
                    />
                  </div>
                </div>
              </div>
            </div>
              </div>
            )}

            {settingsSubTab === "appearance" && (
              <div className="space-y-5 animate-fade-in">
            {/* Liquid Glass & Interface Customization Card */}
            <div className="glass-card rounded-3xl p-5 space-y-5">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl accent-pill flex items-center justify-center shrink-0">
                    <SlidersHorizontal className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      ✨ Жидкое стекло и интерфейс
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      Прозрачность, размытие, блики, скругление, масштаб и свой акцентный цвет в реальном времени
                    </p>
                  </div>
                </div>
              </div>

              {/* 4 One-Click Liquid Glass Presets */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(
                  [
                    { id: "liquid", emoji: "💧", label: "Жидкое стекло", sub: "Баланс VisionOS" },
                    { id: "crystal", emoji: "💎", label: "Кристалл", sub: "Макс. стекло" },
                    { id: "neon", emoji: "⚡", label: "Неон", sub: "Яркие блики" },
                    { id: "cinema", emoji: "🎬", label: "Кинотеатр", sub: "Плотный мат" },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      applyGlassPreset(preset.id);
                      pushToast(`Пресет «${preset.label}» применён`, "success");
                    }}
                    className="liquid-sheen rounded-2xl p-3 bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.09] hover:border-[var(--accent-border)] text-left transition-all active:scale-[0.97]"
                  >
                    <div className="text-xs font-bold text-white">
                      {preset.emoji} {preset.label}
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {preset.sub}
                    </div>
                  </button>
                ))}
              </div>

              {/* Live Sliders */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">Прозрачность стекла</span>
                    <span className="font-mono accent-text">
                      {Math.round(glassOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.18}
                    max={0.85}
                    step={0.01}
                    value={glassOpacity}
                    onChange={(e) => setGlassOpacity(Number(e.target.value))}
                    style={{
                      "--slider-pct": `${Math.round(((glassOpacity - 0.18) / (0.85 - 0.18)) * 100)}%`,
                    } as React.CSSProperties}
                    className="velvet-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">Размытие (Blur)</span>
                    <span className="font-mono accent-text">{glassBlur}px</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={36}
                    step={1}
                    value={glassBlur}
                    onChange={(e) => setGlassBlur(Number(e.target.value))}
                    style={{
                      "--slider-pct": `${Math.round(((glassBlur - 4) / (36 - 4)) * 100)}%`,
                    } as React.CSSProperties}
                    className="velvet-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">Блики и свечение</span>
                    <span className="font-mono accent-text">{glassGlow}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={glassGlow}
                    onChange={(e) => setGlassGlow(Number(e.target.value))}
                    style={{
                      "--slider-pct": `${glassGlow}%`,
                    } as React.CSSProperties}
                    className="velvet-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">Скругление углов</span>
                    <span className="font-mono accent-text">{uiRadius}px</span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={28}
                    step={1}
                    value={uiRadius}
                    onChange={(e) => setUiRadius(Number(e.target.value))}
                    style={{
                      "--slider-pct": `${Math.round(((uiRadius - 10) / (28 - 10)) * 100)}%`,
                    } as React.CSSProperties}
                    className="velvet-slider w-full"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-300">Масштаб интерфейса</span>
                    <span className="font-mono accent-text">{uiScale}%</span>
                  </div>
                  <input
                    type="range"
                    min={90}
                    max={115}
                    step={1}
                    value={uiScale}
                    onChange={(e) => setUiScale(Number(e.target.value))}
                    style={{
                      "--slider-pct": `${Math.round(((uiScale - 90) / (115 - 90)) * 100)}%`,
                    } as React.CSSProperties}
                    className="velvet-slider w-full"
                  />
                </div>

                {/* Animation Speed Selector */}
                <div className="space-y-1.5">
                  <div className="text-xs text-zinc-300">Скорость анимаций</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "normal", label: "Обычная" },
                        { id: "snappy", label: "Быстрая" },
                        { id: "reduced", label: "Минимум" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAnimationsSpeed(opt.id)}
                        className={`py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                          animationsSpeed === opt.id
                            ? "accent-pill-active"
                            : "bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Custom Accent Color Picker */}
              <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="text-xs font-semibold text-white">
                    Свой акцентный цвет
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    Переопределяет акцент текущей темы любым вашим цветом
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={customAccentColor || "#FF4D4D"}
                    onChange={(e) => setCustomAccentColor(e.target.value)}
                    className="w-10 h-9 rounded-xl bg-transparent border border-white/15 cursor-pointer"
                    title="Выбрать свой акцентный цвет"
                  />
                  {customAccentColor && (
                    <span className="text-xs font-mono text-zinc-200 px-2 py-1 rounded-lg bg-white/[0.06]">
                      {customAccentColor.toUpperCase()}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={!customAccentColor}
                    onClick={() => {
                      setCustomAccentColor("");
                      pushToast("Акцентный цвет сброшен к теме", "info");
                    }}
                    className="glass-btn px-3 py-1.5 text-xs rounded-xl"
                  >
                    Сбросить
                  </button>
                </div>
              </div>
            </div>

            {/* Theme Selector Card */}
            <div className="glass-card rounded-3xl p-5 space-y-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl accent-pill flex items-center justify-center shrink-0">
                  <Palette className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Оформление приложения
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Переключайте цветовую палитру интерфейса в реальном времени
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                {THEME_OPTIONS.map((t) => {
                  const active = themePreset === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setThemePreset(t.id);
                        pushToast(`Тема «${t.name}» применена`, "success");
                      }}
                      className={`group rounded-2xl p-3 text-left border transition-all duration-150 ${
                        active
                          ? "glow-border bg-white/[0.07]"
                          : "bg-[#0F1219] border-white/[0.08] hover:border-white/20 hover:bg-white/[0.04]"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-2.5">
                        <div
                          className="w-9 h-9 rounded-xl shadow-md border border-white/20"
                          style={{
                            background: `linear-gradient(135deg, ${t.c1} 0%, ${t.c2} 100%)`,
                          }}
                        />
                        {active && (
                          <span className="w-5 h-5 rounded-full velvet-gradient flex items-center justify-center">
                            <Check className="w-3 h-3" />
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-white leading-tight">
                        {t.name}
                      </div>
                      <div className="text-[10px] text-zinc-400 mt-0.5">
                        {t.subtitle}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Customization Card: Animated Backgrounds, Desktop Pet & Click FX */}
            <div className="glass-card rounded-3xl p-5 space-y-5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl accent-pill flex items-center justify-center shrink-0">
                  <Wand2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Кастомизация: Фон, Питомец и Эффекты
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Живые фоны, интерактивный питомец в углу экрана и тактильный отклик кликов
                  </p>
                </div>
              </div>

              {/* 5 Animated Background Swatches */}
              <div className="space-y-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Анимированный фон
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  {BACKGROUND_OPTIONS.map((bg) => {
                    const active = backgroundStyle === bg.id;
                    return (
                      <button
                        key={bg.id}
                        type="button"
                        onClick={() => {
                          setBackgroundStyle?.(bg.id);
                          pushToast(`Фон «${bg.name}» активирован`, "success");
                        }}
                        className={`group rounded-2xl p-2.5 text-left border transition-all duration-150 active:scale-[0.97] ${
                          active
                            ? "glow-border bg-white/[0.08]"
                            : "bg-[#0F1219] border-white/[0.08] hover:border-white/20 hover:bg-white/[0.04]"
                        }`}
                      >
                        <div className="relative h-11 rounded-xl overflow-hidden border border-white/15 mb-2">
                          <div
                            className="w-full h-full"
                            style={{ background: bg.preview }}
                          />
                          {active && (
                            <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full velvet-gradient flex items-center justify-center shadow">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-bold text-white leading-tight truncate">
                          {bg.name}
                        </div>
                        <div className="text-[10px] text-zinc-400 mt-0.5 truncate">
                          {bg.subtitle}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 5 Interactive Desktop Pet Buttons */}
              <div className="space-y-2.5 pt-3 border-t border-white/[0.07]">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Интерактивный питомец
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {PET_OPTIONS.map((pet) => {
                    const active = petType === pet.id;
                    return (
                      <button
                        key={pet.id}
                        type="button"
                        onClick={() => {
                          setPetType?.(pet.id);
                          pushToast(
                            pet.id === "none"
                              ? "Питомец скрыт"
                              : `Питомец «${pet.name}» появился внизу слева!`,
                            "info"
                          );
                        }}
                        className={`rounded-2xl px-3 py-2.5 border text-center transition-all duration-150 active:scale-[0.97] ${
                          active
                            ? "accent-pill-active"
                            : "bg-[#0F1219] border-white/[0.08] text-zinc-300 hover:bg-white/[0.05] hover:border-white/15"
                        }`}
                      >
                        <div className="text-lg leading-none mb-1">{pet.emoji}</div>
                        <div className="text-[11px] font-semibold truncate">
                          {pet.name}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Tactile Click FX & Pet Notifications Toggles */}
              <div className="pt-3 border-t border-white/[0.07] space-y-2.5">
                <button
                  type="button"
                  onClick={() => setClickFxEnabled(!clickFxEnabled)}
                  className="w-full rounded-2xl p-3.5 bg-[#0F1219] border border-white/[0.07] hover:border-white/15 flex items-center justify-between gap-3 text-left transition-all active:scale-[0.99]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MousePointerClick className="w-4 h-4 accent-text shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-100">
                        Эффект клика
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        Мягкое неоновое кольцо отклика в точке нажатия мыши
                      </div>
                    </div>
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      clickFxEnabled ? "bg-[#22C55E]" : "bg-white/15"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        clickFxEnabled ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setPetNotifications(!petNotifications)}
                  className="w-full rounded-2xl p-3.5 bg-[#0F1219] border border-white/[0.07] hover:border-white/15 flex items-center justify-between gap-3 text-left transition-all active:scale-[0.99]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Bell className="w-4 h-4 accent-text shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-zinc-100">
                        Уведомления от питомца
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        Питомец подпрыгнет и покажет сообщения от друзей и приглашения в комнаты
                      </div>
                    </div>
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      petNotifications ? "bg-[#22C55E]" : "bg-white/15"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        petNotifications ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </button>
              </div>
            </div>

            {/* Local Rust Server vs Cloud Hosting Card */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Local Embedded Rust Server */}
              <div className="glass-card rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl accent-pill flex items-center justify-center">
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
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-mono bg-[#0F1219] border border-white/10 hover:border-[var(--accent-border)] accent-text transition-colors"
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
                      Облачный сервер (VK Cloud)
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
                      placeholder="wss://89-208-199-117.sslip.io/ws"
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
                <div className="w-10 h-10 rounded-xl accent-pill flex items-center justify-center shrink-0">
                  <Download className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white flex items-center gap-2">
                    <span>Обновления приложения</span>
                    <span className="px-2 py-0.5 rounded-lg text-[11px] font-mono bg-[#0F1219] border border-white/[0.08] text-zinc-300">
                      v{updateInfo?.current_version || "1.5.0"}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400 mt-0.5">
                    {updateInfo?.has_update ? (
                      <span className="accent-text font-medium">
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
            {/* Footer Version */}
            <div className="text-center text-[11px] text-zinc-500 pt-2 pb-4">
              VelvetSync v1.5.0 · VK Cloud Edition
            </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Interactive Avatar Crop / Zoom / Rotate Modal */}
      <AvatarCropModal
        open={Boolean(cropFile)}
        file={cropFile}
        onClose={() => setCropFile(null)}
        onConfirm={async (dataUrl) => {
          await persistProfilePatch({ avatar_url: dataUrl });
          pushToast("Фото профиля обновлено!", "success");
        }}
      />

      {/* Admin Panel Modal */}
      {isPrivileged && (
        <AdminPanelModal
          open={adminOpen}
          onClose={() => setAdminOpen(false)}
          session={session}
          serverWsUrl={activeWsUrl}
          currentAd={adBanner}
          onAdUpdated={(next) => setAdBanner(next)}
        />
      )}
    </div>
  );
};
