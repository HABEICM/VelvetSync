import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Film,
  Loader2,
  MessageCircle,
  PhoneCall,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import type { RoomMode } from "../types/protocol";
import { wsToHttpOrigin, type AuthSession } from "./AuthScreen";

export interface FriendItem {
  username: string;
  display_name: string;
  avatar_color: string;
  avatar_url?: string | null;
  status_text?: string | null;
  online: boolean;
}

export interface FriendRequestItem {
  id: string;
  from_username: string;
  from_display_name: string;
  from_avatar_color: string;
  from_avatar_url?: string | null;
  to_username: string;
  created_at_ms: number;
}

export interface DmMessage {
  id: string;
  from_username: string;
  to_username: string;
  text: string;
  room_invite_code?: string | null;
  room_invite_mode?: RoomMode | string | null;
  timestamp_ms: number;
}

interface FriendsPanelProps {
  session: AuthSession;
  serverWsUrl: string;
  onJoinRoom: (
    roomId: string,
    mode: RoomMode,
    isPublic: boolean,
    autoVoice?: boolean
  ) => Promise<void> | void;
  onIncomingCountChange?: (count: number) => void;
  initialSelectedUsername?: string | null;
}

const DM_QUICK_EMOJIS = ["👋", "🔥", "😂", "🍿", "🎧", "❤️", "👀", "⚡"];
const SOCIAL_CACHE_KEY = "velvetsync_social_cache_v1";

interface UserSocialCache {
  friends: FriendItem[];
  messagesByFriend: Record<string, DmMessage[]>;
  updatedAt: number;
}

