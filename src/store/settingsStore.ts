import { create } from "zustand";
import { persist } from "zustand/middleware";
import type {
  BackgroundStyle,
  BookmarkItem,
  PersonalRatingItem,
  PetType,
  ThemePreset,
} from "../types/protocol";

export interface SettingsState {
  peerVolumes: Record<string, number>;
  peerMuted: Record<string, boolean>;
  masterMediaVolume: number;
  screenShareVolume: number;
  micMuted: boolean;
  deafened: boolean;
  selectedMicId: string;
  selectedSpeakerId: string;
  soundEffectsEnabled: boolean;
  lastNickname: string;
  lastServerUrl: string;
  themePreset: ThemePreset;
  personalRatings: PersonalRatingItem[];
  pushToTalkEnabled: boolean;
  pushToTalkKey: string;
  bookmarks: BookmarkItem[];
  backgroundStyle: BackgroundStyle;
  petType: PetType;
  clickFxEnabled: boolean;
  glassOpacity: number;
  glassBlur: number;
  glassGlow: number;
  uiRadius: number;
  uiScale: number;
  customAccentColor: string;
  animationsSpeed: "normal" | "snappy" | "reduced";
  petNotifications: boolean;
  voiceStudioMode: boolean;
  voiceEchoCancellation: boolean;
  voiceNoiseSuppression: boolean;
  voiceAutoGain: boolean;
  screenAudioVolume: number;
  micInputGain: number;
  noiseGateThreshold: number;
  screenAntiEcho: boolean;
  profileBio: string;
  profileStatus: string;
  profileBannerColor: string;
  profileFavoriteMovie: string;

  setPeerVolume: (key: string, vol: number) => void;
  togglePeerMute: (key: string) => void;
  resetPeerVolume: (key: string) => void;
  setMasterMediaVolume: (v: number) => void;
  setScreenShareVolume: (v: number) => void;
  setMicMuted: (b: boolean) => void;
  setDeafened: (b: boolean) => void;
  setSelectedMicId: (id: string) => void;
  setSelectedSpeakerId: (id: string) => void;
  setSoundEffectsEnabled: (b: boolean) => void;
  setLastNickname: (n: string) => void;
  setLastServerUrl: (u: string) => void;
  setThemePreset: (t: ThemePreset) => void;
  savePersonalRating: (item: PersonalRatingItem) => void;
  setPushToTalkEnabled: (b: boolean) => void;
  setPushToTalkKey: (k: string) => void;
  addBookmark: (item: Omit<BookmarkItem, "id" | "addedAt">) => void;
  removeBookmark: (id: string) => void;
  setBackgroundStyle: (s: BackgroundStyle) => void;
  setPetType: (p: PetType) => void;
  setClickFxEnabled: (b: boolean) => void;
  setGlassOpacity: (v: number) => void;
  setGlassBlur: (v: number) => void;
  setGlassGlow: (v: number) => void;
  setUiRadius: (v: number) => void;
  setUiScale: (v: number) => void;
  setCustomAccentColor: (c: string) => void;
  setAnimationsSpeed: (s: "normal" | "snappy" | "reduced") => void;
  setPetNotifications: (b: boolean) => void;
  setVoiceStudioMode: (b: boolean) => void;
  setVoiceEchoCancellation: (b: boolean) => void;
  setVoiceNoiseSuppression: (b: boolean) => void;
  setVoiceAutoGain: (b: boolean) => void;
  setScreenAudioVolume: (v: number) => void;
  setMicInputGain: (v: number) => void;
  setNoiseGateThreshold: (v: number) => void;
  setScreenAntiEcho: (b: boolean) => void;
  setProfileBio: (v: string) => void;
  setProfileStatus: (v: string) => void;
  setProfileBannerColor: (v: string) => void;
  setProfileFavoriteMovie: (v: string) => void;
  applyGlassPreset: (preset: "liquid" | "crystal" | "neon" | "cinema") => void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      peerVolumes: {},
      peerMuted: {},
      masterMediaVolume: 80,
      screenShareVolume: 100,
      micMuted: false,
      deafened: false,
      selectedMicId: "",
      selectedSpeakerId: "",
      soundEffectsEnabled: true,
      lastNickname: "",
      lastServerUrl: "wss://89-208-199-117.sslip.io/ws",
      themePreset: "cinema-coral",
      personalRatings: [],
      pushToTalkEnabled: false,
      pushToTalkKey: "KeyV",
      bookmarks: [],
      backgroundStyle: "carbon",
      petType: "cat",
      clickFxEnabled: true,
      glassOpacity: 0.45,
      glassBlur: 20,
      glassGlow: 65,
      uiRadius: 20,
      uiScale: 100,
      customAccentColor: "",
      animationsSpeed: "normal",
      petNotifications: true,
      voiceStudioMode: true,
      voiceEchoCancellation: false,
      voiceNoiseSuppression: false,
      voiceAutoGain: true,
      screenAudioVolume: 85,
      micInputGain: 100,
      noiseGateThreshold: 12,
      screenAntiEcho: true,
      profileBio: "",
      profileStatus: "",
      profileBannerColor: "#f43f5e",
      profileFavoriteMovie: "",

