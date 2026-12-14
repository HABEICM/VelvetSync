import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Clock,
  Film,
  Loader2,
  MessageCircle,
  PhoneCall,
  Send,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import type { RoomMode } from "../types/protocol";
import {
  sendTypingIndicator,
  type WsDmDeletedDetail,
  type WsDmReceivedDetail,
  type WsDmTypingDetail,
} from "../hooks/useUserSocket";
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
const QUICK_DM_REACTIONS = ["❤️", "🔥", "😂", "👍"] as const;
const GROUP_WINDOW_MS = 3 * 60 * 1000;
const SOCIAL_CACHE_KEY = "velvetsync_social_cache_v1";

function parseReplyMessage(text: string): {
  quoteAuthor: string;
  quoteText: string;
  body: string;
} | null {
  if (!text.startsWith("> ")) return null;
  const nlIdx = text.indexOf("\n");
  if (nlIdx < 0) return null;
  const headerLine = text.slice(2, nlIdx).trim();
  const body = text.slice(nlIdx + 1);
  const colonIdx = headerLine.indexOf(":");
  if (colonIdx > 0) {
    return {
      quoteAuthor: headerLine.slice(0, colonIdx).trim(),
      quoteText: headerLine.slice(colonIdx + 1).trim(),
      body,
    };
  }
  return {
    quoteAuthor: "",
    quoteText: headerLine,
    body,
  };
}

