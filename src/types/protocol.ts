export type RoomMode = "video" | "music" | "lounge";

export type MediaSourceType = "direct" | "hls" | "embed";

export interface MediaQuality {
  label: string;
  url: string;
  source_type: MediaSourceType;
  height?: number | null;
}

export interface MediaItem {
  id: string;
  url: string;
  original_url: string;
  title: string;
  artist?: string | null;
  thumbnail?: string | null;
  duration_sec?: number | null;
  source_type: MediaSourceType;
  qualities: MediaQuality[];
  needs_proxy: boolean;
}

export interface MediaPlaybackState {
  current: MediaItem | null;
  is_playing: boolean;
  position_sec: number;
  playback_rate: number;
  updated_at_ms: number;
  last_actor?: string | null;
  queue: MediaItem[];
  queue_index: number;
}

export interface PeerInfo {
  peer_id: string;
  nickname: string;
  avatar_color: string;
  avatar_url?: string | null;
  status_text?: string | null;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  screen_sharing: boolean;
}

export interface MediaRatingEntry {
  peer_id: string;
  nickname: string;
  score: number;
  comment?: string | null;
  updated_at_ms: number;
}

export interface RoomPollOption {
  text: string;
  votes: string[];
}

export interface RoomPoll {
  id: string;
  question: string;
  creator_nickname: string;
  options: RoomPollOption[];
  created_at_ms: number;
}

export interface RoomReadinessState {
  media_id: string;
  ready_peer_ids: string[];
  total_peers: number;
  all_ready: boolean;
}

export interface ChatMessageItem {
  id: string;
  sender_id: string;
  sender_nickname: string;
  text: string;
  timestamp_ms: number;
  system: boolean;
}

export type MediaAction = "play" | "pause" | "seek" | "rate";

export type RtcSignalType = "offer" | "answer" | "ice";

export type ClientMessage =
  | {
      type: "join_room";
      room_id: string;
      nickname: string;
      avatar_color: string;
      avatar_url?: string | null;
      status_text?: string | null;
      mode: RoomMode;
      is_public: boolean;
    }
  | {
      type: "close_room";
    }
  | {
      type: "chat_message";
      text: string;
    }
  | {
      type: "delete_chat_message";
      message_id: string;
    }
  | {
      type: "media_load";
      item: MediaItem;
      autoplay: boolean;
    }
  | {
      type: "queue_add";
      items: MediaItem[];
    }
  | {
      type: "queue_select";
      index: number;
    }
  | {
      type: "queue_remove";
      index: number;
    }
  | {
      type: "media_control";
      action: MediaAction;
      position_sec: number;
      playback_rate: number;
      client_ts_ms: number;
      reason?: string | null;
    }
  | {
      type: "send_reaction";
      emoji: string;
    }
  | {
      type: "voice_state";
      muted: boolean;
      deafened: boolean;
      speaking: boolean;
      screen_sharing: boolean;
    }
  | {
      type: "voice_audio";
      pcm_b64: string;
      sample_rate: number;
    }
  | {
      type: "rtc_signal";
      target_peer_id: string;
      signal_type: RtcSignalType;
      payload: unknown;
    }
  | {
      type: "ping";
      client_ts_ms: number;
    }
  | {
      type: "media_ready";
      media_id: string;
      ready: boolean;
    }
  | {
      type: "rate_media";
      media_id: string;
      title: string;
      score: number;
      comment?: string | null;
    }
  | {
      type: "create_poll";
      question: string;
      options: string[];
    }
  | {
      type: "vote_poll";
      poll_id: string;
      option_index: number;
    }
  | {
      type: "play_soundboard";
      sound_id: string;
    }
  | {
      type: "screen_frame";
      data_b64: string;
      width: number;
      height: number;
    }
  | {
      type: "screen_audio";
      pcm_b64: string;
      sample_rate: number;
    };

