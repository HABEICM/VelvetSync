use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoomMode {
    Video,
    Music,
    Lounge,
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
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub status_text: Option<String>,
    pub muted: bool,
    pub deafened: bool,
    pub speaking: bool,
    pub screen_sharing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaRatingEntry {
    pub peer_id: String,
    pub nickname: String,
    pub score: u8,
    pub comment: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomPollOption {
    pub text: String,
    pub votes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomPoll {
    pub id: String,
    pub question: String,
    pub creator_nickname: String,
    pub options: Vec<RoomPollOption>,
    pub created_at_ms: u64,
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
        #[serde(default)]
        avatar_url: Option<String>,
        #[serde(default)]
        status_text: Option<String>,
        mode: RoomMode,
        #[serde(default)]
        is_public: bool,
    },
    CloseRoom,
    ChatMessage {
        text: String,
    },
    DeleteChatMessage {
        message_id: String,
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
    PlaySoundboard {
        sound_id: String,
    },
    VoiceState {
        muted: bool,
        deafened: bool,
        speaking: bool,
        screen_sharing: bool,
    },
    VoiceAudio {
        pcm_b64: String,
        sample_rate: u32,
    },
    ScreenFrame {
        data_b64: String,
        width: u32,
        height: u32,
    },
    ScreenAudio {
        pcm_b64: String,
        sample_rate: u32,
    },
    RtcSignal {
        target_peer_id: String,
        signal_type: RtcSignalType,
        payload: serde_json::Value,
    },
    Ping {
        client_ts_ms: u64,
    },
    MediaReady {
        media_id: String,
        ready: bool,
    },
    RateMedia {
        media_id: String,
        title: String,
        score: u8,
        comment: Option<String>,
    },
    CreatePoll {
        question: String,
        options: Vec<String>,
    },
    VotePoll {
        poll_id: String,
        option_index: usize,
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
    VoiceAudio {
        from_peer_id: String,
        pcm_b64: String,
        sample_rate: u32,
    },
    ScreenFrame {
        from_peer_id: String,
        data_b64: String,
        width: u32,
        height: u32,
    },
    ScreenAudio {
        from_peer_id: String,
        pcm_b64: String,
        sample_rate: u32,
    },
    GlobalAnnouncement {
        text: String,
        from: String,
    },
    ChatMessage {
        message: ChatMessageItem,
    },
    ChatMessageDeleted {
        message_id: String,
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
    SoundboardPlayed {
        peer_id: String,
        nickname: String,
        sound_id: String,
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
    RoomReadiness {
        media_id: String,
        ready_peer_ids: Vec<String>,
        total_peers: usize,
        all_ready: bool,
    },
    MediaRatings {
        media_id: String,
        title: String,
        ratings: Vec<MediaRatingEntry>,
        average: f32,
    },
    PollUpdated {
        poll: RoomPoll,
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
                avatar_url: Some("https://cdn.example.com/alice.png".to_string()),
                status_text: Some("Смотрю кино".to_string()),
                mode: RoomMode::Lounge,
                is_public: true,
            },
            ClientMessage::CloseRoom,
            ClientMessage::ChatMessage {
                text: "Hello everyone!".to_string(),
            },
            ClientMessage::DeleteChatMessage {
                message_id: "chat-1".to_string(),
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
            ClientMessage::PlaySoundboard {
                sound_id: "airhorn".to_string(),
            },
            ClientMessage::VoiceState {
                muted: true,
                deafened: false,
                speaking: false,
                screen_sharing: true,
            },
            ClientMessage::VoiceAudio {
                pcm_b64: "AAAA//8AAQ==".to_string(),
                sample_rate: 16_000,
            },
            ClientMessage::ScreenFrame {
                data_b64: "/9j/4AAQSkZJRg==".to_string(),
                width: 1280,
                height: 720,
            },
            ClientMessage::ScreenAudio {
                pcm_b64: "AAAA//8AAQ==".to_string(),
                sample_rate: 32_000,
            },
            ClientMessage::RtcSignal {
                target_peer_id: "peer-2".to_string(),
                signal_type: RtcSignalType::Offer,
                payload: serde_json::json!({ "sdp": "v=0..." }),
            },
            ClientMessage::Ping {
                client_ts_ms: 1700000000123,
            },
            ClientMessage::MediaReady {
                media_id: "media-1".to_string(),
                ready: true,
            },
            ClientMessage::RateMedia {
                media_id: "media-1".to_string(),
                title: "Sample Film".to_string(),
                score: 9,
                comment: Some("Отличный финал!".to_string()),
            },
            ClientMessage::CreatePoll {
                question: "Что смотрим дальше?".to_string(),
                options: vec!["Дюна".to_string(), "Интерстеллар".to_string()],
            },
            ClientMessage::VotePoll {
                poll_id: "poll-1".to_string(),
                option_index: 1,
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
            avatar_url: Some("https://cdn.example.com/avatar.png".to_string()),
            status_text: Some("В эфире".to_string()),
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
            (
                "voice_audio",
                ServerMessage::VoiceAudio {
                    from_peer_id: "peer-1".to_string(),
                    pcm_b64: "AAAA//8AAQ==".to_string(),
                    sample_rate: 16_000,
                },
            ),
            (
                "screen_frame",
                ServerMessage::ScreenFrame {
                    from_peer_id: "peer-1".to_string(),
                    data_b64: "/9j/4AAQSkZJRg==".to_string(),
                    width: 1280,
                    height: 720,
                },
            ),
            (
                "screen_audio",
                ServerMessage::ScreenAudio {
                    from_peer_id: "peer-1".to_string(),
                    pcm_b64: "AAAA//8AAQ==".to_string(),
                    sample_rate: 32_000,
                },
            ),
            (
                "global_announcement",
                ServerMessage::GlobalAnnouncement {
                    text: "Обновление 1.1.0 доступно!".to_string(),
                    from: "HABEICM".to_string(),
                },
            ),
            ("chat_message", ServerMessage::ChatMessage { message: chat }),
            (
                "chat_message_deleted",
                ServerMessage::ChatMessageDeleted {
                    message_id: "chat-1".to_string(),
                },
            ),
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
                "soundboard_played",
                ServerMessage::SoundboardPlayed {
                    peer_id: "peer-1".to_string(),
                    nickname: "Alice".to_string(),
                    sound_id: "airhorn".to_string(),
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
                "room_readiness",
                ServerMessage::RoomReadiness {
                    media_id: "media-1".to_string(),
                    ready_peer_ids: vec!["peer-1".to_string()],
                    total_peers: 2,
                    all_ready: false,
                },
            ),
            (
                "media_ratings",
                ServerMessage::MediaRatings {
                    media_id: "media-1".to_string(),
                    title: "Sample Film".to_string(),
                    ratings: vec![MediaRatingEntry {
                        peer_id: "peer-1".to_string(),
                        nickname: "Alice".to_string(),
                        score: 9,
                        comment: Some("Шедевр".to_string()),
                        updated_at_ms: 1700000003000,
                    }],
                    average: 9.0,
                },
            ),
            (
                "poll_updated",
                ServerMessage::PollUpdated {
                    poll: RoomPoll {
                        id: "poll-1".to_string(),
                        question: "Что дальше?".to_string(),
                        creator_nickname: "Alice".to_string(),
                        options: vec![
                            RoomPollOption {
                                text: "Фильм".to_string(),
                                votes: vec!["peer-1".to_string()],
                            },
                            RoomPollOption {
                                text: "Музыка".to_string(),
                                votes: Vec::new(),
                            },
                        ],
                        created_at_ms: 1700000004000,
                    },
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

    #[test]
    fn lounge_mode_and_optional_profile_fields_deserialize() {
        let mode: RoomMode = serde_json::from_str("\"lounge\"").expect("parse lounge mode");
        assert_eq!(mode, RoomMode::Lounge);
        assert_eq!(serde_json::to_string(&mode).unwrap(), "\"lounge\"");

        let legacy_join = serde_json::json!({
            "type": "join_room",
            "room_id": "LEGACY-1",
            "nickname": "Bob",
            "avatar_color": "#3b82f6",
            "mode": "video"
        });
        let parsed: ClientMessage =
            serde_json::from_value(legacy_join).expect("parse legacy join_room");
        match parsed {
            ClientMessage::JoinRoom {
                avatar_url,
                status_text,
                is_public,
                ..
            } => {
                assert!(avatar_url.is_none());
                assert!(status_text.is_none());
                assert!(!is_public);
            }
            other => panic!("Unexpected variant: {other:?}"),
        }
    }
}