      setPeerVolume: (key, vol) =>
        set((state) => ({
          peerVolumes: {
            ...state.peerVolumes,
            [key]: clamp(Math.round(vol), 0, 200),
          },
        })),

      togglePeerMute: (key) =>
        set((state) => ({
          peerMuted: {
            ...state.peerMuted,
            [key]: !state.peerMuted[key],
          },
        })),

      resetPeerVolume: (key) =>
        set((state) => {
          const nextVolumes = { ...state.peerVolumes };
          nextVolumes[key] = 100;
          const nextMuted = { ...state.peerMuted };
          nextMuted[key] = false;
          return {
            peerVolumes: nextVolumes,
            peerMuted: nextMuted,
          };
        }),

      setMasterMediaVolume: (v) =>
        set({ masterMediaVolume: clamp(Math.round(v), 0, 100) }),

      setScreenShareVolume: (v) =>
        set({ screenShareVolume: clamp(Math.round(v), 0, 100) }),

      setMicMuted: (b) => set({ micMuted: b }),

      setDeafened: (b) => set({ deafened: b }),

      setSelectedMicId: (id) => set({ selectedMicId: id }),

      setSelectedSpeakerId: (id) => set({ selectedSpeakerId: id }),

      setSoundEffectsEnabled: (b) => set({ soundEffectsEnabled: b }),

      setLastNickname: (n) => set({ lastNickname: n }),

      setLastServerUrl: (u) => set({ lastServerUrl: u }),

      setThemePreset: (t) => set({ themePreset: t }),

      savePersonalRating: (item) =>
        set((state) => {
          const normalized: PersonalRatingItem = {
            ...item,
            score: clamp(Math.round(item.score * 10) / 10, 0, 10),
            ratedAt: item.ratedAt || Date.now(),
          };
          const filtered = state.personalRatings.filter(
            (r) => r.id !== normalized.id
          );
          return {
            personalRatings: [normalized, ...filtered].slice(0, 200),
          };
        }),

      setPushToTalkEnabled: (b) => set({ pushToTalkEnabled: b }),

      setPushToTalkKey: (k) =>
        set({ pushToTalkKey: k.trim() || "KeyV" }),

      addBookmark: (item) =>
        set((state) => {
          const normalizedUrl = item.url.trim();
          if (!normalizedUrl) return state;
          const nextItem: BookmarkItem = {
            id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            title: item.title.trim() || normalizedUrl,
            url: normalizedUrl,
            kind: item.kind,
            addedAt: Date.now(),
          };
          const filtered = state.bookmarks.filter(
            (b) => b.url !== normalizedUrl
          );
          return {
            bookmarks: [nextItem, ...filtered].slice(0, 200),
          };
        }),

      removeBookmark: (id) =>
        set((state) => ({
          bookmarks: state.bookmarks.filter((b) => b.id !== id),
        })),

      setBackgroundStyle: (s) => set({ backgroundStyle: s }),

      setPetType: (p) => set({ petType: p }),

      setClickFxEnabled: (b) => set({ clickFxEnabled: b }),

      setGlassOpacity: (v) =>
        set({ glassOpacity: Math.round(clamp(v, 0.18, 0.85) * 100) / 100 }),

      setGlassBlur: (v) =>
        set({ glassBlur: clamp(Math.round(v), 4, 36) }),

      setGlassGlow: (v) =>
        set({ glassGlow: clamp(Math.round(v), 0, 100) }),

      setUiRadius: (v) =>
        set({ uiRadius: clamp(Math.round(v), 10, 28) }),

      setUiScale: (v) =>
        set({ uiScale: clamp(Math.round(v), 90, 115) }),

