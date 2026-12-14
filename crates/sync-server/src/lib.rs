use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::{SocketAddr, UdpSocket},
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Path, Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use protocol::{
    ChatMessageItem, ClientMessage, MediaAction, MediaItem, MediaPlaybackState, MediaRatingEntry,
    MediaSourceType, PeerInfo, RoomMode, RoomPoll, RoomPollOption, ServerMessage,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, oneshot, RwLock};
use tower_http::cors::CorsLayer;
use tracing::{debug, info, warn};
use url::Url;
use uuid::Uuid;

const MAX_CHAT_HISTORY: usize = 100;
const MAX_ROOMS: usize = 200;
const MAX_PEERS_PER_ROOM: usize = 32;
const MAX_POLLS_PER_ROOM: usize = 20;
const MAX_POLL_OPTIONS: usize = 6;
const MAX_DM_PER_PAIR: usize = 200;
const MAX_AVATAR_URL_BYTES: usize = 500_000;
const MAX_STATUS_TEXT_CHARS: usize = 80;
const MAX_BIO_CHARS: usize = 240;
const MAX_FAVORITE_MOVIE_CHARS: usize = 120;
const INCOMING_CALL_TTL_MS: u64 = 45_000;
const RECENT_DM_WINDOW_MS: u64 = 10 * 60 * 1000;
const ADMIN_ADS_BODY_LIMIT_BYTES: usize = 8 * 1024 * 1024;
const DEFAULT_ADMIN_LOGIN_SHA256: &str =
    "32fd0e8a7c7da77e47ed9d9c84269923b104dafef6f04a2f0ef053289180ae98";