function readSocialCache(username: string): UserSocialCache {
  const key = username.trim().toLowerCase();
  const empty: UserSocialCache = {
    friends: [],
    messagesByFriend: {},
    updatedAt: 0,
  };
  if (!key) return empty;
  try {
    const raw = localStorage.getItem(SOCIAL_CACHE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, UserSocialCache>;
    const entry = parsed?.[key];
    if (!entry || typeof entry !== "object") return empty;
    return {
      friends: Array.isArray(entry.friends) ? entry.friends : [],
      messagesByFriend:
        entry.messagesByFriend && typeof entry.messagesByFriend === "object"
          ? entry.messagesByFriend
          : {},
      updatedAt: Number(entry.updatedAt) || 0,
    };
  } catch {
    return empty;
  }
}

function writeSocialCache(username: string, cache: UserSocialCache): void {
  const key = username.trim().toLowerCase();
  if (!key) return;
  try {
    const raw = localStorage.getItem(SOCIAL_CACHE_KEY);
    const all =
      raw && typeof JSON.parse(raw) === "object"
        ? (JSON.parse(raw) as Record<string, UserSocialCache>)
        : {};
    all[key] = {
      friends: cache.friends,
      messagesByFriend: cache.messagesByFriend,
      updatedAt: Date.now(),
    };
    localStorage.setItem(SOCIAL_CACHE_KEY, JSON.stringify(all));
  } catch {
    // Ignore quota / storage errors
  }
}

function mergeDmLists(local: DmMessage[], remote: DmMessage[]): DmMessage[] {
  const byId = new Map<string, DmMessage>();
  for (const m of local) {
    if (m && m.id) byId.set(m.id, m);
  }
  for (const m of remote) {
    if (m && m.id) byId.set(m.id, m);
  }
  return Array.from(byId.values()).sort(
    (a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0)
  );
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function makeRoomCode(prefix: string): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${num}`;
}

export const FriendsPanel: React.FC<FriendsPanelProps> = ({
  session,
  serverWsUrl,
  onJoinRoom,
  onIncomingCountChange,
  initialSelectedUsername = null,
}) => {
  const pushToast = useRoomStore((s) => s.pushToast);

  const currentUsername = session.user.username;
  const initialCacheRef = useRef<UserSocialCache | null>(null);
  if (!initialCacheRef.current) {
    initialCacheRef.current = readSocialCache(currentUsername);
  }

  const [friends, setFriends] = useState<FriendItem[]>(
    () => initialCacheRef.current?.friends ?? []
  );
  const [messagesByFriend, setMessagesByFriend] = useState<
    Record<string, DmMessage[]>
  >(() => initialCacheRef.current?.messagesByFriend ?? {});
  const [incoming, setIncoming] = useState<FriendRequestItem[]>([]);
  const [loadingFriends, setLoadingFriends] = useState(false);

  const [addUsername, setAddUsername] = useState("");
  const [addingFriend, setAddingFriend] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [selectedUsername, setSelectedUsername] = useState<string | null>(
    initialSelectedUsername
  );
  const notifiedDmIdsRef = useRef<Set<string>>(new Set());
  const prevIncomingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (initialSelectedUsername) {
      setSelectedUsername(initialSelectedUsername);
    }
  }, [initialSelectedUsername]);

  useEffect(() => {
    const onOpenDm = (e: Event) => {
      const detail = (e as CustomEvent<{ username?: string }>).detail;
      if (detail?.username) {
        setSelectedUsername(detail.username);
      }
    };
    window.addEventListener("velvetsync:open-dm", onOpenDm);
    return () => window.removeEventListener("velvetsync:open-dm", onOpenDm);
  }, []);
  const [messages, setMessages] = useState<DmMessage[]>([]);
  const [loadingDm, setLoadingDm] = useState(false);
  const [draft, setDraft] = useState("");
  const [sendingDm, setSendingDm] = useState(false);
  const [invitingBusy, setInvitingBusy] = useState(false);

  const dmEndRef = useRef<HTMLDivElement>(null);
  const prevMsgCountRef = useRef(0);
  const messagesByFriendRef = useRef(messagesByFriend);
  messagesByFriendRef.current = messagesByFriend;
  const friendsRef = useRef(friends);
  friendsRef.current = friends;
  const syncedOriginRef = useRef<string | null>(null);

  // Persist friends & messagesByFriend to localStorage whenever they update
  useEffect(() => {
    writeSocialCache(currentUsername, {
      friends,
      messagesByFriend,
      updatedAt: Date.now(),
    });
  }, [currentUsername, friends, messagesByFriend]);

  const origin = wsToHttpOrigin(serverWsUrl);
  const authHeaders = {
    Authorization: `Bearer ${session.token}`,
    "Content-Type": "application/json",
  };

  const fetchFriends = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingFriends(true);
      try {
        const res = await fetch(`${origin}/api/friends`, {
          headers: { Authorization: `Bearer ${session.token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          friends?: FriendItem[];
          incoming?: FriendRequestItem[];
        };
        const nextFriends = Array.isArray(data.friends) ? data.friends : [];
        const nextIncoming = Array.isArray(data.incoming) ? data.incoming : [];
        if (prevIncomingIdsRef.current.size > 0 || silent) {
          for (const req of nextIncoming) {
            if (req.id && !prevIncomingIdsRef.current.has(req.id)) {
              window.dispatchEvent(
                new CustomEvent("velvetsync:pet-event", {
                  detail: {
                    type: "friend_request",
                    title: req.from_display_name || req.from_username,
                    text: "Хочет добавить вас в друзья!",
                    fromUsername: req.from_username,
                  },
                })
              );
            }
          }
        }
        prevIncomingIdsRef.current = new Set(nextIncoming.map((r) => r.id));
        setFriends(nextFriends);
        setIncoming(nextIncoming);
        onIncomingCountChange?.(nextIncoming.length);
      } catch {
        // Server might be offline — keep cached friends visible
      } finally {
        if (!silent) setLoadingFriends(false);
      }
    },
    [origin, session.token, onIncomingCountChange]
  );

  // Auto-sync cached friends & DM history to server on mount / reconnect (survives Render restarts!)
  useEffect(() => {
    let active = true;
    const syncKey = `${currentUsername.toLowerCase()}@${origin}`;

    const runSyncAndFetch = async () => {
      if (syncedOriginRef.current !== syncKey && session.token) {
        const cachedFriends = friendsRef.current;
        const cachedMsgsMap = messagesByFriendRef.current;
        const cachedFriendUsernames = cachedFriends.map((f) => f.username);
        const allCachedMessages: DmMessage[] = [];
        const seenIds = new Set<string>();
        for (const list of Object.values(cachedMsgsMap)) {
          for (const msg of list) {
            if (msg && msg.id && !seenIds.has(msg.id)) {
              seenIds.add(msg.id);
              allCachedMessages.push(msg);
            }
          }
        }

        if (cachedFriendUsernames.length > 0 || allCachedMessages.length > 0) {
          try {
            const res = await fetch(`${origin}/api/social/sync`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${session.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                friends: cachedFriendUsernames,
                messages: allCachedMessages,
              }),
            });
            if (res.ok) {
              syncedOriginRef.current = syncKey;
            }
          } catch {
            // Will retry on next mount / reconnect
          }
        } else {
          syncedOriginRef.current = syncKey;
        }
      }

      if (active) {
        void fetchFriends(friendsRef.current.length > 0);
      }
    };

    void runSyncAndFetch();
    const timer = setInterval(() => void fetchFriends(true), 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [currentUsername, origin, session.token, fetchFriends]);

  const selectedFriend =
    friends.find((f) => f.username === selectedUsername) ?? null;

  const fetchDm = useCallback(
    async (username: string, silent = false) => {
      if (!silent) setLoadingDm(true);
      try {
        const res = await fetch(
          `${origin}/api/dm/${encodeURIComponent(username)}`,
          {
            headers: { Authorization: `Bearer ${session.token}` },
          }
        );
        if (!res.ok) return;
        const data = (await res.json()) as DmMessage[];
        if (Array.isArray(data)) {
          const key = username.toLowerCase();
          const prevList = messagesByFriendRef.current[key] ?? [];
          const knownIds = new Set(prevList.map((m) => m.id));
          if (silent && data.length > 0) {
            const friendInfo = friendsRef.current.find(
              (f) => f.username.toLowerCase() === key
            );
            const newestIncoming = [...data]
              .reverse()
              .find(
                (m) =>
                  m.id &&
                  !knownIds.has(m.id) &&
                  !notifiedDmIdsRef.current.has(m.id) &&
                  m.from_username.toLowerCase() !== currentUsername.toLowerCase()
              );
            if (newestIncoming) {
              notifiedDmIdsRef.current.add(newestIncoming.id);
              window.dispatchEvent(
                new CustomEvent("velvetsync:pet-event", {
                  detail: {
                    type: newestIncoming.room_invite_code ? "invite" : "dm",
                    title: friendInfo?.display_name || newestIncoming.from_username,
                    text: newestIncoming.room_invite_code
                      ? `Приглашает в комнату ${newestIncoming.room_invite_code}`
                      : newestIncoming.text,
                    fromUsername: newestIncoming.from_username,
                  },
                })
              );
            }
          }
          setMessagesByFriend((prev) => {
            const existing = prev[key] ?? [];
            const merged =
              data.length > 0 ? mergeDmLists(existing, data) : existing;
            return { ...prev, [key]: merged };
          });
          setMessages((prev) =>
            data.length > 0 ? mergeDmLists(prev, data) : prev
          );
        }
      } catch {
        // Ignore transient network errors — cached messages remain visible
      } finally {
        if (!silent) setLoadingDm(false);
      }
    },
    [origin, session.token]
  );

  // Hydrate cached DMs instantly on friend select, then poll every 3 seconds
  useEffect(() => {
    if (!selectedUsername) {
      setMessages([]);
      prevMsgCountRef.current = 0;
      return;
    }
    const cached = messagesByFriendRef.current[selectedUsername.toLowerCase()] ?? [];
    setMessages(cached);
    prevMsgCountRef.current = cached.length;
    void fetchDm(selectedUsername, cached.length > 0);
    const timer = setInterval(() => {
      void fetchDm(selectedUsername, true);
    }, 3000);
    return () => clearInterval(timer);
  }, [selectedUsername, fetchDm]);

  useEffect(() => {
    if (messages.length > prevMsgCountRef.current) {
      dmEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    prevMsgCountRef.current = messages.length;
  }, [messages.length]);

  const handleAddFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = addUsername.trim().replace(/^@/, "");
    if (!clean) return;

    setAddingFriend(true);
    try {
      const res = await fetch(`${origin}/api/friends/request`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: clean }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
      };
      if (!res.ok || data.error) {
        pushToast(
          data.error || "Не удалось отправить заявку в друзья",
          "error"
        );
        return;
      }
      setAddUsername("");
      if (data.status === "accepted") {
        pushToast(`@${clean} добавлен в друзья!`, "success");
      } else {
        pushToast(`Заявка в друзья отправлена @${clean}`, "success");
      }
      void fetchFriends(true);
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setAddingFriend(false);
    }
  };

  const handleAccept = async (req: FriendRequestItem) => {
    setBusyActionId(req.id);
    try {
      const res = await fetch(`${origin}/api/friends/accept`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ request_id: req.id }),
      });
      if (res.ok) {
        pushToast(`${req.from_display_name} теперь у вас в друзьях!`, "success");
        void fetchFriends(true);
      } else {
        pushToast("Не удалось принять заявку", "error");
      }
    } catch {
      pushToast("Ошибка сети", "error");
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDecline = async (req: FriendRequestItem) => {
    setBusyActionId(req.id);
    try {
      const res = await fetch(`${origin}/api/friends/decline`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ request_id: req.id }),
      });
      if (res.ok) {
        pushToast("Заявка отклонена", "info");
        void fetchFriends(true);
      }
    } catch {
      pushToast("Ошибка сети", "error");
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRemoveFriend = async (friend: FriendItem) => {
    setBusyActionId(friend.username);
    try {
      const res = await fetch(`${origin}/api/friends/remove`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: friend.username }),
      });
      if (res.ok) {
        if (selectedUsername === friend.username) {
          setSelectedUsername(null);
        }
        pushToast(`${friend.display_name} удалён из друзей`, "info");
        void fetchFriends(true);
      }
    } catch {
      pushToast("Ошибка сети", "error");
    } finally {
      setBusyActionId(null);
    }
  };

  const sendDmPayload = async (
    username: string,
    payload: {
      text: string;
      room_invite_code?: string;
      room_invite_mode?: RoomMode;
    }
  ): Promise<DmMessage | null> => {
    const res = await fetch(
      `${origin}/api/dm/${encodeURIComponent(username)}`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) return null;
    const created = (await res.json().catch(() => null)) as DmMessage | null;
    if (created && created.id) {
      const key = username.toLowerCase();
      setMessages((prev) =>
        prev.some((m) => m.id === created.id) ? prev : [...prev, created]
      );
      setMessagesByFriend((prev) => {
        const list = prev[key] ?? [];
        if (list.some((m) => m.id === created.id)) return prev;
        return { ...prev, [key]: [...list, created] };
      });
    }
    return created;
  };

  const handleDeleteDm = async (msgId: string) => {
    if (!selectedFriend) return;
    const key = selectedFriend.username.toLowerCase();
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
    setMessagesByFriend((prev) => ({
      ...prev,
      [key]: (prev[key] ?? []).filter((m) => m.id !== msgId),
    }));
    try {
      const res = await fetch(
        `${origin}/api/dm/${encodeURIComponent(
          selectedFriend.username
        )}/${encodeURIComponent(msgId)}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${session.token}`,
          },
        }
      );
      if (!res.ok) {
        pushToast("Не удалось удалить сообщение", "warning");
      }
    } catch {
      pushToast("Сервер недоступен", "error");
    }
  };

  const handleSendDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFriend) return;
    const text = draft.trim();
    if (!text) return;

    setSendingDm(true);
    try {
      const created = await sendDmPayload(selectedFriend.username, { text });
      if (created) {
        setDraft("");
      } else {
        pushToast("Не удалось отправить сообщение", "error");
      }
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setSendingDm(false);
    }
  };

  const handleCreateRoomAndInvite = async () => {
    if (!selectedFriend || invitingBusy) return;
    setInvitingBusy(true);
    const roomCode = makeRoomCode("SYNC");
    try {
      await sendDmPayload(selectedFriend.username, {
        text: `Залетай в общую комнату ${roomCode}! 🎬🎵`,
        room_invite_code: roomCode,
        room_invite_mode: "lounge",
      });
      pushToast(
        `Приглашение отправлено ${selectedFriend.display_name}, открываем комнату...`,
        "success"
      );
      await onJoinRoom(roomCode, "lounge", false, false);
    } catch {
      pushToast("Не удалось отправить приглашение", "error");
    } finally {
      setInvitingBusy(false);
    }
  };

  const handleCallFriend = async () => {
    if (!selectedFriend || invitingBusy) return;
    setInvitingBusy(true);
    const callRoomId = makeRoomCode("CALL");
    try {
      await sendDmPayload(selectedFriend.username, {
        text: "📞 Зову тебя на звонок!",
        room_invite_code: callRoomId,
        room_invite_mode: "lounge",
      });
      pushToast(
        `Звоним ${selectedFriend.display_name} (${callRoomId})...`,
        "success"
      );
      await onJoinRoom(callRoomId, "lounge", false, true);
    } catch {
      pushToast("Не удалось начать звонок", "error");
    } finally {
      setInvitingBusy(false);
    }
  };

  const renderAvatar = (
    displayName: string,
    color: string,
    avatarUrl?: string | null,
    online?: boolean,
    sizeClass = "w-10 h-10"
  ) => {
    const initials = (displayName || "?").slice(0, 2).toUpperCase();
    return (
      <div
        className={`relative ${sizeClass} rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0 ring-1 ring-white/15`}
        style={{ backgroundColor: color || "#FF4D4D" }}
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={displayName}
            className="w-full h-full object-cover rounded-full"
          />
        ) : (
          initials
        )}
        {online !== undefined && (
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full ring-2 ring-[#161922] ${
              online ? "bg-[#22C55E]" : "bg-zinc-600"
            }`}
            title={online ? "В сети" : "Не в сети"}
          />
        )}
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col gap-4 max-w-6xl mx-auto animate-fade-slide-up">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Users className="w-5 h-5 accent-text" />
            <span>Друзья и Личный Чат</span>
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Добавляйте друзей по @логину, переписывайтесь, звоните и зовите в
            комнату в 1 клик
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchFriends(false)}
          disabled={loadingFriends}
          className="glass-btn px-3 py-1.5 text-xs rounded-xl"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loadingFriends ? "animate-spin" : ""}`}
          />
          <span>Обновить</span>
        </button>
      </div>

      {/* Main Split Columns */}
      <div className="flex-1 min-h-[500px] grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* LEFT COLUMN: Add Friend + Requests + Friends List */}
        <div className="lg:col-span-5 glass-card rounded-3xl p-4 flex flex-col gap-4 min-h-0">
          {/* Add Friend Form */}
          <form onSubmit={handleAddFriend} className="space-y-2">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5 accent-text" />
              <span>Добавить в друзья</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={addUsername}
                onChange={(e) => setAddUsername(e.target.value)}
                placeholder="@username друга..."
                className="glass-input py-2 px-3 text-xs rounded-xl flex-1"
              />
              <button
                type="submit"
                disabled={addingFriend || !addUsername.trim()}
                className="velvet-btn px-3.5 py-2 text-xs rounded-xl shrink-0"
              >
                {addingFriend ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <span>Добавить</span>
                )}
              </button>
            </div>
          </form>

          {/* Incoming Friend Requests */}
          {incoming.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                  Входящие заявки
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#F5A623]/20 text-[#F5A623] border border-[#F5A623]/35">
                  {incoming.length}
                </span>
              </div>

              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {incoming.map((req) => (
                  <div
                    key={req.id}
                    className="rounded-2xl p-2.5 bg-[#0F1219] border border-white/[0.08] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {renderAvatar(
                        req.from_display_name,
                        req.from_avatar_color,
                        req.from_avatar_url,
                        undefined,
                        "w-8 h-8"
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {req.from_display_name}
                        </div>
                        <div className="text-[10px] text-zinc-400 truncate">
                          @{req.from_username}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busyActionId === req.id}
                        onClick={() => void handleAccept(req)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-[#22C55E]/20 border border-[#22C55E]/40 text-emerald-200 hover:bg-[#22C55E]/30 transition-colors"
                      >
                        <Check className="w-3 h-3" />
                        <span>Принять</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyActionId === req.id}
                        onClick={() => void handleDecline(req)}
                        className="p-1.5 rounded-xl bg-white/[0.05] border border-white/10 text-zinc-400 hover:text-red-300 hover:bg-[#FF4D4D]/15 transition-colors"
                        title="Отклонить"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Friends List */}
          <div className="flex-1 min-h-0 flex flex-col pt-2 border-t border-white/[0.07]">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Мои друзья
              </span>
              <span className="text-[11px] font-mono text-zinc-500">
                {friends.length}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
              {friends.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 text-zinc-500">
                  <Users className="w-8 h-8 mb-2 opacity-30" />
                  <p className="text-xs text-zinc-300">
                    Список друзей пока пуст
                  </p>
                  <p className="text-[11px] text-zinc-500 mt-1">
                    Введите @логин друга выше, чтобы отправить заявку
                  </p>
                </div>
              ) : (
                friends.map((friend) => {
                  const active = selectedUsername === friend.username;
                  return (
                    <div
                      key={friend.username}
                      onClick={() => setSelectedUsername(friend.username)}
                      className={`group flex items-center justify-between gap-2.5 p-2.5 rounded-2xl border cursor-pointer transition-all ${
                        active
                          ? "accent-pill-active"
                          : "bg-[#0F1219]/75 border-white/[0.06] hover:bg-white/[0.06] hover:border-white/15"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {renderAvatar(
                          friend.display_name,
                          friend.avatar_color,
                          friend.avatar_url,
                          friend.online,
                          "w-9 h-9"
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-white truncate">
                              {friend.display_name}
                            </span>
                            <span className="text-[10px] text-zinc-400 truncate">
                              @{friend.username}
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                            {friend.status_text ||
                              (friend.online ? "В сети" : "Не в сети")}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={busyActionId === friend.username}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRemoveFriend(friend);
                        }}
                        className="p-1.5 rounded-xl text-zinc-500 opacity-0 group-hover:opacity-100 hover:text-red-300 hover:bg-[#FF4D4D]/15 transition-all shrink-0"
                        title="Удалить из друзей"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Direct Messages Chat */}
        <div className="lg:col-span-7 glass-card rounded-3xl flex flex-col min-h-0 overflow-hidden">
          {!selectedFriend ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 text-zinc-500">
              <div className="w-16 h-16 rounded-3xl accent-pill flex items-center justify-center mb-4">
                <MessageCircle className="w-8 h-8" />
              </div>
              <h3 className="text-base font-bold text-white">
                Выберите друга для переписки
              </h3>
              <p className="text-xs text-zinc-400 max-w-xs mt-1.5 leading-relaxed">
                Открывайте личный чат, совершайте быстрые голосовые звонки или
                отправляйте 1-клик приглашение в комнату!
              </p>
            </div>
          ) : (
            <>
              {/* DM Header */}
              <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-3 flex-wrap bg-black/20">
                <div className="flex items-center gap-2.5 min-w-0">
                  {renderAvatar(
                    selectedFriend.display_name,
                    selectedFriend.avatar_color,
                    selectedFriend.avatar_url,
                    selectedFriend.online,
                    "w-9 h-9"
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">
                      {selectedFriend.display_name}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {selectedFriend.status_text ||
                        (selectedFriend.online
                          ? "Онлайн"
                          : `@${selectedFriend.username}`)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    disabled={invitingBusy}
                    onClick={() => void handleCallFriend()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[#22C55E]/20 border border-[#22C55E]/45 text-emerald-200 hover:bg-[#22C55E]/30 hover:text-white transition-all active:scale-95 disabled:opacity-50"
                    title="Создать приватный звонок и позвать друга"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>📞 Позвонить</span>
                  </button>

                  <button
                    type="button"
                    disabled={invitingBusy}
                    onClick={() => void handleCreateRoomAndInvite()}
                    className="velvet-btn px-3 py-2 text-xs rounded-xl"
                    title="Создать общую комнату и отправить приглашение"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Создать комнату и позвать</span>
                  </button>
                </div>
              </div>

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                {loadingDm && messages.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-zinc-400 text-xs gap-2">
                    <Loader2 className="w-4 h-4 animate-spin accent-text" />
                    <span>Загрузка переписки...</span>
                  </div>
                ) : messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-zinc-500 p-6">
                    <MessageCircle className="w-7 h-7 mb-2 opacity-30" />
                    <p className="text-xs text-zinc-300">
                      Начните диалог с {selectedFriend.display_name}
                    </p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMine =
                      msg.from_username.toLowerCase() ===
                      session.user.username.toLowerCase();
                    const inviteCode = msg.room_invite_code?.trim() || "";
                    const isCallInvite = inviteCode
                      .toUpperCase()
                      .startsWith("CALL-");
                    const inviteMode: RoomMode =
                      msg.room_invite_mode === "music"
                        ? "music"
                        : msg.room_invite_mode === "video"
                        ? "video"
                        : "lounge";

                    return (
                      <div
                        key={msg.id}
                        className={`group flex flex-col ${
                          isMine ? "items-end" : "items-start"
                        }`}
                      >
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 border space-y-2 ${
                            isMine
                              ? "rounded-br-md"
                              : "bg-[#1A1D26] border-white/[0.08] rounded-bl-md"
                          }`}
                          style={
                            isMine
                              ? {
                                  background: "var(--accent-soft)",
                                  borderColor: "var(--accent-border)",
                                }
                              : undefined
                          }
                        >
                          {msg.text && (
                            <p className="text-xs text-zinc-100 leading-relaxed break-words whitespace-pre-wrap">
                              {msg.text}
                            </p>
                          )}

                          {/* Special Clickable Room / Call Invite Card */}
                          {inviteCode && (
                            <button
                              type="button"
                              onClick={() =>
                                void onJoinRoom(
                                  inviteCode,
                                  inviteMode,
                                  false,
                                  isCallInvite
                                )
                              }
                              className={`w-full text-left rounded-xl p-2.5 border flex items-center justify-between gap-3 transition-all hover:scale-[1.01] active:scale-[0.99] ${
                                isCallInvite
                                  ? "bg-[#22C55E]/18 border-[#22C55E]/45 text-emerald-100 hover:bg-[#22C55E]/28"
                                  : "bg-[#0F1219]/90 border-white/15 text-white hover:border-[var(--accent-border)]"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div
                                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                                    isCallInvite
                                      ? "bg-[#22C55E] text-[#050507]"
                                      : "velvet-gradient"
                                  }`}
                                >
                                  {isCallInvite ? (
                                    <PhoneCall className="w-4 h-4" />
                                  ) : (
                                    <Film className="w-4 h-4" />
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-xs font-bold truncate">
                                    {isCallInvite
                                      ? "📞 Звонок — Принять"
                                      : `🎬 Приглашение в комнату ${inviteCode}`}
                                  </div>
                                  <div className="text-[10px] opacity-80 font-mono">
                                    {isCallInvite
                                      ? `Комната ${inviteCode} · Авто-голос`
                                      : "Нажмите, чтобы войти"}
                                  </div>
                                </div>
                              </div>
                              <span
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 ${
                                  isCallInvite
                                    ? "bg-[#22C55E] text-[#050507]"
                                    : "velvet-gradient"
                                }`}
                              >
                                {isCallInvite ? "Принять" : "Войти"}
                              </span>
                            </button>
                          )}

                          <div className="flex items-center justify-end gap-1.5">
                            {isMine && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteDm(msg.id)}
                                className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded-md text-zinc-400 hover:text-red-300 hover:bg-white/10 transition-all"
                                title="Удалить сообщение"
                                aria-label="Удалить сообщение"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                            <span className="text-[10px] text-zinc-400 font-mono">
                              {formatClock(msg.timestamp_ms)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={dmEndRef} />
              </div>

              {/* Quick Emoji Strip + Input Bar */}
              <div className="border-t border-white/[0.08] p-3 space-y-2 bg-black/20">
                <div className="flex items-center gap-1 overflow-x-auto">
                  {DM_QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => setDraft((prev) => `${prev}${emoji}`)}
                      className="w-7 h-7 rounded-lg hover:bg-white/10 active:scale-90 transition-transform text-sm shrink-0"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleSendDm} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={`Написать ${selectedFriend.display_name}...`}
                    maxLength={800}
                    className="glass-input py-2 px-3.5 text-xs rounded-2xl flex-1"
                  />
                  <button
                    type="submit"
                    disabled={sendingDm || !draft.trim()}
                    className="velvet-btn p-2.5 rounded-2xl shrink-0"
                    aria-label="Отправить сообщение"
                  >
                    {sendingDm ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
