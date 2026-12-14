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
            avatar_url: None,
            status_text: None,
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
            avatar_url: None,
            status_text: None,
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

    // Client A loads media with autoplay = true (multi-peer starts paused with Ready Barrier)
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
                assert!(!is_playing);
                assert_eq!(actor_nickname, "Alice");
            }
            other => panic!("Expected MediaLoaded, got {other:?}"),
        }
        match recv_server(client).await {
            ServerMessage::RoomReadiness {
                media_id,
                ready_peer_ids,
                total_peers,
                all_ready,
            } => {
                assert_eq!(media_id, "vid-1");
                assert!(ready_peer_ids.is_empty());
                assert_eq!(total_peers, 2);
                assert!(!all_ready);
            }
            other => panic!("Expected RoomReadiness, got {other:?}"),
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
            avatar_url: None,
            status_text: None,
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

    // Verify VoiceAudio relay: A sends audio -> B and C receive it, A does not
    send_client(
        &mut client_a,
        &ClientMessage::VoiceAudio {
            pcm_b64: "AAAA//8AAQ==".to_string(),
            sample_rate: 16_000,
        },
    )
    .await;

    for client in [&mut client_b, &mut client_c] {
        match recv_server(client).await {
            ServerMessage::VoiceAudio {
                from_peer_id,
                pcm_b64,
                sample_rate,
            } => {
                assert_eq!(from_peer_id, peer_a_id);
                assert_eq!(pcm_b64, "AAAA//8AAQ==");
                assert_eq!(sample_rate, 16_000);
            }
            other => panic!("Expected VoiceAudio relay, got {other:?}"),
        }
    }

    // Confirm sender A did not receive its own VoiceAudio (next reply to Ping is Pong)
    send_client(
        &mut client_a,
        &ClientMessage::Ping {
            client_ts_ms: 999999,
        },
    )
    .await;
    match recv_server(&mut client_a).await {
        ServerMessage::Pong { client_ts_ms, .. } => assert_eq!(client_ts_ms, 999999),
        other => panic!("Expected Pong on A (no self VoiceAudio echo), got {other:?}"),
    }

    // Verify ChatMessage -> DeleteChatMessage broadcast
    send_client(
        &mut client_b,
        &ClientMessage::ChatMessage {
            text: "Temporary message".to_string(),
        },
    )
    .await;
    let chat_msg_id = match recv_server(&mut client_b).await {
        ServerMessage::ChatMessage { message } => {
            assert_eq!(message.text, "Temporary message");
            message.id
        }
        other => panic!("Expected ChatMessage on B, got {other:?}"),
    };
    let _ = recv_server(&mut client_a).await;
    let _ = recv_server(&mut client_c).await;

    send_client(
        &mut client_b,
        &ClientMessage::DeleteChatMessage {
            message_id: chat_msg_id.clone(),
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b, &mut client_c] {
        match recv_server(client).await {
            ServerMessage::ChatMessageDeleted { message_id } => {
                assert_eq!(message_id, chat_msg_id);
            }
            other => panic!("Expected ChatMessageDeleted, got {other:?}"),
        }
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
            avatar_url: None,
            status_text: None,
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
            avatar_url: None,
            status_text: None,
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

#[tokio::test]
async fn ready_barrier_ratings_and_polls() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);

    let (mut client_a, _) = connect_async(&ws_url).await.expect("connect A");
    send_client(
        &mut client_a,
        &ClientMessage::JoinRoom {
            room_id: "LOUNGE-SYNC".to_string(),
            nickname: "Alice".to_string(),
            avatar_color: "#f43f5e".to_string(),
            avatar_url: Some("https://cdn.example.com/alice.png".to_string()),
            status_text: Some("Готова к кино".to_string()),
            mode: RoomMode::Lounge,
            is_public: false,
        },
    )
    .await;
    let peer_a_id = match recv_server(&mut client_a).await {
        ServerMessage::RoomState {
            self_peer_id,
            mode,
            peers,
            ..
        } => {
            assert_eq!(mode, RoomMode::Lounge);
            assert_eq!(
                peers[0].avatar_url.as_deref(),
                Some("https://cdn.example.com/alice.png")
            );
            assert_eq!(peers[0].status_text.as_deref(), Some("Готова к кино"));
            self_peer_id
        }
        other => panic!("Expected RoomState for A, got {other:?}"),
    };

    let (mut client_b, _) = connect_async(&ws_url).await.expect("connect B");
    send_client(
        &mut client_b,
        &ClientMessage::JoinRoom {
            room_id: "LOUNGE-SYNC".to_string(),
            nickname: "Bob".to_string(),
            avatar_color: "#3b82f6".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Lounge,
            is_public: false,
        },
    )
    .await;
    let _ = recv_server(&mut client_b).await; // RoomState
    let _ = recv_server(&mut client_a).await; // PeerJoined(Bob)

    // Load media -> both get MediaLoaded(is_playing=false) + RoomReadiness(all_ready=false)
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
            ServerMessage::MediaLoaded { is_playing, .. } => assert!(!is_playing),
            other => panic!("Expected MediaLoaded, got {other:?}"),
        }
        match recv_server(client).await {
            ServerMessage::RoomReadiness {
                all_ready,
                total_peers,
                ready_peer_ids,
                ..
            } => {
                assert!(!all_ready);
                assert_eq!(total_peers, 2);
                assert!(ready_peer_ids.is_empty());
            }
            other => panic!("Expected RoomReadiness, got {other:?}"),
        }
    }

    // Peer A reports ready -> 1/2 ready, still paused
    send_client(
        &mut client_a,
        &ClientMessage::MediaReady {
            media_id: "vid-1".to_string(),
            ready: true,
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::RoomReadiness {
                ready_peer_ids,
                total_peers,
                all_ready,
                ..
            } => {
                assert_eq!(ready_peer_ids, vec![peer_a_id.clone()]);
                assert_eq!(total_peers, 2);
                assert!(!all_ready);
            }
            other => panic!("Expected RoomReadiness(1/2), got {other:?}"),
        }
    }

    // Peer B reports ready -> 2/2 all_ready + automatic MediaSync(Play)
    send_client(
        &mut client_b,
        &ClientMessage::MediaReady {
            media_id: "vid-1".to_string(),
            ready: true,
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::RoomReadiness {
                ready_peer_ids,
                total_peers,
                all_ready,
                ..
            } => {
                assert_eq!(ready_peer_ids.len(), 2);
                assert_eq!(total_peers, 2);
                assert!(all_ready);
            }
            other => panic!("Expected RoomReadiness(2/2), got {other:?}"),
        }
        match recv_server(client).await {
            ServerMessage::MediaSync {
                action,
                is_playing,
                actor_nickname,
                reason,
                ..
            } => {
                assert_eq!(action, MediaAction::Play);
                assert!(is_playing);
                assert_eq!(actor_nickname, "Все готовы");
                assert_eq!(reason.as_deref(), Some("Все участники загрузили видео"));
            }
            other => panic!("Expected auto-play MediaSync, got {other:?}"),
        }
    }

    // Media ratings: Alice rates 8, Bob rates 10 (clamped from 15) -> average 9.0
    send_client(
        &mut client_a,
        &ClientMessage::RateMedia {
            media_id: "vid-1".to_string(),
            title: "Test Movie".to_string(),
            score: 8,
            comment: Some("Хорошо!".to_string()),
        },
    )
    .await;
    let _ = recv_server(&mut client_a).await;
    let _ = recv_server(&mut client_b).await;

    send_client(
        &mut client_b,
        &ClientMessage::RateMedia {
            media_id: "vid-1".to_string(),
            title: "Test Movie".to_string(),
            score: 15,
            comment: Some("Топ!".to_string()),
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::MediaRatings {
                media_id,
                ratings,
                average,
                ..
            } => {
                assert_eq!(media_id, "vid-1");
                assert_eq!(ratings.len(), 2);
                assert!((average - 9.0).abs() < 0.01);
            }
            other => panic!("Expected MediaRatings, got {other:?}"),
        }
    }

    // Polls: create poll, vote, switch vote
    send_client(
        &mut client_a,
        &ClientMessage::CreatePoll {
            question: "Следующий фильм?".to_string(),
            options: vec!["Дюна".to_string(), "Матрица".to_string()],
        },
    )
    .await;
    let poll_id = match recv_server(&mut client_a).await {
        ServerMessage::PollUpdated { poll } => {
            assert_eq!(poll.question, "Следующий фильм?");
            assert_eq!(poll.options.len(), 2);
            poll.id
        }
        other => panic!("Expected PollUpdated on A, got {other:?}"),
    };
    let _ = recv_server(&mut client_b).await;

    send_client(
        &mut client_a,
        &ClientMessage::VotePoll {
            poll_id: poll_id.clone(),
            option_index: 0,
        },
    )
    .await;
    let _ = recv_server(&mut client_a).await;
    let _ = recv_server(&mut client_b).await;

    send_client(
        &mut client_a,
        &ClientMessage::VotePoll {
            poll_id: poll_id.clone(),
            option_index: 1,
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::PollUpdated { poll } => {
                assert!(poll.options[0].votes.is_empty());
                assert_eq!(poll.options[1].votes, vec![peer_a_id.clone()]);
            }
            other => panic!("Expected switched PollUpdated, got {other:?}"),
        }
    }

    server.shutdown();
}