const MAX_WS_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_SCREEN_FRAME_B64_BYTES: usize = 1_500_000;
const MAX_SCREEN_AUDIO_B64_BYTES: usize = 128 * 1024;
const LEADERBOARD_TOP_LIMIT: usize = 20;
const DEFAULT_LEADERBOARD_GAMES: [&str; 4] = ["popcorn", "breaker", "flappy", "cosmic"];
const AUTH_RATE_LIMIT_WINDOW_MS: u64 = 60_000;
const AUTH_RATE_LIMIT_MAX_ATTEMPTS: usize = 10;
const PASSWORD_HASH_ROUNDS: usize = 10_000;
const DEFAULT_AUTH_SECRET: &str = "velvetsync-stable-session-key-v1";
const AUDIO_CACHE_TTL_MS: u64 = 30 * 60 * 1000;
const MAX_AUDIO_CACHE_ENTRIES: usize = 512;
const AUDIO_DISK_CACHE_DIR: &str = "audio_cache";
const AUDIO_DISK_CACHE_MIN_SERVE_BYTES: u64 = 16 * 1024;
const AUDIO_DISK_CACHE_MIN_COMMIT_BYTES: u64 = 32 * 1024;
const AUDIO_DISK_CACHE_MAX_FILES: usize = 80;
const MAX_SOUNDBOARD_ID_CHARS: usize = 32;
const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub status_text: Option<String>,
    pub created_at_ms: u64,
    #[serde(default)]
    pub is_privileged: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RegisterRequest {
    pub username: String,
    pub password: String,
    pub display_name: Option<String>,
    pub avatar_color: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

fn deserialize_optional_field<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateProfileRequest {
    pub display_name: Option<String>,
    pub avatar_color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub avatar_url: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub status_text: Option<Option<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: AuthUser,
    #[serde(default)]
    pub is_privileged: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserProfileResponse {
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_url: Option<String>,
    pub bio: String,
    pub status_text: String,
    pub banner_color: String,
    pub favorite_movie: String,
    pub badges: Vec<String>,
    pub best_scores: HashMap<String, u64>,
    #[serde(default)]
    pub online: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveProfileRequest {
    #[serde(default)]
    pub token: String,
    pub display_name: Option<String>,
    pub avatar_color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_field")]
    pub avatar_url: Option<Option<String>>,
    pub bio: Option<String>,
    pub status_text: Option<String>,
    pub banner_color: Option<String>,
    pub favorite_movie: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IncomingCall {
    pub id: String,
    pub from_username: String,
    pub from_display_name: String,
    pub from_avatar_color: String,
    pub room_id: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct CallSignalRequest {
    #[serde(default)]
    token: String,
    to_username: String,
    action: String,
    #[serde(default)]
    room_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationDmItem {
    pub id: String,
    pub from_username: String,
    pub from_display_name: String,
    pub from_avatar_color: String,
    pub to_username: String,
    pub text: String,
    pub room_invite_code: Option<String>,
    pub room_invite_mode: Option<RoomMode>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationsResponse {
    pub incoming_calls: Vec<IncomingCall>,
    pub recent_dms: Vec<NotificationDmItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FriendSummary {
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub avatar_url: Option<String>,
    pub status_text: Option<String>,
    pub online: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FriendRequestItem {
    pub id: String,
    pub from_username: String,
    pub from_display_name: String,
    pub from_avatar_color: String,
    pub from_avatar_url: Option<String>,
    pub to_username: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirectMessageItem {
    pub id: String,
    pub from_username: String,
    pub to_username: String,
    pub text: String,
    pub room_invite_code: Option<String>,
    pub room_invite_mode: Option<RoomMode>,
    pub timestamp_ms: u64,
    #[serde(default)]
    pub hidden_for: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FriendsOverviewResponse {
    pub friends: Vec<FriendSummary>,
    pub incoming: Vec<FriendRequestItem>,
    pub outgoing: Vec<FriendRequestItem>,
}

#[derive(Debug, Clone, Deserialize)]
struct FriendUsernameRequest {
    username: String,
}

#[derive(Debug, Clone, Deserialize)]
struct FriendRequestIdPayload {
    request_id: String,
}

#[derive(Debug, Clone, Deserialize)]
struct SendDmRequest {
    text: String,
    #[serde(default)]
    room_invite_code: Option<String>,
    #[serde(default)]
    room_invite_mode: Option<RoomMode>,
}

#[derive(Debug, Deserialize)]
struct SocialSyncRequest {
    #[serde(default)]
    friends: Vec<String>,
    #[serde(default)]
    messages: Vec<DirectMessageItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistResolveResponse {
    pub items: Vec<MediaItem>,
    pub resolved_via: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveRoomSummary {
    pub room_id: String,
    pub mode: RoomMode,
    pub peer_count: usize,
    pub current_title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeaderboardEntry {
    pub game: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub score: u64,
    pub updated_at: u64,
}

fn default_ad_media_type() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdBanner {
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub image_url: String,
    #[serde(default = "default_ad_media_type")]
    pub media_type: String,
    #[serde(default)]
    pub link_url: String,
    #[serde(default)]
    pub cta_text: String,
    #[serde(default)]
    pub badge: String,
    #[serde(default)]
    pub accent_color: String,
    #[serde(default)]
    pub updated_at: u64,
}

impl Default for AdBanner {
    fn default() -> Self {
        Self {
            active: false,
            title: "Здесь могла быть ваша реклама".to_string(),
            description: "Разместите свой проект, канал или бренд на главном экране VelvetSync"
                .to_string(),
            image_url: String::new(),
            media_type: default_ad_media_type(),
            link_url: String::new(),
            cta_text: "Связаться".to_string(),
            badge: "РЕКЛАМА".to_string(),
            accent_color: "#f43f5e".to_string(),
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
struct LeaderboardQuery {
    game: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct SubmitLeaderboardRequest {
    #[serde(default)]
    token: String,
    game: String,
    score: u64,
}

#[derive(Debug, Clone, Deserialize)]
struct SyncLeaderboardRequest {
    #[serde(default)]
    token: String,
    #[serde(default)]
    entries: Vec<LeaderboardEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct AdminAdRequest {
    #[serde(default)]
    token: String,
    ad: AdBanner,
}

#[derive(Debug, Clone, Deserialize)]
struct AdminBroadcastRequest {
    #[serde(default)]
    token: String,
    text: String,
}

#[derive(Debug, Clone, Deserialize)]
struct AdminTokenQuery {
    token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminRoomSummary {
    pub room_id: String,
    pub name: String,
    pub mode: RoomMode,
    pub peer_count: usize,
    pub is_private: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminStatsResponse {
    pub online_peers: usize,
    pub total_users: usize,
    pub active_rooms: usize,
    pub rooms: Vec<AdminRoomSummary>,
}

pub fn is_admin_username(username: &str) -> bool {
    let normalized = username.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    let hash = sha256_hex(&normalized);
    if constant_time_eq(hash.as_bytes(), DEFAULT_ADMIN_LOGIN_SHA256.as_bytes()) {
        return true;
    }
    if let Ok(env_hash) = std::env::var("ADMIN_HASH") {
        let trimmed = env_hash.trim().to_ascii_lowercase();
        if !trimmed.is_empty() && constant_time_eq(hash.as_bytes(), trimmed.as_bytes()) {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredUser {
    user: AuthUser,
    salt: String,
    password_hash: String,
    #[serde(default)]
    bio: String,
    #[serde(default)]
    status_text: String,
    #[serde(default)]
    banner_color: String,
    #[serde(default)]
    favorite_movie: String,
    #[serde(default)]
    avatar_url: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StoredSocialData {
    #[serde(default)]
    friends: HashMap<String, Vec<String>>,
    #[serde(default)]
    friend_requests: Vec<FriendRequestItem>,
    #[serde(default)]
    direct_messages: HashMap<String, VecDeque<DirectMessageItem>>,
}

struct AuthStore {
    users: HashMap<String, StoredUser>,
    sessions: HashMap<String, String>,
    rate_limits: HashMap<String, VecDeque<u64>>,
    friends: HashMap<String, Vec<String>>,
    friend_requests: Vec<FriendRequestItem>,
    direct_messages: HashMap<String, VecDeque<DirectMessageItem>>,
    storage_path: Option<PathBuf>,
    social_storage_path: Option<PathBuf>,
}

impl AuthStore {
    fn check_rate_limit(&mut self, key: &str, now: u64) -> bool {
        let entry = self.rate_limits.entry(key.to_string()).or_default();
        while let Some(&ts) = entry.front() {
            if now.saturating_sub(ts) > AUTH_RATE_LIMIT_WINDOW_MS {
                entry.pop_front();
            } else {
                break;
            }
        }
        if entry.len() >= AUTH_RATE_LIMIT_MAX_ATTEMPTS {
            return false;
        }
        entry.push_back(now);
        true
    }

    fn load() -> Self {
        let storage_path = resolve_users_file_path();
        let social_storage_path = resolve_social_file_path();
        let mut users = HashMap::new();

        if let Some(ref path) = storage_path {
            if let Ok(raw) = std::fs::read_to_string(path) {
                if let Ok(list) = serde_json::from_str::<Vec<StoredUser>>(&raw) {
                    for stored in list {
                        users.insert(stored.user.username.to_ascii_lowercase(), stored);
                    }
                }
            }
        }

        let social = social_storage_path
            .as_ref()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .and_then(|raw| serde_json::from_str::<StoredSocialData>(&raw).ok())
            .unwrap_or_default();

        Self {
            users,
            sessions: HashMap::new(),
            rate_limits: HashMap::new(),
            friends: social.friends,
            friend_requests: social.friend_requests,
            direct_messages: social.direct_messages,
            storage_path,
            social_storage_path,
        }
    }

    fn persist(&self) {
        let Some(ref path) = self.storage_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let list: Vec<&StoredUser> = self.users.values().collect();
        match serde_json::to_string_pretty(&list) {
            Ok(json) => {
                if let Err(err) = std::fs::write(path, json) {
                    warn!("Failed to persist users file {:?}: {err}", path);
                }
            }
            Err(err) => warn!("Failed to serialize users store: {err}"),
        }
    }

    fn persist_social(&self) {
        let Some(ref path) = self.social_storage_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let data = StoredSocialData {
            friends: self.friends.clone(),
            friend_requests: self.friend_requests.clone(),
            direct_messages: self.direct_messages.clone(),
        };
        match serde_json::to_string_pretty(&data) {
            Ok(json) => {
                if let Err(err) = std::fs::write(path, json) {
                    warn!("Failed to persist social file {:?}: {err}", path);
                }
            }
            Err(err) => warn!("Failed to serialize social store: {err}"),
        }
    }
}

#[derive(Clone)]
struct AppState {
    rooms: Arc<RwLock<HashMap<String, Room>>>,
    auth: Arc<RwLock<AuthStore>>,
    leaderboard: Arc<RwLock<HashMap<String, Vec<LeaderboardEntry>>>>,
    ad_banner: Arc<RwLock<AdBanner>>,
    incoming_calls: Arc<RwLock<HashMap<String, Vec<IncomingCall>>>>,
    user_sockets: Arc<RwLock<HashMap<String, Vec<mpsc::UnboundedSender<String>>>>>,
    http_client: reqwest::Client,
    playlist_client: reqwest::Client,
    audio_client: reqwest::Client,
    audio_cache: Arc<RwLock<HashMap<String, (String, u64)>>>,
}

struct PeerHandle {
    info: PeerInfo,
    tx: mpsc::UnboundedSender<ServerMessage>,
}

struct Room {
    mode: RoomMode,
    is_public: bool,
    host_peer_id: Option<String>,
    peers: HashMap<String, PeerHandle>,
    media: MediaPlaybackState,
    chat_history: VecDeque<ChatMessageItem>,
    ready_peers: HashSet<String>,
    ready_media_id: Option<String>,
    ratings: HashMap<String, Vec<MediaRatingEntry>>,
    polls: Vec<RoomPoll>,
}

impl Room {
    fn new(mode: RoomMode, is_public: bool, host_peer_id: Option<String>) -> Self {
        Self {
            mode,
            is_public,
            host_peer_id,
            peers: HashMap::new(),
            media: MediaPlaybackState::default(),
            chat_history: VecDeque::with_capacity(MAX_CHAT_HISTORY),
            ready_peers: HashSet::new(),
            ready_media_id: None,
            ratings: HashMap::new(),
            polls: Vec::new(),
        }
    }

    fn live_media_snapshot(&self, now_ms: u64) -> MediaPlaybackState {
        let mut snapshot = self.media.clone();
        if snapshot.is_playing && snapshot.updated_at_ms > 0 && now_ms >= snapshot.updated_at_ms {
            let elapsed_sec = (now_ms - snapshot.updated_at_ms) as f64 / 1000.0;
            snapshot.position_sec += elapsed_sec * snapshot.playback_rate;
            snapshot.updated_at_ms = now_ms;
        }
        snapshot
    }

    fn broadcast(&self, msg: &ServerMessage, exclude_peer_id: Option<&str>) {
        for (peer_id, handle) in &self.peers {
            if exclude_peer_id == Some(peer_id.as_str()) {
                continue;
            }
            let _ = handle.tx.send(msg.clone());
        }
    }
}

pub struct EmbeddedServerHandle {
    pub port: u16,
    pub local_ips: Vec<String>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

impl EmbeddedServerHandle {
    pub fn shutdown(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for EmbeddedServerHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn get_local_ipv4_addresses() -> Vec<String> {
    let mut ips = Vec::new();

    for probe in ["8.8.8.8:80", "1.1.1.1:80", "192.168.1.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(probe).is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    if let std::net::IpAddr::V4(v4) = addr.ip() {
                        let ip_str = v4.to_string();
                        if !v4.is_loopback() && !ips.contains(&ip_str) {
                            ips.push(ip_str);
                        }
                    }
                }
            }
        }
    }

    if !ips.contains(&"127.0.0.1".to_string()) {
        ips.push("127.0.0.1".to_string());
    }

    ips
}

pub async fn start_embedded_server(port: u16) -> Result<EmbeddedServerHandle, String> {
    let http_client = reqwest::Client::builder()
        .user_agent(DESKTOP_USER_AGENT)
        .timeout(std::time::Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let playlist_client = reqwest::Client::builder()
        .user_agent(DESKTOP_USER_AGENT)
        .timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| format!("Failed to build playlist HTTP client: {e}"))?;

    let audio_client = reqwest::Client::builder()
        .user_agent(DESKTOP_USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| format!("Failed to build audio HTTP client: {e}"))?;

    let state = AppState {
        rooms: Arc::new(RwLock::new(HashMap::new())),
        auth: Arc::new(RwLock::new(AuthStore::load())),
        leaderboard: Arc::new(RwLock::new(load_leaderboard())),
        ad_banner: Arc::new(RwLock::new(load_ad_banner())),
        incoming_calls: Arc::new(RwLock::new(HashMap::new())),
        user_sockets: Arc::new(RwLock::new(HashMap::new())),
        http_client,
        playlist_client,
        audio_client,
        audio_cache: Arc::new(RwLock::new(HashMap::new())),
    };

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/ws", get(ws_handler))
        .route("/ws/user", get(user_ws_handler))
        .route("/proxy", get(proxy_handler))
        .route("/api/auth/register", post(register_handler))
        .route("/api/auth/login", post(login_handler))
        .route("/api/auth/me", get(me_handler))
        .route(
            "/api/auth/profile",
            post(update_profile_handler).put(update_profile_handler),
        )
        .route("/api/profile/:username", get(get_profile_handler))
        .route("/api/profile", post(save_profile_handler))
        .route("/api/call/signal", post(call_signal_handler))
        .route("/api/notifications", get(notifications_handler))
        .route("/api/playlist", get(playlist_handler))
        .route("/api/audio-stream", get(audio_stream_handler))
        .route("/api/friends", get(friends_overview_handler))
        .route("/api/friends/request", post(friend_request_handler))
        .route("/api/friends/accept", post(friend_accept_handler))
        .route("/api/friends/decline", post(friend_decline_handler))
        .route("/api/friends/remove", post(friend_remove_handler))
        .route("/api/social/sync", post(social_sync_handler))
        .route(
            "/api/dm/:username",
            get(get_dm_handler).post(send_dm_handler),
        )
        .route(
            "/api/dm/:username/:message_id",
            delete(delete_dm_handler),
        )
        .route("/api/rooms", get(rooms_handler))
        .route(
            "/api/leaderboard",
            get(get_leaderboard_handler).post(post_leaderboard_handler),
        )
        .route("/api/leaderboard/sync", post(sync_leaderboard_handler))
        .route("/api/ads", get(get_ads_handler))
        .route(
            "/api/admin/ads",
            post(admin_set_ads_handler).layer(DefaultBodyLimit::max(ADMIN_ADS_BODY_LIMIT_BYTES)),
        )
        .route("/api/admin/broadcast", post(admin_broadcast_handler))
        .route("/api/admin/stats", get(admin_stats_handler))
        .route("/api/admin/rooms/:room_id", delete(admin_delete_room_handler))
        .layer(CorsLayer::permissive())
        .with_state(state);

    let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .map_err(|e| format!("Failed to bind {bind_addr}: {e}"))?;

    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local address: {e}"))?
        .port();

    let local_ips = get_local_ipv4_addresses();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    info!("VelvetSync server listening on 0.0.0.0:{actual_port}");

    tokio::spawn(async move {
        let server = axum::serve(listener, app).with_graceful_shutdown(async {
            let _ = shutdown_rx.await;
        });
        if let Err(err) = server.await {
            warn!("VelvetSync server exited with error: {err}");
        }
    });

    Ok(EmbeddedServerHandle {
        port: actual_port,
        local_ips,
        shutdown_tx: Some(shutdown_tx),
    })
}

async fn health_handler() -> &'static str {
    "ok"
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state))
}

#[derive(Debug, Deserialize)]
struct UserWsQuery {
    token: Option<String>,
}

async fn push_user_event(state: &AppState, username_key: &str, payload: serde_json::Value) {
    let key = username_key.trim().to_ascii_lowercase();
    if key.is_empty() {
        return;
    }
    let Ok(text) = serde_json::to_string(&payload) else {
        return;
    };
    let mut sockets = state.user_sockets.write().await;
    if let Some(senders) = sockets.get_mut(&key) {
        senders.retain(|tx| tx.send(text.clone()).is_ok());
        if senders.is_empty() {
            sockets.remove(&key);
        }
    }
}

async fn user_ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<UserWsQuery>,
) -> Response {
    let Some(token) = resolve_token_from_query_or_header(query.token.as_deref(), &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let (user_key, username) = {
        let auth = state.auth.read().await;
        let Some(key) = resolve_authenticated_user(&auth, &token)
            .or_else(|| verify_signed_token(&token))
        else {
            return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
        };
        let key_lower = key.to_ascii_lowercase();
        let display_username = auth
            .users
            .get(&key_lower)
            .map(|stored| stored.user.username.clone())
            .unwrap_or_else(|| key_lower.clone());
        (key_lower, display_username)
    };

    ws.max_message_size(64 * 1024)
        .max_frame_size(64 * 1024)
        .on_upgrade(move |socket| handle_user_socket(socket, state, user_key, username))
}

async fn handle_user_socket(
    socket: WebSocket,
    state: AppState,
    user_key: String,
    username: String,
) {
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    {
        let mut sockets = state.user_sockets.write().await;
        sockets
            .entry(user_key.clone())
            .or_default()
            .push(tx.clone());
    }

    let _ = tx.send(
        serde_json::json!({
            "type": "connected",
            "username": username,
        })
        .to_string(),
    );

    let writer_task = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if ws_sender.send(Message::Text(text)).await.is_err() {
                break;
            }
        }
    });

    while let Some(frame_result) = ws_receiver.next().await {
        let frame = match frame_result {
            Ok(f) => f,
            Err(err) => {
                debug!("User WebSocket read error for {user_key}: {err}");
                break;
            }
        };

        match frame {
            Message::Text(text) => {
                let trimmed = text.trim();
                if trimmed == "ping" {
                    let _ = tx.send("pong".to_string());
                } else if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    match v.get("type").and_then(|t| t.as_str()) {
                        Some("ping") => {
                            let _ = tx.send(serde_json::json!({ "type": "pong" }).to_string());
                        }
                        Some("typing") => {
                            if let Some(to_raw) = v.get("to_username").and_then(|u| u.as_str()) {
                                let to_key = to_raw.trim().to_ascii_lowercase();
                                if !to_key.is_empty() && to_key != user_key {
                                    push_user_event(
                                        &state,
                                        &to_key,
                                        serde_json::json!({
                                            "type": "dm_typing",
                                            "from_username": user_key,
                                        }),
                                    )
                                    .await;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) | Message::Binary(_) => {}
        }
    }

    {
        let mut sockets = state.user_sockets.write().await;
        if let Some(senders) = sockets.get_mut(&user_key) {
            senders.retain(|s| !s.same_channel(&tx) && !s.is_closed());
            if senders.is_empty() {
                sockets.remove(&user_key);
            }
        }
    }

    drop(tx);
    let _ = writer_task.await;
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let peer_id = Uuid::new_v4().to_string();
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<ServerMessage>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            match serde_json::to_string(&msg) {
                Ok(text) => {
                    if ws_sender.send(Message::Text(text)).await.is_err() {
                        break;
                    }
                }
                Err(err) => {
                    warn!("Failed to serialize ServerMessage: {err}");
                }
            }
        }
    });

    let mut current_room_id: Option<String> = None;

    while let Some(frame_result) = ws_receiver.next().await {
        let frame = match frame_result {
            Ok(f) => f,
            Err(err) => {
                debug!("WebSocket read error for {peer_id}: {err}");
                break;
            }
        };

        match frame {
            Message::Text(text) => {
                let parsed: ClientMessage = match serde_json::from_str(&text) {
                    Ok(m) => m,
                    Err(err) => {
                        let _ = tx.send(ServerMessage::Error {
                            message: format!("Invalid message payload: {err}"),
                        });
                        continue;
                    }
                };

                handle_client_message(
                    parsed,
                    &peer_id,
                    &tx,
                    &mut current_room_id,
                    &state,
                )
                .await;
            }
            Message::Close(_) => break,
            Message::Ping(_) | Message::Pong(_) | Message::Binary(_) => {}
        }
    }

    if let Some(room_id) = current_room_id.take() {
        remove_peer_from_room(&state, &room_id, &peer_id).await;
    }

    drop(tx);
    let _ = writer_task.await;
}

async fn handle_client_message(
    msg: ClientMessage,
    peer_id: &str,
    tx: &mpsc::UnboundedSender<ServerMessage>,
    current_room_id: &mut Option<String>,
    state: &AppState,
) {
    match msg {
        ClientMessage::Ping { client_ts_ms } => {
            let _ = tx.send(ServerMessage::Pong {
                client_ts_ms,
                server_ts_ms: now_ms(),
            });
        }
        ClientMessage::JoinRoom {
            room_id,
            nickname,
            avatar_color,
            avatar_url,
            status_text,
            mode,
            is_public,
        } => {
            let clean_room = room_id.trim().to_string();
            if clean_room.is_empty() {
                let _ = tx.send(ServerMessage::Error {
                    message: "Room ID cannot be empty".to_string(),
                });
                return;
            }

            if let Some(prev_room) = current_room_id.take() {
                remove_peer_from_room(state, &prev_room, peer_id).await;
            }

            let clean_nick = {
                let trimmed = nickname.trim();
                if trimmed.is_empty() {
                    "Guest".to_string()
                } else {
                    trimmed.to_string()
                }
            };

            let clean_avatar_url = avatar_url
                .as_deref()
                .map(str::trim)
                .filter(|s| {
                    !s.is_empty()
                        && s.len() <= MAX_AVATAR_URL_BYTES
                        && (s.starts_with("data:image/") || s.starts_with("https://"))
                })
                .map(str::to_string);

            let clean_status_text = status_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(MAX_STATUS_TEXT_CHARS).collect::<String>());

            let peer_info = PeerInfo {
                peer_id: peer_id.to_string(),
                nickname: clean_nick.clone(),
                avatar_color,
                avatar_url: clean_avatar_url,
                status_text: clean_status_text,
                muted: false,
                deafened: false,
                speaking: false,
                screen_sharing: false,
            };

            let ts = now_ms();
            let mut rooms = state.rooms.write().await;
            if !rooms.contains_key(&clean_room) && rooms.len() >= MAX_ROOMS {
                let _ = tx.send(ServerMessage::Error {
                    message: "Сервер переполнен: достигнут лимит активных комнат".to_string(),
                });
                return;
            }
            let room = rooms
                .entry(clean_room.clone())
                .or_insert_with(|| Room::new(mode, is_public, Some(peer_id.to_string())));
            if room.peers.len() >= MAX_PEERS_PER_ROOM {
                let _ = tx.send(ServerMessage::Error {
                    message: "Комната переполнена (максимум 32 участника)".to_string(),
                });
                return;
            }
            if room.host_peer_id.is_none() {
                room.host_peer_id = Some(peer_id.to_string());
            }

            room.peers.insert(
                peer_id.to_string(),
                PeerHandle {
                    info: peer_info.clone(),
                    tx: tx.clone(),
                },
            );

            let peers: Vec<PeerInfo> = room.peers.values().map(|p| p.info.clone()).collect();
            let media_snapshot = room.live_media_snapshot(ts);
            let chat_history: Vec<ChatMessageItem> = room.chat_history.iter().cloned().collect();
            let room_mode = room.mode;
            let room_is_public = room.is_public;
            let room_host_peer_id = room.host_peer_id.clone();

            let _ = tx.send(ServerMessage::RoomState {
                self_peer_id: peer_id.to_string(),
                room_id: clean_room.clone(),
                mode: room_mode,
                is_public: room_is_public,
                host_peer_id: room_host_peer_id,
                peers,
                media: media_snapshot,
                chat_history,
                server_ts_ms: ts,
            });

            room.broadcast(&ServerMessage::PeerJoined { peer: peer_info }, Some(peer_id));
            *current_room_id = Some(clean_room.clone());
            drop(rooms);

            if clean_room.to_ascii_uppercase().starts_with("CALL-") {
                let mut target_keys: Vec<String> = Vec::new();
                let nick_lower = clean_nick.to_ascii_lowercase();
                if !nick_lower.is_empty() {
                    target_keys.push(nick_lower);
                }
                {
                    let auth = state.auth.read().await;
                    for (key, stored) in &auth.users {
                        if stored.user.username.eq_ignore_ascii_case(&clean_nick)
                            || stored.user.display_name.eq_ignore_ascii_case(&clean_nick)
                        {
                            if !target_keys.iter().any(|k| k == key) {
                                target_keys.push(key.clone());
                            }
                        }
                    }
                }

                if !target_keys.is_empty() {
                    {
                        let mut calls = state.incoming_calls.write().await;
                        for key in &target_keys {
                            if let Some(list) = calls.get_mut(key) {
                                list.retain(|c| !c.room_id.eq_ignore_ascii_case(&clean_room));
                                if list.is_empty() {
                                    calls.remove(key);
                                }
                            }
                        }
                    }

                    let event = serde_json::json!({
                        "type": "call_ended",
                        "room_id": clean_room,
                        "action": "joined",
                    });
                    for key in &target_keys {
                        push_user_event(state, key, event.clone()).await;
                    }
                }
            }
        }
        ClientMessage::CloseRoom => {
            let Some(room_id) = current_room_id.clone() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            let should_remove = if let Some(room) = rooms.get(&room_id) {
                let is_authorized =
                    room.host_peer_id.as_deref() == Some(peer_id) || room.peers.len() <= 1;
                if !is_authorized {
                    let _ = tx.send(ServerMessage::Error {
                        message: "Только организатор может закрыть комнату".to_string(),
                    });
                    false
                } else {
                    let nick = room
                        .peers
                        .get(peer_id)
                        .map(|p| p.info.nickname.clone())
                        .unwrap_or_else(|| "Guest".to_string());
                    room.broadcast(
                        &ServerMessage::RoomClosed {
                            reason: format!("Комната закрыта организатором ({nick})"),
                        },
                        None,
                    );
                    true
                }
            } else {
                false
            };

            if should_remove {
                rooms.remove(&room_id);
                *current_room_id = None;
            }
        }
        ClientMessage::ChatMessage { text } => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before sending messages".to_string(),
                });
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let sender_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let item = ChatMessageItem {
                    id: Uuid::new_v4().to_string(),
                    sender_id: peer_id.to_string(),
                    sender_nickname,
                    text: trimmed.to_string(),
                    timestamp_ms: now_ms(),
                    system: false,
                };

                room.chat_history.push_back(item.clone());
                while room.chat_history.len() > MAX_CHAT_HISTORY {
                    room.chat_history.pop_front();
                }

                room.broadcast(&ServerMessage::ChatMessage { message: item }, None);
            }
        }
        ClientMessage::DeleteChatMessage { message_id } => {
            let trimmed_id = message_id.trim();
            if trimmed_id.is_empty() {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let Some(pos) = room.chat_history.iter().position(|m| m.id == trimmed_id) else {
                    return;
                };
                let is_owner = room.chat_history[pos].sender_id == peer_id;
                let is_host = room.host_peer_id.as_deref() == Some(peer_id);
                if !is_owner && !is_host {
                    return;
                }
                room.chat_history.remove(pos);
                room.broadcast(
                    &ServerMessage::ChatMessageDeleted {
                        message_id: trimmed_id.to_string(),
                    },
                    None,
                );
            }
        }
        ClientMessage::MediaLoad { item, autoplay } => {
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before loading media".to_string(),
                });
                return;
            };

            let ts = now_ms();
            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let actor_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let multi_peer = room.peers.len() > 1;
                let initial_playing = if multi_peer { false } else { autoplay };

                room.ready_peers.clear();
                room.ready_media_id = Some(item.id.clone());

                room.media.current = Some(item.clone());
                room.media.is_playing = initial_playing;
                room.media.position_sec = 0.0;
                room.media.playback_rate = 1.0;
                room.media.updated_at_ms = ts;
                room.media.last_actor = Some(actor_nickname.clone());

                let media_id = item.id.clone();
                let total_peers = room.peers.len();

                room.broadcast(
                    &ServerMessage::MediaLoaded {
                        item,
                        is_playing: initial_playing,
                        position_sec: 0.0,
                        actor_nickname,
                        server_ts_ms: ts,
                    },
                    None,
                );

                if multi_peer {
                    room.broadcast(
                        &ServerMessage::RoomReadiness {
                            media_id,
                            ready_peer_ids: Vec::new(),
                            total_peers,
                            all_ready: false,
                        },
                        None,
                    );
                }
            }
        }
        ClientMessage::QueueAdd { items } => {
            if items.is_empty() {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before modifying queue".to_string(),
                });
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let actor_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                room.media.queue.extend(items);
                room.broadcast(
                    &ServerMessage::QueueUpdated {
                        queue: room.media.queue.clone(),
                        queue_index: room.media.queue_index,
                        actor_nickname,
                    },
                    None,
                );
            }
        }
        ClientMessage::QueueSelect { index } => {
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before selecting queue item".to_string(),
                });
                return;
            };

            let ts = now_ms();
            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                if index >= room.media.queue.len() {
                    let _ = tx.send(ServerMessage::Error {
                        message: "Queue index out of bounds".to_string(),
                    });
                    return;
                }

                let actor_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let selected = room.media.queue[index].clone();
                room.ready_peers.clear();
                room.ready_media_id = Some(selected.id.clone());
                room.media.queue_index = index;
                room.media.current = Some(selected.clone());
                room.media.is_playing = true;
                room.media.position_sec = 0.0;
                room.media.playback_rate = 1.0;
                room.media.updated_at_ms = ts;
                room.media.last_actor = Some(actor_nickname.clone());

                room.broadcast(
                    &ServerMessage::QueueUpdated {
                        queue: room.media.queue.clone(),
                        queue_index: room.media.queue_index,
                        actor_nickname: actor_nickname.clone(),
                    },
                    None,
                );
                room.broadcast(
                    &ServerMessage::MediaLoaded {
                        item: selected,
                        is_playing: true,
                        position_sec: 0.0,
                        actor_nickname,
                        server_ts_ms: ts,
                    },
                    None,
                );
            }
        }
        ClientMessage::QueueRemove { index } => {
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before modifying queue".to_string(),
                });
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                if index >= room.media.queue.len() {
                    return;
                }

                let actor_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                room.media.queue.remove(index);
                if room.media.queue.is_empty() {
                    room.media.queue_index = 0;
                } else if index < room.media.queue_index {
                    room.media.queue_index -= 1;
                } else if room.media.queue_index >= room.media.queue.len() {
                    room.media.queue_index = room.media.queue.len() - 1;
                }

                room.broadcast(
                    &ServerMessage::QueueUpdated {
                        queue: room.media.queue.clone(),
                        queue_index: room.media.queue_index,
                        actor_nickname,
                    },
                    None,
                );
            }
        }
        ClientMessage::MediaControl {
            action,
            position_sec,
            playback_rate,
            client_ts_ms: _,
            reason,
        } => {
            let Some(room_id) = current_room_id.as_deref() else {
                let _ = tx.send(ServerMessage::Error {
                    message: "Join a room before controlling media".to_string(),
                });
                return;
            };

            let ts = now_ms();
            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let actor_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let safe_pos = if position_sec.is_finite() && position_sec >= 0.0 {
                    position_sec
                } else {
                    0.0
                };
                let safe_rate = if playback_rate.is_finite() && playback_rate > 0.0 {
                    playback_rate
                } else {
                    1.0
                };
                let clean_reason = reason
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(120).collect::<String>());

                room.media.position_sec = safe_pos;
                room.media.playback_rate = safe_rate;
                room.media.is_playing = match action {
                    MediaAction::Play => true,
                    MediaAction::Pause => false,
                    MediaAction::Seek | MediaAction::Rate => room.media.is_playing,
                };
                room.media.updated_at_ms = ts;
                room.media.last_actor = Some(actor_nickname.clone());

                room.broadcast(
                    &ServerMessage::MediaSync {
                        action,
                        position_sec: safe_pos,
                        playback_rate: safe_rate,
                        is_playing: room.media.is_playing,
                        actor_nickname,
                        server_ts_ms: ts,
                        reason: clean_reason,
                    },
                    None,
                );
            }
        }
        ClientMessage::SendReaction { emoji } => {
            let trimmed = emoji.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 16 {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                let nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                room.broadcast(
                    &ServerMessage::Reaction {
                        peer_id: peer_id.to_string(),
                        nickname,
                        emoji: trimmed.to_string(),
                    },
                    None,
                );
            }
        }
        ClientMessage::PlaySoundboard { sound_id } => {
            let trimmed = sound_id.trim();
            if trimmed.is_empty() || trimmed.chars().count() > MAX_SOUNDBOARD_ID_CHARS {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                let nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                room.broadcast(
                    &ServerMessage::SoundboardPlayed {
                        peer_id: peer_id.to_string(),
                        nickname,
                        sound_id: trimmed.to_string(),
                    },
                    None,
                );
            }
        }
        ClientMessage::VoiceState {
            muted,
            deafened,
            speaking,
            screen_sharing,
        } => {
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                if let Some(peer) = room.peers.get_mut(peer_id) {
                    peer.info.muted = muted;
                    peer.info.deafened = deafened;
                    peer.info.speaking = speaking;
                    peer.info.screen_sharing = screen_sharing;
                }
                room.broadcast(
                    &ServerMessage::PeerVoiceState {
                        peer_id: peer_id.to_string(),
                        muted,
                        deafened,
                        speaking,
                        screen_sharing,
                    },
                    None,
                );
            }
        }
        ClientMessage::VoiceAudio {
            pcm_b64,
            sample_rate,
        } => {
            if pcm_b64.is_empty()
                || pcm_b64.len() > 64 * 1024
                || !(8_000..=48_000).contains(&sample_rate)
            {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                room.broadcast(
                    &ServerMessage::VoiceAudio {
                        from_peer_id: peer_id.to_string(),
                        pcm_b64,
                        sample_rate,
                    },
                    Some(peer_id),
                );
            }
        }
        ClientMessage::ScreenFrame {
            data_b64,
            width,
            height,
        } => {
            if data_b64.is_empty()
                || data_b64.len() > MAX_SCREEN_FRAME_B64_BYTES
                || width == 0
                || height == 0
            {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                room.broadcast(
                    &ServerMessage::ScreenFrame {
                        from_peer_id: peer_id.to_string(),
                        data_b64,
                        width,
                        height,
                    },
                    Some(peer_id),
                );
            }
        }
        ClientMessage::ScreenAudio {
            pcm_b64,
            sample_rate,
        } => {
            if pcm_b64.is_empty()
                || pcm_b64.len() > MAX_SCREEN_AUDIO_B64_BYTES
                || !(8_000..=48_000).contains(&sample_rate)
            {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                room.broadcast(
                    &ServerMessage::ScreenAudio {
                        from_peer_id: peer_id.to_string(),
                        pcm_b64,
                        sample_rate,
                    },
                    Some(peer_id),
                );
            }
        }
        ClientMessage::RtcSignal {
            target_peer_id,
            signal_type,
            payload,
        } => {
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let rooms = state.rooms.read().await;
            if let Some(room) = rooms.get(room_id) {
                if let Some(target) = room.peers.get(&target_peer_id) {
                    let _ = target.tx.send(ServerMessage::RtcSignal {
                        from_peer_id: peer_id.to_string(),
                        signal_type,
                        payload,
                    });
                }
            }
        }
        ClientMessage::MediaReady { media_id, ready } => {
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                if room.ready_media_id.as_deref() != Some(media_id.as_str()) {
                    return;
                }

                if ready {
                    room.ready_peers.insert(peer_id.to_string());
                } else {
                    room.ready_peers.remove(peer_id);
                }

                room.ready_peers.retain(|pid| room.peers.contains_key(pid));

                let mut ready_peer_ids: Vec<String> = room.ready_peers.iter().cloned().collect();
                ready_peer_ids.sort();
                let total_peers = room.peers.len();
                let all_ready = !room.peers.is_empty() && ready_peer_ids.len() >= total_peers;

                room.broadcast(
                    &ServerMessage::RoomReadiness {
                        media_id,
                        ready_peer_ids,
                        total_peers,
                        all_ready,
                    },
                    None,
                );

                if all_ready && !room.media.is_playing {
                    let ts = now_ms();
                    room.media.is_playing = true;
                    room.media.updated_at_ms = ts;
                    room.media.last_actor = Some("Все готовы".to_string());

                    room.broadcast(
                        &ServerMessage::MediaSync {
                            action: MediaAction::Play,
                            position_sec: room.media.position_sec,
                            playback_rate: room.media.playback_rate,
                            is_playing: true,
                            actor_nickname: "Все готовы".to_string(),
                            server_ts_ms: ts,
                            reason: Some("Все участники загрузили видео".to_string()),
                        },
                        None,
                    );
                }
            }
        }
        ClientMessage::RateMedia {
            media_id,
            title,
            score,
            comment,
        } => {
            let clean_media_id = media_id.trim().to_string();
            if clean_media_id.is_empty() {
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let clamped_score = score.clamp(1, 10);
                let clean_comment = comment
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(240).collect::<String>());
                let ts = now_ms();

                let entries = room.ratings.entry(clean_media_id.clone()).or_default();
                if let Some(existing) = entries.iter_mut().find(|r| r.peer_id == peer_id) {
                    existing.nickname = nickname;
                    existing.score = clamped_score;
                    existing.comment = clean_comment;
                    existing.updated_at_ms = ts;
                } else {
                    entries.push(MediaRatingEntry {
                        peer_id: peer_id.to_string(),
                        nickname,
                        score: clamped_score,
                        comment: clean_comment,
                        updated_at_ms: ts,
                    });
                }

                let sum: f32 = entries.iter().map(|r| f32::from(r.score)).sum();
                let average = if entries.is_empty() {
                    0.0
                } else {
                    sum / (entries.len() as f32)
                };
                let ratings = entries.clone();

                room.broadcast(
                    &ServerMessage::MediaRatings {
                        media_id: clean_media_id,
                        title: title.trim().to_string(),
                        ratings,
                        average,
                    },
                    None,
                );
            }
        }
        ClientMessage::CreatePoll { question, options } => {
            let clean_question: String = question.trim().chars().take(160).collect();
            let clean_options: Vec<String> = options
                .into_iter()
                .map(|o| o.trim().chars().take(100).collect::<String>())
                .filter(|o| !o.is_empty())
                .take(MAX_POLL_OPTIONS)
                .collect();
            if clean_question.is_empty() || clean_options.len() < 2 {
                let _ = tx.send(ServerMessage::Error {
                    message: "Опрос должен содержать вопрос и минимум 2 варианта ответа".to_string(),
                });
                return;
            }
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let creator_nickname = room
                    .peers
                    .get(peer_id)
                    .map(|p| p.info.nickname.clone())
                    .unwrap_or_else(|| "Guest".to_string());

                let poll = RoomPoll {
                    id: Uuid::new_v4().to_string(),
                    question: clean_question,
                    creator_nickname,
                    options: clean_options
                        .into_iter()
                        .map(|text| RoomPollOption {
                            text,
                            votes: Vec::new(),
                        })
                        .collect(),
                    created_at_ms: now_ms(),
                };

                if room.polls.len() >= MAX_POLLS_PER_ROOM {
                    room.polls.remove(0);
                }
                room.polls.push(poll.clone());
                room.broadcast(&ServerMessage::PollUpdated { poll }, None);
            }
        }
        ClientMessage::VotePoll {
            poll_id,
            option_index,
        } => {
            let Some(room_id) = current_room_id.as_deref() else {
                return;
            };

            let mut rooms = state.rooms.write().await;
            if let Some(room) = rooms.get_mut(room_id) {
                let updated_poll = if let Some(poll) = room.polls.iter_mut().find(|p| p.id == poll_id) {
                    if option_index >= poll.options.len() {
                        None
                    } else {
                        let already_voted_here =
                            poll.options[option_index].votes.iter().any(|p| p == peer_id);
                        for opt in &mut poll.options {
                            opt.votes.retain(|p| p != peer_id);
                        }
                        if !already_voted_here {
                            poll.options[option_index].votes.push(peer_id.to_string());
                        }
                        Some(poll.clone())
                    }
                } else {
                    None
                };

                if let Some(poll) = updated_poll {
                    room.broadcast(&ServerMessage::PollUpdated { poll }, None);
                }
            }
        }
    }
}

