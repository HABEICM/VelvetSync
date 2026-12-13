import { useCallback } from "react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import type {
  ClientMessage,
  MediaAction,
  MediaItem,
  RoomMode,
  RtcSignalType,
  ServerMessage,
  SoundboardId,
} from "../types/protocol";
import { playSoundboard, playUiSound } from "./useUiSounds";

export interface ConnectRoomParams {
  serverUrl: string;
  roomId: string;
  mode: RoomMode;
  nickname: string;
  avatarColor: string;
  avatarUrl?: string | null;
  statusText?: string | null;
  isPublic?: boolean;
}

export type RtcSignalMessage = Extract<ServerMessage, { type: "rtc_signal" }>;
export type RtcSignalListener = (msg: RtcSignalMessage) => void;
export type VoiceAudioMessage = Extract<ServerMessage, { type: "voice_audio" }>;
export type VoiceAudioListener = (msg: VoiceAudioMessage) => void;
export type ScreenFrameMessage = Extract<
  ServerMessage,
  { type: "screen_frame" }
>;
export type ScreenFrameListener = (msg: ScreenFrameMessage) => void;
export type ScreenAudioMessage = Extract<
  ServerMessage,
  { type: "screen_audio" }
>;
export type ScreenAudioListener = (msg: ScreenAudioMessage) => void;

const PING_INTERVAL_MS = 5000;

function formatTimeSec(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(mins)}:${pad(secs)}`;
  }
  return `${mins}:${pad(secs)}`;
}

function normalizeWsUrl(raw: string): string {
  let url = raw.trim();
  if (!url) {
    return "ws://127.0.0.1:7878/ws";
  }
  if (url.startsWith("http://")) {
    url = `ws://${url.slice("http://".length)}`;
  } else if (url.startsWith("https://")) {
    url = `wss://${url.slice("https://".length)}`;
  } else if (!url.startsWith("ws://") && !url.startsWith("wss://")) {
    url = `ws://${url}`;
  }
  return url;
}

class RoomSocketManager {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private intentionalClose = false;
  private rtcListeners = new Set<RtcSignalListener>();
  private voiceAudioListeners = new Set<VoiceAudioListener>();
  private screenFrameListeners = new Set<ScreenFrameListener>();
  private screenAudioListeners = new Set<ScreenAudioListener>();

  public getBufferedAmount(): number {
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private startPingTimer(): void {
    this.clearPingTimer();
    this.pingTimer = setInterval(() => {
      this.send({ type: "ping", client_ts_ms: Date.now() });
    }, PING_INTERVAL_MS);
  }

  public send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  public connect(params: ConnectRoomParams): void {
    this.disconnect(true);

    const normalizedUrl = normalizeWsUrl(params.serverUrl);
    const roomStore = useRoomStore.getState();
    const settingsStore = useSettingsStore.getState();

    roomStore.setConnectionMeta({
      roomId: params.roomId.trim(),
      roomMode: params.mode,
      serverUrl: normalizedUrl,
      nickname: params.nickname.trim(),
      avatarColor: params.avatarColor,
    });
    roomStore.setError(null);
    roomStore.setConnecting(true);
    roomStore.setConnected(false);

    settingsStore.setLastNickname(params.nickname.trim());
    settingsStore.setLastServerUrl(normalizedUrl);

    this.intentionalClose = false;

    let socket: WebSocket;
    try {
      socket = new WebSocket(normalizedUrl);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Некорректный адрес WebSocket-сервера";
      roomStore.setConnecting(false);
      roomStore.setError(msg);
      roomStore.pushToast(`Ошибка подключения: ${msg}`, "error");
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;

      this.send({
        type: "join_room",
        room_id: params.roomId.trim(),
        mode: params.mode,
        nickname: params.nickname.trim(),
        avatar_color: params.avatarColor,
        ...(params.avatarUrl !== undefined
          ? { avatar_url: params.avatarUrl }
          : {}),
        ...(params.statusText !== undefined
          ? { status_text: params.statusText }
          : {}),
        is_public: Boolean(params.isPublic),
      });

      // Immediately measure clock offset and start periodic ping
      this.send({ type: "ping", client_ts_ms: Date.now() });
      this.startPingTimer();
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      if (typeof event.data !== "string") return;

      let parsed: ServerMessage;
      try {
        parsed = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }

      this.handleServerMessage(parsed);
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      const store = useRoomStore.getState();
      if (store.connecting && !store.connected) {
        store.setError("Не удалось подключиться к серверу комнаты");
      }
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.clearPingTimer();
      this.ws = null;

      const store = useRoomStore.getState();
      const wasConnected = store.connected;
      store.setConnected(false);
      store.setConnecting(false);

      if (!this.intentionalClose) {
        const message = wasConnected
          ? "Соединение с комнатой потеряно"
          : "Не удалось подключиться к серверу";
        store.setError(message);
        store.pushToast(message, "warning");
      }
    };
  }

  public disconnect(silent = false): void {
    this.intentionalClose = true;
    this.clearPingTimer();

    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close(1000, "Client disconnect");
      } catch {
        // Ignore close errors
      }
    }

