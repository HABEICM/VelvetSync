use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use protocol::{
    ClientMessage, MediaAction, MediaItem, MediaSourceType, RoomMode, RtcSignalType, ServerMessage,
};
use sync_server::start_embedded_server;
use tokio::net::TcpStream;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

type WsClient = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn send_client(ws: &mut WsClient, msg: &ClientMessage) {
    let text = serde_json::to_string(msg).expect("serialize client message");
    ws.send(Message::Text(text))
        .await
        .expect("send websocket text");
}

async fn recv_server(ws: &mut WsClient) -> ServerMessage {
    let next = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("timed out waiting for server message")
        .expect("websocket stream ended")
        .expect("websocket frame error");

    match next {
        Message::Text(text) => serde_json::from_str(&text).expect("parse ServerMessage"),
        other => panic!("Expected text frame, got {other:?}"),
    }
}

fn sample_item() -> MediaItem {
    MediaItem {
        id: "vid-1".to_string(),
        url: "https://example.com/movie.mp4".to_string(),
        original_url: "https://example.com/watch/1".to_string(),
        title: "Test Movie".to_string(),
        artist: None,
        thumbnail: None,
        duration_sec: Some(600.0),
        source_type: MediaSourceType::Direct,
        qualities: Vec::new(),
        needs_proxy: false,
    }
}