async fn remove_peer_from_room(state: &AppState, room_id: &str, peer_id: &str) {
    let became_empty = {
        let mut rooms = state.rooms.write().await;
        if let Some(room) = rooms.get_mut(room_id) {
            room.ready_peers.remove(peer_id);
            if let Some(removed) = room.peers.remove(peer_id) {
                room.broadcast(
                    &ServerMessage::PeerLeft {
                        peer_id: peer_id.to_string(),
                        nickname: removed.info.nickname,
                    },
                    None,
                );
            }
            if room.host_peer_id.as_deref() == Some(peer_id) {
                room.host_peer_id = room.peers.keys().next().cloned();
            }
            room.peers.is_empty()
        } else {
            false
        }
    };

    if became_empty {
        let state_clone = state.clone();
        let room_id_owned = room_id.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(4)).await;
            let mut rooms = state_clone.rooms.write().await;
            if let Some(room) = rooms.get(&room_id_owned) {
                if room.peers.is_empty() {
                    rooms.remove(&room_id_owned);
                }
            }
        });
    }
}

#[derive(Debug, Deserialize)]
struct ProxyQuery {
    url: String,
    referer: Option<String>,
}

fn is_forbidden_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

async fn validate_proxy_target(url: &Url) -> Result<(), &'static str> {
    let host = url.host_str().ok_or("Missing host")?.to_ascii_lowercase();
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err("Local hosts are forbidden");
    }

    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<std::net::IpAddr>() {
        if is_forbidden_ip(ip) {
            return Err("Private or loopback IP is forbidden");
        }
        return Ok(());
    }

    let port = url.port_or_known_default().unwrap_or(80);
    let addrs = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(|_| "DNS lookup failed")?;

    let mut resolved_any = false;
    for addr in addrs {
        resolved_any = true;
        if is_forbidden_ip(addr.ip()) {
            return Err("Target resolved to a private IP");
        }
    }

    if !resolved_any {
        return Err("No DNS records found");
    }

    Ok(())
}

async fn proxy_handler(
    State(state): State<AppState>,
    Query(params): Query<ProxyQuery>,
    req_headers: HeaderMap,
) -> Response {
    let parsed_url = match Url::parse(&params.url) {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" => u,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                "Invalid or unsupported proxy URL",
            )
                .into_response();
        }
    };

    if let Err(reason) = validate_proxy_target(&parsed_url).await {
        return (StatusCode::FORBIDDEN, reason).into_response();
    }

    let mut upstream = state.http_client.get(parsed_url.clone());

    if let Some(referer) = params.referer.as_deref().filter(|r| !r.trim().is_empty()) {
        upstream = upstream.header(header::REFERER, referer);
    } else if let Some(host) = parsed_url.host_str() {
        let origin = format!("{}://{}/", parsed_url.scheme(), host);
        upstream = upstream.header(header::REFERER, origin);
    }

    if let Some(range) = req_headers.get(header::RANGE) {
        upstream = upstream.header(header::RANGE, range);
    }

    let upstream_resp = match upstream.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Upstream request failed: {err}"),
            )
                .into_response();
        }
    };

    let status = upstream_resp.status();
    let content_type = upstream_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let is_m3u8 = parsed_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || content_type.to_ascii_lowercase().contains("mpegurl");

    if is_m3u8 && status.is_success() {
        let body_text = match upstream_resp.text().await {
            Ok(t) => t,
            Err(err) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("Failed to read playlist: {err}"),
                )
                    .into_response();
            }
        };

        let rewritten = rewrite_m3u8_playlist(&body_text, &parsed_url, params.referer.as_deref());
        let mut resp = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        resp.headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return resp;
    }

    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS");

    for header_name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(val) = upstream_resp.headers().get(&header_name) {
            builder = builder.header(header_name, val);
        }
    }

    let stream = upstream_resp.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn rewrite_m3u8_playlist(content: &str, base_url: &Url, referer: Option<&str>) -> String {
    let mut output = String::with_capacity(content.len() + 256);

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            output.push('\n');
            continue;
        }

        if trimmed.starts_with('#') {
            if let Some(rewritten_tag) = rewrite_m3u8_uri_attribute(line, base_url, referer) {
                output.push_str(&rewritten_tag);
            } else {
                output.push_str(line);
            }
            output.push('\n');
            continue;
        }

        if let Ok(resolved) = base_url.join(trimmed) {
            output.push_str(&build_proxy_path(resolved.as_str(), referer));
        } else {
            output.push_str(line);
        }
        output.push('\n');
    }

    output
}

fn rewrite_m3u8_uri_attribute(line: &str, base_url: &Url, referer: Option<&str>) -> Option<String> {
    let marker = "URI=\"";
    let start = line.find(marker)?;
    let value_start = start + marker.len();
    let rest = &line[value_start..];
    let end_rel = rest.find('"')?;
    let raw_uri = &rest[..end_rel];
    let resolved = base_url.join(raw_uri).ok()?;
    let proxied = build_proxy_path(resolved.as_str(), referer);

    let mut result = String::with_capacity(line.len() + proxied.len());
    result.push_str(&line[..value_start]);
    result.push_str(&proxied);
    result.push_str(&rest[end_rel..]);
    Some(result)
}

fn build_proxy_path(target_url: &str, referer: Option<&str>) -> String {
    let encoded_url = percent_encode_query(target_url);
    match referer.filter(|r| !r.trim().is_empty()) {
        Some(ref_val) => format!(
            "/proxy?url={encoded_url}&referer={}",
            percent_encode_query(ref_val)
        ),
        None => format!("/proxy?url={encoded_url}"),
    }
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{byte:02X}"));
            }
        }
    }
    out
}

fn resolve_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("VELVETSYNC_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            let in_target_deps = parent
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n == "deps");
            if !in_target_deps {
                let candidate = parent.join("velvetsync_data");
                if std::fs::create_dir_all(&candidate).is_ok() {
                    return candidate;
                }
            }
        }
    }
    std::env::temp_dir().join("velvetsync_data")
}

fn resolve_users_file_path() -> Option<PathBuf> {
    Some(resolve_data_dir().join("velvetsync_users.json"))
}

fn resolve_social_file_path() -> Option<PathBuf> {
    Some(resolve_data_dir().join("velvetsync_social.json"))
}

fn resolve_leaderboard_file_path() -> Option<PathBuf> {
    Some(resolve_data_dir().join("velvetsync_leaderboard.json"))
}

fn resolve_ads_file_path() -> Option<PathBuf> {
    Some(resolve_data_dir().join("velvetsync_ads.json"))
}

