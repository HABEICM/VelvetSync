use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomMode {
    Video,
    Music,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaSourceType {
    Direct,
    Hls,
    Embed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaQuality {
    pub label: String,
    pub url: String,
    pub source_type: MediaSourceType,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: String,
    pub url: String,
    pub original_url: String,
    pub title: String,
    pub artist: Option<String>,
    pub thumbnail: Option<String>,
    pub duration_sec: Option<f64>,
    pub source_type: MediaSourceType,
    pub qualities: Vec<MediaQuality>,
    pub needs_proxy: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaPlaybackState {
    pub current: Option<MediaItem>,
    pub is_playing: bool,
    pub position_sec: f64,
    pub playback_rate: f64,
    pub updated_at_ms: u64,
    pub last_actor: Option<String>,
    pub queue: Vec<MediaItem>,
    pub queue_index: usize,
}

impl Default for MediaPlaybackState {
    fn default() -> Self {
        Self {
            current: None,
            is_playing: false,
            position_sec: 0.0,
            playback_rate: 1.0,
            updated_at_ms: 0,
            last_actor: None,
            queue: Vec::new(),
            queue_index: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerInfo {
    pub peer_id: String,
    pub nickname: String,
    pub avatar_color: String,
    pub muted: bool,
    pub deafened: bool,
    pub speaking: bool,
    pub screen_sharing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessageItem {
    pub id: String,
    pub sender_id: String,
    pub sender_nickname: String,
    pub text: String,
    pub timestamp_ms: u64,
    pub system: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaAction {
    Play,
    Pause,
    Seek,
    Rate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RtcSignalType {
    Offer,
    Answer,
    Ice,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMessage {
    JoinRoom {
        room_id: String,
        nickname: String,
        avatar_color: String,
        mode: RoomMode,
        #[serde(default)]
        is_public: bool,
    },
    CloseRoom,
    ChatMessage {
        text: String,
    },
    MediaLoad {
        item: MediaItem,
        autoplay: bool,
    },
    QueueAdd {
        items: Vec<MediaItem>,
    },
    QueueSelect {
        index: usize,
    },
    QueueRemove {
        index: usize,
    },
    MediaControl {
        action: MediaAction,
        position_sec: f64,
        playback_rate: f64,
        client_ts_ms: u64,
        #[serde(default)]
        reason: Option<String>,
    },
    SendReaction {
        emoji: String,
    },
    VoiceState {
        muted: bool,
        deafened: bool,
        speaking: bool,
        screen_sharing: bool,
    },
    RtcSignal {
        target_peer_id: String,
        signal_type: RtcSignalType,
        payload: serde_json::Value,
    },
    Ping {
        client_ts_ms: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMessage {
    RoomState {
        self_peer_id: String,
        room_id: String,
        mode: RoomMode,
        #[serde(default)]
        is_public: bool,
        #[serde(default)]
        host_peer_id: Option<String>,
        peers: Vec<PeerInfo>,
        media: MediaPlaybackState,
        chat_history: Vec<ChatMessageItem>,
        server_ts_ms: u64,
    },
    RoomClosed {
        reason: String,
    },
    PeerJoined {
        peer: PeerInfo,
    },
    PeerLeft {
        peer_id: String,
        nickname: String,
    },
    PeerVoiceState {
        peer_id: String,
        muted: bool,
        deafened: bool,
        speaking: bool,
        screen_sharing: bool,
    },
    ChatMessage {
        message: ChatMessageItem,
    },
    MediaLoaded {
        item: MediaItem,
        is_playing: bool,
        position_sec: f64,
        actor_nickname: String,
        server_ts_ms: u64,
    },
    QueueUpdated {
        queue: Vec<MediaItem>,
        queue_index: usize,
        actor_nickname: String,
    },
    MediaSync {
        action: MediaAction,
        position_sec: f64,
        playback_rate: f64,
        is_playing: bool,
        actor_nickname: String,
        server_ts_ms: u64,
        #[serde(default)]
        reason: Option<String>,
    },
    Reaction {
        peer_id: String,
        nickname: String,
        emoji: String,
    },
    RtcSignal {
        from_peer_id: String,
        signal_type: RtcSignalType,
        payload: serde_json::Value,
    },
    Pong {
        client_ts_ms: u64,
        server_ts_ms: u64,
    },
    Error {
        message: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_media_item() -> MediaItem {
        MediaItem {
            id: "media-1".to_string(),
            url: "https://cdn.example.com/video.m3u8".to_string(),
            original_url: "https://example.com/watch?v=123".to_string(),
            title: "Sample Film".to_string(),
            artist: Some("Director".to_string()),
            thumbnail: Some("https://cdn.example.com/thumb.jpg".to_string()),
            duration_sec: Some(3600.5),
            source_type: MediaSourceType::Hls,
            qualities: vec![MediaQuality {
                label: "1080p".to_string(),
                url: "https://cdn.example.com/video_1080.m3u8".to_string(),
                source_type: MediaSourceType::Hls,
                height: Some(1080),
            }],
            needs_proxy: true,
        }
    }

    #[test]
    fn client_messages_round_trip() {
        let messages = vec![
            ClientMessage::JoinRoom {
                room_id: "VELVET-42".to_string(),
                nickname: "Alice".to_string(),
                avatar_color: "#e11d48".to_string(),
                mode: RoomMode::Video,
                is_public: true,
            },
            ClientMessage::CloseRoom,
            ClientMessage::ChatMessage {
                text: "Hello everyone!".to_string(),
            },
            ClientMessage::MediaLoad {
                item: sample_media_item(),
                autoplay: true,
            },
            ClientMessage::QueueAdd {
                items: vec![sample_media_item()],
            },
            ClientMessage::QueueSelect { index: 0 },
            ClientMessage::QueueRemove { index: 0 },
            ClientMessage::MediaControl {
                action: MediaAction::Seek,
                position_sec: 125.25,
                playback_rate: 1.25,
                client_ts_ms: 1700000000000,
                reason: Some("Отошёл за чаем".to_string()),
            },
            ClientMessage::SendReaction {
                emoji: "🔥".to_string(),
            },
            ClientMessage::VoiceState {
                muted: true,
                deafened: false,
                speaking: false,
                screen_sharing: true,
            },
            ClientMessage::RtcSignal {
                target_peer_id: "peer-2".to_string(),
                signal_type: RtcSignalType::Offer,
                payload: serde_json::json!({ "sdp": "v=0..." }),
            },
            ClientMessage::Ping {
                client_ts_ms: 1700000000123,
            },
        ];

        for msg in messages {
            let json = serde_json::to_string(&msg).expect("serialize client message");
            let parsed: ClientMessage =
                serde_json::from_str(&json).expect("deserialize client message");
            assert_eq!(msg, parsed);
        }
    }

    #[test]
    fn server_messages_round_trip_and_tags() {
        let peer = PeerInfo {
            peer_id: "peer-1".to_string(),
            nickname: "Alice".to_string(),
            avatar_color: "#6366f1".to_string(),
            muted: false,
            deafened: false,
            speaking: true,
            screen_sharing: false,
        };
        let chat = ChatMessageItem {
            id: "chat-1".to_string(),
            sender_id: "peer-1".to_string(),
            sender_nickname: "Alice".to_string(),
            text: "Popcorn ready".to_string(),
            timestamp_ms: 1700000000500,
            system: false,
        };

        let messages = vec![
            (
                "room_state",
                ServerMessage::RoomState {
                    self_peer_id: "peer-1".to_string(),
                    room_id: "ROOM-1".to_string(),
                    mode: RoomMode::Music,
                    is_public: true,
                    host_peer_id: Some("peer-1".to_string()),
                    peers: vec![peer.clone()],
                    media: MediaPlaybackState {
                        current: Some(sample_media_item()),
                        is_playing: true,
                        position_sec: 42.0,
                        playback_rate: 1.0,
                        updated_at_ms: 1700000000000,
                        last_actor: Some("Alice".to_string()),
                        queue: vec![sample_media_item()],
                        queue_index: 0,
                    },
                    chat_history: vec![chat.clone()],
                    server_ts_ms: 1700000000999,
                },
            ),
            (
                "room_closed",
                ServerMessage::RoomClosed {
                    reason: "Комната закрыта организатором (Alice)".to_string(),
                },
            ),
            ("peer_joined", ServerMessage::PeerJoined { peer }),
            (
                "peer_left",
                ServerMessage::PeerLeft {
                    peer_id: "peer-1".to_string(),
                    nickname: "Alice".to_string(),
                },
            ),
            (
                "peer_voice_state",
                ServerMessage::PeerVoiceState {
                    peer_id: "peer-1".to_string(),
                    muted: true,
                    deafened: true,
                    speaking: false,
                    screen_sharing: false,
                },
            ),
            ("chat_message", ServerMessage::ChatMessage { message: chat }),
            (
                "media_loaded",
                ServerMessage::MediaLoaded {
                    item: sample_media_item(),
                    is_playing: true,
                    position_sec: 0.0,
                    actor_nickname: "Alice".to_string(),
                    server_ts_ms: 1700000001000,
                },
            ),
            (
                "queue_updated",
                ServerMessage::QueueUpdated {
                    queue: vec![sample_media_item()],
                    queue_index: 0,
                    actor_nickname: "Alice".to_string(),
                },
            ),
            (
                "media_sync",
                ServerMessage::MediaSync {
                    action: MediaAction::Pause,
                    position_sec: 88.5,
                    playback_rate: 1.0,
                    is_playing: false,
                    actor_nickname: "Alice".to_string(),
                    server_ts_ms: 1700000002000,
                    reason: Some("Секунду".to_string()),
                },
            ),
            (
                "reaction",
                ServerMessage::Reaction {
                    peer_id: "peer-1".to_string(),
                    nickname: "Alice".to_string(),
                    emoji: "❤️".to_string(),
                },
            ),
            (
                "rtc_signal",
                ServerMessage::RtcSignal {
                    from_peer_id: "peer-1".to_string(),
                    signal_type: RtcSignalType::Ice,
                    payload: serde_json::json!({ "candidate": "candidate:1 1 UDP ..." }),
                },
            ),
            (
                "pong",
                ServerMessage::Pong {
                    client_ts_ms: 100,
                    server_ts_ms: 105,
                },
            ),
            (
                "error",
                ServerMessage::Error {
                    message: "Room not found".to_string(),
                },
            ),
        ];

        for (expected_tag, msg) in messages {
            let value = serde_json::to_value(&msg).expect("serialize server message");
            assert_eq!(value["type"], expected_tag);
            let parsed: ServerMessage =
                serde_json::from_value(value).expect("deserialize server message");
            assert_eq!(msg, parsed);
        }
    }
}