    if (!silent) {
      useRoomStore.getState().resetRoom();
    }
  }

  private handleServerMessage(msg: ServerMessage): void {
    const store = useRoomStore.getState();

    switch (msg.type) {
      case "room_state": {
        store.applyRoomState(msg);
        store.pushToast(`Вы вошли в комнату «${msg.room_id}»`, "success");
        break;
      }

      case "room_closed": {
        this.disconnect(false);
        useRoomStore
          .getState()
          .pushToast(msg.reason || "Комната была закрыта", "warning");
        break;
      }

      case "peer_joined": {
        store.addPeer(msg.peer);
        if (msg.peer.peer_id !== store.selfPeerId) {
          store.pushToast(`«${msg.peer.nickname} зашёл в комнату»`, "info");
          playUiSound("join");
        }
        break;
      }

      case "peer_left": {
        const existing = store.peers.find((p) => p.peer_id === msg.peer_id);
        const name = msg.nickname || existing?.nickname || "Участник";
        store.removePeer(msg.peer_id);
        if (msg.peer_id !== store.selfPeerId) {
          store.pushToast(`«${name} покинул комнату»`, "info");
          playUiSound("leave");
        }
        break;
      }

      case "peer_voice_state": {
        store.updatePeerVoice(msg.peer_id, {
          muted: msg.muted,
          deafened: msg.deafened,
          speaking: msg.speaking,
          screen_sharing: msg.screen_sharing,
        });
        break;
      }

      case "chat_message": {
        store.addChatMessage(msg.message);
        if (
          !msg.message.system &&
          msg.message.sender_id !== store.selfPeerId
        ) {
          playUiSound("message");
        }
        break;
      }

      case "chat_message_deleted": {
        store.removeChatMessage(msg.message_id);
        break;
      }

      case "media_loaded": {
        store.setMediaLoaded({
          item: msg.item,
          is_playing: msg.is_playing,
          position_sec: msg.position_sec,
          actor_nickname: msg.actor_nickname,
          server_ts_ms: msg.server_ts_ms,
        });
        if (msg.actor_nickname) {
          store.pushToast(
            `«${msg.actor_nickname} включил: ${msg.item.title}»`,
            "info"
          );
        }
        break;
      }

      case "queue_updated": {
        store.setQueueUpdated(msg.queue, msg.queue_index);
        break;
      }

      case "media_sync": {
        store.applyMediaSync({
          is_playing: msg.is_playing,
          position_sec: msg.position_sec,
          playback_rate: msg.playback_rate,
          server_ts_ms: msg.server_ts_ms,
          actor_nickname: msg.actor_nickname,
          reason: msg.reason ?? null,
        });

        const actor = msg.actor_nickname;
        const trimmedReason = msg.reason?.trim() || "";

        if (msg.action === "pause") {
          playUiSound("pause");
          if (actor && (actor !== store.nickname || trimmedReason)) {
            const text = trimmedReason
              ? `«${actor} поставил на паузу — ${trimmedReason}»`
              : `«${actor} поставил на паузу»`;
            store.pushToast(text, "info");
          }
        } else if (msg.action === "play") {
          playUiSound("play");
          if (actor && actor !== store.nickname) {
            store.pushToast(`«${actor} продолжил просмотр»`, "info");
          }
        } else if (actor && actor !== store.nickname) {
          if (msg.action === "seek") {
            store.pushToast(
              `«${actor} перемотал на ${formatTimeSec(msg.position_sec)}»`,
              "info"
            );
          } else if (msg.action === "rate") {
            store.pushToast(
              `«${actor} изменил скорость на ${msg.playback_rate}x»`,
              "info"
            );
          }
        }
        break;
      }

      case "reaction": {
        store.pushReaction(msg.peer_id, msg.nickname, msg.emoji);
        playUiSound("reaction");
        break;
      }

      case "rtc_signal": {
        for (const listener of this.rtcListeners) {
          try {
            listener(msg);
          } catch {
            // Keep other listeners running
          }
        }
        break;
      }

      case "voice_audio": {
        for (const listener of this.voiceAudioListeners) {
          try {
            listener(msg);
          } catch {
            // Keep other listeners running
          }
        }
        break;
      }

      case "screen_frame": {
        for (const listener of this.screenFrameListeners) {
          try {
            listener(msg);
          } catch {
            // Keep other listeners running
          }
        }
        break;
      }

      case "screen_audio": {
        for (const listener of this.screenAudioListeners) {
          try {
            listener(msg);
          } catch {
            // Keep other listeners running
          }
        }
        break;
      }

      case "global_announcement": {
        const body = (msg.text || msg.message || "").trim();
        if (body) {
          const prefix = msg.title?.trim()
            ? `📢 ${msg.title.trim()}: `
            : "📢 ";
          store.pushToast(`${prefix}${body}`, msg.kind ?? "warning");
        }
        break;
      }

      case "pong": {
        const now = Date.now();
        const rtt = Math.max(0, now - msg.client_ts_ms);
        const estimatedServerNow = msg.server_ts_ms + rtt / 2;
        const rawOffset = estimatedServerNow - now;
        const prev = store.clockOffsetMs;
        const smoothed =
          prev === 0 ? rawOffset : prev * 0.7 + rawOffset * 0.3;
        store.setClockOffset(Math.round(smoothed));
        break;
      }

      case "room_readiness": {
        const prevReady = store.readiness;
        const becameAllReady =
          msg.all_ready &&
          msg.total_peers > 1 &&
          !(prevReady?.media_id === msg.media_id && prevReady.all_ready);
        store.setReadiness({
          media_id: msg.media_id,
          ready_peer_ids: msg.ready_peer_ids,
          total_peers: msg.total_peers,
          all_ready: msg.all_ready,
        });
        if (becameAllReady) {
          store.pushToast("Все участники готовы к просмотру!", "success");
        }
        break;
      }

      case "media_ratings": {
        store.setMediaRatings(msg.media_id, {
          title: msg.title,
          ratings: msg.ratings,
          average: msg.average,
        });
        break;
      }

      case "poll_updated": {
        const isNewPoll = !store.polls.some((p) => p.id === msg.poll.id);
        store.upsertPoll(msg.poll);
        if (isNewPoll) {
          store.pushToast(`Новый опрос: «${msg.poll.question}»`, "info");
        }
        break;
      }

      case "soundboard_played": {
        playSoundboard(msg.sound_id);
        if (msg.nickname) {
          store.pushToast(`«${msg.nickname} включил звук»`, "info");
        }
        break;
      }

      case "error": {
        store.setError(msg.message);
        store.pushToast(msg.message, "error");
        break;
      }
    }
  }

  public sendCloseRoom(): void {
    this.send({ type: "close_room" });
  }

  public sendChat(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    return this.send({ type: "chat_message", text: trimmed });
  }

  public sendDeleteChatMessage(messageId: string): boolean {
    const trimmed = messageId.trim();
    if (!trimmed) return false;
    return this.send({ type: "delete_chat_message", message_id: trimmed });
  }

  public sendMediaLoad(item: MediaItem, autoplay = true): boolean {
    return this.send({ type: "media_load", item, autoplay });
  }

  public sendQueueAdd(items: MediaItem[]): boolean {
    if (items.length === 0) return false;
    return this.send({ type: "queue_add", items });
  }

  public sendQueueSelect(index: number): boolean {
    return this.send({ type: "queue_select", index });
  }

  public sendQueueRemove(index: number): boolean {
    return this.send({ type: "queue_remove", index });
  }

  public sendMediaControl(
    action: MediaAction,
    positionSec: number,
    playbackRate?: number,
    reason?: string
  ): boolean {
    const rate =
      playbackRate ?? useRoomStore.getState().media.playback_rate ?? 1;
    return this.send({
      type: "media_control",
      action,
      position_sec: positionSec,
      playback_rate: rate,
      client_ts_ms: Date.now(),
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  public sendReaction(emoji: string): boolean {
    const trimmed = emoji.trim();
    if (!trimmed) return false;
    return this.send({
      type: "send_reaction",
      emoji: trimmed,
    });
  }

  public sendVoiceState(
    muted: boolean,
    deafened: boolean,
    speaking: boolean,
    screenSharing: boolean
  ): boolean {
    return this.send({
      type: "voice_state",
      muted,
      deafened,
      speaking,
      screen_sharing: screenSharing,
    });
  }

  public sendVoiceAudio(pcm_b64: string, sampleRate: number): boolean {
    if (!pcm_b64) return false;
    return this.send({
      type: "voice_audio",
      pcm_b64,
      sample_rate: sampleRate,
    });
  }

  public sendScreenFrame(
    data_b64: string,
    width: number,
    height: number
  ): boolean {
    if (!data_b64) return false;
    return this.send({
      type: "screen_frame",
      data_b64,
      width,
      height,
    });
  }

  public sendScreenAudio(pcm_b64: string, sample_rate: number): boolean {
    if (!pcm_b64) return false;
    return this.send({
      type: "screen_audio",
      pcm_b64,
      sample_rate,
    });
  }

  public sendRtcSignal(
    targetPeerId: string,
    signalType: RtcSignalType,
    payload: unknown
  ): boolean {
    return this.send({
      type: "rtc_signal",
      target_peer_id: targetPeerId,
      signal_type: signalType,
      payload,
    });
  }

  public sendMediaReady(mediaId: string, ready: boolean): boolean {
    const trimmed = mediaId.trim();
    if (!trimmed) return false;
    return this.send({
      type: "media_ready",
      media_id: trimmed,
      ready,
    });
  }

  public sendRateMedia(
    mediaId: string,
    title: string,
    score: number,
    comment?: string
  ): boolean {
    const trimmedId = mediaId.trim();
    if (!trimmedId) return false;
    const clampedScore = Math.min(10, Math.max(0, Math.round(score)));
    const trimmedComment = comment?.trim();
    return this.send({
      type: "rate_media",
      media_id: trimmedId,
      title: title.trim() || trimmedId,
      score: clampedScore,
      comment: trimmedComment || null,
    });
  }

  public sendCreatePoll(question: string, options: string[]): boolean {
    const trimmedQuestion = question.trim();
    const cleanedOptions = options.map((o) => o.trim()).filter(Boolean);
    if (!trimmedQuestion || cleanedOptions.length < 2) return false;
    return this.send({
      type: "create_poll",
      question: trimmedQuestion,
      options: cleanedOptions,
    });
  }

  public sendVotePoll(pollId: string, optionIndex: number): boolean {
    const trimmedId = pollId.trim();
    const idx = Math.floor(optionIndex);
    if (!trimmedId || !Number.isFinite(idx) || idx < 0) return false;
    return this.send({
      type: "vote_poll",
      poll_id: trimmedId,
      option_index: idx,
    });
  }

  public sendSoundboard(soundId: SoundboardId): boolean {
    const trimmed = soundId.trim();
    if (!trimmed) return false;
    return this.send({
      type: "play_soundboard",
      sound_id: trimmed,
    });
  }

  public subscribeRtcSignal(listener: RtcSignalListener): () => void {
    this.rtcListeners.add(listener);
    return () => {
      this.rtcListeners.delete(listener);
    };
  }

  public subscribeVoiceAudio(listener: VoiceAudioListener): () => void {
    this.voiceAudioListeners.add(listener);
    return () => {
      this.voiceAudioListeners.delete(listener);
    };
  }

  public subscribeScreenFrame(listener: ScreenFrameListener): () => void {
    this.screenFrameListeners.add(listener);
    return () => {
      this.screenFrameListeners.delete(listener);
    };
  }

  public subscribeScreenAudio(listener: ScreenAudioListener): () => void {
    this.screenAudioListeners.add(listener);
    return () => {
      this.screenAudioListeners.delete(listener);
    };
  }
}

export const roomSocket = new RoomSocketManager();

export function useRoomSocket() {
  const connect = useCallback((params: ConnectRoomParams) => {
    roomSocket.connect(params);
  }, []);

  const disconnect = useCallback(() => {
    roomSocket.disconnect(false);
  }, []);

  const sendCloseRoom = useCallback(() => {
    roomSocket.sendCloseRoom();
  }, []);

  const sendChat = useCallback((text: string) => {
    return roomSocket.sendChat(text);
  }, []);

  const sendDeleteChatMessage = useCallback((messageId: string) => {
    return roomSocket.sendDeleteChatMessage(messageId);
  }, []);

  const sendMediaLoad = useCallback((item: MediaItem, autoplay = true) => {
    return roomSocket.sendMediaLoad(item, autoplay);
  }, []);

  const sendQueueAdd = useCallback((items: MediaItem[]) => {
    return roomSocket.sendQueueAdd(items);
  }, []);

  const sendQueueSelect = useCallback((index: number) => {
    return roomSocket.sendQueueSelect(index);
  }, []);

  const sendQueueRemove = useCallback((index: number) => {
    return roomSocket.sendQueueRemove(index);
  }, []);

  const sendMediaControl = useCallback(
    (
      action: MediaAction,
      positionSec: number,
      playbackRate?: number,
      reason?: string
    ) => {
      return roomSocket.sendMediaControl(
        action,
        positionSec,
        playbackRate,
        reason
      );
    },
    []
  );

  const sendReaction = useCallback((emoji: string) => {
    return roomSocket.sendReaction(emoji);
  }, []);

  const sendVoiceState = useCallback(
    (
      muted: boolean,
      deafened: boolean,
      speaking: boolean,
      screenSharing: boolean
    ) => {
      return roomSocket.sendVoiceState(muted, deafened, speaking, screenSharing);
    },
    []
  );

  const sendVoiceAudio = useCallback((pcm_b64: string, sampleRate: number) => {
    return roomSocket.sendVoiceAudio(pcm_b64, sampleRate);
  }, []);

  const subscribeVoiceAudio = useCallback((listener: VoiceAudioListener) => {
    return roomSocket.subscribeVoiceAudio(listener);
  }, []);

  const sendScreenFrame = useCallback(
    (data_b64: string, width: number, height: number) => {
      return roomSocket.sendScreenFrame(data_b64, width, height);
    },
    []
  );

  const sendScreenAudio = useCallback((pcm_b64: string, sample_rate: number) => {
    return roomSocket.sendScreenAudio(pcm_b64, sample_rate);
  }, []);

  const subscribeScreenFrame = useCallback((listener: ScreenFrameListener) => {
    return roomSocket.subscribeScreenFrame(listener);
  }, []);

  const subscribeScreenAudio = useCallback((listener: ScreenAudioListener) => {
    return roomSocket.subscribeScreenAudio(listener);
  }, []);

  const sendRtcSignal = useCallback(
    (targetPeerId: string, signalType: RtcSignalType, payload: unknown) => {
      return roomSocket.sendRtcSignal(targetPeerId, signalType, payload);
    },
    []
  );

  const subscribeRtcSignal = useCallback((listener: RtcSignalListener) => {
    return roomSocket.subscribeRtcSignal(listener);
  }, []);

  const sendMediaReady = useCallback((mediaId: string, ready: boolean) => {
    return roomSocket.sendMediaReady(mediaId, ready);
  }, []);

  const sendRateMedia = useCallback(
    (mediaId: string, title: string, score: number, comment?: string) => {
      return roomSocket.sendRateMedia(mediaId, title, score, comment);
    },
    []
  );

  const sendCreatePoll = useCallback((question: string, options: string[]) => {
    return roomSocket.sendCreatePoll(question, options);
  }, []);

  const sendVotePoll = useCallback((pollId: string, optionIndex: number) => {
    return roomSocket.sendVotePoll(pollId, optionIndex);
  }, []);

  const sendSoundboard = useCallback((soundId: SoundboardId) => {
    return roomSocket.sendSoundboard(soundId);
  }, []);

  return {
    connect,
    disconnect,
    sendCloseRoom,
    sendChat,
    sendDeleteChatMessage,
    sendMediaLoad,
    sendQueueAdd,
    sendQueueSelect,
    sendQueueRemove,
    sendMediaControl,
    sendReaction,
    sendVoiceState,
    sendVoiceAudio,
    subscribeVoiceAudio,
    sendScreenFrame,
    sendScreenAudio,
    subscribeScreenFrame,
    subscribeScreenAudio,
    sendRtcSignal,
    subscribeRtcSignal,
    sendMediaReady,
    sendRateMedia,
    sendCreatePoll,
    sendVotePoll,
    sendSoundboard,
  };
}