fn load_leaderboard() -> HashMap<String, Vec<LeaderboardEntry>> {
    let mut map = resolve_leaderboard_file_path()
        .as_ref()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|raw| serde_json::from_str::<HashMap<String, Vec<LeaderboardEntry>>>(&raw).ok())
        .unwrap_or_default();
    for game in DEFAULT_LEADERBOARD_GAMES {
        map.entry(game.to_string()).or_default();
    }
    map
}

fn persist_leaderboard(scores: &HashMap<String, Vec<LeaderboardEntry>>) {
    let Some(path) = resolve_leaderboard_file_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match serde_json::to_string_pretty(scores) {
        Ok(json) => {
            if let Err(err) = std::fs::write(&path, json) {
                warn!("Failed to persist leaderboard file {:?}: {err}", path);
            }
        }
        Err(err) => warn!("Failed to serialize leaderboard: {err}"),
    }
}

fn load_ad_banner() -> AdBanner {
    resolve_ads_file_path()
        .as_ref()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|raw| serde_json::from_str::<AdBanner>(&raw).ok())
        .unwrap_or_default()
}

fn persist_ad_banner(ad: &AdBanner) {
    let Some(path) = resolve_ads_file_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match serde_json::to_string_pretty(ad) {
        Ok(json) => {
            if let Err(err) = std::fs::write(&path, json) {
                warn!("Failed to persist ads file {:?}: {err}", path);
            }
        }
        Err(err) => warn!("Failed to serialize ad banner: {err}"),
    }
}

fn dm_pair_key(a: &str, b: &str) -> String {
    let a_low = a.to_ascii_lowercase();
    let b_low = b.to_ascii_lowercase();
    if a_low <= b_low {
        format!("{a_low}::{b_low}")
    } else {
        format!("{b_low}::{a_low}")
    }
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn hash_password(salt: &str, password: &str) -> String {
    let mut digest = Sha256::digest(format!("{salt}:{password}").as_bytes());
    for _ in 1..PASSWORD_HASH_ROUNDS {
        let mut hasher = Sha256::new();
        hasher.update(&digest);
        hasher.update(salt.as_bytes());
        digest = hasher.finalize();
    }
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn auth_secret() -> String {
    std::env::var("VELVETSYNC_AUTH_SECRET")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_AUTH_SECRET.to_string())
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

pub fn sign_token(username: &str, issued_ms: u64) -> String {
    let username_lower = username.trim().to_ascii_lowercase();
    let secret = auth_secret();
    let sig = sha256_hex(&format!("{secret}:{username_lower}:{issued_ms}"));
    format!("v1.{username_lower}.{issued_ms}.{sig}")
}

pub fn verify_signed_token(token: &str) -> Option<String> {
    let mut parts = token.split('.');
    let version = parts.next()?;
    let username_lower = parts.next()?;
    let issued_str = parts.next()?;
    let sig = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if version != "v1" || username_lower.is_empty() || sig.len() != 64 {
        return None;
    }
    if username_lower != username_lower.to_ascii_lowercase() || !is_valid_username(username_lower) {
        return None;
    }
    let issued_ms: u64 = issued_str.parse().ok()?;
    let secret = auth_secret();
    let expected = sha256_hex(&format!("{secret}:{username_lower}:{issued_ms}"));
    if constant_time_eq(sig.as_bytes(), expected.as_bytes()) {
        Some(username_lower.to_string())
    } else {
        None
    }
}

fn resolve_authenticated_user(auth: &AuthStore, token: &str) -> Option<String> {
    if let Some(user_key) = auth.sessions.get(token) {
        if auth.users.contains_key(user_key) {
            return Some(user_key.clone());
        }
    }
    let username_lower = verify_signed_token(token)?;
    if auth.users.contains_key(&username_lower) {
        Some(username_lower)
    } else {
        None
    }
}

fn is_valid_username(username: &str) -> bool {
    let len = username.len();
    (3..=24).contains(&len)
        && username
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

async fn register_handler(
    State(state): State<AppState>,
    Json(payload): Json<RegisterRequest>,
) -> Response {
    let username = payload.username.trim().to_string();
    if !is_valid_username(&username) {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Логин должен содержать от 3 до 24 символов (латиница, цифры, _ или -)",
        );
    }

    if payload.password.chars().count() < 4 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Пароль должен содержать минимум 4 символа",
        );
    }

    let key = username.to_ascii_lowercase();
    let display_name = payload
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| username.clone());
    let avatar_color = payload
        .avatar_color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| "#e11d48".to_string());

    let mut auth = state.auth.write().await;
    if !auth.check_rate_limit(&format!("reg:{key}"), now_ms()) {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            "Слишком много попыток. Подождите минуту.",
        );
    }
    if auth.users.contains_key(&key) {
        return json_error(
            StatusCode::CONFLICT,
            "Пользователь с таким логином уже существует",
        );
    }

    let is_privileged = is_admin_username(&username);
    let user = AuthUser {
        id: Uuid::new_v4().to_string(),
        username,
        display_name,
        avatar_color: avatar_color.clone(),
        avatar_url: None,
        status_text: None,
        created_at_ms: now_ms(),
        is_privileged,
    };
    let salt = Uuid::new_v4().to_string();
    let password_hash = hash_password(&salt, &payload.password);

    auth.users.insert(
        key.clone(),
        StoredUser {
            user: user.clone(),
            salt,
            password_hash,
            bio: String::new(),
            status_text: String::new(),
            banner_color: avatar_color,
            favorite_movie: String::new(),
            avatar_url: None,
        },
    );
    let token = sign_token(&key, now_ms());
    auth.sessions.insert(token.clone(), key);
    auth.persist();

    (
        StatusCode::OK,
        Json(AuthResponse {
            token,
            user,
            is_privileged,
        }),
    )
        .into_response()
}

async fn login_handler(
    State(state): State<AppState>,
    Json(payload): Json<LoginRequest>,
) -> Response {
    let key = payload.username.trim().to_ascii_lowercase();
    if key.is_empty() || payload.password.is_empty() {
        return json_error(StatusCode::UNAUTHORIZED, "Неверный логин или пароль");
    }

    let mut auth = state.auth.write().await;
    if !auth.check_rate_limit(&format!("login:{key}"), now_ms()) {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            "Слишком много попыток входа. Подождите минуту.",
        );
    }
    let verified_user = match auth.users.get(&key) {
        Some(stored) => {
            let computed = hash_password(&stored.salt, &payload.password);
            if constant_time_eq(computed.as_bytes(), stored.password_hash.as_bytes()) {
                let mut u = stored.user.clone();
                u.is_privileged = is_admin_username(&u.username);
                Some(u)
            } else {
                None
            }
        }
        None => None,
    };

    let Some(user) = verified_user else {
        return json_error(StatusCode::UNAUTHORIZED, "Неверный логин или пароль");
    };

    let is_privileged = user.is_privileged;
    let token = sign_token(&key, now_ms());
    auth.sessions.insert(token.clone(), key);

    (
        StatusCode::OK,
        Json(AuthResponse {
            token,
            user,
            is_privileged,
        }),
    )
        .into_response()
}

async fn me_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminTokenQuery>,
) -> Response {
    let Some(token) = resolve_token_from_query_or_header(query.token.as_deref(), &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let auth = state.auth.read().await;
    let user = resolve_authenticated_user(&auth, &token)
        .and_then(|user_key| auth.users.get(&user_key))
        .map(|stored| {
            let mut u = stored.user.clone();
            if u.avatar_url.is_none() {
                u.avatar_url = stored.avatar_url.clone();
            }
            u.is_privileged = is_admin_username(&u.username);
            u
        });

    match user {
        Some(u) => (StatusCode::OK, Json(u)).into_response(),
        None => json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна"),
    }
}

async fn update_profile_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<UpdateProfileRequest>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let validated_avatar_url = match payload.avatar_url {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Some(None)
            } else if trimmed.len() > MAX_AVATAR_URL_BYTES {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Размер аватара не должен превышать 500 КБ",
                );
            } else if !trimmed.starts_with("data:image/") && !trimmed.starts_with("https://") {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Аватар должен быть data:image/ или https:// ссылкой",
                );
            } else {
                Some(Some(trimmed.to_string()))
            }
        }
    };

    let validated_status_text = match payload.status_text {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Some(None)
            } else if trimmed.chars().count() > MAX_STATUS_TEXT_CHARS {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Статус не должен превышать 80 символов",
                );
            } else {
                Some(Some(trimmed.to_string()))
            }
        }
    };

    let (updated_user, friend_keys) = {
        let mut auth = state.auth.write().await;
        let Some(user_key) =
            resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
        else {
            return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
        };
        let user_key = user_key.to_ascii_lowercase();

        let stored = auth.users.entry(user_key.clone()).or_insert_with(|| {
            let is_privileged = is_admin_username(&user_key);
            StoredUser {
                user: AuthUser {
                    id: Uuid::new_v4().to_string(),
                    username: user_key.clone(),
                    display_name: user_key.clone(),
                    avatar_color: "#e11d48".to_string(),
                    avatar_url: None,
                    status_text: None,
                    created_at_ms: now_ms(),
                    is_privileged,
                },
                salt: Uuid::new_v4().to_string(),
                password_hash: String::new(),
                bio: String::new(),
                status_text: String::new(),
                banner_color: "#e11d48".to_string(),
                favorite_movie: String::new(),
                avatar_url: None,
            }
        });
        if let Some(dn) = payload
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            stored.user.display_name = dn.chars().take(40).collect();
        }
        if let Some(color) = payload
            .avatar_color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            stored.user.avatar_color = color.chars().take(32).collect();
        }
        if let Some(avatar_opt) = validated_avatar_url {
            stored.user.avatar_url = avatar_opt.clone();
            stored.avatar_url = avatar_opt;
        }
        if let Some(status_opt) = validated_status_text {
            stored.status_text = status_opt.clone().unwrap_or_default();
            stored.user.status_text = status_opt;
        }
        let mut u = stored.user.clone();
        u.is_privileged = is_admin_username(&u.username);
        let friend_keys = auth.friends.get(&user_key).cloned().unwrap_or_default();
        auth.persist();
        (u, friend_keys)
    };

    for friend_key in friend_keys {
        push_user_event(
            &state,
            &friend_key,
            serde_json::json!({ "type": "friend_update" }),
        )
        .await;
    }

    (StatusCode::OK, Json(updated_user)).into_response()
}

fn build_user_profile_response(
    stored: &StoredUser,
    leaderboard: &HashMap<String, Vec<LeaderboardEntry>>,
    online: bool,
) -> UserProfileResponse {
    let mut best_scores: HashMap<String, u64> = HashMap::new();
    for (game, entries) in leaderboard {
        if let Some(entry) = entries
            .iter()
            .find(|e| e.username.eq_ignore_ascii_case(&stored.user.username))
        {
            best_scores.insert(game.clone(), entry.score);
        }
    }

    let mut badges: Vec<String> = Vec::new();
    if is_admin_username(&stored.user.username) {
        badges.push("creator".to_string());
    }
    if !best_scores.is_empty() {
        badges.push("gamer".to_string());
    }
    if best_scores.values().any(|&score| score >= 1000) {
        badges.push("champion".to_string());
    }
    if !stored.favorite_movie.trim().is_empty() {
        badges.push("cinephile".to_string());
    }

    let avatar_url = stored
        .avatar_url
        .clone()
        .or_else(|| stored.user.avatar_url.clone());
    let status_text = if !stored.status_text.is_empty() {
        stored.status_text.clone()
    } else {
        stored.user.status_text.clone().unwrap_or_default()
    };
    let banner_color = if !stored.banner_color.is_empty() {
        stored.banner_color.clone()
    } else {
        stored.user.avatar_color.clone()
    };

    UserProfileResponse {
        username: stored.user.username.clone(),
        display_name: stored.user.display_name.clone(),
        avatar_color: stored.user.avatar_color.clone(),
        avatar_url,
        bio: stored.bio.clone(),
        status_text,
        banner_color,
        favorite_movie: stored.favorite_movie.clone(),
        badges,
        best_scores,
        online,
    }
}

async fn get_profile_handler(
    State(state): State<AppState>,
    Path(username): Path<String>,
) -> Response {
    let key = username.trim().to_lowercase();
    if key.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Укажите логин пользователя");
    }

    let (stored, has_session) = {
        let auth = state.auth.read().await;
        let found = auth.users.get(&key).cloned().or_else(|| {
            auth.users
                .values()
                .find(|u| u.user.display_name.trim().to_lowercase() == key)
                .cloned()
        });
        let has_session = found.as_ref().is_some_and(|s| {
            let uname_low = s.user.username.to_ascii_lowercase();
            auth.sessions
                .values()
                .any(|u| u.eq_ignore_ascii_case(&uname_low))
        });
        (found, has_session)
    };
    let Some(stored) = stored else {
        return json_error(StatusCode::NOT_FOUND, "Пользователь не найден");
    };

    let user_key_lower = stored.user.username.to_ascii_lowercase();
    let display_lower = stored.user.display_name.trim().to_lowercase();
    let has_socket = {
        let sockets = state.user_sockets.read().await;
        sockets.get(&user_key_lower).is_some_and(|v| !v.is_empty())
    };
    let in_room = if has_socket || has_session {
        false
    } else {
        let rooms = state.rooms.read().await;
        rooms.values().any(|room| {
            room.peers.values().any(|p| {
                let nick_low = p.info.nickname.trim().to_lowercase();
                nick_low == user_key_lower || nick_low == display_lower
            })
        })
    };
    let online = has_socket || has_session || in_room;

    let lb = state.leaderboard.read().await;
    let profile = build_user_profile_response(&stored, &lb, online);
    (StatusCode::OK, Json(profile)).into_response()
}

async fn save_profile_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SaveProfileRequest>,
) -> Response {
    let Some(token) = resolve_token_from_body_or_header(&payload.token, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let validated_avatar_url = match payload.avatar_url {
        None => None,
        Some(None) => Some(None),
        Some(Some(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Some(None)
            } else if trimmed.len() > MAX_AVATAR_URL_BYTES {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Размер аватара не должен превышать 500 КБ",
                );
            } else if !trimmed.starts_with("data:image/") && !trimmed.starts_with("https://") {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "Аватар должен быть data:image/ или https:// ссылкой",
                );
            } else {
                Some(Some(trimmed.to_string()))
            }
        }
    };

    if let Some(ref bio) = payload.bio {
        if bio.trim().chars().count() > MAX_BIO_CHARS {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Описание профиля не должно превышать 240 символов",
            );
        }
    }

    if let Some(ref status_text) = payload.status_text {
        if status_text.trim().chars().count() > MAX_STATUS_TEXT_CHARS {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Статус не должен превышать 80 символов",
            );
        }
    }

    let (updated_stored, friend_keys) = {
        let mut auth = state.auth.write().await;
        let Some(user_key) =
            resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
        else {
            return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
        };
        let user_key = user_key.to_ascii_lowercase();

        let stored = auth.users.entry(user_key.clone()).or_insert_with(|| {
            let is_privileged = is_admin_username(&user_key);
            StoredUser {
                user: AuthUser {
                    id: Uuid::new_v4().to_string(),
                    username: user_key.clone(),
                    display_name: user_key.clone(),
                    avatar_color: "#e11d48".to_string(),
                    avatar_url: None,
                    status_text: None,
                    created_at_ms: now_ms(),
                    is_privileged,
                },
                salt: Uuid::new_v4().to_string(),
                password_hash: String::new(),
                bio: String::new(),
                status_text: String::new(),
                banner_color: "#e11d48".to_string(),
                favorite_movie: String::new(),
                avatar_url: None,
            }
        });

        if let Some(dn) = payload
            .display_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            stored.user.display_name = dn.chars().take(40).collect();
        }
        if let Some(color) = payload
            .avatar_color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            stored.user.avatar_color = color.chars().take(32).collect();
        }
        if let Some(avatar_opt) = validated_avatar_url {
            stored.avatar_url = avatar_opt.clone();
            stored.user.avatar_url = avatar_opt;
        }
        if let Some(bio) = payload.bio {
            stored.bio = bio.trim().chars().take(MAX_BIO_CHARS).collect();
        }
        if let Some(status) = payload.status_text {
            let trimmed = status.trim().chars().take(MAX_STATUS_TEXT_CHARS).collect::<String>();
            stored.status_text = trimmed.clone();
            stored.user.status_text = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            };
        }
        if let Some(banner) = payload
            .banner_color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            stored.banner_color = banner.chars().take(32).collect();
        }
        if let Some(movie) = payload.favorite_movie {
            stored.favorite_movie = movie.trim().chars().take(MAX_FAVORITE_MOVIE_CHARS).collect();
        }

        let snapshot = stored.clone();
        let friend_keys = auth.friends.get(&user_key).cloned().unwrap_or_default();
        auth.persist();
        (snapshot, friend_keys)
    };

    for friend_key in friend_keys {
        push_user_event(
            &state,
            &friend_key,
            serde_json::json!({ "type": "friend_update" }),
        )
        .await;
    }

    let lb = state.leaderboard.read().await;
    let profile = build_user_profile_response(&updated_stored, &lb, true);
    (StatusCode::OK, Json(profile)).into_response()
}

