import { useEffect } from "react";
import type { IncomingCall, RoomMode } from "../types/protocol";

const DEFAULT_CLOUD_SERVER_URL = "wss://89-208-199-117.sslip.io/ws";
const KEEPALIVE_INTERVAL_MS = 25_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 8_000;

export interface WsDmMessage {
  id: string;
  from_username: string;
  to_username: string;
  text: string;
  room_invite_code?: string | null;
  room_invite_mode?: RoomMode | string | null;
  timestamp_ms: number;
}

export interface WsDmReceivedDetail {
  message: WsDmMessage;
  from_display_name?: string;
  from_avatar_color?: string;
}

export interface WsDmDeletedDetail {
  from_username?: string;
  to_username?: string;
  message_id: string;
}

export interface WsDmTypingDetail {
  from_username: string;
}

let activeUserWs: WebSocket | null = null;

export function sendTypingIndicator(toUsername: string): void {
  const clean = toUsername.trim();
  if (!clean || !activeUserWs || activeUserWs.readyState !== WebSocket.OPEN) {
    return;
  }
  try {
    activeUserWs.send(
      JSON.stringify({
        type: "typing",
        to_username: clean,
      })
    );
  } catch {
    // Ignore transient send errors
  }
}

export interface WsIncomingCallDetail {
  call: IncomingCall;
}

export interface WsCallEndedDetail {
  call_id?: string;
  room_id?: string;
  action?: string;
}

export interface WsFriendUpdateDetail {
  [key: string]: unknown;
}

function buildUserWsUrl(
  serverWsUrl: string | null | undefined,
  token: string
): string {
  const raw = (serverWsUrl || DEFAULT_CLOUD_SERVER_URL).trim();
  const normalized = raw
    .replace(/^https:\/\//i, "wss://")
    .replace(/^http:\/\//i, "ws://");

  try {
    const parsed = new URL(normalized);
    if (/\/ws\/?$/i.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/ws\/?$/i, "/ws/user");
    } else if (!/\/ws\/user\/?$/i.test(parsed.pathname)) {
      parsed.pathname = "/ws/user";
    }
    parsed.search = `token=${encodeURIComponent(token)}`;
    return parsed.toString();
  } catch {
    const base = normalized.replace(/\/ws\/?$/i, "/ws/user").replace(/\/+$/, "");
    const endpoint = base.endsWith("/ws/user") ? base : `${base}/ws/user`;
    return `${endpoint}?token=${encodeURIComponent(token)}`;
  }
}

export function useUserSocket(
  token: string | null | undefined,
  serverWsUrl: string | null | undefined
): void {
  useEffect(() => {
    if (!token) return;

    let disposed = false;
    let ws: WebSocket | null = null;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let backoffMs = INITIAL_BACKOFF_MS;

    const clearTimers = () => {
      if (keepaliveTimer !== null) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      const delay = backoffMs;
      backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      const url = buildUserWsUrl(serverWsUrl, token);

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) {
          socket.close();
          return;
        }
        activeUserWs = socket;
        backoffMs = INITIAL_BACKOFF_MS;
        if (keepaliveTimer !== null) clearInterval(keepaliveTimer);
        keepaliveTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send("ping");
            } catch {
              // Ignore transient send errors
            }
          }
        }, KEEPALIVE_INTERVAL_MS);
      };

      socket.onmessage = (event) => {
        if (disposed) return;
        const raw = typeof event.data === "string" ? event.data.trim() : "";
        if (!raw || raw === "pong" || raw === "ping") return;

        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }

        const eventType = payload.type;
        if (eventType === "dm_received" && payload.message) {
          window.dispatchEvent(
            new CustomEvent<WsDmReceivedDetail>("velvetsync:ws-dm-received", {
              detail: {
                message: payload.message as WsDmMessage,
                from_display_name:
                  typeof payload.from_display_name === "string"
                    ? payload.from_display_name
                    : undefined,
                from_avatar_color:
                  typeof payload.from_avatar_color === "string"
                    ? payload.from_avatar_color
                    : undefined,
              },
            })
          );
        } else if (
          eventType === "dm_deleted" &&
          typeof payload.message_id === "string"
        ) {
          window.dispatchEvent(
            new CustomEvent<WsDmDeletedDetail>("velvetsync:ws-dm-deleted", {
              detail: {
                from_username:
                  typeof payload.from_username === "string"
                    ? payload.from_username
                    : undefined,
                to_username:
                  typeof payload.to_username === "string"
                    ? payload.to_username
                    : undefined,
                message_id: payload.message_id,
              },
            })
          );
        } else if (eventType === "incoming_call" && payload.call) {
          window.dispatchEvent(
            new CustomEvent<WsIncomingCallDetail>(
              "velvetsync:ws-incoming-call",
              {
                detail: {
                  call: payload.call as IncomingCall,
                },
              }
            )
          );
        } else if (eventType === "call_ended") {
          window.dispatchEvent(
            new CustomEvent<WsCallEndedDetail>("velvetsync:ws-call-ended", {
              detail: {
                call_id:
                  typeof payload.call_id === "string"
                    ? payload.call_id
                    : undefined,
                room_id:
                  typeof payload.room_id === "string"
                    ? payload.room_id
                    : undefined,
                action:
                  typeof payload.action === "string"
                    ? payload.action
                    : undefined,
              },
            })
          );
        } else if (
          eventType === "dm_typing" &&
          typeof payload.from_username === "string"
        ) {
          window.dispatchEvent(
            new CustomEvent<WsDmTypingDetail>("velvetsync:ws-dm-typing", {
              detail: {
                from_username: payload.from_username,
              },
            })
          );
        } else if (eventType === "friend_update") {
          window.dispatchEvent(
            new CustomEvent<WsFriendUpdateDetail>(
              "velvetsync:ws-friend-update",
              {
                detail: payload,
              }
            )
          );
        }
      };

      socket.onerror = () => {
        // onclose will handle reconnect
      };

      socket.onclose = () => {
        if (keepaliveTimer !== null) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        if (ws === socket) {
          ws = null;
        }
        if (activeUserWs === socket) {
          activeUserWs = null;
        }
        if (!disposed) {
          scheduleReconnect();
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch {
          // Ignore close errors
        }
        if (activeUserWs === ws) {
          activeUserWs = null;
        }
        ws = null;
      }
    };
  }, [token, serverWsUrl]);
}