#[tokio::test]
async fn profile_friends_and_dm_endpoints() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let alice_name = format!("alice_{suffix}");
    let bob_name = format!("bob_{suffix}");

    let register = |username: &str, display: &str| {
        let http = http.clone();
        let url = format!("{base}/api/auth/register");
        let body = serde_json::json!({
            "username": username,
            "password": "password123",
            "display_name": display,
            "avatar_color": "#6366f1"
        });
        async move {
            let resp = http
                .post(url)
                .header("content-type", "application/json")
                .body(body.to_string())
                .send()
                .await
                .expect("register");
            assert_eq!(resp.status().as_u16(), 200);
            serde_json::from_str::<sync_server::AuthResponse>(&resp.text().await.unwrap())
                .expect("parse AuthResponse")
        }
    };

    let alice = register(&alice_name, "Alice").await;
    let bob = register(&bob_name, "Bob").await;

    // 1. Update profile (valid)
    let prof_resp = http
        .post(format!("{base}/api/auth/profile"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "display_name": "Alice Star",
                "avatar_url": "https://cdn.example.com/alice.png",
                "status_text": "Слушаю синтвейв"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("profile update");
    assert_eq!(prof_resp.status().as_u16(), 200);
    let updated_alice: sync_server::AuthUser =
        serde_json::from_str(&prof_resp.text().await.unwrap()).expect("parse updated AuthUser");
    assert_eq!(updated_alice.display_name, "Alice Star");
    assert_eq!(
        updated_alice.avatar_url.as_deref(),
        Some("https://cdn.example.com/alice.png")
    );
    assert_eq!(updated_alice.status_text.as_deref(), Some("Слушаю синтвейв"));

    // 2. Reject bad avatar_url protocol
    let bad_prof = http
        .post(format!("{base}/api/auth/profile"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "avatar_url": "javascript:alert(1)" }).to_string())
        .send()
        .await
        .expect("bad profile update");
    assert_eq!(bad_prof.status().as_u16(), 400);

    // 3. Alice sends friend request to Bob
    let req_resp = http
        .post(format!("{base}/api/friends/request"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "username": bob_name.to_uppercase() }).to_string())
        .send()
        .await
        .expect("friend request");
    assert_eq!(req_resp.status().as_u16(), 200);
    let req_json: serde_json::Value =
        serde_json::from_str(&req_resp.text().await.unwrap()).unwrap();
    assert_eq!(req_json["status"], "sent");

    // 4. Bob lists friends overview and sees incoming request from Alice
    let bob_overview_resp = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("bob overview");
    assert_eq!(bob_overview_resp.status().as_u16(), 200);
    let bob_overview: sync_server::FriendsOverviewResponse =
        serde_json::from_str(&bob_overview_resp.text().await.unwrap()).unwrap();
    assert_eq!(bob_overview.incoming.len(), 1);
    assert_eq!(bob_overview.incoming[0].from_username, alice_name);
    let request_id = bob_overview.incoming[0].id.clone();

    // 5. Bob accepts friend request
    let accept_resp = http
        .post(format!("{base}/api/friends/accept"))
        .header("authorization", format!("Bearer {}", bob.token))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "request_id": request_id }).to_string())
        .send()
        .await
        .expect("accept request");
    assert_eq!(accept_resp.status().as_u16(), 200);

    // 6. Alice lists friends and sees Bob online
    let alice_overview_resp = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("alice overview");
    let alice_overview: sync_server::FriendsOverviewResponse =
        serde_json::from_str(&alice_overview_resp.text().await.unwrap()).unwrap();
    assert_eq!(alice_overview.friends.len(), 1);
    assert_eq!(alice_overview.friends[0].username, bob_name);
    assert!(alice_overview.friends[0].online);

    // 7. Alice sends DM with room invite to Bob
    let dm_send_resp = http
        .post(format!("{base}/api/dm/{bob_name}"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "text": "Заходи в лаунж!",
                "room_invite_code": "VELVET-99",
                "room_invite_mode": "lounge"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("send dm");
    assert_eq!(dm_send_resp.status().as_u16(), 200);
    let created_dm: sync_server::DirectMessageItem =
        serde_json::from_str(&dm_send_resp.text().await.unwrap()).unwrap();
    assert_eq!(created_dm.text, "Заходи в лаунж!");
    assert_eq!(created_dm.room_invite_code.as_deref(), Some("VELVET-99"));
    assert_eq!(created_dm.room_invite_mode, Some(RoomMode::Lounge));

    // 8. Bob reads DM history with Alice
    let dm_get_resp = http
        .get(format!("{base}/api/dm/{alice_name}"))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("get dm");
    assert_eq!(dm_get_resp.status().as_u16(), 200);
    let dm_history: Vec<sync_server::DirectMessageItem> =
        serde_json::from_str(&dm_get_resp.text().await.unwrap()).unwrap();
    assert_eq!(dm_history.len(), 1);
    assert_eq!(dm_history[0].id, created_dm.id);
    assert_eq!(dm_history[0].from_username, alice_name);

    // 9. Bob cannot delete Alice's DM (403); Alice deletes it (200) -> 404 on repeat
    let bob_del = http
        .delete(format!("{base}/api/dm/{alice_name}/{}", created_dm.id))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("bob delete dm");
    assert_eq!(bob_del.status().as_u16(), 403);

    let alice_del = http
        .delete(format!("{base}/api/dm/{bob_name}/{}", created_dm.id))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("alice delete dm");
    assert_eq!(alice_del.status().as_u16(), 200);
    let del_json: serde_json::Value =
        serde_json::from_str(&alice_del.text().await.unwrap()).unwrap();
    assert_eq!(del_json["deleted"], true);

    let repeat_del = http
        .delete(format!("{base}/api/dm/{bob_name}/{}", created_dm.id))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("repeat delete dm");
    assert_eq!(repeat_del.status().as_u16(), 404);

    server.shutdown();
}

#[tokio::test]
async fn soundboard_broadcast_and_audio_stream_validation() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);
    let base = format!("http://127.0.0.1:{}", server.port);

    let (mut client_a, _) = connect_async(&ws_url).await.expect("connect A");
    send_client(
        &mut client_a,
        &ClientMessage::JoinRoom {
            room_id: "SOUNDBOARD-ROOM".to_string(),
            nickname: "Alice".to_string(),
            avatar_color: "#f43f5e".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Music,
            is_public: false,
        },
    )
    .await;
    let peer_a_id = match recv_server(&mut client_a).await {
        ServerMessage::RoomState { self_peer_id, .. } => self_peer_id,
        other => panic!("Expected RoomState for A, got {other:?}"),
    };

    let (mut client_b, _) = connect_async(&ws_url).await.expect("connect B");
    send_client(
        &mut client_b,
        &ClientMessage::JoinRoom {
            room_id: "SOUNDBOARD-ROOM".to_string(),
            nickname: "Bob".to_string(),
            avatar_color: "#3b82f6".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Music,
            is_public: false,
        },
    )
    .await;
    let _ = recv_server(&mut client_b).await; // RoomState
    let _ = recv_server(&mut client_a).await; // PeerJoined(Bob)

    // Invalid empty & overly long sound_ids are silently ignored
    send_client(
        &mut client_a,
        &ClientMessage::PlaySoundboard {
            sound_id: "   ".to_string(),
        },
    )
    .await;
    send_client(
        &mut client_a,
        &ClientMessage::PlaySoundboard {
            sound_id: "x".repeat(33),
        },
    )
    .await;

    // Valid sound_id broadcasts to ALL peers in the room
    send_client(
        &mut client_a,
        &ClientMessage::PlaySoundboard {
            sound_id: "airhorn".to_string(),
        },
    )
    .await;
    for client in [&mut client_a, &mut client_b] {
        match recv_server(client).await {
            ServerMessage::SoundboardPlayed {
                peer_id,
                nickname,
                sound_id,
            } => {
                assert_eq!(peer_id, peer_a_id);
                assert_eq!(nickname, "Alice");
                assert_eq!(sound_id, "airhorn");
            }
            other => panic!("Expected SoundboardPlayed, got {other:?}"),
        }
    }

    // /api/audio-stream rejects empty query with 400
    let http = reqwest::Client::new();
    let empty_resp = http
        .get(format!("{base}/api/audio-stream?q="))
        .send()
        .await
        .expect("audio-stream empty request");
    assert_eq!(empty_resp.status().as_u16(), 400);

    server.shutdown();
}