async fn call_signal_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<CallSignalRequest>,
) -> Response {
    let Some(token) = resolve_token_from_body_or_header(&payload.token, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let raw_target = payload.to_username.trim();
    let (current_key, from_username, from_display_name, from_avatar_color, target_key) = {
        let auth = state.auth.read().await;
        let Some(key) = resolve_authenticated_user(&auth, &token)
            .or_else(|| verify_signed_token(&token))
        else {
            return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
        };
        let key = key.to_ascii_lowercase();
        let (from_u, from_d, from_c) = if let Some(stored) = auth.users.get(&key) {
            (
                stored.user.username.clone(),
                stored.user.display_name.clone(),
                stored.user.avatar_color.clone(),
            )
        } else {
            (key.clone(), key.clone(), "#f43f5e".to_string())
        };

        let target_lower = raw_target.to_ascii_lowercase();
        let resolved_target = if target_lower.is_empty() {
            String::new()
        } else if auth.users.contains_key(&target_lower) {
            target_lower
        } else if let Some((k, _)) = auth.users.iter().find(|(_, stored)| {
            stored.user.username.eq_ignore_ascii_case(raw_target)
                || stored.user.display_name.eq_ignore_ascii_case(raw_target)
        }) {
            k.clone()
        } else {
            target_lower
        };

        (key, from_u, from_d, from_c, resolved_target)
    };

    let action = payload.action.trim().to_ascii_lowercase();
    let clean_room_id = payload.room_id.trim().to_string();
    let now = now_ms();

    let mut calls = state.incoming_calls.write().await;

    // Prune expired calls globally
    calls.retain(|_, list| {
        list.retain(|c| now.saturating_sub(c.created_at) < INCOMING_CALL_TTL_MS);
        !list.is_empty()
    });

    match action.as_str() {
        "ring" => {
            if target_key.is_empty() || clean_room_id.is_empty() {
                return json_error(StatusCode::BAD_REQUEST, "Укажите получателя и код комнаты");
            }
            if target_key == current_key {
                return json_error(StatusCode::BAD_REQUEST, "Нельзя позвонить самому себе");
            }

            let entry = calls.entry(target_key.clone()).or_default();
            entry.retain(|c| !c.from_username.eq_ignore_ascii_case(&from_username));
            let call = IncomingCall {
                id: Uuid::new_v4().to_string(),
                from_username,
                from_display_name,
                from_avatar_color,
                room_id: clean_room_id,
                created_at: now,
            };
            entry.push(call.clone());
            drop(calls);

            push_user_event(
                &state,
                &target_key,
                serde_json::json!({
                    "type": "incoming_call",
                    "call": call,
                }),
            )
            .await;

            (
                StatusCode::OK,
                Json(serde_json::json!({ "ok": true, "call": call })),
            )
                .into_response()
        }
        "accept" | "decline" => {
            let mut ended_call_id: Option<String> = None;
            if let Some(list) = calls.get_mut(&current_key) {
                list.retain(|c| {
                    let match_user =
                        !target_key.is_empty() && c.from_username.eq_ignore_ascii_case(&target_key);
                    let match_room = !clean_room_id.is_empty() && c.room_id.eq_ignore_ascii_case(&clean_room_id);
                    if match_user || match_room {
                        if ended_call_id.is_none() {
                            ended_call_id = Some(c.id.clone());
                        }
                        false
                    } else {
                        true
                    }
                });
                if list.is_empty() {
                    calls.remove(&current_key);
                }
            }
            if !target_key.is_empty() {
                if let Some(list) = calls.get_mut(&target_key) {
                    list.retain(|c| {
                        let match_user = c.from_username.eq_ignore_ascii_case(&current_key);
                        let match_room = !clean_room_id.is_empty() && c.room_id.eq_ignore_ascii_case(&clean_room_id);
                        if match_user || match_room {
                            if ended_call_id.is_none() {
                                ended_call_id = Some(c.id.clone());
                            }
                            false
                        } else {
                            true
                        }
                    });
                    if list.is_empty() {
                        calls.remove(&target_key);
                    }
                }
            }
            drop(calls);

            let event = serde_json::json!({
                "type": "call_ended",
                "call_id": ended_call_id.unwrap_or_default(),
                "room_id": clean_room_id,
                "action": action,
            });
            push_user_event(&state, &current_key, event.clone()).await;
            if !target_key.is_empty() && target_key != current_key {
                push_user_event(&state, &target_key, event).await;
            }

            (
                StatusCode::OK,
                Json(serde_json::json!({ "ok": true, "action": action })),
            )
                .into_response()
        }
        _ => json_error(
            StatusCode::BAD_REQUEST,
            "Неизвестное действие звонка (ожидается ring, accept или decline)",
        ),
    }
}

async fn notifications_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminTokenQuery>,
) -> Response {
    let Some(token) = resolve_token_from_query_or_header(query.token.as_deref(), &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let now = now_ms();
    let (current_key, recent_dms) = {
        let auth = state.auth.read().await;
        let Some(key) = resolve_authenticated_user(&auth, &token)
            .or_else(|| verify_signed_token(&token))
        else {
            return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
        };
        let key = key.to_ascii_lowercase();

        let mut dms: Vec<NotificationDmItem> = auth
            .direct_messages
            .values()
            .flat_map(|q| q.iter())
            .filter(|m| {
                m.to_username.eq_ignore_ascii_case(&key)
                    && !m.hidden_for.iter().any(|u| u.eq_ignore_ascii_case(&key))
                    && now.saturating_sub(m.timestamp_ms) <= RECENT_DM_WINDOW_MS
            })
            .map(|m| {
                let sender_key = m.from_username.to_ascii_lowercase();
                let (from_display_name, from_avatar_color) = auth
                    .users
                    .get(&sender_key)
                    .map(|u| (u.user.display_name.clone(), u.user.avatar_color.clone()))
                    .unwrap_or_else(|| (m.from_username.clone(), "#f43f5e".to_string()));
                NotificationDmItem {
                    id: m.id.clone(),
                    from_username: m.from_username.clone(),
                    from_display_name,
                    from_avatar_color,
                    to_username: m.to_username.clone(),
                    text: m.text.clone(),
                    room_invite_code: m.room_invite_code.clone(),
                    room_invite_mode: m.room_invite_mode.clone(),
                    timestamp_ms: m.timestamp_ms,
                }
            })
            .collect();
        dms.sort_by_key(|m| m.timestamp_ms);
        (key, dms)
    };

    let incoming_calls = {
        let mut calls = state.incoming_calls.write().await;
        if let Some(list) = calls.get_mut(&current_key) {
            list.retain(|c| now.saturating_sub(c.created_at) < INCOMING_CALL_TTL_MS);
            let active = list.clone();
            if list.is_empty() {
                calls.remove(&current_key);
            }
            active
        } else {
            Vec::new()
        }
    };

    (
        StatusCode::OK,
        Json(NotificationsResponse {
            incoming_calls,
            recent_dms,
        }),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
struct PlaylistQuery {
    url: String,
}

fn parse_spotify_collection_url(url: &str) -> Option<(&'static str, String)> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !host.contains("open.spotify.com") {
        return None;
    }
    let segments: Vec<&str> = parsed
        .path_segments()?
        .filter(|s| !s.is_empty())
        .collect();
    for pair in segments.windows(2) {
        let kind = match pair[0].to_ascii_lowercase().as_str() {
            "playlist" => "playlist",
            "album" => "album",
            _ => continue,
        };
        let id = pair[1].trim();
        if !id.is_empty() {
            return Some((kind, id.to_string()));
        }
    }
    None
}

fn is_yandex_music_collection_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    (host.contains("music.yandex.ru") || host.contains("music.yandex.com"))
        && (path.contains("/playlists/") || (path.contains("/album/") && !path.contains("/track/")))
}

fn find_json_array_by_key<'a>(
    value: &'a serde_json::Value,
    target_key: &str,
) -> Option<&'a Vec<serde_json::Value>> {
    match value {
        serde_json::Value::Object(map) => {
            if let Some(serde_json::Value::Array(arr)) = map.get(target_key) {
                if !arr.is_empty() {
                    return Some(arr);
                }
            }
            for child in map.values() {
                if let Some(found) = find_json_array_by_key(child, target_key) {
                    return Some(found);
                }
            }
            None
        }
        serde_json::Value::Array(arr) => {
            for child in arr {
                if let Some(found) = find_json_array_by_key(child, target_key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_og_image(html: &str) -> Option<String> {
    let re1 = Regex::new(
        r#"(?i)<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']"#,
    )
    .ok()?;
    if let Some(caps) = re1.captures(html) {
        let val = caps[1].trim();
        if !val.is_empty() {
            return Some(val.to_string());
        }
    }
    let re2 = Regex::new(
        r#"(?i)<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']"#,
    )
    .ok()?;
    if let Some(caps) = re2.captures(html) {
        let val = caps[1].trim();
        if !val.is_empty() {
            return Some(val.to_string());
        }
    }
    None
}

pub fn extract_spotify_playlist_tracks(html: &str, original_url: &str) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let cover = extract_og_image(html);

    if let Ok(re) =
        Regex::new(r#"(?is)<script[^>]+id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#)
    {
        if let Some(caps) = re.captures(html) {
            if let Some(raw_json) = caps.get(1) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(raw_json.as_str()) {
                    if let Some(track_list) = find_json_array_by_key(&value, "trackList") {
                        for track in track_list.iter().take(100) {
                            let Some(title) = track
                                .get("title")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            else {
                                continue;
                            };
                            let subtitle = track
                                .get("subtitle")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string);
                            let duration_sec = track
                                .get("duration")
                                .and_then(|v| v.as_f64())
                                .map(|ms| if ms > 1000.0 { ms / 1000.0 } else { ms });
                            let url = match subtitle.as_deref() {
                                Some(sub) => format!("lazy:ytsearch1:{sub} {title}"),
                                None => format!("lazy:ytsearch1:{title}"),
                            };
                            items.push(MediaItem {
                                id: Uuid::new_v4().to_string(),
                                url,
                                original_url: original_url.to_string(),
                                title: title.to_string(),
                                artist: subtitle,
                                thumbnail: cover.clone(),
                                duration_sec,
                                source_type: MediaSourceType::Direct,
                                qualities: Vec::new(),
                                needs_proxy: false,
                            });
                        }
                        if !items.is_empty() {
                            return items;
                        }
                    }
                }
            }
        }
    }

    if let Ok(re) = Regex::new(
        r#""title"\s*:\s*"([^"\\]{1,160})"\s*,\s*"subtitle"\s*:\s*"([^"\\]{1,160})""#,
    ) {
        for caps in re.captures_iter(html).take(100) {
            let title = caps[1].trim();
            let subtitle = caps[2].trim();
            if title.is_empty() {
                continue;
            }
            let url = if subtitle.is_empty() {
                format!("lazy:ytsearch1:{title}")
            } else {
                format!("lazy:ytsearch1:{subtitle} {title}")
            };
            items.push(MediaItem {
                id: Uuid::new_v4().to_string(),
                url,
                original_url: original_url.to_string(),
                title: title.to_string(),
                artist: if subtitle.is_empty() {
                    None
                } else {
                    Some(subtitle.to_string())
                },
                thumbnail: cover.clone(),
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            });
        }
    }

    items
}

pub fn extract_yandex_playlist_tracks(html: &str, original_url: &str) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let cover = extract_og_image(html);

    if let Ok(re) = Regex::new(
        r#"(?is)<script[^>]+type=["']application/ld\+json["'][^>]*>(.*?)</script>"#,
    ) {
        for caps in re.captures_iter(html) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&caps[1]) {
                if let Some(tracks) = find_json_array_by_key(&val, "track")
                    .or_else(|| find_json_array_by_key(&val, "itemListElement"))
                {
                    for entry in tracks.iter().take(100) {
                        let node = entry.get("item").unwrap_or(entry);
                        let Some(title) = node
                            .get("name")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        let artist = node
                            .get("byArtist")
                            .and_then(|a| {
                                a.get("name")
                                    .and_then(|n| n.as_str())
                                    .or_else(|| {
                                        a.as_array()
                                            .and_then(|arr| arr.first())
                                            .and_then(|first| first.get("name"))
                                            .and_then(|n| n.as_str())
                                    })
                            })
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        let url = match artist.as_deref() {
                            Some(a) => format!("lazy:ytsearch1:{a} {title}"),
                            None => format!("lazy:ytsearch1:{title}"),
                        };
                        items.push(MediaItem {
                            id: Uuid::new_v4().to_string(),
                            url,
                            original_url: original_url.to_string(),
                            title: title.to_string(),
                            artist,
                            thumbnail: cover.clone(),
                            duration_sec: None,
                            source_type: MediaSourceType::Direct,
                            qualities: Vec::new(),
                            needs_proxy: false,
                        });
                    }
                    if !items.is_empty() {
                        return items;
                    }
                }
            }
        }
    }

    if let Ok(re) = Regex::new(
        r#""title"\s*:\s*"([^"\\]{1,160})"[^\{\[\]]{0,300}"artists"\s*:\s*\[\s*\{[^\}]*?"name"\s*:\s*"([^"\\]{1,120})""#,
    ) {
        for caps in re.captures_iter(html).take(100) {
            let title = caps[1].trim();
            let artist = caps[2].trim();
            if title.is_empty() {
                continue;
            }
            let url = if artist.is_empty() {
                format!("lazy:ytsearch1:{title}")
            } else {
                format!("lazy:ytsearch1:{artist} {title}")
            };
            items.push(MediaItem {
                id: Uuid::new_v4().to_string(),
                url,
                original_url: original_url.to_string(),
                title: title.to_string(),
                artist: if artist.is_empty() {
                    None
                } else {
                    Some(artist.to_string())
                },
                thumbnail: cover.clone(),
                duration_sec: None,
                source_type: MediaSourceType::Direct,
                qualities: Vec::new(),
                needs_proxy: false,
            });
        }
    }

    items
}

async fn playlist_handler(
    State(state): State<AppState>,
    Query(params): Query<PlaylistQuery>,
) -> Response {
    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Параметр url обязателен");
    }

    if let Some((kind, id)) = parse_spotify_collection_url(raw_url) {
        let embed_url = format!("https://open.spotify.com/embed/{kind}/{id}");
        let html = match state.playlist_client.get(&embed_url).send().await {
            Ok(resp) => match resp.text().await {
                Ok(text) => text,
                Err(err) => {
                    return json_error(
                        StatusCode::BAD_GATEWAY,
                        &format!("Не удалось прочитать ответ Spotify: {err}"),
                    );
                }
            },
            Err(err) => {
                return json_error(
                    StatusCode::BAD_GATEWAY,
                    &format!("Не удалось загрузить Spotify embed: {err}"),
                );
            }
        };

        let items = extract_spotify_playlist_tracks(&html, raw_url);
        return (
            StatusCode::OK,
            Json(PlaylistResolveResponse {
                items,
                resolved_via: "cloud-spotify".to_string(),
            }),
        )
            .into_response();
    }

    if is_yandex_music_collection_url(raw_url) {
        let html = match state.playlist_client.get(raw_url).send().await {
            Ok(resp) => match resp.text().await {
                Ok(text) => text,
                Err(err) => {
                    return json_error(
                        StatusCode::BAD_GATEWAY,
                        &format!("Не удалось прочитать ответ Яндекс Музыки: {err}"),
                    );
                }
            },
            Err(err) => {
                return json_error(
                    StatusCode::BAD_GATEWAY,
                    &format!("Не удалось загрузить Яндекс Музыку: {err}"),
                );
            }
        };

        let items = extract_yandex_playlist_tracks(&html, raw_url);
        return (
            StatusCode::OK,
            Json(PlaylistResolveResponse {
                items,
                resolved_via: "cloud-yandex".to_string(),
            }),
        )
            .into_response();
    }

    json_error(
        StatusCode::BAD_REQUEST,
        "Поддерживаются только плейлисты и альбомы Spotify и Яндекс Музыки",
    )
}

