import { create } from "zustand";
import type {
  ChatMessageItem,
  FloatingReaction,
  MediaItem,
  MediaPlaybackState,
  MediaRatingEntry,
  PeerInfo,
  RoomMode,
  RoomPoll,
  RoomReadinessState,
  ServerInfo,
  ServerMessage,
  ToastItem,
} from "../types/protocol";

export const EMPTY_MEDIA_STATE: MediaPlaybackState = {
  current: null,
  is_playing: false,
  position_sec: 0,
  playback_rate: 1,
  updated_at_ms: 0,
  last_actor: null,
  queue: [],
  queue_index: 0,
};

export interface ConnectionMeta {
  roomId: string;
  roomMode: RoomMode;
  serverUrl: string;
  nickname: string;
  avatarColor: string;
}

export interface PeerVoiceUpdate {
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  screen_sharing: boolean;
}

export interface MediaLoadedUpdate {
  item: MediaItem;
  is_playing: boolean;
  position_sec: number;
  actor_nickname: string;
  server_ts_ms: number;
}

export interface MediaSyncUpdate {
  is_playing: boolean;
  position_sec: number;
  playback_rate: number;
  server_ts_ms: number;
  actor_nickname: string;
  reason?: string | null;
}

export interface MediaRatingsSummary {
  title: string;
  ratings: MediaRatingEntry[];
  average: number;
}

export interface RoomState {
  connected: boolean;
  connecting: boolean;
  error: string | null;
  selfPeerId: string | null;
  roomId: string;
  roomMode: RoomMode;
  isPublic: boolean;
  hostPeerId: string | null;
  serverUrl: string;
  nickname: string;
  avatarColor: string;
  peers: PeerInfo[];
  media: MediaPlaybackState;
  chat: ChatMessageItem[];
  toasts: ToastItem[];
  reactions: FloatingReaction[];
  lastPauseReason: string | null;
  readiness: RoomReadinessState | null;
  mediaRatings: Record<string, MediaRatingsSummary>;
  polls: RoomPoll[];
  clockOffsetMs: number;
  localServerInfo: ServerInfo | null;
  lastSyncEventId: number;

  setConnectionMeta: (meta: ConnectionMeta) => void;
  setConnected: (connected: boolean) => void;
  setConnecting: (connecting: boolean) => void;
  setError: (error: string | null) => void;
  applyRoomState: (
    payload: Extract<ServerMessage, { type: "room_state" }>
  ) => void;
  addPeer: (peer: PeerInfo) => void;
  removePeer: (peerId: string) => void;
  updatePeerVoice: (peerId: string, voice: PeerVoiceUpdate) => void;
  addChatMessage: (msg: ChatMessageItem) => void;
  removeChatMessage: (messageId: string) => void;
  setMediaLoaded: (payload: MediaLoadedUpdate) => void;
  setQueueUpdated: (queue: MediaItem[], queueIndex: number) => void;
  applyMediaSync: (payload: MediaSyncUpdate) => void;
  setReadiness: (readiness: RoomReadinessState | null) => void;
  setMediaRatings: (mediaId: string, summary: MediaRatingsSummary) => void;
  upsertPoll: (poll: RoomPoll) => void;
  pushToast: (text: string, kind?: ToastItem["kind"]) => void;
  dismissToast: (id: string) => void;
  pushReaction: (peer_id: string, nickname: string, emoji: string) => void;
  setClockOffset: (offsetMs: number) => void;
  setLocalServerInfo: (info: ServerInfo | null) => void;
  resetRoom: () => void;
}

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();

const MAX_CHAT_MESSAGES = 300;
const MAX_TOASTS = 5;
const TOAST_DURATION_MS = 4000;
const MAX_REACTIONS = 30;
const REACTION_DURATION_MS = 3200;

/**
 * Computes the expected playback position in seconds, accounting for
 * elapsed wall-clock time (adjusted by server clock offset) when playing.
 *
 * `clockOffsetMs` is defined as `serverTimeMs - localTimeMs`.
 */
