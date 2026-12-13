import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PersonalRatingItem, ThemePreset } from "../types/protocol";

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
      }),
    }
  )
);