async fn friends_overview_handler(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let active_room_nicks: HashSet<String> = {
        let rooms = state.rooms.read().await;
        rooms
            .values()
            .flat_map(|room| room.peers.values())
            .map(|p| p.info.nickname.to_ascii_lowercase())
            .collect()
    };

    let active_ws_users: HashSet<String> = {
        let sockets = state.user_sockets.read().await;
        sockets
            .iter()
            .filter(|(_, list)| !list.is_empty())
            .map(|(k, _)| k.clone())
            .collect()
    };

    let auth = state.auth.read().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let active_session_keys: HashSet<&str> = auth.sessions.values().map(String::as_str).collect();

    let friends: Vec<FriendSummary> = auth
        .friends
        .get(&current_key)
        .into_iter()
        .flatten()
        .map(|friend_key| {
            if let Some(stored) = auth.users.get(friend_key) {
                let key = stored.user.username.to_ascii_lowercase();
                let display_low = stored.user.display_name.to_ascii_lowercase();
                let online = active_ws_users.contains(&key)
                    || active_session_keys.contains(key.as_str())
                    || active_room_nicks.contains(&key)
                    || active_room_nicks.contains(&display_low);
                FriendSummary {
                    username: stored.user.username.clone(),
                    display_name: stored.user.display_name.clone(),
                    avatar_color: stored.user.avatar_color.clone(),
                    avatar_url: stored
                        .avatar_url
                        .clone()
                        .or_else(|| stored.user.avatar_url.clone()),
                    status_text: stored.user.status_text.clone().or_else(|| {
                        if stored.status_text.trim().is_empty() {
                            None
                        } else {
                            Some(stored.status_text.clone())
                        }
                    }),
                    online,
                }
            } else {
                let online = active_ws_users.contains(friend_key)
                    || active_room_nicks.contains(friend_key);
                FriendSummary {
                    username: friend_key.clone(),
                    display_name: friend_key.clone(),
                    avatar_color: "#FF4D4D".to_string(),
                    avatar_url: None,
                    status_text: None,
                    online,
                }
            }
        })
        .collect();

    let incoming: Vec<FriendRequestItem> = auth
        .friend_requests
        .iter()
        .filter(|req| req.to_username.eq_ignore_ascii_case(&current_key))
        .cloned()
        .collect();

    let outgoing: Vec<FriendRequestItem> = auth
        .friend_requests
        .iter()
        .filter(|req| req.from_username.eq_ignore_ascii_case(&current_key))
        .cloned()
        .collect();

    (
        StatusCode::OK,
        Json(FriendsOverviewResponse {
            friends,
            incoming,
            outgoing,
        }),
    )
        .into_response()
}

fn add_mutual_friendship(friends: &mut HashMap<String, Vec<String>>, a_key: &str, b_key: &str) {
    let a_list = friends.entry(a_key.to_string()).or_default();
    if !a_list.iter().any(|u| u == b_key) {
        a_list.push(b_key.to_string());
    }
    let b_list = friends.entry(b_key.to_string()).or_default();
    if !b_list.iter().any(|u| u == a_key) {
        b_list.push(a_key.to_string());
    }
}

async fn friend_request_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<FriendUsernameRequest>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let raw_target = payload.username.trim();
    if raw_target.chars().count() < 2 {
        return json_error(StatusCode::BAD_REQUEST, "Укажите логин пользователя");
    }
    let raw_target_lower = raw_target.to_lowercase();
    let raw_target_ascii = raw_target.to_ascii_lowercase();

    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };
    let current_key = current_key.to_ascii_lowercase();

    let (target_key, to_username) = if let Some(stored) = auth.users.get(&raw_target_ascii) {
        (
            stored.user.username.to_ascii_lowercase(),
            stored.user.username.clone(),
        )
    } else if let Some(stored) = auth
        .users
        .values()
        .find(|u| u.user.display_name.trim().to_lowercase() == raw_target_lower)
    {
        (
            stored.user.username.to_ascii_lowercase(),
            stored.user.username.clone(),
        )
    } else {
        (raw_target_ascii, raw_target.to_string())
    };

    if target_key == current_key {
        return json_error(StatusCode::BAD_REQUEST, "Нельзя добавить себя в друзья");
    }

    let (from_username, from_display_name, from_avatar_color, from_avatar_url) =
        if let Some(stored) = auth.users.get(&current_key) {
            (
                stored.user.username.clone(),
                stored.user.display_name.clone(),
                stored.user.avatar_color.clone(),
                stored
                    .avatar_url
                    .clone()
                    .or_else(|| stored.user.avatar_url.clone()),
            )
        } else {
            (
                current_key.clone(),
                current_key.clone(),
                "#f43f5e".to_string(),
                None,
            )
        };

    let already_friends = auth
        .friends
        .get(&current_key)
        .map(|list| list.iter().any(|u| u == &target_key))
        .unwrap_or(false);
    if already_friends {
        return json_error(StatusCode::CONFLICT, "Вы уже друзья");
    }

    // If reverse friend request exists, auto-accept
    if let Some(pos) = auth.friend_requests.iter().position(|req| {
        req.from_username.eq_ignore_ascii_case(&target_key)
            && req.to_username.eq_ignore_ascii_case(&current_key)
    }) {
        auth.friend_requests.remove(pos);
        add_mutual_friendship(&mut auth.friends, &current_key, &target_key);
        auth.persist_social();
        drop(auth);
        push_user_event(&state, &target_key, serde_json::json!({ "type": "friend_update" })).await;
        return (StatusCode::OK, Json(serde_json::json!({ "status": "accepted" }))).into_response();
    }

    // Idempotent check for duplicate outgoing request
    let already_sent = auth.friend_requests.iter().any(|req| {
        req.from_username.eq_ignore_ascii_case(&current_key)
            && req.to_username.eq_ignore_ascii_case(&target_key)
    });
    if !already_sent {
        auth.friend_requests.push(FriendRequestItem {
            id: Uuid::new_v4().to_string(),
            from_username,
            from_display_name,
            from_avatar_color,
            from_avatar_url,
            to_username,
            created_at_ms: now_ms(),
        });
        auth.persist_social();
    }
    drop(auth);
    push_user_event(&state, &target_key, serde_json::json!({ "type": "friend_update" })).await;

    (StatusCode::OK, Json(serde_json::json!({ "status": "sent" }))).into_response()
}

async fn friend_accept_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<FriendRequestIdPayload>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let Some(pos) = auth
        .friend_requests
        .iter()
        .position(|req| req.id == payload.request_id)
    else {
        return json_error(StatusCode::NOT_FOUND, "Заявка в друзья не найдена");
    };

    if !auth.friend_requests[pos]
        .to_username
        .eq_ignore_ascii_case(&current_key)
    {
        return json_error(StatusCode::FORBIDDEN, "Нет прав для принятия этой заявки");
    }

    let req = auth.friend_requests.remove(pos);
    let from_key = req.from_username.to_ascii_lowercase();
    add_mutual_friendship(&mut auth.friends, &current_key, &from_key);
    auth.persist_social();
    drop(auth);
    push_user_event(&state, &from_key, serde_json::json!({ "type": "friend_update" })).await;

    (StatusCode::OK, Json(serde_json::json!({ "status": "accepted" }))).into_response()
}

async fn friend_decline_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<FriendRequestIdPayload>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let Some(pos) = auth.friend_requests.iter().position(|req| {
        req.id == payload.request_id
            && (req.to_username.eq_ignore_ascii_case(&current_key)
                || req.from_username.eq_ignore_ascii_case(&current_key))
    }) else {
        return json_error(StatusCode::NOT_FOUND, "Заявка в друзья не найдена");
    };

    auth.friend_requests.remove(pos);
    auth.persist_social();

    (StatusCode::OK, Json(serde_json::json!({ "status": "declined" }))).into_response()
}

async fn friend_remove_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<FriendUsernameRequest>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let target_key = payload.username.trim().to_ascii_lowercase();
    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    if let Some(list) = auth.friends.get_mut(&current_key) {
        list.retain(|u| u != &target_key);
    }
    if let Some(list) = auth.friends.get_mut(&target_key) {
        list.retain(|u| u != &current_key);
    }
    auth.persist_social();
    drop(auth);
    push_user_event(&state, &target_key, serde_json::json!({ "type": "friend_update" })).await;

    (StatusCode::OK, Json(serde_json::json!({ "status": "removed" }))).into_response()
}

async fn get_dm_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let target_key = username.trim().to_ascii_lowercase();
    let auth = state.auth.read().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let pair = dm_pair_key(&current_key, &target_key);

    let messages: Vec<DirectMessageItem> = auth
        .direct_messages
        .get(&pair)
        .map(|q| {
            q.iter()
                .filter(|m| {
                    !m.hidden_for
                        .iter()
                        .any(|u| u.eq_ignore_ascii_case(&current_key))
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default();

    (StatusCode::OK, Json(messages)).into_response()
}

async fn send_dm_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(username): Path<String>,
    Json(payload): Json<SendDmRequest>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let clean_text = payload.text.trim().to_string();
    if clean_text.chars().count() > 1000 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Сообщение не должно превышать 1000 символов",
        );
    }
    let clean_invite_code = payload
        .room_invite_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>());
    if clean_text.is_empty() && clean_invite_code.is_none() {
        return json_error(StatusCode::BAD_REQUEST, "Сообщение не может быть пустым");
    }

    let target_key = username.trim().to_ascii_lowercase();
    if target_key.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Укажите получателя");
    }
    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let (from_username, from_display_name, from_avatar_color) =
        if let Some(stored) = auth.users.get(&current_key) {
            (
                stored.user.username.clone(),
                stored.user.display_name.clone(),
                stored.user.avatar_color.clone(),
            )
        } else {
            (current_key.clone(), current_key.clone(), "#f43f5e".to_string())
        };
    let to_username = auth
        .users
        .get(&target_key)
        .map(|s| s.user.username.clone())
        .unwrap_or_else(|| username.trim().to_string());

    let item = DirectMessageItem {
        id: Uuid::new_v4().to_string(),
        from_username,
        to_username,
        text: clean_text,
        room_invite_code: clean_invite_code,
        room_invite_mode: payload.room_invite_mode,
        timestamp_ms: now_ms(),
        hidden_for: Vec::new(),
    };

    let pair = dm_pair_key(&current_key, &target_key);
    let queue = auth.direct_messages.entry(pair).or_default();
    queue.push_back(item.clone());
    while queue.len() > MAX_DM_PER_PAIR {
        queue.pop_front();
    }
    auth.persist_social();
    drop(auth);

    let event = serde_json::json!({
        "type": "dm_received",
        "message": item,
        "from_display_name": from_display_name,
        "from_avatar_color": from_avatar_color,
    });
    push_user_event(&state, &target_key, event.clone()).await;
    if target_key != current_key {
        push_user_event(&state, &current_key, event).await;
    }

    (StatusCode::OK, Json(item)).into_response()
}

#[derive(Debug, Deserialize)]
struct DeleteDmQuery {
    scope: Option<String>,
}

async fn delete_dm_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((username, message_id)): Path<(String, String)>,
    Query(query): Query<DeleteDmQuery>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let scope = match query
        .scope
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("me") => "me",
        _ => "all",
    };

    let target_key = username.trim().to_ascii_lowercase();
    let trimmed_id = message_id.trim();
    if trimmed_id.is_empty() {
        return json_error(StatusCode::NOT_FOUND, "Сообщение не найдено");
    }

    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let pair = dm_pair_key(&current_key, &target_key);
    let Some(queue) = auth.direct_messages.get_mut(&pair) else {
        return json_error(StatusCode::NOT_FOUND, "Сообщение не найдено");
    };

    let Some(pos) = queue.iter().position(|m| m.id == trimmed_id) else {
        return json_error(StatusCode::NOT_FOUND, "Сообщение не найдено");
    };

    if scope == "me" {
        if !queue[pos]
            .hidden_for
            .iter()
            .any(|u| u.eq_ignore_ascii_case(&current_key))
        {
            queue[pos].hidden_for.push(current_key.clone());
        }
        auth.persist_social();
        drop(auth);

        let event = serde_json::json!({
            "type": "dm_deleted",
            "from_username": current_key,
            "to_username": target_key,
            "message_id": trimmed_id,
            "scope": "me",
        });
        push_user_event(&state, &current_key, event).await;

        return (
            StatusCode::OK,
            Json(serde_json::json!({ "deleted": true, "scope": "me" })),
        )
            .into_response();
    }

    if !queue[pos].from_username.eq_ignore_ascii_case(&current_key) {
        return json_error(StatusCode::FORBIDDEN, "Можно удалять только свои сообщения");
    }

    queue.remove(pos);
    auth.persist_social();
    drop(auth);

    let event = serde_json::json!({
        "type": "dm_deleted",
        "from_username": current_key,
        "to_username": target_key,
        "message_id": trimmed_id,
        "scope": "all",
    });
    push_user_event(&state, &target_key, event.clone()).await;
    if target_key != current_key {
        push_user_event(&state, &current_key, event).await;
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({ "deleted": true, "scope": "all" })),
    )
        .into_response()
}

async fn social_sync_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SocialSyncRequest>,
) -> Response {
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let mut auth = state.auth.write().await;
    let Some(current_key) =
        resolve_authenticated_user(&auth, &token).or_else(|| verify_signed_token(&token))
    else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    for friend_username in payload.friends.into_iter().take(100) {
        let friend_key = friend_username.trim().to_ascii_lowercase();
        if friend_key.is_empty() || friend_key == current_key {
            continue;
        }
        add_mutual_friendship(&mut auth.friends, &current_key, &friend_key);
    }

    let mut touched_pairs: HashSet<String> = HashSet::new();
    for msg in payload.messages.into_iter().take(500) {
        let from_key = msg.from_username.trim().to_ascii_lowercase();
        let to_key = msg.to_username.trim().to_ascii_lowercase();
        if msg.id.trim().is_empty() || from_key.is_empty() || to_key.is_empty() {
            continue;
        }
        if from_key != current_key && to_key != current_key {
            continue;
        }
        let pair = dm_pair_key(&from_key, &to_key);
        let queue = auth.direct_messages.entry(pair.clone()).or_default();
        if !queue.iter().any(|existing| existing.id == msg.id) {
            queue.push_back(msg);
            touched_pairs.insert(pair);
        }
    }

    for pair in touched_pairs {
        if let Some(queue) = auth.direct_messages.get_mut(&pair) {
            queue.make_contiguous().sort_by_key(|m| m.timestamp_ms);
            while queue.len() > MAX_DM_PER_PAIR {
                queue.pop_front();
            }
        }
    }

    auth.persist_social();

    (StatusCode::OK, Json(serde_json::json!({ "synced": true }))).into_response()
}

#[derive(Debug, Deserialize)]
struct AudioStreamQuery {
    q: String,
}

fn normalize_audio_stream_target(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let clean = trimmed.strip_prefix("lazy:").unwrap_or(trimmed).trim();
    if clean.is_empty() || clean.chars().count() > 512 {
        return None;
    }
    let lower = clean.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ytsearch")
    {
        Some(clean.to_string())
    } else {
        Some(format!("ytsearch1:{clean}"))
    }
}

async fn run_yt_dlp_get_url(target: &str, extra_args: &[&str]) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new("yt-dlp");
    #[cfg(windows)]
    {
        cmd.creation_flags(0x0800_0000);
    }
    cmd.arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--no-check-certificate")
        .arg("-f")
        .arg("bestaudio[protocol=https][ext=mp3]/bestaudio[protocol=https][ext=m4a]/bestaudio[protocol=https]/bestaudio/best")
        .args(extra_args)
        .arg("-g")
        .arg(target);

    let output = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "yt-dlp timed out after 15s".to_string())?
        .map_err(|e| format!("Failed to execute yt-dlp: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("yt-dlp failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("http://") || line.starts_with("https://"))
        .map(str::to_string)
        .ok_or_else(|| "yt-dlp did not return a playable audio URL".to_string())
}

async fn resolve_upstream_audio_url(target: &str) -> Result<String, String> {
    let lower = target.to_ascii_lowercase();
    if let Some(query) = target
        .strip_prefix("ytsearch1:")
        .or_else(|| target.strip_prefix("YTSEARCH1:"))
        .or_else(|| target.strip_prefix("scsearch1:"))
    {
        let clean_q = query.trim();
        let sc_target = format!("scsearch1:{clean_q}");
        if let Ok(url) = run_yt_dlp_get_url(&sc_target, &[]).await {
            return Ok(url);
        }
        let yt_target = format!("ytsearch1:{clean_q}");
        return run_yt_dlp_get_url(
            &yt_target,
            &["--extractor-args", "youtube:player_client=tv_embedded,android_vr"],
        )
        .await;
    }

    if lower.contains("youtube.com") || lower.contains("youtu.be") {
        return run_yt_dlp_get_url(
            target,
            &["--extractor-args", "youtube:player_client=tv_embedded,android_vr"],
        )
        .await;
    }

    run_yt_dlp_get_url(target, &[]).await
}