      setCustomAccentColor: (c) =>
        set({ customAccentColor: c.trim() }),

      setAnimationsSpeed: (s) => set({ animationsSpeed: s }),

      setPetNotifications: (b) => set({ petNotifications: b }),

      setVoiceStudioMode: (b) => set({ voiceStudioMode: b }),

      setVoiceEchoCancellation: (b) => set({ voiceEchoCancellation: b }),

      setVoiceNoiseSuppression: (b) => set({ voiceNoiseSuppression: b }),

      setVoiceAutoGain: (b) => set({ voiceAutoGain: b }),

      setScreenAudioVolume: (v) =>
        set({ screenAudioVolume: clamp(Math.round(v), 0, 100) }),

      setMicInputGain: (v) =>
        set({ micInputGain: clamp(Math.round(v), 0, 200) }),

      setNoiseGateThreshold: (v) =>
        set({ noiseGateThreshold: clamp(Math.round(v), 0, 100) }),

      setScreenAntiEcho: (b) => set({ screenAntiEcho: b }),

      setProfileBio: (v) => set({ profileBio: v }),

      setProfileStatus: (v) => set({ profileStatus: v }),

      setProfileBannerColor: (v) =>
        set({ profileBannerColor: v.trim() || "#f43f5e" }),

      setProfileFavoriteMovie: (v) => set({ profileFavoriteMovie: v }),

      applyGlassPreset: (preset) => {
        switch (preset) {
          case "crystal":
            set({
              glassOpacity: 0.28,
              glassBlur: 28,
              glassGlow: 80,
              uiRadius: 24,
            });
            break;
          case "neon":
            set({
              glassOpacity: 0.38,
              glassBlur: 18,
              glassGlow: 95,
              uiRadius: 18,
            });
            break;
          case "cinema":
            set({
              glassOpacity: 0.72,
              glassBlur: 12,
              glassGlow: 30,
              uiRadius: 14,
            });
            break;
          case "liquid":
          default:
            set({
              glassOpacity: 0.45,
              glassBlur: 20,
              glassGlow: 65,
              uiRadius: 20,
            });
            break;
        }
      },
    }),
    {
      name: "velvetsync_settings_v2",
      onRehydrateStorage: () => (state) => {
        if (
          state?.lastServerUrl &&
          (state.lastServerUrl.includes("velvetsync-server.onrender.com") ||
            state.lastServerUrl.includes("84-201-130-71.sslip.io"))
        ) {
          state.lastServerUrl = "wss://89-208-199-117.sslip.io/ws";
        }
      },
      partialize: (state) => ({
        peerVolumes: state.peerVolumes,
        peerMuted: state.peerMuted,
        masterMediaVolume: state.masterMediaVolume,
        screenShareVolume: state.screenShareVolume,
        micMuted: state.micMuted,
        deafened: state.deafened,
        selectedMicId: state.selectedMicId,
        selectedSpeakerId: state.selectedSpeakerId,
        soundEffectsEnabled: state.soundEffectsEnabled,
        lastNickname: state.lastNickname,
        lastServerUrl: state.lastServerUrl,
        themePreset: state.themePreset,
        personalRatings: state.personalRatings,
        pushToTalkEnabled: state.pushToTalkEnabled,
        pushToTalkKey: state.pushToTalkKey,
        bookmarks: state.bookmarks,
        backgroundStyle: state.backgroundStyle,
        petType: state.petType,
        clickFxEnabled: state.clickFxEnabled,
        glassOpacity: state.glassOpacity,
        glassBlur: state.glassBlur,
        glassGlow: state.glassGlow,
        uiRadius: state.uiRadius,
        uiScale: state.uiScale,
        customAccentColor: state.customAccentColor,
        animationsSpeed: state.animationsSpeed,
        petNotifications: state.petNotifications,
        voiceStudioMode: state.voiceStudioMode,
        voiceEchoCancellation: state.voiceEchoCancellation,
        voiceNoiseSuppression: state.voiceNoiseSuppression,
        voiceAutoGain: state.voiceAutoGain,
        screenAudioVolume: state.screenAudioVolume,
        micInputGain: state.micInputGain,
        noiseGateThreshold: state.noiseGateThreshold,
        screenAntiEcho: state.screenAntiEcho,
        profileBio: state.profileBio,
        profileStatus: state.profileStatus,
        profileBannerColor: state.profileBannerColor,
        profileFavoriteMovie: state.profileFavoriteMovie,
      }),
    }
  )
);
