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
      lastServerUrl: "wss://velvetsync-server.onrender.com/ws",
      themePreset: "cinema-coral",
      personalRatings: [],
      pushToTalkEnabled: false,
      pushToTalkKey: "KeyV",
      bookmarks: [],
      backgroundStyle: "carbon",
      petType: "cat",
      clickFxEnabled: true,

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
    }),
    {
      name: "velvetsync_settings_v2",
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
      }),
    }
  )
);