fn parse_byte_range(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let trimmed = range_header.trim();
    let spec = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))?;
    let first_range = spec.split(',').next()?.trim();
    let (start_str, end_str) = first_range.split_once('-')?;

    if start_str.is_empty() {
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        total_len - 1
    } else {
        let parsed_end: u64 = end_str.trim().parse().ok()?;
        parsed_end.min(total_len - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn prune_audio_cache_dir(cache_dir: PathBuf, max_files: usize) {
    let Ok(mut entries) = tokio::fs::read_dir(&cache_dir).await else {
        return;
    };
    let mut mp3_files: Vec<(PathBuf, SystemTime)> = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        let is_mp3 = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
        if !is_mp3 {
            continue;
        }
        if let Ok(meta) = entry.metadata().await {
            if meta.is_file() {
                let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                mp3_files.push((path, modified));
            }
        }
    }
    if mp3_files.len() <= max_files {
        return;
    }
    mp3_files.sort_by_key(|(_, modified)| *modified);
    let to_remove = mp3_files.len() - max_files;
    for (path, _) in mp3_files.into_iter().take(to_remove) {
        let _ = tokio::fs::remove_file(path).await;
    }
}

async fn serve_cached_audio_file(path: &PathBuf, req_headers: &HeaderMap) -> Option<Response> {
    let meta = tokio::fs::metadata(path).await.ok()?;
    if !meta.is_file() || meta.len() <= AUDIO_DISK_CACHE_MIN_SERVE_BYTES {
        return None;
    }
    let total_len = meta.len();
    let mut file = tokio::fs::File::open(path).await.ok()?;

    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    if let Some(range_val) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_byte_range(range_val, total_len) else {
            return Some(
                Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
                    .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response()),
            );
        };

        if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return None;
        }
        let chunk_len = end - start + 1;
        let reader = file.take(chunk_len);
        let stream = futures_util::stream::try_unfold(reader, |mut r| async move {
            let mut buf = vec![0u8; 32 * 1024];
            match r.read(&mut buf).await {
                Ok(0) => Ok(None),
                Ok(n) => {
                    buf.truncate(n);
                    Ok(Some((buf, r)))
                }
                Err(e) => Err(e),
            }
        });

        return Some(
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, "audio/mpeg")
                .header(header::CONTENT_LENGTH, chunk_len.to_string())
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total_len}"),
                )
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
                .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        );
    }

    let stream = futures_util::stream::try_unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 32 * 1024];
        match f.read(&mut buf).await {
            Ok(0) => Ok(None),
            Ok(n) => {
                buf.truncate(n);
                Ok(Some((buf, f)))
            }
            Err(e) => Err(e),
        }
    });

    Some(
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "audio/mpeg")
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .body(Body::from_stream(stream))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
    )
}

async fn audio_stream_handler(
    State(state): State<AppState>,
    Query(params): Query<AudioStreamQuery>,
    req_headers: HeaderMap,
) -> Response {
    let Some(target) = normalize_audio_stream_target(&params.q) else {
        return json_error(StatusCode::BAD_REQUEST, "Параметр q обязателен (до 512 символов)");
    };

    let cache_hash = sha256_hex(&target.to_ascii_lowercase());
    let cache_dir = PathBuf::from(AUDIO_DISK_CACHE_DIR);
    let _ = tokio::fs::create_dir_all(&cache_dir).await;
    let cached_file_path = cache_dir.join(format!("{cache_hash}.mp3"));

    if let Some(cached_resp) = serve_cached_audio_file(&cached_file_path, &req_headers).await {
        return cached_resp;
    }

    let now = now_ms();
    let cached_url = {
        let cache = state.audio_cache.read().await;
        cache.get(&target).and_then(|(url, cached_at)| {
            if now.saturating_sub(*cached_at) < AUDIO_CACHE_TTL_MS {
                Some(url.clone())
            } else {
                None
            }
        })
    };

    let upstream_url = match cached_url {
        Some(url) => url,
        None => match resolve_upstream_audio_url(&target).await {
            Ok(resolved) => {
                let mut cache = state.audio_cache.write().await;
                if cache.len() >= MAX_AUDIO_CACHE_ENTRIES {
                    cache.retain(|_, (_, ts)| now.saturating_sub(*ts) < AUDIO_CACHE_TTL_MS);
                }
                cache.insert(target.clone(), (resolved.clone(), now));
                resolved
            }
            Err(err) => {
                warn!("Cloud audio-stream yt-dlp resolution failed for {target}: {err}");
                return (StatusCode::BAD_GATEWAY, err).into_response();
            }
        },
    };

    let parsed_url = match Url::parse(&upstream_url) {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" => u,
        _ => {
            return (StatusCode::BAD_GATEWAY, "Invalid upstream audio URL").into_response();
        }
    };

    if let Err(reason) = validate_proxy_target(&parsed_url).await {
        return (StatusCode::FORBIDDEN, reason).into_response();
    }

    // If upstream is an HLS .m3u8 stream (e.g. SoundCloud hls_aac_160k), remux/transcode live to MP3 via ffmpeg
    // while simultaneously writing to SSD cache for instant future playback & seeking.
    if parsed_url.path().to_ascii_lowercase().contains(".m3u8")
        || upstream_url.to_ascii_lowercase().contains(".m3u8")
    {
        let mut ff = tokio::process::Command::new("ffmpeg");
        #[cfg(windows)]
        {
            ff.creation_flags(0x0800_0000);
        }
        ff.arg("-loglevel")
            .arg("error")
            .arg("-i")
            .arg(&upstream_url)
            .arg("-vn")
            .arg("-c:a")
            .arg("libmp3lame")
            .arg("-b:a")
            .arg("128k")
            .arg("-f")
            .arg("mp3")
            .arg("pipe:1")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);

        match ff.spawn() {
            Ok(mut child) => {
                if let Some(stdout) = child.stdout.take() {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let tmp_path = cache_dir
                        .join(format!("{cache_hash}.{}.mp3.tmp", Uuid::new_v4().simple()));
                    let tmp_file = tokio::fs::File::create(&tmp_path).await.ok();
                    let tmp_guard = tmp_file.as_ref().map(|_| TempFileGuard::new(tmp_path.clone()));
                    let final_path = cached_file_path.clone();
                    let dir_for_prune = cache_dir.clone();

                    let reader_stream = futures_util::stream::try_unfold(
                        (stdout, child, tmp_file, tmp_guard, tmp_path, final_path, dir_for_prune, 0u64),
                        |(mut out, mut proc_child, mut tf, mut guard, tpath, fpath, cdir, mut written)| async move {
                            let mut buf = vec![0u8; 16 * 1024];
                            match out.read(&mut buf).await {
                                Ok(0) => {
                                    if let Some(mut file) = tf.take() {
                                        let _ = file.flush().await;
                                        drop(file);
                                    }
                                    let exit_ok = proc_child
                                        .wait()
                                        .await
                                        .map(|s| s.success())
                                        .unwrap_or(false);
                                    if exit_ok && written > AUDIO_DISK_CACHE_MIN_COMMIT_BYTES {
                                        if tokio::fs::rename(&tpath, &fpath).await.is_ok() {
                                            if let Some(ref mut g) = guard {
                                                g.disarm();
                                            }
                                            tokio::spawn(prune_audio_cache_dir(
                                                cdir,
                                                AUDIO_DISK_CACHE_MAX_FILES,
                                            ));
                                        }
                                    }
                                    Ok(None)
                                }
                                Ok(n) => {
                                    buf.truncate(n);
                                    if let Some(ref mut file) = tf {
                                        if file.write_all(&buf).await.is_ok() {
                                            written = written.saturating_add(n as u64);
                                        } else {
                                            tf = None;
                                        }
                                    }
                                    Ok(Some((
                                        buf,
                                        (out, proc_child, tf, guard, tpath, fpath, cdir, written),
                                    )))
                                }
                                Err(e) => {
                                    let _ = proc_child.kill().await;
                                    Err(e)
                                }
                            }
                        },
                    );
                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "audio/mpeg")
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
                        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
                        .header(header::CACHE_CONTROL, "no-cache")
                        .body(Body::from_stream(reader_stream))
                        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                }
            }
            Err(err) => {
                warn!("ffmpeg transcode failed for HLS audio: {err}");
            }
        }
    }

    let has_range = req_headers.contains_key(header::RANGE);
    let mut upstream_req = state.audio_client.get(parsed_url);
    if let Some(range) = req_headers.get(header::RANGE) {
        upstream_req = upstream_req.header(header::RANGE, range);
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Upstream audio request failed: {err}"),
            )
                .into_response();
        }
    };

    let status = upstream_resp.status();
    if status == StatusCode::FORBIDDEN || status == StatusCode::GONE {
        let mut cache = state.audio_cache.write().await;
        cache.remove(&target);
    }

    let is_mp3_content = upstream_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("audio/mpeg"));

    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCEPT_RANGES, "bytes");

    if let Some(ct) = upstream_resp.headers().get(header::CONTENT_TYPE) {
        builder = builder.header(header::CONTENT_TYPE, ct);
    } else {
        builder = builder.header(header::CONTENT_TYPE, "audio/mp4");
    }

    for header_name in [header::CONTENT_LENGTH, header::CONTENT_RANGE] {
        if let Some(val) = upstream_resp.headers().get(&header_name) {
            builder = builder.header(header_name, val);
        }
    }

    if status == StatusCode::OK && !has_range && is_mp3_content {
        use tokio::io::AsyncWriteExt;
        let tmp_path = cache_dir.join(format!("{cache_hash}.{}.mp3.tmp", Uuid::new_v4().simple()));
        let tmp_file = tokio::fs::File::create(&tmp_path).await.ok();
        let tmp_guard = tmp_file.as_ref().map(|_| TempFileGuard::new(tmp_path.clone()));
        let upstream_stream = upstream_resp.bytes_stream();
        let tee_stream = futures_util::stream::try_unfold(
            (
                upstream_stream,
                tmp_file,
                tmp_guard,
                tmp_path,
                cached_file_path,
                cache_dir,
                0u64,
            ),
            |(mut st, mut tf, mut guard, tpath, fpath, cdir, mut written)| async move {
                match st.next().await {
                    Some(Ok(chunk)) => {
                        if let Some(ref mut file) = tf {
                            if file.write_all(&chunk).await.is_ok() {
                                written = written.saturating_add(chunk.len() as u64);
                            } else {
                                tf = None;
                            }
                        }
                        Ok(Some((
                            chunk,
                            (st, tf, guard, tpath, fpath, cdir, written),
                        )))
                    }
                    Some(Err(e)) => Err(e),
                    None => {
                        if let Some(mut file) = tf.take() {
                            let _ = file.flush().await;
                            drop(file);
                        }
                        if written > AUDIO_DISK_CACHE_MIN_COMMIT_BYTES {
                            if tokio::fs::rename(&tpath, &fpath).await.is_ok() {
                                if let Some(ref mut g) = guard {
                                    g.disarm();
                                }
                                tokio::spawn(prune_audio_cache_dir(
                                    cdir,
                                    AUDIO_DISK_CACHE_MAX_FILES,
                                ));
                            }
                        }
                        Ok(None)
                    }
                }
            },
        );
        return builder
            .body(Body::from_stream(tee_stream))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let stream = upstream_resp.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn rooms_handler(State(state): State<AppState>) -> Json<Vec<ActiveRoomSummary>> {
    let rooms = state.rooms.read().await;
    let mut list: Vec<ActiveRoomSummary> = rooms
        .iter()
        .filter(|(_, room)| room.is_public && !room.peers.is_empty())
        .map(|(room_id, room)| ActiveRoomSummary {
            room_id: room_id.clone(),
            mode: room.mode,
            peer_count: room.peers.len(),
            current_title: room.media.current.as_ref().map(|m| m.title.clone()),
        })
        .collect();

    list.sort_by(|a, b| {
        b.peer_count
            .cmp(&a.peer_count)
            .then_with(|| a.room_id.cmp(&b.room_id))
    });

    Json(list)
}

fn resolve_token_from_body_or_header(body_token: &str, headers: &HeaderMap) -> Option<String> {
    let trimmed = body_token.trim();
    if !trimmed.is_empty() {
        Some(trimmed.to_string())
    } else {
        extract_bearer_token(headers)
    }
}

fn resolve_token_from_query_or_header(
    query_token: Option<&str>,
    headers: &HeaderMap,
) -> Option<String> {
    query_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| extract_bearer_token(headers))
}

fn normalize_game_name(raw: &str) -> Option<String> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 32 {
        return None;
    }
    if !clean
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return None;
    }
    Some(clean)
}

fn sort_and_trim_leaderboard_entries(entries: &mut Vec<LeaderboardEntry>, limit: usize) {
    entries.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.updated_at.cmp(&b.updated_at))
            .then_with(|| a.username.cmp(&b.username))
    });
    if entries.len() > limit {
        entries.truncate(limit);
    }
}

fn build_leaderboard_snapshot(
    map: &HashMap<String, Vec<LeaderboardEntry>>,
    game_filter: Option<&str>,
) -> HashMap<String, Vec<LeaderboardEntry>> {
    let mut scores: HashMap<String, Vec<LeaderboardEntry>> = HashMap::new();
    if let Some(game) = game_filter {
        let mut entries = map.get(game).cloned().unwrap_or_default();
        sort_and_trim_leaderboard_entries(&mut entries, LEADERBOARD_TOP_LIMIT);
        scores.insert(game.to_string(), entries);
        return scores;
    }

    for game in DEFAULT_LEADERBOARD_GAMES {
        scores.insert(game.to_string(), Vec::new());
    }
    for (game, list) in map {
        let mut entries = list.clone();
        sort_and_trim_leaderboard_entries(&mut entries, LEADERBOARD_TOP_LIMIT);
        scores.insert(game.clone(), entries);
    }
    scores
}

async fn get_leaderboard_handler(
    State(state): State<AppState>,
    Query(query): Query<LeaderboardQuery>,
) -> Response {
    let game_filter = query
        .game
        .as_deref()
        .and_then(normalize_game_name);
    let lb = state.leaderboard.read().await;
    let scores = build_leaderboard_snapshot(&lb, game_filter.as_deref());
    (StatusCode::OK, Json(serde_json::json!({ "scores": scores }))).into_response()
}

async fn post_leaderboard_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SubmitLeaderboardRequest>,
) -> Response {
    let Some(token) = resolve_token_from_body_or_header(&payload.token, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };
    let Some(game) = normalize_game_name(&payload.game) else {
        return json_error(StatusCode::BAD_REQUEST, "Некорректное название игры");
    };

    let user = {
        let auth = state.auth.read().await;
        resolve_authenticated_user(&auth, &token)
            .and_then(|key| auth.users.get(&key))
            .map(|stored| stored.user.clone())
    };
    let Some(user) = user else {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    };

    let ts = now_ms();
    let updated_list = {
        let mut lb = state.leaderboard.write().await;
        let list = lb.entry(game.clone()).or_default();
        if let Some(existing) = list
            .iter_mut()
            .find(|e| e.username.eq_ignore_ascii_case(&user.username))
        {
            if payload.score > existing.score {
                existing.score = payload.score;
                existing.updated_at = ts;
            }
            existing.display_name = user.display_name.clone();
            existing.avatar_color = user.avatar_color.clone();
        } else {
            list.push(LeaderboardEntry {
                game: game.clone(),
                username: user.username.clone(),
                display_name: user.display_name.clone(),
                avatar_color: user.avatar_color.clone(),
                score: payload.score,
                updated_at: ts,
            });
        }
        sort_and_trim_leaderboard_entries(list, 100);
        let mut top = list.clone();
        top.truncate(LEADERBOARD_TOP_LIMIT);
        persist_leaderboard(&lb);
        top
    };

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "game": game,
            "entries": updated_list,
            "scores": { game: updated_list }
        })),
    )
        .into_response()
}