#[tokio::test]
async fn social_sync_restores_friends_and_dms_after_cold_restart() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let alice_name = format!("sync_alice_{suffix}");
    let ghost_bob_name = format!("sync_bob_{suffix}");
    let stranger_a = format!("stranger_a_{suffix}");
    let stranger_b = format!("stranger_b_{suffix}");

    // 1. Unauthenticated /api/social/sync -> 401
    let unauth_resp = http
        .post(format!("{base}/api/social/sync"))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "friends": [], "messages": [] }).to_string())
        .send()
        .await
        .expect("unauth social sync");
    assert_eq!(unauth_resp.status().as_u16(), 401);

    // 2. Register Alice (ghost_bob has NOT registered yet, simulating cold restart)
    let reg_alice = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": alice_name,
                "password": "password123",
                "display_name": "Alice Sync",
                "avatar_color": "#6366f1"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register alice");
    assert_eq!(reg_alice.status().as_u16(), 200);
    let alice: sync_server::AuthResponse =
        serde_json::from_str(&reg_alice.text().await.unwrap()).expect("parse alice");

    // 3. Alice calls POST /api/social/sync with ghost_bob, out-of-order DMs, a duplicate ID, and a foreign DM
    let sync_body = serde_json::json!({
        "friends": [ghost_bob_name.to_uppercase(), alice_name],
        "messages": [
            {
                "id": "dm-2",
                "from_username": ghost_bob_name,
                "to_username": alice_name,
                "text": "Второе сообщение",
                "room_invite_code": null,
                "room_invite_mode": null,
                "timestamp_ms": 2000
            },
            {
                "id": "dm-1",
                "from_username": alice_name,
                "to_username": ghost_bob_name,
                "text": "Первое сообщение",
                "room_invite_code": "ROOM-77",
                "room_invite_mode": "video",
                "timestamp_ms": 1000
            },
            {
                "id": "dm-1",
                "from_username": alice_name,
                "to_username": ghost_bob_name,
                "text": "Дубликат",
                "room_invite_code": null,
                "room_invite_mode": null,
                "timestamp_ms": 1000
            },
            {
                "id": "dm-foreign",
                "from_username": stranger_a,
                "to_username": stranger_b,
                "text": "Чужое сообщение не должно попасть",
                "room_invite_code": null,
                "room_invite_mode": null,
                "timestamp_ms": 1500
            }
        ]
    });

    let sync_resp = http
        .post(format!("{base}/api/social/sync"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(sync_body.to_string())
        .send()
        .await
        .expect("social sync");
    assert_eq!(sync_resp.status().as_u16(), 200);
    let sync_json: serde_json::Value =
        serde_json::from_str(&sync_resp.text().await.unwrap()).unwrap();
    assert_eq!(sync_json["synced"], true);

    // 4. GET /api/friends for Alice returns ghost_bob with fallback profile even though not registered yet
    let alice_friends_resp = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("alice friends");
    assert_eq!(alice_friends_resp.status().as_u16(), 200);
    let alice_overview: sync_server::FriendsOverviewResponse =
        serde_json::from_str(&alice_friends_resp.text().await.unwrap()).unwrap();
    assert_eq!(alice_overview.friends.len(), 1);
    assert_eq!(alice_overview.friends[0].username, ghost_bob_name);
    assert_eq!(alice_overview.friends[0].display_name, ghost_bob_name);
    assert_eq!(alice_overview.friends[0].avatar_color, "#FF4D4D");
    assert!(!alice_overview.friends[0].online);

    // 5. GET /api/dm/{ghost_bob} returns restored DMs sorted by timestamp_ms and deduplicated
    let dm_resp = http
        .get(format!("{base}/api/dm/{ghost_bob_name}"))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("alice get dm");
    assert_eq!(dm_resp.status().as_u16(), 200);
    let dm_list: Vec<sync_server::DirectMessageItem> =
        serde_json::from_str(&dm_resp.text().await.unwrap()).unwrap();
    assert_eq!(dm_list.len(), 2);
    assert_eq!(dm_list[0].id, "dm-1");
    assert_eq!(dm_list[0].text, "Первое сообщение");
    assert_eq!(dm_list[1].id, "dm-2");
    assert_eq!(dm_list[1].text, "Второе сообщение");

    // 6. Now ghost_bob registers; bidirectional friendship and DMs are immediately visible
    let reg_bob = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": ghost_bob_name,
                "password": "password123",
                "display_name": "Bob Restored",
                "avatar_color": "#10b981"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register bob");
    assert_eq!(reg_bob.status().as_u16(), 200);
    let bob: sync_server::AuthResponse =
        serde_json::from_str(&reg_bob.text().await.unwrap()).expect("parse bob");

    let bob_friends_resp = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("bob friends");
    assert_eq!(bob_friends_resp.status().as_u16(), 200);
    let bob_overview: sync_server::FriendsOverviewResponse =
        serde_json::from_str(&bob_friends_resp.text().await.unwrap()).unwrap();
    assert_eq!(bob_overview.friends.len(), 1);
    assert_eq!(bob_overview.friends[0].username, alice_name);
    assert_eq!(bob_overview.friends[0].display_name, "Alice Sync");

    // And Alice now sees Bob's real display_name & avatar_color
    let alice_friends_resp2 = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", alice.token))
        .send()
        .await
        .expect("alice friends after bob register");
    let alice_overview2: sync_server::FriendsOverviewResponse =
        serde_json::from_str(&alice_friends_resp2.text().await.unwrap()).unwrap();
    assert_eq!(alice_overview2.friends[0].display_name, "Bob Restored");
    assert_eq!(alice_overview2.friends[0].avatar_color, "#10b981");

    // And stranger_a (if registered) has NO injected DMs with stranger_b
    let reg_stranger = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": stranger_a,
                "password": "password123"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register stranger_a");
    let stranger: sync_server::AuthResponse =
        serde_json::from_str(&reg_stranger.text().await.unwrap()).expect("parse stranger");
    let stranger_dm = http
        .get(format!("{base}/api/dm/{stranger_b}"))
        .header("authorization", format!("Bearer {}", stranger.token))
        .send()
        .await
        .expect("stranger dm");
    assert_eq!(stranger_dm.status().as_u16(), 200);
    assert_eq!(stranger_dm.text().await.unwrap().trim(), "[]");

    server.shutdown();
}

#[tokio::test]
async fn screen_frame_and_audio_relay_supports_large_frames() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);

    let (mut sender, _) = connect_async(&ws_url).await.expect("connect sender");
    send_client(
        &mut sender,
        &ClientMessage::JoinRoom {
            room_id: "SCREEN-SHARE-ROOM".to_string(),
            nickname: "Streamer".to_string(),
            avatar_color: "#f43f5e".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;
    let sender_peer_id = match recv_server(&mut sender).await {
        ServerMessage::RoomState { self_peer_id, .. } => self_peer_id,
        other => panic!("Expected RoomState, got {other:?}"),
    };

    let (mut viewer, _) = connect_async(&ws_url).await.expect("connect viewer");
    send_client(
        &mut viewer,
        &ClientMessage::JoinRoom {
            room_id: "SCREEN-SHARE-ROOM".to_string(),
            nickname: "Viewer".to_string(),
            avatar_color: "#3b82f6".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Video,
            is_public: false,
        },
    )
    .await;
    let _ = recv_server(&mut viewer).await; // RoomState
    let _ = recv_server(&mut sender).await; // PeerJoined

    // Send a large 400KB base64 HD screen frame (exceeds old 256KB limit, within new 2MB limit)
    let large_b64 = "A".repeat(400_000);
    send_client(
        &mut sender,
        &ClientMessage::ScreenFrame {
            data_b64: large_b64.clone(),
            width: 1920,
            height: 1080,
        },
    )
    .await;

    match recv_server(&mut viewer).await {
        ServerMessage::ScreenFrame {
            from_peer_id,
            data_b64,
            width,
            height,
        } => {
            assert_eq!(from_peer_id, sender_peer_id);
            assert_eq!(data_b64.len(), 400_000);
            assert_eq!(width, 1920);
            assert_eq!(height, 1080);
        }
        other => panic!("Expected ScreenFrame on viewer, got {other:?}"),
    }

    // Send ScreenAudio
    send_client(
        &mut sender,
        &ClientMessage::ScreenAudio {
            pcm_b64: "AAAA//8AAQ==".to_string(),
            sample_rate: 32_000,
        },
    )
    .await;

    match recv_server(&mut viewer).await {
        ServerMessage::ScreenAudio {
            from_peer_id,
            pcm_b64,
            sample_rate,
        } => {
            assert_eq!(from_peer_id, sender_peer_id);
            assert_eq!(pcm_b64, "AAAA//8AAQ==");
            assert_eq!(sample_rate, 32_000);
        }
        other => panic!("Expected ScreenAudio on viewer, got {other:?}"),
    }

    // Confirm sender does not receive its own ScreenFrame / ScreenAudio
    send_client(
        &mut sender,
        &ClientMessage::Ping {
            client_ts_ms: 424242,
        },
    )
    .await;
    match recv_server(&mut sender).await {
        ServerMessage::Pong { client_ts_ms, .. } => assert_eq!(client_ts_ms, 424242),
        other => panic!("Expected Pong without self-echo, got {other:?}"),
    }

    server.shutdown();
}

#[tokio::test]
async fn leaderboard_ads_and_admin_permissions() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);
    let http = reqwest::Client::new();

    // Register a regular user
    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let regular_name = format!("player_{suffix}");
    let reg_user_resp = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": regular_name,
                "password": "userpass123",
                "display_name": "Pro Gamer",
                "avatar_color": "#10b981"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register regular user");
    assert_eq!(reg_user_resp.status().as_u16(), 200);
    let regular_auth: sync_server::AuthResponse =
        serde_json::from_str(&reg_user_resp.text().await.unwrap()).expect("parse regular auth");

    // Register or login admin HABEICM
    let admin_reg_resp = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": "HABEICM",
                "password": "adminpass123",
                "display_name": "HABEICM",
                "avatar_color": "#f43f5e"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register admin");
    let admin_auth: sync_server::AuthResponse = if admin_reg_resp.status().as_u16() == 200 {
        serde_json::from_str(&admin_reg_resp.text().await.unwrap()).expect("parse admin reg")
    } else {
        let login_resp = http
            .post(format!("{base}/api/auth/login"))
            .header("content-type", "application/json")
            .body(
                serde_json::json!({
                    "username": "HABEICM",
                    "password": "adminpass123"
                })
                .to_string(),
            )
            .send()
            .await
            .expect("login admin");
        assert_eq!(login_resp.status().as_u16(), 200);
        serde_json::from_str(&login_resp.text().await.unwrap()).expect("parse admin login")
    };

    // --- 1. Leaderboard ---
    let post_lb = http
        .post(format!("{base}/api/leaderboard"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": regular_auth.token,
                "game": "popcorn",
                "score": 1500
            })
            .to_string(),
        )
        .send()
        .await
        .expect("post leaderboard");
    assert_eq!(post_lb.status().as_u16(), 200);

    // Lower score should NOT overwrite higher score
    let post_lb_low = http
        .post(format!("{base}/api/leaderboard"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": regular_auth.token,
                "game": "popcorn",
                "score": 900
            })
            .to_string(),
        )
        .send()
        .await
        .expect("post lower score");
    assert_eq!(post_lb_low.status().as_u16(), 200);

    // Sync local cache with a higher score for breaker
    let sync_lb = http
        .post(format!("{base}/api/leaderboard/sync"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": regular_auth.token,
                "entries": [
                    {
                        "game": "breaker",
                        "username": regular_name,
                        "display_name": "Pro Gamer",
                        "avatar_color": "#10b981",
                        "score": 3200,
                        "updated_at": 1700000000000u64
                    }
                ]
            })
            .to_string(),
        )
        .send()
        .await
        .expect("sync leaderboard");
    assert_eq!(sync_lb.status().as_u16(), 200);

    let get_lb = http
        .get(format!("{base}/api/leaderboard?game=popcorn"))
        .send()
        .await
        .expect("get leaderboard");
    assert_eq!(get_lb.status().as_u16(), 200);
    let lb_json: serde_json::Value =
        serde_json::from_str(&get_lb.text().await.unwrap()).expect("parse lb json");
    let popcorn_list = lb_json["scores"]["popcorn"]
        .as_array()
        .expect("popcorn scores array");
    let user_entry = popcorn_list
        .iter()
        .find(|e| e["username"] == regular_name)
        .expect("regular user in popcorn leaderboard");
    assert_eq!(user_entry["score"], 1500);

    // --- 2. Ads & Admin 403 for non-admin ---
    let get_ads = http
        .get(format!("{base}/api/ads"))
        .send()
        .await
        .expect("get ads");
    assert_eq!(get_ads.status().as_u16(), 200);

    let forbidden_ads = http
        .post(format!("{base}/api/admin/ads"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": regular_auth.token,
                "ad": {
                    "active": true,
                    "title": "Hacked Ad",
                    "description": "Nope",
                    "image_url": "",
                    "link_url": "",
                    "cta_text": "Go",
                    "badge": "AD",
                    "accent_color": "#000000",
                    "updated_at": 0
                }
            })
            .to_string(),
        )
        .send()
        .await
        .expect("non-admin ads post");
    assert_eq!(forbidden_ads.status().as_u16(), 403);

    let forbidden_stats = http
        .get(format!("{base}/api/admin/stats?token={}", regular_auth.token))
        .send()
        .await
        .expect("non-admin stats");
    assert_eq!(forbidden_stats.status().as_u16(), 403);

    let forbidden_broadcast = http
        .post(format!("{base}/api/admin/broadcast"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": regular_auth.token,
                "text": "Unauthorized"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("non-admin broadcast");
    assert_eq!(forbidden_broadcast.status().as_u16(), 403);

    // --- 3. Admin HABEICM succeeds on ads, stats, broadcast, and room delete ---
    let admin_ads_resp = http
        .post(format!("{base}/api/admin/ads"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": admin_auth.token,
                "ad": {
                    "active": true,
                    "title": "VelvetSync Pro",
                    "description": "Новый релиз 1.1.0",
                    "image_url": "https://example.com/banner.png",
                    "link_url": "https://example.com",
                    "cta_text": "Открыть",
                    "badge": "НОВОЕ",
                    "accent_color": "#f43f5e",
                    "updated_at": 0
                }
            })
            .to_string(),
        )
        .send()
        .await
        .expect("admin set ads");
    assert_eq!(admin_ads_resp.status().as_u16(), 200);

    let get_ads_after = http
        .get(format!("{base}/api/ads"))
        .send()
        .await
        .expect("get ads after update");
    let ad: sync_server::AdBanner =
        serde_json::from_str(&get_ads_after.text().await.unwrap()).expect("parse AdBanner");
    assert!(ad.active);
    assert_eq!(ad.title, "VelvetSync Pro");
    assert!(ad.updated_at > 0);

    // Connect a WS client into a private room so admin can inspect, broadcast, and delete it
    let (mut ws_client, _) = connect_async(&ws_url).await.expect("connect ws client");
    send_client(
        &mut ws_client,
        &ClientMessage::JoinRoom {
            room_id: "ADMIN-TEST-ROOM".to_string(),
            nickname: "Listener".to_string(),
            avatar_color: "#6366f1".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Lounge,
            is_public: false,
        },
    )
    .await;
    let _ = recv_server(&mut ws_client).await; // RoomState

    // Admin stats
    let stats_resp = http
        .get(format!("{base}/api/admin/stats?token={}", admin_auth.token))
        .send()
        .await
        .expect("admin stats");
    assert_eq!(stats_resp.status().as_u16(), 200);
    let stats: sync_server::AdminStatsResponse =
        serde_json::from_str(&stats_resp.text().await.unwrap()).expect("parse AdminStatsResponse");
    assert!(stats.online_peers >= 1);
    assert!(stats.total_users >= 2);
    assert!(stats
        .rooms
        .iter()
        .any(|r| r.room_id == "ADMIN-TEST-ROOM" && r.is_private));

    // Admin broadcast -> WS client receives GlobalAnnouncement
    let bcast_resp = http
        .post(format!("{base}/api/admin/broadcast"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": admin_auth.token,
                "text": "Всем привет от HABEICM!"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("admin broadcast");
    assert_eq!(bcast_resp.status().as_u16(), 200);

    match recv_server(&mut ws_client).await {
        ServerMessage::GlobalAnnouncement { text, from } => {
            assert_eq!(text, "Всем привет от HABEICM!");
            assert_eq!(from, "HABEICM");
        }
        other => panic!("Expected GlobalAnnouncement, got {other:?}"),
    }

    // Admin delete room -> WS client receives RoomClosed
    let del_resp = http
        .delete(format!(
            "{base}/api/admin/rooms/ADMIN-TEST-ROOM?token={}",
            admin_auth.token
        ))
        .send()
        .await
        .expect("admin delete room");
    assert_eq!(del_resp.status().as_u16(), 200);

    match recv_server(&mut ws_client).await {
        ServerMessage::RoomClosed { reason } => {
            assert!(reason.contains("администратором"));
        }
        other => panic!("Expected RoomClosed after admin delete, got {other:?}"),
    }

    server.shutdown();
}

#[tokio::test]
async fn v120_profiles_privileged_auth_media_ads_calls_and_empty_room_cleanup() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let ws_url = format!("ws://127.0.0.1:{}/ws", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let alice_name = format!("p_alice_{suffix}");
    let bob_name = format!("p_bob_{suffix}");

    // 1. Register regular users -> is_privileged = false
    let reg = |username: &str, display: &str| {
        let http = http.clone();
        let url = format!("{base}/api/auth/register");
        let body = serde_json::json!({
            "username": username,
            "password": "password123",
            "display_name": display,
            "avatar_color": "#6366f1"
        });
        async move {
            let resp = http
                .post(url)
                .header("content-type", "application/json")
                .body(body.to_string())
                .send()
                .await
                .expect("register");
            assert_eq!(resp.status().as_u16(), 200);
            serde_json::from_str::<sync_server::AuthResponse>(&resp.text().await.unwrap())
                .expect("parse AuthResponse")
        }
    };

    let alice = reg(&alice_name, "Alice").await;
    let bob = reg(&bob_name, "Bob").await;
    assert!(!alice.is_privileged);
    assert!(!alice.user.is_privileged);

    // GET /api/auth/me?token=... works via query parameter and includes is_privileged
    let me_q_resp = http
        .get(format!("{base}/api/auth/me?token={}", alice.token))
        .send()
        .await
        .expect("me query");
    assert_eq!(me_q_resp.status().as_u16(), 200);
    let me_user: sync_server::AuthUser =
        serde_json::from_str(&me_q_resp.text().await.unwrap()).expect("parse me user");
    assert_eq!(me_user.username, alice_name);
    assert!(!me_user.is_privileged);

    // 2. Submit a leaderboard score for Alice, then update & fetch profile
    let lb_resp = http
        .post(format!("{base}/api/leaderboard"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": alice.token,
                "game": "popcorn",
                "score": 1450
            })
            .to_string(),
        )
        .send()
        .await
        .expect("post leaderboard");
    assert_eq!(lb_resp.status().as_u16(), 200);

    let save_prof = http
        .post(format!("{base}/api/profile"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": alice.token,
                "display_name": "Alice Cinema",
                "bio": "Люблю научную фантастику и ночные показы",
                "status_text": "Смотрю Интерстеллар",
                "banner_color": "#0ea5e9",
                "favorite_movie": "Interstellar",
                "avatar_url": "https://cdn.example.com/alice_hd.png"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("save profile");
    assert_eq!(save_prof.status().as_u16(), 200);

    let get_prof = http
        .get(format!("{base}/api/profile/{alice_name}"))
        .send()
        .await
        .expect("get profile");
    assert_eq!(get_prof.status().as_u16(), 200);
    let profile: sync_server::UserProfileResponse =
        serde_json::from_str(&get_prof.text().await.unwrap()).expect("parse profile");
    assert_eq!(profile.display_name, "Alice Cinema");
    assert_eq!(profile.bio, "Люблю научную фантастику и ночные показы");
    assert_eq!(profile.status_text, "Смотрю Интерстеллар");
    assert_eq!(profile.banner_color, "#0ea5e9");
    assert_eq!(profile.favorite_movie, "Interstellar");
    assert_eq!(
        profile.avatar_url.as_deref(),
        Some("https://cdn.example.com/alice_hd.png")
    );
    assert_eq!(profile.best_scores.get("popcorn").copied(), Some(1450));
    assert!(profile.badges.contains(&"champion".to_string()));
    assert!(profile.badges.contains(&"cinephile".to_string()));

    // Bio > 240 chars is rejected with 400
    let too_long_bio = http
        .post(format!("{base}/api/profile"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": alice.token,
                "bio": "а".repeat(241)
            })
            .to_string(),
        )
        .send()
        .await
        .expect("too long bio");
    assert_eq!(too_long_bio.status().as_u16(), 400);

    // 3. Incoming call signal + background notifications (calls + recent DMs)
    let dm_resp = http
        .post(format!("{base}/api/dm/{bob_name}"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/json")
        .body(serde_json::json!({ "text": "Привет, звоню тебе!" }).to_string())
        .send()
        .await
        .expect("send dm");
    assert_eq!(dm_resp.status().as_u16(), 200);

    let ring_resp = http
        .post(format!("{base}/api/call/signal"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": alice.token,
                "to_username": bob_name,
                "action": "ring",
                "room_id": "CALL-ROOM-42"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("ring call");
    assert_eq!(ring_resp.status().as_u16(), 200);

    let notif_resp = http
        .get(format!("{base}/api/notifications?token={}", bob.token))
        .send()
        .await
        .expect("get notifications");
    assert_eq!(notif_resp.status().as_u16(), 200);
    let notif: sync_server::NotificationsResponse =
        serde_json::from_str(&notif_resp.text().await.unwrap()).expect("parse notifications");
    assert_eq!(notif.incoming_calls.len(), 1);
    assert_eq!(notif.incoming_calls[0].from_username, alice_name);
    assert_eq!(notif.incoming_calls[0].room_id, "CALL-ROOM-42");
    assert_eq!(notif.recent_dms.len(), 1);
    assert_eq!(notif.recent_dms[0].text, "Привет, звоню тебе!");

    // Bob declines -> incoming_calls becomes empty
    let decline_resp = http
        .post(format!("{base}/api/call/signal"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": bob.token,
                "to_username": alice_name,
                "action": "decline",
                "room_id": "CALL-ROOM-42"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("decline call");
    assert_eq!(decline_resp.status().as_u16(), 200);

    let notif_after_resp = http
        .get(format!("{base}/api/notifications?token={}", bob.token))
        .send()
        .await
        .expect("get notifications after decline");
    let notif_after: sync_server::NotificationsResponse =
        serde_json::from_str(&notif_after_resp.text().await.unwrap()).unwrap();
    assert!(notif_after.incoming_calls.is_empty());

    // 4. Admin login has is_privileged = true and can upload >2MB media ad (8MB limit)
    let admin_reg_resp = http
        .post(format!("{base}/api/auth/register"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "username": "HABEICM",
                "password": "adminpass123"
            })
            .to_string(),
        )
        .send()
        .await
        .expect("register admin");
    let admin_auth: sync_server::AuthResponse = if admin_reg_resp.status().as_u16() == 200 {
        serde_json::from_str(&admin_reg_resp.text().await.unwrap()).unwrap()
    } else {
        let login_resp = http
            .post(format!("{base}/api/auth/login"))
            .header("content-type", "application/json")
            .body(
                serde_json::json!({
                    "username": "HABEICM",
                    "password": "adminpass123"
                })
                .to_string(),
            )
            .send()
            .await
            .expect("login admin");
        assert_eq!(login_resp.status().as_u16(), 200);
        serde_json::from_str(&login_resp.text().await.unwrap()).unwrap()
    };
    assert!(admin_auth.is_privileged);
    assert!(admin_auth.user.is_privileged);

    let big_video_data = format!("data:video/mp4;base64,{}", "A".repeat(2_500_000));
    let big_ad_resp = http
        .post(format!("{base}/api/admin/ads"))
        .header("content-type", "application/json")
        .body(
            serde_json::json!({
                "token": admin_auth.token,
                "ad": {
                    "active": true,
                    "title": "Big Media Ad",
                    "description": "Short promo video",
                    "image_url": big_video_data,
                    "media_type": "video",
                    "link_url": "https://example.com",
                    "cta_text": "Смотреть",
                    "badge": "VIDEO",
                    "accent_color": "#f43f5e",
                    "updated_at": 0
                }
            })
            .to_string(),
        )
        .send()
        .await
        .expect("admin large ad upload");
    assert_eq!(big_ad_resp.status().as_u16(), 200);

    let ads_check = http
        .get(format!("{base}/api/ads"))
        .send()
        .await
        .expect("get ads");
    let ad_val: sync_server::AdBanner =
        serde_json::from_str(&ads_check.text().await.unwrap()).unwrap();
    assert_eq!(ad_val.media_type, "video");

    // 5. Empty room disappears from /api/rooms immediately and is purged from memory after 4s
    let (mut ws_temp, _) = connect_async(&ws_url).await.expect("connect temp ws");
    send_client(
        &mut ws_temp,
        &ClientMessage::JoinRoom {
            room_id: "AUTO-CLEANUP-ROOM".to_string(),
            nickname: "TempUser".to_string(),
            avatar_color: "#f43f5e".to_string(),
            avatar_url: None,
            status_text: None,
            mode: RoomMode::Video,
            is_public: true,
        },
    )
    .await;
    let _ = recv_server(&mut ws_temp).await; // RoomState

    // Disconnect last peer
    let _ = ws_temp.close(None).await;
    drop(ws_temp);
    tokio::time::sleep(Duration::from_millis(150)).await;

    // Never returned in GET /api/rooms when peer_count == 0
    let rooms_resp = http
        .get(format!("{base}/api/rooms"))
        .send()
        .await
        .expect("get rooms");
    let rooms: Vec<sync_server::ActiveRoomSummary> =
        serde_json::from_str(&rooms_resp.text().await.unwrap()).unwrap();
    assert!(rooms.iter().all(|r| r.room_id != "AUTO-CLEANUP-ROOM" && r.peer_count > 0));

    // After >4s, room is completely removed from admin stats / state.rooms
    tokio::time::sleep(Duration::from_millis(4200)).await;
    let stats_resp = http
        .get(format!("{base}/api/admin/stats?token={}", admin_auth.token))
        .send()
        .await
        .expect("admin stats after cleanup");
    let stats: sync_server::AdminStatsResponse =
        serde_json::from_str(&stats_resp.text().await.unwrap()).unwrap();
    assert!(
        stats.rooms.iter().all(|r| r.room_id != "AUTO-CLEANUP-ROOM"),
        "Empty room must be auto-removed after 4 seconds"
    );

    server.shutdown();
}

async fn recv_ws_text(ws: &mut WsClient) -> String {
    let next = tokio::time::timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("timed out waiting for user ws frame")
        .expect("user ws stream ended")
        .expect("user ws frame error");

    match next {
        Message::Text(text) => text,
        other => panic!("Expected text frame on /ws/user, got {other:?}"),
    }
}

async fn recv_ws_json(ws: &mut WsClient) -> serde_json::Value {
    let text = recv_ws_text(ws).await;
    serde_json::from_str(&text).expect("parse /ws/user JSON")
}

#[tokio::test]
async fn user_ws_instant_dm_delete_and_call_delivery() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis()
        % 100_000;
    let alice_name = format!("alice_ws_{suffix}");
    let bob_name = format!("bob_ws_{suffix}");

    // Register Alice and Bob
    let alice_auth: sync_server::AuthResponse = http
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "username": alice_name,
            "password": "password123",
            "display_name": "Alice WS",
            "avatar_color": "#e11d48"
        }))
        .send()
        .await
        .expect("register alice")
        .json()
        .await
        .expect("alice auth json");

    let bob_auth: sync_server::AuthResponse = http
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "username": bob_name,
            "password": "password123",
            "display_name": "Bob WS",
            "avatar_color": "#3b82f6"
        }))
        .send()
        .await
        .expect("register bob")
        .json()
        .await
        .expect("bob auth json");

    // Connect both users to /ws/user?token=...
    let (mut ws_alice, _) = connect_async(format!(
        "ws://127.0.0.1:{}/ws/user?token={}",
        server.port, alice_auth.token
    ))
    .await
    .expect("connect alice /ws/user");
    let (mut ws_bob, _) = connect_async(format!(
        "ws://127.0.0.1:{}/ws/user?token={}",
        server.port, bob_auth.token
    ))
    .await
    .expect("connect bob /ws/user");

    let connected_alice = recv_ws_json(&mut ws_alice).await;
    assert_eq!(connected_alice["type"], "connected");
    assert_eq!(connected_alice["username"], alice_name);

    let connected_bob = recv_ws_json(&mut ws_bob).await;
    assert_eq!(connected_bob["type"], "connected");
    assert_eq!(connected_bob["username"], bob_name);

    // Ping -> Pong
    ws_alice
        .send(Message::Text("ping".to_string()))
        .await
        .expect("send ping");
    assert_eq!(recv_ws_text(&mut ws_alice).await, "pong");

    // 1. Send DM from Alice to Bob -> both receive dm_received instantaneously
    let dm_resp: sync_server::DirectMessageItem = http
        .post(format!("{base}/api/dm/{bob_name}"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .json(&serde_json::json!({ "text": "Привет в реалтайме!" }))
        .send()
        .await
        .expect("send dm")
        .json()
        .await
        .expect("dm json");

    let bob_dm_evt = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_dm_evt["type"], "dm_received");
    assert_eq!(bob_dm_evt["message"]["id"], dm_resp.id);
    assert_eq!(bob_dm_evt["message"]["text"], "Привет в реалтайме!");
    assert_eq!(bob_dm_evt["from_display_name"], "Alice WS");
    assert_eq!(bob_dm_evt["from_avatar_color"], "#e11d48");

    let alice_dm_evt = recv_ws_json(&mut ws_alice).await;
    assert_eq!(alice_dm_evt["type"], "dm_received");
    assert_eq!(alice_dm_evt["message"]["id"], dm_resp.id);

    // 2. Delete DM -> both receive dm_deleted instantaneously
    let del_resp = http
        .delete(format!("{base}/api/dm/{bob_name}/{}", dm_resp.id))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("delete dm");
    assert_eq!(del_resp.status().as_u16(), 200);

    let bob_del_evt = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_del_evt["type"], "dm_deleted");
    assert_eq!(bob_del_evt["message_id"], dm_resp.id);
    assert_eq!(bob_del_evt["from_username"], alice_name.to_ascii_lowercase());
    assert_eq!(bob_del_evt["to_username"], bob_name.to_ascii_lowercase());

    let alice_del_evt = recv_ws_json(&mut ws_alice).await;
    assert_eq!(alice_del_evt["type"], "dm_deleted");
    assert_eq!(alice_del_evt["message_id"], dm_resp.id);

    // 3. Call signal ring -> Bob receives incoming_call instantaneously
    let ring_resp = http
        .post(format!("{base}/api/call/signal"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .json(&serde_json::json!({
            "to_username": bob_name,
            "action": "ring",
            "room_id": "CALL-RT-1"
        }))
        .send()
        .await
        .expect("ring call");
    assert_eq!(ring_resp.status().as_u16(), 200);

    let bob_call_evt = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_call_evt["type"], "incoming_call");
    assert_eq!(bob_call_evt["call"]["room_id"], "CALL-RT-1");
    assert_eq!(bob_call_evt["call"]["from_username"], alice_name);
    let call_id = bob_call_evt["call"]["id"].as_str().unwrap().to_string();

    // 4. Call signal decline -> both receive call_ended instantaneously
    let decline_resp = http
        .post(format!("{base}/api/call/signal"))
        .header("Authorization", format!("Bearer {}", bob_auth.token))
        .json(&serde_json::json!({
            "to_username": alice_name,
            "action": "decline",
            "room_id": "CALL-RT-1"
        }))
        .send()
        .await
        .expect("decline call");
    assert_eq!(decline_resp.status().as_u16(), 200);

    let bob_end_evt = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_end_evt["type"], "call_ended");
    assert_eq!(bob_end_evt["call_id"], call_id);
    assert_eq!(bob_end_evt["room_id"], "CALL-RT-1");
    assert_eq!(bob_end_evt["action"], "decline");

    let alice_end_evt = recv_ws_json(&mut ws_alice).await;
    assert_eq!(alice_end_evt["type"], "call_ended");
    assert_eq!(alice_end_evt["call_id"], call_id);
    assert_eq!(alice_end_evt["action"], "decline");

    // 5. Friend request -> Bob receives friend_update
    let fr_resp = http
        .post(format!("{base}/api/friends/request"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .json(&serde_json::json!({ "username": bob_name }))
        .send()
        .await
        .expect("friend request");
    assert_eq!(fr_resp.status().as_u16(), 200);

    let bob_fr_evt = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_fr_evt["type"], "friend_update");

    server.shutdown();
}

#[tokio::test]
async fn dm_delete_scope_me_vs_all_and_typing_indicator() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let alice_name = format!("alice_dm_{suffix}");
    let bob_name = format!("bob_dm_{suffix}");

    let alice_auth: sync_server::AuthResponse = http
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "username": alice_name,
            "password": "password123",
            "display_name": "Alice DM"
        }))
        .send()
        .await
        .expect("register alice")
        .json()
        .await
        .expect("alice auth json");

    let bob_auth: sync_server::AuthResponse = http
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "username": bob_name,
            "password": "password123",
            "display_name": "Bob DM"
        }))
        .send()
        .await
        .expect("register bob")
        .json()
        .await
        .expect("bob auth json");

    let (mut ws_alice, _) = connect_async(format!(
        "ws://127.0.0.1:{}/ws/user?token={}",
        server.port, alice_auth.token
    ))
    .await
    .expect("connect alice ws");
    let (mut ws_bob, _) = connect_async(format!(
        "ws://127.0.0.1:{}/ws/user?token={}",
        server.port, bob_auth.token
    ))
    .await
    .expect("connect bob ws");

    let _ = recv_ws_json(&mut ws_alice).await; // connected
    let _ = recv_ws_json(&mut ws_bob).await; // connected

    // 1. Typing indicator over /ws/user
    ws_alice
        .send(Message::Text(
            serde_json::json!({
                "type": "typing",
                "to_username": bob_name.to_uppercase()
            })
            .to_string(),
        ))
        .await
        .expect("send typing");

    let bob_typing = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_typing["type"], "dm_typing");
    assert_eq!(bob_typing["from_username"], alice_name.to_ascii_lowercase());

    // 2. Alice sends a DM to Bob; Bob sends a DM to Alice
    let msg_alice: sync_server::DirectMessageItem = http
        .post(format!("{base}/api/dm/{bob_name}"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .json(&serde_json::json!({ "text": "От Алисы" }))
        .send()
        .await
        .expect("alice send dm")
        .json()
        .await
        .expect("alice dm json");
    let _ = recv_ws_json(&mut ws_bob).await; // dm_received
    let _ = recv_ws_json(&mut ws_alice).await; // dm_received

    let msg_bob: sync_server::DirectMessageItem = http
        .post(format!("{base}/api/dm/{alice_name}"))
        .header("Authorization", format!("Bearer {}", bob_auth.token))
        .json(&serde_json::json!({ "text": "От Боба" }))
        .send()
        .await
        .expect("bob send dm")
        .json()
        .await
        .expect("bob dm json");
    let _ = recv_ws_json(&mut ws_alice).await; // dm_received
    let _ = recv_ws_json(&mut ws_bob).await; // dm_received

    // 3. Alice deletes Bob's message with scope=me (allowed for peer's message!)
    let del_me_resp = http
        .delete(format!("{base}/api/dm/{bob_name}/{}?scope=me", msg_bob.id))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("delete dm scope=me");
    assert_eq!(del_me_resp.status().as_u16(), 200);

    let alice_del_me = recv_ws_json(&mut ws_alice).await;
    assert_eq!(alice_del_me["type"], "dm_deleted");
    assert_eq!(alice_del_me["message_id"], msg_bob.id);
    assert_eq!(alice_del_me["scope"], "me");

    // Confirm Bob did NOT receive dm_deleted for scope=me
    ws_bob
        .send(Message::Text("ping".to_string()))
        .await
        .expect("bob ping");
    assert_eq!(recv_ws_text(&mut ws_bob).await, "pong");

    // Alice no longer sees msg_bob in GET /api/dm or GET /api/notifications
    let alice_dms: Vec<sync_server::DirectMessageItem> = http
        .get(format!("{base}/api/dm/{bob_name}"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("alice get dm")
        .json()
        .await
        .expect("alice dms json");
    assert_eq!(alice_dms.len(), 1);
    assert_eq!(alice_dms[0].id, msg_alice.id);

    let alice_notif: sync_server::NotificationsResponse = http
        .get(format!("{base}/api/notifications"))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("alice notifications")
        .json()
        .await
        .expect("alice notif json");
    assert!(alice_notif.recent_dms.iter().all(|m| m.id != msg_bob.id));

    // Bob STILL sees both messages
    let bob_dms: Vec<sync_server::DirectMessageItem> = http
        .get(format!("{base}/api/dm/{alice_name}"))
        .header("Authorization", format!("Bearer {}", bob_auth.token))
        .send()
        .await
        .expect("bob get dm")
        .json()
        .await
        .expect("bob dms json");
    assert_eq!(bob_dms.len(), 2);

    // 4. Alice cannot delete Bob's message with scope=all -> 403
    let forbidden_resp = http
        .delete(format!("{base}/api/dm/{bob_name}/{}?scope=all", msg_bob.id))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("forbidden delete scope=all");
    assert_eq!(forbidden_resp.status().as_u16(), 403);

    // 5. Alice deletes her own message with scope=all -> both receive dm_deleted(scope="all")
    let del_all_resp = http
        .delete(format!(
            "{base}/api/dm/{bob_name}/{}?scope=all",
            msg_alice.id
        ))
        .header("Authorization", format!("Bearer {}", alice_auth.token))
        .send()
        .await
        .expect("delete dm scope=all");
    assert_eq!(del_all_resp.status().as_u16(), 200);

    let bob_del_all = recv_ws_json(&mut ws_bob).await;
    assert_eq!(bob_del_all["type"], "dm_deleted");
    assert_eq!(bob_del_all["message_id"], msg_alice.id);
    assert_eq!(bob_del_all["scope"], "all");

    let alice_del_all = recv_ws_json(&mut ws_alice).await;
    assert_eq!(alice_del_all["type"], "dm_deleted");
    assert_eq!(alice_del_all["message_id"], msg_alice.id);
    assert_eq!(alice_del_all["scope"], "all");

    // Bob now only sees his own message
    let bob_dms_after: Vec<sync_server::DirectMessageItem> = http
        .get(format!("{base}/api/dm/{alice_name}"))
        .header("Authorization", format!("Bearer {}", bob_auth.token))
        .send()
        .await
        .expect("bob get dm after")
        .json()
        .await
        .expect("bob dms after json");
    assert_eq!(bob_dms_after.len(), 1);
    assert_eq!(bob_dms_after[0].id, msg_bob.id);

    server.shutdown();
}

#[tokio::test]
async fn profile_lookup_by_display_name_and_online_flag() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let username = format!("prof_u_{suffix}");
    let display_name = format!("Cinema Legend {suffix}");

    let reg_resp: sync_server::AuthResponse = http
        .post(format!("{base}/api/auth/register"))
        .json(&serde_json::json!({
            "username": username,
            "password": "password123",
            "display_name": display_name,
            "avatar_color": "#06b6d4"
        }))
        .send()
        .await
        .expect("register profile user")
        .json()
        .await
        .expect("register json");
    assert_eq!(reg_resp.user.username, username);

    // Lookup by exact username
    let by_user: sync_server::UserProfileResponse = http
        .get(format!("{base}/api/profile/{username}"))
        .send()
        .await
        .expect("get profile by username")
        .json()
        .await
        .expect("profile json");
    assert_eq!(by_user.username, username);
    assert_eq!(by_user.display_name, display_name);
    assert!(by_user.online);

    // Lookup by display_name (mixed case, URL-encoded spaces)
    let encoded_display = display_name.replace(' ', "%20");
    let by_display_resp = http
        .get(format!("{base}/api/profile/{encoded_display}"))
        .send()
        .await
        .expect("get profile by display_name");
    assert_eq!(by_display_resp.status().as_u16(), 200);
    let by_display: sync_server::UserProfileResponse = by_display_resp
        .json()
        .await
        .expect("profile by display json");
    assert_eq!(by_display.username, username);
    assert!(by_display.online);

    // Lookup by lowercase display_name
    let encoded_lower = display_name.to_lowercase().replace(' ', "%20");
    let by_lower_resp = http
        .get(format!("{base}/api/profile/{encoded_lower}"))
        .send()
        .await
        .expect("get profile by lowercase display_name");
    assert_eq!(by_lower_resp.status().as_u16(), 200);
    let by_lower: sync_server::UserProfileResponse = by_lower_resp
        .json()
        .await
        .expect("profile by lower json");
    assert_eq!(by_lower.username, username);

    server.shutdown();
}

#[tokio::test]
async fn v141_resilient_friend_requests_and_instant_avatar_sync() {
    let mut server = start_embedded_server(0)
        .await
        .expect("start embedded server");
    let base = format!("http://127.0.0.1:{}", server.port);
    let http = reqwest::Client::new();

    let suffix = &uuid::Uuid::new_v4().to_string()[..8];
    let alice_name = format!("alice141_{suffix}");
    let bob_name = format!("bob141_{suffix}");
    let bob_display = format!("Super Bob {suffix}");
    let ghost_sender = format!("ghost141_{suffix}");
    let future_friend = format!("future141_{suffix}");

    let register = |username: &str, display: &str| {
        let http = http.clone();
        let url = format!("{base}/api/auth/register");
        let body = serde_json::json!({
            "username": username,
            "password": "password123",
            "display_name": display,
            "avatar_color": "#8b5cf6"
        });
        async move {
            let resp = http
                .post(url)
                .json(&body)
                .send()
                .await
                .expect("register");
            assert_eq!(resp.status().as_u16(), 200);
            resp.json::<sync_server::AuthResponse>()
                .await
                .expect("parse AuthResponse")
        }
    };

    let alice = register(&alice_name, "Alice 141").await;
    let bob = register(&bob_name, &bob_display).await;

    // 1. Friend request by display_name (lowercase) resolves to Bob's username
    let by_display_resp = http
        .post(format!("{base}/api/friends/request"))
        .header("authorization", format!("Bearer {}", alice.token))
        .json(&serde_json::json!({ "username": bob_display.to_lowercase() }))
        .send()
        .await
        .expect("friend request by display_name");
    assert_eq!(by_display_resp.status().as_u16(), 200);

    let bob_overview: sync_server::FriendsOverviewResponse = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("bob overview")
        .json()
        .await
        .expect("bob overview json");
    assert_eq!(bob_overview.incoming.len(), 1);
    assert_eq!(bob_overview.incoming[0].from_username, alice_name);
    assert_eq!(bob_overview.incoming[0].to_username, bob_name);

    // Bob accepts Alice so they are friends
    let accept_resp = http
        .post(format!("{base}/api/friends/accept"))
        .header("authorization", format!("Bearer {}", bob.token))
        .json(&serde_json::json!({ "request_id": bob_overview.incoming[0].id }))
        .send()
        .await
        .expect("accept request");
    assert_eq!(accept_resp.status().as_u16(), 200);

    // 2. Signed token for a user not yet in auth.users can send a friend request to an unregistered target
    let ghost_token = sync_server::sign_token(&ghost_sender, 1_700_000_000_000);
    let ghost_req = http
        .post(format!("{base}/api/friends/request"))
        .header("authorization", format!("Bearer {ghost_token}"))
        .json(&serde_json::json!({ "username": future_friend }))
        .send()
        .await
        .expect("ghost friend request");
    assert_eq!(ghost_req.status().as_u16(), 200);

    // When future_friend registers later, they immediately see the incoming request
    let future_user = register(&future_friend, "Future Friend").await;
    let future_overview: sync_server::FriendsOverviewResponse = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", future_user.token))
        .send()
        .await
        .expect("future overview")
        .json()
        .await
        .expect("future overview json");
    assert_eq!(future_overview.incoming.len(), 1);
    assert_eq!(future_overview.incoming[0].from_username, ghost_sender);
    assert_eq!(future_overview.incoming[0].to_username, future_friend);

    // 3. Connect Bob to /ws/user and verify Alice's avatar update triggers instant friend_update
    let (mut bob_ws, _) = connect_async(format!(
        "ws://127.0.0.1:{}/ws/user?token={}",
        server.port, bob.token
    ))
    .await
    .expect("connect bob user ws");
    let connected_evt = recv_ws_json(&mut bob_ws).await;
    assert_eq!(connected_evt["type"], "connected");

    let new_avatar = "https://cdn.example.com/alice-v141.png";
    let save_resp = http
        .post(format!("{base}/api/profile"))
        .header("authorization", format!("Bearer {}", alice.token))
        .json(&serde_json::json!({
            "avatar_url": new_avatar,
            "status_text": "Смотрю кино"
        }))
        .send()
        .await
        .expect("save profile");
    assert_eq!(save_resp.status().as_u16(), 200);

    let ws_event = recv_ws_json(&mut bob_ws).await;
    assert_eq!(ws_event["type"], "friend_update");

    // 4. Bob's GET /api/friends reflects Alice's new avatar_url
    let bob_friends_after: sync_server::FriendsOverviewResponse = http
        .get(format!("{base}/api/friends"))
        .header("authorization", format!("Bearer {}", bob.token))
        .send()
        .await
        .expect("bob friends after avatar")
        .json()
        .await
        .expect("bob friends json");
    let alice_friend = bob_friends_after
        .friends
        .iter()
        .find(|f| f.username == alice_name)
        .expect("alice in bob friends");
    assert_eq!(alice_friend.avatar_url.as_deref(), Some(new_avatar));

    // 5. PUT /api/auth/profile also updates avatar and notifies friends
    let put_avatar = "https://cdn.example.com/alice-put.png";
    let put_resp = http
        .put(format!("{base}/api/auth/profile"))
        .header("authorization", format!("Bearer {}", alice.token))
        .json(&serde_json::json!({ "avatar_url": put_avatar }))
        .send()
        .await
        .expect("put auth profile");
    assert_eq!(put_resp.status().as_u16(), 200);

    let ws_event_put = recv_ws_json(&mut bob_ws).await;
    assert_eq!(ws_event_put["type"], "friend_update");

    server.shutdown();
}