export type ServerMessage =
  | {
      type: "room_state";
      self_peer_id: string;
      room_id: string;
      mode: RoomMode;
      is_public: boolean;
      host_peer_id?: string | null;
      peers: PeerInfo[];
      media: MediaPlaybackState;
      chat_history: ChatMessageItem[];
      readiness?: RoomReadinessState | null;
      polls?: RoomPoll[];
      server_ts_ms: number;
    }
  | {
      type: "room_closed";
      reason: string;
    }
  | {
      type: "peer_joined";
      peer: PeerInfo;
    }
  | {
      type: "peer_left";
      peer_id: string;
      nickname: string;
    }
  | {
      type: "peer_voice_state";
      peer_id: string;
      muted: boolean;
      deafened: boolean;
      speaking: boolean;
      screen_sharing: boolean;
    }
  | {
      type: "voice_audio";
      from_peer_id: string;
      pcm_b64: string;
      sample_rate: number;
    }
  | {
      type: "chat_message";
      message: ChatMessageItem;
    }
  | {
      type: "chat_message_deleted";
      message_id: string;
    }
  | {
      type: "media_loaded";
      item: MediaItem;
      is_playing: boolean;
      position_sec: number;
      actor_nickname: string;
      server_ts_ms: number;
    }
  | {
      type: "queue_updated";
      queue: MediaItem[];
      queue_index: number;
      actor_nickname: string;
    }
  | {
      type: "media_sync";
      action: MediaAction;
      position_sec: number;
      playback_rate: number;
      is_playing: boolean;
      actor_nickname: string;
      server_ts_ms: number;
      reason?: string | null;
    }
  | {
      type: "reaction";
      peer_id: string;
      nickname: string;
      emoji: string;
    }
  | {
      type: "rtc_signal";
      from_peer_id: string;
      signal_type: RtcSignalType;
      payload: unknown;
    }
  | {
      type: "pong";
      client_ts_ms: number;
      server_ts_ms: number;
    }
  | {
      type: "room_readiness";
      media_id: string;
      ready_peer_ids: string[];
      total_peers: number;
      all_ready: boolean;
    }
  | {
      type: "media_ratings";
      media_id: string;
      title: string;
      ratings: MediaRatingEntry[];
      average: number;
    }
  | {
      type: "poll_updated";
      poll: RoomPoll;
    }
  | {
      type: "soundboard_played";
      peer_id: string;
      nickname: string;
      sound_id: string;
    }
  | {
      type: "screen_frame";
      from_peer_id: string;
      data_b64: string;
      width: number;
      height: number;
    }
  | {
      type: "screen_audio";
      from_peer_id: string;
      pcm_b64: string;
      sample_rate: number;
    }
  | {
      type: "global_announcement";
      text?: string;
      message?: string;
      title?: string;
      kind?: "info" | "success" | "warning" | "error";
    }
  | {
      type: "error";
      message: string;
    };

export interface ServerInfo {
  ws_url: string;
  local_ips: string[];
  port: number;
  running: boolean;
}

export interface ResolvedMediaResult {
  items: MediaItem[];
  resolved_via: string;
}

export interface DependenciesStatus {
  yt_dlp_available: boolean;
  ffmpeg_available: boolean;
}

export interface ScreenShareOptions {
  width: number;
  height: number;
  fps: number;
  maxBitrateKbps: number;
  includeAudio: boolean;
  sourceId?: string;
  sourceType?: "monitor" | "window";
  quality?: number;
  useBrowserPicker?: boolean;
}

export interface CaptureSource {
  id: string;
  source_type: "monitor" | "window";
  name: string;
  width: number;
  height: number;
  thumbnail_b64: string;
  is_cinema_window?: boolean;
}

export interface NativeScreenFrame {
  peerId: string;
  nickname: string;
  dataUrl: string;
  width: number;
  height: number;
  updatedAt: number;
}

export interface LeaderboardEntry {
  game: string;
  username: string;
  display_name: string;
  avatar_color: string;
  score: number;
  updated_at: number;
}

export interface AdBanner {
  active: boolean;
  title: string;
  description: string;
  image_url: string;
  link_url: string;
  cta_text: string;
  badge: string;
  accent_color: string;
  updated_at: number;
  media_type?: "image" | "gif" | "video" | "none";
}

export interface UserProfile {
  username: string;
  display_name: string;
  avatar_color: string;
  avatar_url?: string | null;
  bio: string;
  status_text: string;
  banner_color: string;
  favorite_movie: string;
  badges: string[];
  best_scores?: Record<string, number>;
}

export interface IncomingCall {
  id: string;
  from_username: string;
  from_display_name: string;
  from_avatar_color: string;
  room_id: string;
  created_at: number;
}

export interface ToastItem {
  id: string;
  text: string;
  kind: "info" | "success" | "warning" | "error";
}

export interface RemoteScreenStream {
  peerId: string;
  nickname: string;
  stream: MediaStream;
}

export interface FloatingReaction {
  id: string;
  peer_id: string;
  nickname: string;
  emoji: string;
  x: number;
  createdAt: number;
}

export type ThemePreset =
  | "cinema-coral"
  | "habeicm-lime"
  | "ocean-pulse"
  | "amber-gold"
  | "midnight-rose";

export interface PersonalRatingItem {
  id: string;
  title: string;
  score: number;
  comment?: string;
  ratedAt: number;
}

export type SoundboardId =
  | "badumtss"
  | "applause"
  | "fanfare"
  | "drama"
  | "airhorn"
  | "crickets";

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
  kind: "video" | "music";
  addedAt: number;
}

export type BackgroundStyle =
  | "carbon"
  | "starfield"
  | "aurora"
  | "synth-grid"
  | "cinema-bokeh"
  | "sakura-rain"
  | "cyber-matrix"
  | "ocean-waves"
  | "fireflies"
  | "cosmic-nebula";

export type PetType = "none" | "cat" | "fox" | "bot" | "slime";
