use std::{
    collections::{HashMap, VecDeque},
    net::{SocketAddr, UdpSocket},
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    body::Body,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use protocol::{
    ChatMessageItem, ClientMessage, MediaAction, MediaPlaybackState, PeerInfo, RoomMode,
    ServerMessage,
};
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
const MAX_WS_MESSAGE_BYTES: usize = 256 * 1024;
const AUTH_RATE_LIMIT_WINDOW_MS: u64 = 60_000;
const AUTH_RATE_LIMIT_MAX_ATTEMPTS: usize = 10;
const PASSWORD_HASH_ROUNDS: usize = 10_000;
const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_color: String,
    pub created_at_ms: u64,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: AuthUser,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveRoomSummary {
    pub room_id: String,
    pub mode: RoomMode,
    pub peer_count: usize,
    pub current_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredUser {
    user: AuthUser,
    salt: String,
    password_hash: String,
}

struct AuthStore {
    users: HashMap<String, StoredUser>,
    sessions: HashMap<String, String>,
    rate_limits: HashMap<String, VecDeque<u64>>,
    storage_path: Option<PathBuf>,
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

        Self {
            users,
            sessions: HashMap::new(),
            rate_limits: HashMap::new(),
            storage_path,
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
}

#[derive(Clone)]
struct AppState {
    rooms: Arc<RwLock<HashMap<String, Room>>>,
    auth: Arc<RwLock<AuthStore>>,
    http_client: reqwest::Client,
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

    let state = AppState {
        rooms: Arc::new(RwLock::new(HashMap::new())),
        auth: Arc::new(RwLock::new(AuthStore::load())),
        http_client,
    };

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/ws", get(ws_handler))
        .route("/proxy", get(proxy_handler))
        .route("/api/auth/register", post(register_handler))
        .route("/api/auth/login", post(login_handler))
        .route("/api/auth/me", get(me_handler))
        .route("/api/rooms", get(rooms_handler))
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

            let peer_info = PeerInfo {
                peer_id: peer_id.to_string(),
                nickname: clean_nick,
                avatar_color,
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
            *current_room_id = Some(clean_room);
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

                room.media.current = Some(item.clone());
                room.media.is_playing = autoplay;
                room.media.position_sec = 0.0;
                room.media.playback_rate = 1.0;
                room.media.updated_at_ms = ts;
                room.media.last_actor = Some(actor_nickname.clone());

                room.broadcast(
                    &ServerMessage::MediaLoaded {
                        item,
                        is_playing: autoplay,
                        position_sec: 0.0,
                        actor_nickname,
                        server_ts_ms: ts,
                    },
                    None,
                );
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
    }
}

async fn remove_peer_from_room(state: &AppState, room_id: &str, peer_id: &str) {
    let mut rooms = state.rooms.write().await;
    let should_remove_room = if let Some(room) = rooms.get_mut(room_id) {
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
    };

    if should_remove_room {
        rooms.remove(room_id);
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

fn resolve_users_file_path() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("VELVETSYNC_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join("velvetsync_users.json"));
        }
    }
    Some(std::env::temp_dir().join("velvetsync_users.json"))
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

    let user = AuthUser {
        id: Uuid::new_v4().to_string(),
        username,
        display_name,
        avatar_color,
        created_at_ms: now_ms(),
    };
    let salt = Uuid::new_v4().to_string();
    let password_hash = hash_password(&salt, &payload.password);

    auth.users.insert(
        key.clone(),
        StoredUser {
            user: user.clone(),
            salt,
            password_hash,
        },
    );
    let token = Uuid::new_v4().to_string();
    auth.sessions.insert(token.clone(), key);
    auth.persist();

    (StatusCode::OK, Json(AuthResponse { token, user })).into_response()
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
                Some(stored.user.clone())
            } else {
                None
            }
        }
        None => None,
    };

    let Some(user) = verified_user else {
        return json_error(StatusCode::UNAUTHORIZED, "Неверный логин или пароль");
    };

    let token = Uuid::new_v4().to_string();
    auth.sessions.insert(token.clone(), key);

    (StatusCode::OK, Json(AuthResponse { token, user })).into_response()
}

async fn me_handler(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(token) = token else {
        return json_error(StatusCode::UNAUTHORIZED, "Требуется авторизация");
    };

    let auth = state.auth.read().await;
    let user = auth
        .sessions
        .get(token)
        .and_then(|user_key| auth.users.get(user_key))
        .map(|stored| stored.user.clone());

    match user {
        Some(u) => (StatusCode::OK, Json(u)).into_response(),
        None => json_error(StatusCode::UNAUTHORIZED, "Сессия истекла или недействительна"),
    }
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
}