export function computeExpectedPosition(
  media: MediaPlaybackState,
  clockOffsetMs: number
): number {
  const basePos = Number.isFinite(media.position_sec)
    ? Math.max(0, media.position_sec)
    : 0;

  if (!media.is_playing || media.updated_at_ms <= 0) {
    return basePos;
  }

  const estimatedServerNowMs = Date.now() + clockOffsetMs;
  const elapsedSec = Math.max(
    0,
    (estimatedServerNowMs - media.updated_at_ms) / 1000
  );
  const rate =
    Number.isFinite(media.playback_rate) && media.playback_rate > 0
      ? media.playback_rate
      : 1;

  let expected = basePos + elapsedSec * rate;

  const duration = media.current?.duration_sec;
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
    expected = Math.min(expected, duration);
  }

  return Math.max(0, expected);
}

export const useRoomStore = create<RoomState>((set, get) => ({
  connected: false,
  connecting: false,
  error: null,
  selfPeerId: null,
  roomId: "",
  roomMode: "video",
  isPublic: false,
  hostPeerId: null,
  serverUrl: "ws://127.0.0.1:7878/ws",
  nickname: "",
  avatarColor: "#8b5cf6",
  peers: [],
  media: { ...EMPTY_MEDIA_STATE },
  chat: [],
  toasts: [],
  reactions: [],
  lastPauseReason: null,
  readiness: null,
  mediaRatings: {},
  polls: [],
  clockOffsetMs: 0,
  localServerInfo: null,
  lastSyncEventId: 0,

  setConnectionMeta: (meta) =>
    set({
      roomId: meta.roomId,
      roomMode: meta.roomMode,
      serverUrl: meta.serverUrl,
      nickname: meta.nickname,
      avatarColor: meta.avatarColor,
    }),

  setConnected: (connected) => set({ connected }),

  setConnecting: (connecting) => set({ connecting }),

  setError: (error) => set({ error }),

  applyRoomState: (payload) =>
    set((state) => ({
      connected: true,
      connecting: false,
      error: null,
      selfPeerId: payload.self_peer_id,
      roomId: payload.room_id,
      roomMode: payload.mode,
      isPublic: Boolean(payload.is_public),
      hostPeerId: payload.host_peer_id ?? null,
      peers: payload.peers,
      media: payload.media,
      chat: payload.chat_history.slice(-MAX_CHAT_MESSAGES),
      readiness: payload.readiness ?? null,
      mediaRatings: {},
      polls: payload.polls ?? [],
      clockOffsetMs: payload.server_ts_ms - Date.now(),
      lastSyncEventId: state.lastSyncEventId + 1,
    })),

  addPeer: (peer) =>
    set((state) => {
      const exists = state.peers.some((p) => p.peer_id === peer.peer_id);
      if (exists) {
        return {
          peers: state.peers.map((p) =>
            p.peer_id === peer.peer_id ? peer : p
          ),
        };
      }
      return { peers: [...state.peers, peer] };
    }),

  removePeer: (peerId) =>
    set((state) => ({
      peers: state.peers.filter((p) => p.peer_id !== peerId),
    })),

  updatePeerVoice: (peerId, voice) =>
    set((state) => ({
      peers: state.peers.map((p) =>
        p.peer_id === peerId
          ? {
              ...p,
              muted: voice.muted,
              deafened: voice.deafened,
              speaking: voice.speaking,
              screen_sharing: voice.screen_sharing,
            }
          : p
      ),
    })),

  addChatMessage: (msg) =>
    set((state) => {
      if (state.chat.some((m) => m.id === msg.id)) {
        return state;
      }
      const next = [...state.chat, msg];
      return {
        chat:
          next.length > MAX_CHAT_MESSAGES
            ? next.slice(-MAX_CHAT_MESSAGES)
            : next,
      };
    }),

  removeChatMessage: (messageId) =>
    set((state) => ({
      chat: state.chat.filter((m) => m.id !== messageId),
    })),

  setMediaLoaded: (payload) =>
    set((state) => ({
      media: {
        ...state.media,
        current: payload.item,
        is_playing: payload.is_playing,
        position_sec: payload.position_sec,
        updated_at_ms: payload.server_ts_ms,
        last_actor: payload.actor_nickname,
      },
      readiness:
        state.readiness?.media_id === payload.item.id ? state.readiness : null,
      lastSyncEventId: state.lastSyncEventId + 1,
    })),

  setQueueUpdated: (queue, queueIndex) =>
    set((state) => ({
      media: {
        ...state.media,
        queue,
        queue_index: queueIndex,
      },
    })),

  applyMediaSync: (payload) =>
    set((state) => ({
      media: {
        ...state.media,
        is_playing: payload.is_playing,
        position_sec: payload.position_sec,
        playback_rate: payload.playback_rate,
        updated_at_ms: payload.server_ts_ms,
        last_actor: payload.actor_nickname,
      },
      lastPauseReason: payload.is_playing
        ? null
        : payload.reason !== undefined
          ? payload.reason
          : state.lastPauseReason,
      lastSyncEventId: state.lastSyncEventId + 1,
    })),

  setReadiness: (readiness) => set({ readiness }),

  setMediaRatings: (mediaId, summary) =>
    set((state) => ({
      mediaRatings: {
        ...state.mediaRatings,
        [mediaId]: summary,
      },
    })),

  upsertPoll: (poll) =>
    set((state) => {
      const exists = state.polls.some((p) => p.id === poll.id);
      if (exists) {
        return {
          polls: state.polls.map((p) => (p.id === poll.id ? poll : p)),
        };
      }
      return {
        polls: [poll, ...state.polls].slice(0, 50),
      };
    }),

  pushToast: (text, kind = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const item: ToastItem = { id, text, kind };

    set((state) => {
      const next = [...state.toasts, item];
      if (next.length > MAX_TOASTS) {
        const dropped = next.slice(0, next.length - MAX_TOASTS);
        for (const d of dropped) {
          const t = toastTimers.get(d.id);
          if (t) {
            clearTimeout(t);
            toastTimers.delete(d.id);
          }
        }
        return { toasts: next.slice(-MAX_TOASTS) };
      }
      return { toasts: next };
    });

    const timer = setTimeout(() => {
      toastTimers.delete(id);
      get().dismissToast(id);
    }, TOAST_DURATION_MS);
    toastTimers.set(id, timer);
  },

  dismissToast: (id) => {
    const timer = toastTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },

  pushReaction: (peer_id, nickname, emoji) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const x = Math.round((12 + Math.random() * 76) * 10) / 10;
    const item: FloatingReaction = {
      id,
      peer_id,
      nickname,
      emoji,
      x,
      createdAt: Date.now(),
    };

    set((state) => {
      const next = [...state.reactions, item];
      if (next.length > MAX_REACTIONS) {
        const dropped = next.slice(0, next.length - MAX_REACTIONS);
        for (const d of dropped) {
          const t = reactionTimers.get(d.id);
          if (t) {
            clearTimeout(t);
            reactionTimers.delete(d.id);
          }
        }
        return { reactions: next.slice(-MAX_REACTIONS) };
      }
      return { reactions: next };
    });

    const timer = setTimeout(() => {
      reactionTimers.delete(id);
      set((state) => ({
        reactions: state.reactions.filter((r) => r.id !== id),
      }));
    }, REACTION_DURATION_MS);
    reactionTimers.set(id, timer);
  },

  setClockOffset: (offsetMs) => set({ clockOffsetMs: offsetMs }),

  setLocalServerInfo: (info) => set({ localServerInfo: info }),

  resetRoom: () => {
    for (const timer of toastTimers.values()) {
      clearTimeout(timer);
    }
    toastTimers.clear();

    for (const timer of reactionTimers.values()) {
      clearTimeout(timer);
    }
    reactionTimers.clear();

    set((state) => ({
      connected: false,
      connecting: false,
      error: null,
      selfPeerId: null,
      roomId: "",
      isPublic: false,
      hostPeerId: null,
      peers: [],
      media: { ...EMPTY_MEDIA_STATE },
      chat: [],
      toasts: [],
      reactions: [],
      lastPauseReason: null,
      readiness: null,
      mediaRatings: {},
      polls: [],
      clockOffsetMs: 0,
      lastSyncEventId: 0,
      // Keep localServerInfo, serverUrl, nickname, avatarColor, roomMode intact
      localServerInfo: state.localServerInfo,
    }));
  },
}));