async fn sync_leaderboard_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<SyncLeaderboardRequest>,
) -> Response {
    let Some(token) = resolve_token_from_body_or_header(&payload.token, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let is_valid = {
        let auth = state.auth.read().await;
        resolve_authenticated_user(&auth, &token).is_some()
    };
    if !is_valid {
        return json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна");
    }

    let scores = {
        let mut lb = state.leaderboard.write().await;
        for mut entry in payload.entries.into_iter().take(200) {
            let Some(game) = normalize_game_name(&entry.game) else {
                continue;
            };
            let username = entry.username.trim().to_string();
            if username.is_empty() || entry.score == 0 {
                continue;
            }
            entry.game = game.clone();
            entry.username = username;
            if entry.display_name.trim().is_empty() {
                entry.display_name = entry.username.clone();
            }
            if entry.avatar_color.trim().is_empty() {
                entry.avatar_color = "#f43f5e".to_string();
            }
            let list = lb.entry(game).or_default();
            if let Some(existing) = list
                .iter_mut()
                .find(|e| e.username.eq_ignore_ascii_case(&entry.username))
            {
                if entry.score > existing.score {
                    existing.score = entry.score;
                    existing.updated_at = entry.updated_at.max(existing.updated_at);
                    existing.display_name = entry.display_name;
                    existing.avatar_color = entry.avatar_color;
                }
            } else {
                list.push(entry);
            }
        }

        for list in lb.values_mut() {
            sort_and_trim_leaderboard_entries(list, 100);
        }
        persist_leaderboard(&lb);
        build_leaderboard_snapshot(&lb, None)
    };

    (
        StatusCode::OK,
        Json(serde_json::json!({ "ok": true, "scores": scores })),
    )
        .into_response()
}

async fn verify_admin_token(state: &AppState, token: Option<String>) -> Result<String, Response> {
    let Some(token) = token else {
        return Err(json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация"));
    };
    let auth = state.auth.read().await;
    let Some(user_key) = resolve_authenticated_user(&auth, &token) else {
        return Err(json_error(
            StatusCode::UNAUTHORIZED,
            "Сессия истекла или недействительна",
        ));
    };
    if !is_admin_username(&user_key) {
        return Err(json_error(
            StatusCode::FORBIDDEN,
            "Доступ запрещён: требуются права администратора",
        ));
    }
    Ok(user_key)
}

async fn get_ads_handler(State(state): State<AppState>) -> Json<AdBanner> {
    let ad = state.ad_banner.read().await.clone();
    Json(ad)
}

async fn admin_set_ads_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<AdminAdRequest>,
) -> Response {
    let token = resolve_token_from_body_or_header(&payload.token, &headers);
    if let Err(resp) = verify_admin_token(&state, token).await {
        return resp;
    }

    let mut ad = payload.ad;
    ad.updated_at = now_ms();
    {
        let mut guard = state.ad_banner.write().await;
        *guard = ad.clone();
        persist_ad_banner(&guard);
    }

    (StatusCode::OK, Json(serde_json::json!({ "ok": true, "ad": ad }))).into_response()
}

async fn admin_broadcast_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<AdminBroadcastRequest>,
) -> Response {
    let token = resolve_token_from_body_or_header(&payload.token, &headers);
    let admin_key = match verify_admin_token(&state, token).await {
        Ok(key) => key,
        Err(resp) => return resp,
    };

    let text = payload.text.trim().to_string();
    if text.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Текст объявления не может быть пустым");
    }

    let sender_name = {
        let auth = state.auth.read().await;
        auth.users
            .get(&admin_key)
            .map(|s| s.user.display_name.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Администрация".to_string())
    };

    let announcement = ServerMessage::GlobalAnnouncement {
        text,
        from: sender_name,
    };

    let (rooms_notified, peers_notified) = {
        let rooms = state.rooms.read().await;
        let mut peer_count = 0usize;
        for room in rooms.values() {
            peer_count += room.peers.len();
            room.broadcast(&announcement, None);
        }
        (rooms.len(), peer_count)
    };

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "ok": true,
            "rooms_notified": rooms_notified,
            "peers_notified": peers_notified
        })),
    )
        .into_response()
}

async fn admin_stats_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AdminTokenQuery>,
) -> Response {
    let token = resolve_token_from_query_or_header(query.token.as_deref(), &headers);
    if let Err(resp) = verify_admin_token(&state, token).await {
        return resp;
    }

    let total_users = state.auth.read().await.users.len();
    let rooms = state.rooms.read().await;
    let mut online_peers = 0usize;
    let mut room_list: Vec<AdminRoomSummary> = rooms
        .iter()
        .map(|(room_id, room)| {
            let count = room.peers.len();
            online_peers += count;
            AdminRoomSummary {
                room_id: room_id.clone(),
                name: room_id.clone(),
                mode: room.mode,
                peer_count: count,
                is_private: !room.is_public,
            }
        })
        .collect();
    room_list.sort_by(|a, b| {
        b.peer_count
            .cmp(&a.peer_count)
            .then_with(|| a.room_id.cmp(&b.room_id))
    });

    let stats = AdminStatsResponse {
        online_peers,
        total_users,
        active_rooms: room_list.len(),
        rooms: room_list,
    };

    (StatusCode::OK, Json(stats)).into_response()
}

async fn admin_delete_room_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(room_id): Path<String>,
    Query(query): Query<AdminTokenQuery>,
) -> Response {
    let token = resolve_token_from_query_or_header(query.token.as_deref(), &headers);
    if let Err(resp) = verify_admin_token(&state, token).await {
        return resp;
    }

    let removed = {
        let mut rooms = state.rooms.write().await;
        if let Some(room) = rooms.remove(&room_id) {
            room.broadcast(
                &ServerMessage::RoomClosed {
                    reason: "Комната закрыта администратором".to_string(),
                },
                None,
            );
            true
        } else {
            false
        }
    };

    (
        StatusCode::OK,
        Json(serde_json::json!({ "ok": true, "removed": removed })),
    )
        .into_response()
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn rewrites_m3u8_relative_and_absolute_urls() {
        let playlist = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:6.0,\nseg01.ts\nhttps://cdn.example.com/seg02.ts\n";
        let base = Url::parse("https://stream.example.com/live/master.m3u8").unwrap();
        let rewritten = rewrite_m3u8_playlist(playlist, &base, Some("https://cinema.example.com"));
        assert!(rewritten.contains("/proxy?url=https%3A%2F%2Fstream.example.com%2Flive%2Fkey.bin"));
        assert!(rewritten.contains("/proxy?url=https%3A%2F%2Fstream.example.com%2Flive%2Fseg01.ts"));
        assert!(rewritten.contains("/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg02.ts"));
        assert!(rewritten.contains("&referer=https%3A%2F%2Fcinema.example.com"));
    }

    #[test]
    fn extracts_cloud_spotify_and_yandex_playlists() {
        let spotify_html = r#"
            <html>
                <head><meta property="og:image" content="https://i.scdn.co/image/cover.jpg"></head>
                <body>
                    <script id="__NEXT_DATA__" type="application/json">
                    {
                        "props": {
                            "pageProps": {
                                "state": {
                                    "data": {
                                        "entity": {
                                            "trackList": [
                                                {"title": "Midnight City", "subtitle": "M83", "duration": 243000}
                                            ]
                                        }
                                    }
                                }
                            }
                        }
                    }
                    </script>
                </body>
            </html>
        "#;
        let sp = extract_spotify_playlist_tracks(
            spotify_html,
            "https://open.spotify.com/playlist/abc123",
        );
        assert_eq!(sp.len(), 1);
        assert_eq!(sp[0].url, "lazy:ytsearch1:M83 Midnight City");
        assert_eq!(sp[0].artist.as_deref(), Some("M83"));

        let yandex_html = r#"
            <html>
                <body>
                    <script type="application/ld+json">
                    {
                        "@type": "MusicPlaylist",
                        "track": [
                            {"name": "Группа крови", "byArtist": {"name": "Кино"}}
                        ]
                    }
                    </script>
                </body>
            </html>
        "#;
        let ym = extract_yandex_playlist_tracks(
            yandex_html,
            "https://music.yandex.ru/users/test/playlists/1000",
        );
        assert_eq!(ym.len(), 1);
        assert_eq!(ym[0].title, "Группа крови");
        assert_eq!(ym[0].url, "lazy:ytsearch1:Кино Группа крови");
    }

    #[test]
    fn signed_token_round_trip_and_tamper_rejection() {
        let issued_ms = 1_700_000_000_123u64;
        let token = sign_token("Alice_01", issued_ms);
        assert!(token.starts_with("v1.alice_01.1700000000123."));
        assert_eq!(
            verify_signed_token(&token).as_deref(),
            Some("alice_01")
        );

        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 4);

        // Tampered username
        let tampered_user = format!("v1.bob_01.{}.{}", parts[2], parts[3]);
        assert!(verify_signed_token(&tampered_user).is_none());

        // Tampered timestamp
        let tampered_ts = format!("v1.{}.{}.{}", parts[1], issued_ms + 1, parts[3]);
        assert!(verify_signed_token(&tampered_ts).is_none());

        // Tampered signature
        let bad_sig_char = if parts[3].ends_with('a') { 'b' } else { 'a' };
        let tampered_sig = format!(
            "v1.{}.{}.{}{}",
            parts[1],
            parts[2],
            &parts[3][..parts[3].len() - 1],
            bad_sig_char
        );
        assert!(verify_signed_token(&tampered_sig).is_none());

        // Wrong version / malformed tokens
        assert!(verify_signed_token(&format!("v2.{}.{}.{}", parts[1], parts[2], parts[3])).is_none());
        assert!(verify_signed_token(&format!("{token}.extra")).is_none());
        assert!(verify_signed_token("invalid-token").is_none());
        assert!(verify_signed_token("").is_none());

        // Verify resolve_authenticated_user survives empty in-memory sessions (restart fallback)
        let mut store = AuthStore {
            users: HashMap::new(),
            sessions: HashMap::new(),
            rate_limits: HashMap::new(),
            friends: HashMap::new(),
            friend_requests: Vec::new(),
            direct_messages: HashMap::new(),
            storage_path: None,
            social_storage_path: None,
        };
        assert!(resolve_authenticated_user(&store, &token).is_none());

        store.users.insert(
            "alice_01".to_string(),
            StoredUser {
                user: AuthUser {
                    id: "u1".to_string(),
                    username: "Alice_01".to_string(),
                    display_name: "Alice".to_string(),
                    avatar_color: "#e11d48".to_string(),
                    avatar_url: None,
                    status_text: None,
                    created_at_ms: issued_ms,
                    is_privileged: false,
                },
                salt: "s".to_string(),
                password_hash: "h".to_string(),
                bio: String::new(),
                status_text: String::new(),
                banner_color: String::new(),
                favorite_movie: String::new(),
                avatar_url: None,
            },
        );
        assert_eq!(
            resolve_authenticated_user(&store, &token).as_deref(),
            Some("alice_01")
        );
    }

    #[test]
    fn normalizes_audio_stream_targets() {
        assert_eq!(normalize_audio_stream_target("   "), None);
        assert_eq!(
            normalize_audio_stream_target("D'Angello & Francis Blade"),
            Some("ytsearch1:D'Angello & Francis Blade".to_string())
        );
        assert_eq!(
            normalize_audio_stream_target("lazy:ytsearch1:Miyagi Minor"),
            Some("ytsearch1:Miyagi Minor".to_string())
        );
        assert_eq!(
            normalize_audio_stream_target("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("https://www.youtube.com/watch?v=dQw4w9WgXcQ".to_string())
        );
        assert_eq!(
            normalize_audio_stream_target("ytsearch1:Кино Группа крови"),
            Some("ytsearch1:Кино Группа крови".to_string())
        );
    }

    #[tokio::test]
    async fn call_signal_and_notifications_work_after_cold_restart_with_signed_tokens() {
        let server = start_embedded_server(0)
            .await
            .expect("embedded server should start");
        let base_url = format!("http://127.0.0.1:{}", server.port);
        let client = reqwest::Client::new();

        // Simulate cold restart: users are NOT in auth.users, only cryptographically signed tokens exist.
        let caller_token = sign_token("Yukoi", now_ms());
        let callee_token = sign_token("HABEICM", now_ms());

        // Ring with mixed-case target username
        let ring_res = client
            .post(format!("{base_url}/api/call/signal"))
            .json(&serde_json::json!({
                "token": caller_token,
                "to_username": "HABEICM",
                "action": "ring",
                "room_id": "CALL42"
            }))
            .send()
            .await
            .expect("ring request should succeed");
        assert_eq!(ring_res.status(), StatusCode::OK);

        // Callee polls notifications with their signed token (lowercase key lookup)
        let notif_res = client
            .get(format!("{base_url}/api/notifications"))
            .header("Authorization", format!("Bearer {callee_token}"))
            .send()
            .await
            .expect("notifications request should succeed");
        assert_eq!(notif_res.status(), StatusCode::OK);

        let body: NotificationsResponse = notif_res
            .json()
            .await
            .expect("notifications JSON should parse");
        assert_eq!(body.incoming_calls.len(), 1);
        assert_eq!(body.incoming_calls[0].from_username, "yukoi");
        assert_eq!(body.incoming_calls[0].from_avatar_color, "#f43f5e");
        assert_eq!(body.incoming_calls[0].room_id, "CALL42");
    }

    #[test]
    fn parses_http_byte_ranges_correctly() {
        assert_eq!(parse_byte_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_byte_range("bytes=500-9999", 1000), Some((500, 999)));
        assert_eq!(parse_byte_range("bytes=-200", 1000), Some((800, 999)));
        assert_eq!(parse_byte_range("bytes=-2000", 1000), Some((0, 999)));
        assert_eq!(parse_byte_range("bytes=1000-1001", 1000), None);
        assert_eq!(parse_byte_range("bytes=500-400", 1000), None);
        assert_eq!(parse_byte_range("bytes=-0", 1000), None);
        assert_eq!(parse_byte_range("items=0-10", 1000), None);
        assert_eq!(parse_byte_range("bytes=0-0", 0), None);
    }

    #[test]
    fn direct_message_deserializes_without_hidden_for() {
        let legacy_json = r#"{
            "id": "m1",
            "from_username": "alice",
            "to_username": "bob",
            "text": "hello",
            "room_invite_code": null,
            "room_invite_mode": null,
            "timestamp_ms": 1700000000000
        }"#;
        let parsed: DirectMessageItem =
            serde_json::from_str(legacy_json).expect("legacy DM JSON should deserialize");
        assert!(parsed.hidden_for.is_empty());
    }

    #[tokio::test]
    async fn joining_call_room_clears_incoming_call_and_pushes_call_ended() {
        let server = start_embedded_server(0)
            .await
            .expect("embedded server should start");
        let base_url = format!("http://127.0.0.1:{}", server.port);
        let client = reqwest::Client::new();

        let suffix = &Uuid::new_v4().to_string()[..8];
        let alice_u = format!("alice_{suffix}");
        let bob_u = format!("bob_{suffix}");
        let bob_display = format!("Bobby Star {suffix}");

        let alice_auth: AuthResponse = client
            .post(format!("{base_url}/api/auth/register"))
            .json(&serde_json::json!({
                "username": alice_u,
                "password": "password123",
                "display_name": "Alice Wonder"
            }))
            .send()
            .await
            .expect("register alice")
            .json()
            .await
            .expect("parse alice auth");

        let bob_auth: AuthResponse = client
            .post(format!("{base_url}/api/auth/register"))
            .json(&serde_json::json!({
                "username": bob_u,
                "password": "password123",
                "display_name": bob_display
            }))
            .send()
            .await
            .expect("register bob")
            .json()
            .await
            .expect("parse bob auth");

        // Bob connects to /ws/user
        let user_ws_url = format!(
            "ws://127.0.0.1:{}/ws/user?token={}",
            server.port, bob_auth.token
        );
        let (mut bob_user_ws, _) = tokio_tungstenite::connect_async(&user_ws_url)
            .await
            .expect("bob user ws should connect");
        // Consume initial connected event
        let connected_frame = bob_user_ws
            .next()
            .await
            .expect("connected frame")
            .expect("ws ok");
        let connected_json: serde_json::Value =
            serde_json::from_str(&connected_frame.to_text().unwrap()).unwrap();
        assert_eq!(connected_json["type"], "connected");

        // Alice rings Bob by his display_name (different from username!)
        let ring_res = client
            .post(format!("{base_url}/api/call/signal"))
            .json(&serde_json::json!({
                "token": alice_auth.token,
                "to_username": bob_display,
                "action": "ring",
                "room_id": "CALL-9988"
            }))
            .send()
            .await
            .expect("ring request");
        assert_eq!(ring_res.status(), StatusCode::OK);

        // Bob immediately receives incoming_call over /ws/user
        let ring_frame = bob_user_ws
            .next()
            .await
            .expect("incoming_call frame")
            .expect("ws ok");
        let ring_json: serde_json::Value =
            serde_json::from_str(&ring_frame.to_text().unwrap()).unwrap();
        assert_eq!(ring_json["type"], "incoming_call");
        assert_eq!(ring_json["call"]["room_id"], "CALL-9988");

        // Bob joins CALL-9988 via room WebSocket using his display_name as nickname
        let room_ws_url = format!("ws://127.0.0.1:{}/ws", server.port);
        let (mut bob_room_ws, _) = tokio_tungstenite::connect_async(&room_ws_url)
            .await
            .expect("bob room ws should connect");
        let join_msg = ClientMessage::JoinRoom {
            room_id: "CALL-9988".to_string(),
            nickname: bob_display.clone(),
            avatar_color: "#f43f5e".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Lounge,
            is_public: false,
        };
        bob_room_ws
            .send(tokio_tungstenite::tungstenite::Message::Text(
                serde_json::to_string(&join_msg).unwrap(),
            ))
            .await
            .expect("send JoinRoom");

        // Bob immediately receives call_ended(action: "joined") on /ws/user
        let ended_frame = bob_user_ws
            .next()
            .await
            .expect("call_ended frame")
            .expect("ws ok");
        let ended_json: serde_json::Value =
            serde_json::from_str(&ended_frame.to_text().unwrap()).unwrap();
        assert_eq!(ended_json["type"], "call_ended");
        assert_eq!(ended_json["room_id"], "CALL-9988");
        assert_eq!(ended_json["action"], "joined");

        // And /api/notifications no longer has any active incoming calls for Bob
        let notif_res = client
            .get(format!("{base_url}/api/notifications"))
            .header("Authorization", format!("Bearer {}", bob_auth.token))
            .send()
            .await
            .expect("notifications request");
        assert_eq!(notif_res.status(), StatusCode::OK);
        let body: NotificationsResponse = notif_res.json().await.expect("parse notifications");
        assert!(
            body.incoming_calls.is_empty(),
            "incoming_calls should be cleared after joining CALL-9988"
        );
    }
}