#[tokio::test]
async fn room_sync_playback_and_rtc_signaling() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server on ephemeral port");
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);

    // Health check
    let health_resp = reqwest::get(format!("http://127.0.0.1:{}/health", server.port))
        .await
        .expect("health request");
    assert_eq!(health_resp.text().await.unwrap(), "ok");

    // Client A connects & joins room
    let (mut client_a, _) = connect_async(&ws_url).await.expect("connect client A");
    send_client(
        &mut client_a,
        &ClientMessage::JoinRoom {
            room_id: "MOVIE-NIGHT".to_string(),
            nickname: "Alice".to_string(),
            avatar_color: "#f43f5e".to_string(),
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;

    let peer_a_id = match recv_server(&mut client_a).await {
        ServerMessage::RoomState {
            self_peer_id,
            room_id,
            peers,
            ..
        } => {
            assert_eq!(room_id, "MOVIE-NIGHT");
            assert_eq!(peers.len(), 1);
            self_peer_id
        }
        other => panic!("Expected RoomState for A, got {other:?}"),
    };

    // Client B connects & joins same room
    let (mut client_b, _) = connect_async(&ws_url).await.expect("connect client B");
    send_client(
        &mut client_b,
        &ClientMessage::JoinRoom {
            room_id: "MOVIE-NIGHT".to_string(),
            nickname: "Bob".to_string(),
            avatar_color: "#3b82f6".to_string(),
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;

    let peer_b_id = match recv_server(&mut client_b).await {
        ServerMessage::RoomState {
            self_peer_id,
            peers,
            ..
        } => {
            assert_eq!(peers.len(), 2);
            self_peer_id
        }
        other => panic!("Expected RoomState for B, got {other:?}"),
    };

    // Client A receives PeerJoined for B
    match recv_server(&mut client_a).await {
        ServerMessage::PeerJoined { peer } => {
            assert_eq!(peer.peer_id, peer_b_id);
            assert_eq!(peer.nickname, "Bob");
        }
        other => panic!("Expected PeerJoined on A, got {other:?}"),
    }

    // Client A loads media with autoplay = true
    send_client(
        &mut client_a,
        &ClientMessage::MediaLoad {
            item: sample_item(),
            autoplay: true,
        },
    )
    .await;

    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::MediaLoaded {
                item,
                is_playing,
                actor_nickname,
                ..
            } => {
                assert_eq!(item.title, "Test Movie");
                assert!(is_playing);
                assert_eq!(actor_nickname, "Alice");
            }
            other => panic!("Expected MediaLoaded, got {other:?}"),
        }
    }

    // Client A pauses at 45.5 seconds with a reason
    send_client(
        &mut client_a,
        &ClientMessage::MediaControl {
            action: MediaAction::Pause,
            position_sec: 45.5,
            playback_rate: 1.0,
            client_ts_ms: 1700000000000,
            reason: Some("Налить чай".to_string()),
        },
    )
    .await;

    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::MediaSync {
                action,
                position_sec,
                is_playing,
                actor_nickname,
                reason,
                ..
            } => {
                assert_eq!(action, MediaAction::Pause);
                assert!((position_sec - 45.5).abs() < 0.001);
                assert!(!is_playing);
                assert_eq!(actor_nickname, "Alice");
                assert_eq!(reason.as_deref(), Some("Налить чай"));
            }
            other => panic!("Expected MediaSync(Pause), got {other:?}"),
        }
    }

    // Client B sends a reaction and both A & B receive it
    send_client(
        &mut client_b,
        &ClientMessage::SendReaction {
            emoji: "🍿".to_string(),
        },
    )
    .await;

    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::Reaction {
                peer_id,
                nickname,
                emoji,
            } => {
                assert_eq!(peer_id, peer_b_id);
                assert_eq!(nickname, "Bob");
                assert_eq!(emoji, "🍿");
            }
            other => panic!("Expected Reaction, got {other:?}"),
        }
    }

    // Client C joins later and receives accurate paused state
    let (mut client_c, _) = connect_async(&ws_url).await.expect("connect client C");
    send_client(
        &mut client_c,
        &ClientMessage::JoinRoom {
            room_id: "MOVIE-NIGHT".to_string(),
            nickname: "Charlie".to_string(),
            avatar_color: "#10b981".to_string(),
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;

    match recv_server(&mut client_c).await {
        ServerMessage::RoomState { peers, media, .. } => {
            assert_eq!(peers.len(), 3);
            assert!(!media.is_playing);
            assert!((media.position_sec - 45.5).abs() < 0.001);
            assert_eq!(
                media.current.as_ref().map(|m| m.title.as_str()),
                Some("Test Movie")
            );
        }
        other => panic!("Expected RoomState for C, got {other:?}"),
    }

    // Drain PeerJoined(Charlie) on A and B
    let _ = recv_server(&mut client_a).await;
    let _ = recv_server(&mut client_b).await;

    // Client A sends RTC Offer directly to Client B
    send_client(
        &mut client_a,
        &ClientMessage::RtcSignal {
            target_peer_id: peer_b_id.clone(),
            signal_type: RtcSignalType::Offer,
            payload: serde_json::json!({ "sdp": "v=0-test-offer" }),
        },
    )
    .await;

    match recv_server(&mut client_b).await {
        ServerMessage::RtcSignal {
            from_peer_id,
            signal_type,
            payload,
        } => {
            assert_eq!(from_peer_id, peer_a_id);
            assert_eq!(signal_type, RtcSignalType::Offer);
            assert_eq!(payload["sdp"], "v=0-test-offer");
        }
        other => panic!("Expected RtcSignal on B, got {other:?}"),
    }

    // Verify Ping -> Pong works
    send_client(
        &mut client_c,
        &ClientMessage::Ping {
            client_ts_ms: 123456,
        },
    )
    .await;
    match recv_server(&mut client_c).await {
        ServerMessage::Pong {
            client_ts_ms,
            server_ts_ms,
        } => {
            assert_eq!(client_ts_ms, 123456);
            assert!(server_ts_ms > 0);
        }
        other => panic!("Expected Pong on C, got {other:?}"),
    }

    server.shutdown();
}

#[tokio::test]
async fn auth_and_active_rooms_endpoints() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let username = format!("user_{suffix}");

    // 1. Register new user
    let reg_body = serde_json::json!({
        "username": username,
        "password": "secret123",
        "display_name": "Test Viewer",
        "avatar_color": "#8b5cf6"
    });
    let reg_resp = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(reg_body.to_string())
        .send()
        .await
        .expect("register request");
    assert_eq!(reg_resp.status().as_u16(), 200);
    let reg_data: sync_server::AuthResponse =
        serde_json::from_str(&reg_resp.text().await.unwrap()).expect("parse AuthResponse");
    assert_eq!(reg_data.user.username, username);
    assert_eq!(reg_data.user.display_name, "Test Viewer");
    assert!(!reg_data.token.is_empty());

    // 2. Duplicate registration (case-insensitive) -> 409
    let dup_body = serde_json::json!({
        "username": username.to_uppercase(),
        "password": "another_password"
    });
    let dup_resp = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(dup_body.to_string())
        .send()
        .await
        .expect("duplicate register request");
    assert_eq!(dup_resp.status().as_u16(), 409);

    // 3. Wrong password -> 401
    let bad_login = serde_json::json!({
        "username": username,
        "password": "wrong"
    });
    let bad_resp = http
        .post(format!("{base}/api/auth/login"))
        .header("content-type", "application/json")
        .body(bad_login.to_string())
        .send()
        .await
        .expect("bad login request");
    assert_eq!(bad_resp.status().as_u16(), 401);

    // 4. Valid login -> 200 + fresh token
    let login_body = serde_json::json!({
        "username": username.to_uppercase(),
        "password": "secret123"
    });
    let login_resp = http
        .post(format!("{base}/api/auth/login"))
        .header("content-type", "application/json")
        .body(login_body.to_string())
        .send()
        .await
        .expect("login request");
    assert_eq!(login_resp.status().as_u16(), 200);
    let login_data: sync_server::AuthResponse =
        serde_json::from_str(&login_resp.text().await.unwrap()).expect("parse login AuthResponse");
    assert_eq!(login_data.user.id, reg_data.user.id);

    // 5. GET /api/auth/me with valid Bearer token -> 200
    let me_resp = http
        .get(format!("{base}/api/auth/me"))
        .header("authorization", format!("Bearer {}", login_data.token))
        .send()
        .await
        .expect("me request");
    assert_eq!(me_resp.status().as_u16(), 200);
    let me_user: sync_server::AuthUser =
        serde_json::from_str(&me_resp.text().await.unwrap()).expect("parse AuthUser");
    assert_eq!(me_user.username, username);

    // 6. GET /api/auth/me with invalid token -> 401
    let unauth_resp = http
        .get(format!("{base}/api/auth/me"))
        .header("authorization", "Bearer invalid-token")
        .send()
        .await
        .expect("unauth me request");
    assert_eq!(unauth_resp.status().as_u16(), 401);

    // 7. Private room is hidden from GET /api/rooms, public room appears, CloseRoom deletes it
    let (mut private_client, _) = connect_async(&ws_url)
        .await
        .expect("connect private ws client");
    send_client(
        &mut private_client,
        &ClientMessage::JoinRoom {
            room_id: "PRIVATE-SECRET".to_string(),
            nickname: "Hidden Host".to_string(),
            avatar_color: "#ef4444".to_string(),
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;
    match recv_server(&mut private_client).await {
        ServerMessage::RoomState {
            is_public,
            host_peer_id,
            self_peer_id,
            ..
        } => {
            assert!(!is_public);
            assert_eq!(host_peer_id.as_deref(), Some(self_peer_id.as_str()));
        }
        other => panic!("Expected RoomState for private room, got {other:?}"),
    }

    let (mut client, _) = connect_async(&ws_url).await.expect("connect ws client");
    send_client(
        &mut client,
        &ClientMessage::JoinRoom {
            room_id: "PUBLIC-CINEMA".to_string(),
            nickname: "Test Viewer".to_string(),
            avatar_color: "#8b5cf6".to_string(),
            mode: RoomMode::Video,
            is_public: true,
        },
    )
    .await;
    match recv_server(&mut client).await {
        ServerMessage::RoomState {
            is_public,
            host_peer_id,
            self_peer_id,
            ..
        } => {
            assert!(is_public);
            assert_eq!(host_peer_id.as_deref(), Some(self_peer_id.as_str()));
        }
        other => panic!("Expected RoomState for public room, got {other:?}"),
    }

    send_client(
        &mut client,
        &ClientMessage::MediaLoad {
            item: sample_item(),
            autoplay: false,
        },
    )
    .await;
    let _ = recv_server(&mut client).await;

    let rooms_resp = http
        .get(format!("{base}/api/rooms"))
        .send()
        .await
        .expect("rooms request");
    assert_eq!(rooms_resp.status().as_u16(), 200);
    let rooms: Vec<sync_server::ActiveRoomSummary> =
        serde_json::from_str(&rooms_resp.text().await.unwrap()).expect("parse ActiveRoomSummary");
    assert!(
        rooms.iter().all(|r| r.room_id != "PRIVATE-SECRET"),
        "Private room must NOT appear in /api/rooms"
    );
    let found = rooms
        .iter()
        .find(|r| r.room_id == "PUBLIC-CINEMA")
        .expect("expected PUBLIC-CINEMA in active rooms");
    assert_eq!(found.mode, RoomMode::Video);
    assert_eq!(found.peer_count, 1);
    assert_eq!(found.current_title.as_deref(), Some("Test Movie"));

    // 8. Host closes public room -> receives RoomClosed and room disappears from /api/rooms
    send_client(&mut client, &ClientMessage::CloseRoom).await;
    match recv_server(&mut client).await {
        ServerMessage::RoomClosed { reason } => {
            assert!(reason.contains("Test Viewer"));
        }
        other => panic!("Expected RoomClosed, got {other:?}"),
    }

    let rooms_after_resp = http
        .get(format!("{base}/api/rooms"))
        .send()
        .await
        .expect("rooms after close request");
    let rooms_after: Vec<sync_server::ActiveRoomSummary> =
        serde_json::from_str(&rooms_after_resp.text().await.unwrap())
            .expect("parse rooms after close");
    assert!(
        rooms_after.iter().all(|r| r.room_id != "PUBLIC-CINEMA"),
        "Closed room must be removed immediately from /api/rooms"
    );

    server.shutdown();
}