function openUserProfile(username: string): void {
  const clean = username.trim();
  if (!clean) return;
  window.dispatchEvent(
    new CustomEvent("velvetsync:open-profile", { detail: { username: clean } })
  );
}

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
  const [replyTo, setReplyTo] = useState<{ author: string; text: string } | null>(
    null
  );
  const [dmReactions, setDmReactions] = useState<Record<string, string[]>>({});
  const [invitingBusy, setInvitingBusy] = useState(false);
  const [deleteModalMsg, setDeleteModalMsg] = useState<DmMessage | null>(null);
  const [isFriendTyping, setIsFriendTyping] = useState(false);

  const dmEndRef = useRef<HTMLDivElement>(null);
  const dmInputRef = useRef<HTMLInputElement>(null);
  const prevMsgCountRef = useRef(0);
  const lastTypingSentRef = useRef(0);
  const typingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedUsernameRef = useRef<string | null>(selectedUsername);
  selectedUsernameRef.current = selectedUsername;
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
            if (msg && msg.id && !msg.id.startsWith("temp-") && !seenIds.has(msg.id)) {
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
    const timer = setInterval(() => void fetchFriends(true), 12000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [currentUsername, origin, session.token, fetchFriends]);

  // Realtime User WebSocket listeners: instant DM receive, instant DM deletion, typing indicator, friend updates
  useEffect(() => {
    const onWsDmReceived = (e: Event) => {
      const detail = (e as CustomEvent<WsDmReceivedDetail>).detail;
      const msg = detail?.message;
      if (!msg?.id) return;

      const meLower = currentUsername.toLowerCase();
      const fromLower = msg.from_username.toLowerCase();
      const friendKey =
        fromLower === meLower
          ? msg.to_username.toLowerCase()
          : fromLower;
      if (!friendKey) return;

      if (fromLower === selectedUsernameRef.current?.toLowerCase()) {
        setIsFriendTyping(false);
        if (typingClearTimerRef.current !== null) {
          clearTimeout(typingClearTimerRef.current);
          typingClearTimerRef.current = null;
        }
      }

      const mergeConfirmed = (list: DmMessage[]): DmMessage[] => {
        if (list.some((m) => m.id === msg.id)) return list;
        if (fromLower === meLower) {
          const tempIdx = list.findIndex(
            (m) => m.id.startsWith("temp-") && m.text === msg.text
          );
          if (tempIdx >= 0) {
            const copy = [...list];
            copy[tempIdx] = msg;
            return copy.sort(
              (a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0)
            );
          }
        }
        return [...list, msg].sort(
          (a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0)
        );
      };

      setMessagesByFriend((prev) => {
        const list = prev[friendKey] ?? [];
        const nextList = mergeConfirmed(list);
        if (nextList === list) return prev;
        const nextMap = { ...prev, [friendKey]: nextList };
        writeSocialCache(currentUsername, {
          friends: friendsRef.current,
          messagesByFriend: nextMap,
          updatedAt: Date.now(),
        });
        return nextMap;
      });

      if (selectedUsernameRef.current?.toLowerCase() === friendKey) {
        setMessages((prev) => mergeConfirmed(prev));
      }
    };

    const onWsDmDeleted = (e: Event) => {
      const detail = (e as CustomEvent<WsDmDeletedDetail>).detail;
      const messageId = detail?.message_id;
      if (!messageId) return;

      setMessages((prev) =>
        prev.some((m) => m.id === messageId)
          ? prev.filter((m) => m.id !== messageId)
          : prev
      );

      setMessagesByFriend((prev) => {
        const nextMap: Record<string, DmMessage[]> = {};
        for (const [k, list] of Object.entries(prev)) {
          nextMap[k] = list.filter((m) => m.id !== messageId);
        }
        writeSocialCache(currentUsername, {
          friends: friendsRef.current,
          messagesByFriend: nextMap,
          updatedAt: Date.now(),
        });
        return nextMap;
      });

      setDeleteModalMsg((prev) => (prev?.id === messageId ? null : prev));
    };

    const onWsDmTyping = (e: Event) => {
      const detail = (e as CustomEvent<WsDmTypingDetail>).detail;
      const fromUser = detail?.from_username?.trim().toLowerCase();
      if (!fromUser) return;
      if (fromUser !== selectedUsernameRef.current?.toLowerCase()) return;

      setIsFriendTyping(true);
      if (typingClearTimerRef.current !== null) {
        clearTimeout(typingClearTimerRef.current);
      }
      typingClearTimerRef.current = setTimeout(() => {
        typingClearTimerRef.current = null;
        setIsFriendTyping(false);
      }, 3500);
    };

    const onWsFriendUpdate = () => {
      void fetchFriends(true);
    };

    window.addEventListener("velvetsync:ws-dm-received", onWsDmReceived);
    window.addEventListener("velvetsync:ws-dm-deleted", onWsDmDeleted);
    window.addEventListener("velvetsync:ws-dm-typing", onWsDmTyping);
    window.addEventListener("velvetsync:ws-friend-update", onWsFriendUpdate);
    return () => {
      window.removeEventListener("velvetsync:ws-dm-received", onWsDmReceived);
      window.removeEventListener("velvetsync:ws-dm-deleted", onWsDmDeleted);
      window.removeEventListener("velvetsync:ws-dm-typing", onWsDmTyping);
      window.removeEventListener("velvetsync:ws-friend-update", onWsFriendUpdate);
      if (typingClearTimerRef.current !== null) {
        clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = null;
      }
    };
  }, [currentUsername, fetchFriends]);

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
          // Server is the source of truth: replace local list so deleted messages never resurrect from cache,
          // while preserving any in-flight optimistic temp messages
          const sortedRemote = [...data]
            .filter((m) => m && m.id)
            .sort((a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0));

          const keepPending = (list: DmMessage[]): DmMessage[] => {
            const pending = list.filter((m) => m.id.startsWith("temp-"));
            return pending.length > 0
              ? [...sortedRemote, ...pending].sort(
                  (a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0)
                )
              : sortedRemote;
          };

          setMessagesByFriend((prev) => {
            const nextList = keepPending(prev[key] ?? []);
            const nextMap = { ...prev, [key]: nextList };
            writeSocialCache(currentUsername, {
              friends: friendsRef.current,
              messagesByFriend: { ...prev, [key]: sortedRemote },
              updatedAt: Date.now(),
            });
            return nextMap;
          });
          if (selectedUsernameRef.current?.toLowerCase() === key) {
            setMessages((prev) => keepPending(prev));
          }
        }
      } catch {
        // Ignore transient network errors — cached messages remain visible
      } finally {
        if (!silent) setLoadingDm(false);
      }
    },
    [origin, session.token, currentUsername]
  );

  // Hydrate cached DMs instantly on friend select, then lightweight fallback poll every 12s
  useEffect(() => {
    setIsFriendTyping(false);
    setDeleteModalMsg(null);
    if (typingClearTimerRef.current !== null) {
      clearTimeout(typingClearTimerRef.current);
      typingClearTimerRef.current = null;
    }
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
    }, 12000);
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

  useEffect(() => {
    if (!deleteModalMsg) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDeleteModalMsg(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deleteModalMsg]);

  const sendDmPayload = async (
    username: string,
    payload: {
      text: string;
      room_invite_code?: string;
      room_invite_mode?: RoomMode;
    },
    tempId?: string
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
      const reconcile = (list: DmMessage[]): DmMessage[] => {
        const withoutTemp = tempId ? list.filter((m) => m.id !== tempId) : list;
        if (withoutTemp.some((m) => m.id === created.id)) return withoutTemp;
        return [...withoutTemp, created].sort(
          (a, b) => (a.timestamp_ms || 0) - (b.timestamp_ms || 0)
        );
      };
      if (selectedUsernameRef.current?.toLowerCase() === key) {
        setMessages((prev) => reconcile(prev));
      }
      setMessagesByFriend((prev) => {
        const nextList = reconcile(prev[key] ?? []);
        const nextMap = { ...prev, [key]: nextList };
        writeSocialCache(currentUsername, {
          friends: friendsRef.current,
          messagesByFriend: nextMap,
          updatedAt: Date.now(),
        });
        return nextMap;
      });
    }
    return created;
  };

  const handleDeleteDm = async (msgId: string, scope: "me" | "all" = "me") => {
    if (!selectedFriend) return;
    const key = selectedFriend.username.toLowerCase();
    setDeleteModalMsg(null);
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
    setMessagesByFriend((prev) => {
      const nextMap = {
        ...prev,
        [key]: (prev[key] ?? []).filter((m) => m.id !== msgId),
      };
      writeSocialCache(currentUsername, {
        friends: friendsRef.current,
        messagesByFriend: nextMap,
        updatedAt: Date.now(),
      });
      return nextMap;
    });
    if (msgId.startsWith("temp-")) return;
    try {
      const res = await fetch(
        `${origin}/api/dm/${encodeURIComponent(
          selectedFriend.username
        )}/${encodeURIComponent(msgId)}?scope=${scope}`,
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

  const toggleDmReaction = (msgId: string, emoji: string) => {
    setDmReactions((prev) => {
      const current = prev[msgId] ?? [];
      const exists = current.includes(emoji);
      const next = exists
        ? current.filter((e) => e !== emoji)
        : [...current, emoji];
      return { ...prev, [msgId]: next };
    });
  };

  const handleCopyDm = (text: string) => {
    const parsed = parseReplyMessage(text);
    const clean = parsed ? parsed.body : text;
    void navigator.clipboard?.writeText(clean).catch(() => {});
    pushToast("Сообщение скопировано", "info");
  };

  const handleSendDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFriend) return;
    const text = draft.trim();
    if (!text) return;

    const targetUsername = selectedFriend.username;
    const key = targetUsername.toLowerCase();
    const payloadText = replyTo
      ? `> ${replyTo.author}: ${replyTo.text.replace(/\s+/g, " ").slice(0, 80)}\n${text}`
      : text;

    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const optimisticMsg: DmMessage = {
      id: tempId,
      from_username: currentUsername,
      to_username: targetUsername,
      text: payloadText,
      timestamp_ms: Date.now(),
    };

    // Optimistic instant display (Telegram-style)
    setDraft("");
    setReplyTo(null);
    setMessages((prev) => [...prev, optimisticMsg]);
    setMessagesByFriend((prev) => ({
      ...prev,
      [key]: [...(prev[key] ?? []), optimisticMsg],
    }));

    const removeTemp = () => {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setMessagesByFriend((prev) => ({
        ...prev,
        [key]: (prev[key] ?? []).filter((m) => m.id !== tempId),
      }));
    };

    try {
      const created = await sendDmPayload(
        targetUsername,
        { text: payloadText },
        tempId
      );
      if (!created) {
        removeTemp();
        setDraft((prev) => (prev ? prev : text));
        pushToast("Не удалось отправить сообщение", "error");
      }
    } catch {
      removeTemp();
      setDraft((prev) => (prev ? prev : text));
      pushToast("Сервер недоступен", "error");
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
      try {
        await fetch(`${origin}/api/call/signal`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            token: session.token,
            to_username: selectedFriend.username,
            action: "ring",
            room_id: callRoomId,
          }),
        });
      } catch {
        // Proceed even if ring signal fails transiently
      }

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

        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-medium text-emerald-300">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Обновляется автоматически</span>
        </div>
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
                    <button
                      type="button"
                      onClick={() => openUserProfile(req.from_username)}
                      className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-85 transition-opacity"
                      title={`Открыть профиль @${req.from_username}`}
                    >
                      {renderAvatar(
                        req.from_display_name,
                        req.from_avatar_color,
                        req.from_avatar_url,
                        undefined,
                        "w-8 h-8"
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white hover:underline truncate">
                          {req.from_display_name}
                        </div>
                        <div className="text-[10px] text-zinc-400 truncate">
                          @{req.from_username}
                        </div>
                      </div>
                    </button>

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
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openUserProfile(friend.username);
                          }}
                          className="shrink-0 hover:scale-105 transition-transform"
                          title={`Открыть профиль @${friend.username}`}
                        >
                          {renderAvatar(
                            friend.display_name,
                            friend.avatar_color,
                            friend.avatar_url,
                            friend.online,
                            "w-9 h-9"
                          )}
                        </button>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openUserProfile(friend.username);
                              }}
                              className="text-xs font-semibold text-white hover:underline truncate"
                              title={`Открыть профиль @${friend.username}`}
                            >
                              {friend.display_name}
                            </button>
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
                <button
                  type="button"
                  onClick={() => openUserProfile(selectedFriend.username)}
                  className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-90 transition-opacity"
                  title={`Открыть профиль @${selectedFriend.username}`}
                >
                  {renderAvatar(
                    selectedFriend.display_name,
                    selectedFriend.avatar_color,
                    selectedFriend.avatar_url,
                    selectedFriend.online,
                    "w-9 h-9"
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white hover:underline truncate">
                      {selectedFriend.display_name}
                    </div>
                    <div className="text-[11px] truncate">
                      {isFriendTyping ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400 font-medium animate-pulse">
                          <span>печатает...</span>
                        </span>
                      ) : (
                        <span className="text-zinc-400">
                          {selectedFriend.status_text ||
                            (selectedFriend.online
                              ? "Онлайн"
                              : `@${selectedFriend.username}`)}
                        </span>
                      )}
                    </div>
                  </div>
                </button>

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
              <div className="flex-1 overflow-y-auto p-4">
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
                  messages.map((msg, idx) => {
                    const isMine =
                      msg.from_username.toLowerCase() ===
                      session.user.username.toLowerCase();
                    const prevMsg = idx > 0 ? messages[idx - 1] : null;
                    const isGrouped = Boolean(
                      prevMsg &&
                        prevMsg.from_username.toLowerCase() ===
                          msg.from_username.toLowerCase() &&
                        msg.timestamp_ms - prevMsg.timestamp_ms < GROUP_WINDOW_MS
                    );
                    const authorDisplayName = isMine
                      ? session.user.display_name || session.user.username
                      : selectedFriend.display_name;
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
                    const parsedReply = parseReplyMessage(msg.text || "");
                    const reactionsList = dmReactions[msg.id] ?? [];

                    return (
                      <div
                        key={msg.id}
                        className={`group flex flex-col ${
                          isMine ? "items-end" : "items-start"
                        } ${idx === 0 ? "" : isGrouped ? "mt-1" : "mt-3"}`}
                      >
                        {!isGrouped && (
                          <button
                            type="button"
                            onClick={() => openUserProfile(msg.from_username)}
                            className="flex items-center gap-1.5 mb-1 px-1 text-[11px] font-semibold text-zinc-300 hover:text-white hover:underline transition-colors"
                            title={`Открыть профиль @${msg.from_username}`}
                          >
                            <span>{authorDisplayName}</span>
                          </button>
                        )}

                        <div
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setDeleteModalMsg(msg);
                          }}
                          className={`relative max-w-[82%] rounded-2xl px-3.5 py-2 border space-y-1.5 ${
                            isMine
                              ? isGrouped
                                ? "rounded-tr-md rounded-br-md"
                                : "rounded-br-md"
                              : isGrouped
                              ? "bg-[#1A1D26] border-white/[0.08] rounded-tl-md rounded-bl-md"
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
                          {/* Hover Quick Actions Bar */}
                          <div
                            className={`absolute -top-3 ${
                              isMine ? "right-2" : "left-2"
                            } z-20 opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto focus-within:pointer-events-auto flex items-center gap-0.5 px-1.5 py-0.5 rounded-xl bg-[#12151E]/95 border border-white/15 shadow-lg transition-opacity`}
                          >
                            {QUICK_DM_REACTIONS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => toggleDmReaction(msg.id, emoji)}
                                className="w-5 h-5 rounded-md hover:bg-white/15 flex items-center justify-center text-[11px] transition-transform hover:scale-110"
                                title={`Реакция ${emoji}`}
                              >
                                {emoji}
                              </button>
                            ))}
                            <span className="w-px h-3 bg-white/15 mx-0.5" />
                            <button
                              type="button"
                              onClick={() => {
                                const snippet = parsedReply
                                  ? parsedReply.body
                                  : msg.text || inviteCode;
                                setReplyTo({
                                  author: authorDisplayName,
                                  text: snippet,
                                });
                                dmInputRef.current?.focus();
                              }}
                              className="px-1 py-0.5 rounded-md text-[11px] text-zinc-300 hover:text-white hover:bg-white/10"
                              title="Ответить"
                            >
                              ↩️
                            </button>
                            {msg.text && (
                              <button
                                type="button"
                                onClick={() => handleCopyDm(msg.text)}
                                className="px-1 py-0.5 rounded-md text-[11px] text-zinc-300 hover:text-white hover:bg-white/10"
                                title="Копировать"
                              >
                                📋
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDeleteModalMsg(msg)}
                              className="px-1 py-0.5 rounded-md text-[11px] text-zinc-300 hover:text-red-300 hover:bg-white/10"
                              title="Удалить сообщение"
                              aria-label="Удалить сообщение"
                            >
                              🗑️
                            </button>
                          </div>

                          {msg.text &&
                            (parsedReply ? (
                              <div className="space-y-1">
                                <div className="pl-2.5 py-1 rounded-r-lg bg-black/25 border-l-2 border-[var(--accent-1,#FF4D4D)] text-[11px]">
                                  {parsedReply.quoteAuthor && (
                                    <div className="font-semibold accent-text truncate">
                                      {parsedReply.quoteAuthor}
                                    </div>
                                  )}
                                  <div className="text-zinc-400 truncate">
                                    {parsedReply.quoteText}
                                  </div>
                                </div>
                                <p className="text-xs text-zinc-100 leading-relaxed break-words whitespace-pre-wrap">
                                  {parsedReply.body}
                                </p>
                              </div>
                            ) : (
                              <p className="text-xs text-zinc-100 leading-relaxed break-words whitespace-pre-wrap">
                                {msg.text}
                              </p>
                            ))}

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

                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center flex-wrap gap-1">
                              {reactionsList.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => toggleDmReaction(msg.id, emoji)}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[11px] bg-white/[0.08] border border-white/15 hover:bg-white/15 transition-colors"
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                            <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400 font-mono shrink-0">
                              <span>{formatClock(msg.timestamp_ms)}</span>
                              {msg.id.startsWith("temp-") && (
                                <Clock
                                  className="w-3 h-3 text-zinc-400 animate-pulse"
                                  aria-label="Отправка..."
                                />
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={dmEndRef} />
              </div>

              {/* Reply Preview Bar */}
              {replyTo && (
                <div className="px-3.5 pt-2 pb-1 border-t border-white/[0.08] bg-black/30 flex items-center justify-between gap-2">
                  <div className="pl-2.5 border-l-2 border-[var(--accent-1,#FF4D4D)] min-w-0 flex-1">
                    <div className="text-[11px] font-semibold accent-text truncate">
                      ↩️ Ответ для {replyTo.author}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {replyTo.text}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 shrink-0"
                    aria-label="Отменить ответ"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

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
                    ref={dmInputRef}
                    type="text"
                    value={draft}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setDraft(nextVal);
                      if (
                        selectedFriend &&
                        nextVal.trim().length > 0 &&
                        Date.now() - lastTypingSentRef.current >= 2000
                      ) {
                        lastTypingSentRef.current = Date.now();
                        sendTypingIndicator(selectedFriend.username);
                      }
                    }}
                    placeholder={`Написать ${selectedFriend.display_name}...`}
                    maxLength={800}
                    className="glass-input py-2 px-3.5 text-xs rounded-2xl flex-1"
                  />
                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    className="velvet-btn p-2.5 rounded-2xl shrink-0"
                    aria-label="Отправить сообщение"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Telegram-style Liquid Glass Delete Confirmation Modal */}
      {deleteModalMsg && selectedFriend && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/65 backdrop-blur-md animate-fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeleteModalMsg(null);
          }}
        >
          <div className="glass-panel glow-border rounded-3xl w-full max-w-sm p-5 shadow-2xl animate-modal-in space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-[#FF4D4D]/15 border border-[#FF4D4D]/35 flex items-center justify-center text-[#FF6B6B] shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Удалить сообщение?
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    Выберите способ удаления
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModalMsg(null)}
                className="p-1.5 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
                aria-label="Закрыть"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {deleteModalMsg.text && (
              <div className="px-3 py-2 rounded-2xl bg-black/35 border border-white/[0.08] text-xs text-zinc-300 line-clamp-2 break-words">
                {parseReplyMessage(deleteModalMsg.text)?.body ||
                  deleteModalMsg.text}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {deleteModalMsg.from_username.toLowerCase() ===
                currentUsername.toLowerCase() && (
                <button
                  type="button"
                  onClick={() => void handleDeleteDm(deleteModalMsg.id, "all")}
                  className="w-full py-2.5 px-4 rounded-2xl text-xs font-semibold bg-[#FF4D4D]/20 hover:bg-[#FF4D4D]/30 border border-[#FF4D4D]/50 text-[#FF8585] hover:text-white transition-all flex items-center justify-center gap-2"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Удалить у всех</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleDeleteDm(deleteModalMsg.id, "me")}
                className="w-full py-2.5 px-4 rounded-2xl text-xs font-semibold glass-btn justify-center"
              >
                <span>Удалить только у себя</span>
              </button>

              <button
                type="button"
                onClick={() => setDeleteModalMsg(null)}
                className="w-full py-2 px-4 rounded-2xl text-xs font-medium text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
