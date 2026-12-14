import React, { useEffect, useRef, useState } from "react";
import {
  Award,
  Check,
  Film,
  Loader2,
  MessageCircle,
  Sparkles,
  Trophy,
  UserPlus,
  X,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { wsToHttpOrigin, type AuthSession } from "./AuthScreen";
import type { UserProfile } from "../types/protocol";

interface ProfileModalProps {
  session: AuthSession;
  serverWsUrl: string;
}

const BADGE_LABELS: Record<string, { label: string; style: string }> = {
  admin: {
    label: "👑 Админ",
    style: "bg-amber-400/20 border-amber-400/45 text-amber-200",
  },
  founder: {
    label: "💎 Основатель",
    style: "bg-sky-400/20 border-sky-400/45 text-sky-200",
  },
  champion: {
    label: "🏆 Чемпион",
    style: "bg-yellow-400/20 border-yellow-400/45 text-yellow-200",
  },
  cinephile: {
    label: "🎬 Киноман",
    style: "bg-rose-400/20 border-rose-400/45 text-rose-200",
  },
  meloman: {
    label: "🎧 Меломан",
    style: "bg-violet-400/20 border-violet-400/45 text-violet-200",
  },
  vip: {
    label: "✨ VIP",
    style: "bg-emerald-400/20 border-emerald-400/45 text-emerald-200",
  },
};

const GAME_LABELS: Record<string, string> = {
  popcorn: "🍿 Popcorn Rush",
  breaker: "🧱 Neon Breaker",
  flappy: "🐦 Flappy Popcorn",
  cosmic: "🚀 Cosmic Blaster",
};

const SOCIAL_CACHE_KEY = "velvetsync_social_cache_v1";

interface CachedFriendEntry {
  username: string;
  display_name?: string;
  avatar_color?: string;
  avatar_url?: string | null;
  status_text?: string | null;
}

function readCachedFriends(currentUsername: string): CachedFriendEntry[] {
  const key = currentUsername.trim().toLowerCase();
  if (!key) return [];
  try {
    const raw = localStorage.getItem(SOCIAL_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<
      string,
      { friends?: CachedFriendEntry[] }
    >;
    const entry = parsed?.[key];
    return Array.isArray(entry?.friends) ? entry.friends : [];
  } catch {
    return [];
  }
}

export const ProfileModal: React.FC<ProfileModalProps> = ({
  session,
  serverWsUrl,
}) => {
  const pushToast = useRoomStore((s) => s.pushToast);

  const [targetUsername, setTargetUsername] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [addingFriend, setAddingFriend] = useState(false);
  const [friendRequested, setFriendRequested] = useState(false);
  const [isFriend, setIsFriend] = useState(false);

  const sessionRef = useRef(session);
  sessionRef.current = session;

  useEffect(() => {
    const onOpenProfile = (e: Event) => {
      const detail = (e as CustomEvent<{ username?: string }>).detail;
      const uname = detail?.username?.trim();
      if (!uname) return;
      setTargetUsername(uname);
      setFriendRequested(false);
      setIsFriend(false);
    };
    window.addEventListener("velvetsync:open-profile", onOpenProfile);
    return () =>
      window.removeEventListener("velvetsync:open-profile", onOpenProfile);
  }, []);

  useEffect(() => {
    if (!targetUsername) {
      setProfile(null);
      return;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTargetUsername(null);
    };
    window.addEventListener("keydown", onKey);

    let active = true;
    const loadProfile = async () => {
      const currentSession = sessionRef.current;
      const clean = targetUsername.trim();
      const lower = clean.toLowerCase();
      const isSelf =
        lower === currentSession.user.username.toLowerCase() ||
        lower === currentSession.user.display_name.toLowerCase();

      const cachedFriends = readCachedFriends(currentSession.user.username);
      const cachedFriend = !isSelf
        ? cachedFriends.find(
            (f) =>
              f.username.toLowerCase() === lower ||
              (f.display_name && f.display_name.toLowerCase() === lower)
          )
        : undefined;

      setIsFriend(Boolean(cachedFriend));

      const buildFallback = (): UserProfile => {
        if (isSelf) {
          const st = useSettingsStore.getState();
          return {
            username: currentSession.user.username,
            display_name: currentSession.user.display_name,
            avatar_color: currentSession.user.avatar_color || "#FF4D4D",
            avatar_url: currentSession.user.avatar_url ?? null,
            bio: st.profileBio || "",
            status_text: st.profileStatus || currentSession.user.status_text || "",
            banner_color: st.profileBannerColor || "#f43f5e",
            favorite_movie: st.profileFavoriteMovie || "",
            badges: [],
            best_scores: {},
          };
        }
        const peer = useRoomStore
          .getState()
          .peers.find((p) => p.nickname.toLowerCase() === lower);
        return {
          username: cachedFriend?.username || clean,
          display_name: cachedFriend?.display_name || peer?.nickname || clean,
          avatar_color:
            cachedFriend?.avatar_color || peer?.avatar_color || "#FF4D4D",
          avatar_url:
            peer?.avatar_url || cachedFriend?.avatar_url || null,
          bio: "",
          status_text: cachedFriend?.status_text || peer?.status_text || "",
          banner_color:
            cachedFriend?.avatar_color || peer?.avatar_color || "#f43f5e",
          favorite_movie: "",
          badges: [],
          best_scores: {},
        };
      };

      // Immediately render fallback profile so modal opens instantaneously without blank flash
      const fallbackProfile = buildFallback();
      setProfile(fallbackProfile);
      setLoading(true);

      const origin = wsToHttpOrigin(serverWsUrl);

      // Verify friendship status against live server friends list in parallel
      const checkFriendship = async () => {
        if (isSelf || !currentSession.token) return;
        try {
          const friendsRes = await fetch(`${origin}/api/friends`, {
            headers: { Authorization: `Bearer ${currentSession.token}` },
          });
          if (!friendsRes.ok || !active) return;
          const friendsData = (await friendsRes.json().catch(() => ({}))) as {
            friends?: CachedFriendEntry[];
          };
          const list = Array.isArray(friendsData.friends)
            ? friendsData.friends
            : [];
          const matched = list.find(
            (f) =>
              f.username.toLowerCase() === lower ||
              f.username.toLowerCase() ===
                fallbackProfile.username.toLowerCase() ||
              (f.display_name && f.display_name.toLowerCase() === lower)
          );
          if (active) {
            setIsFriend(Boolean(matched));
            if (matched?.avatar_url) {
              setProfile((prev) =>
                prev && !prev.avatar_url
                  ? { ...prev, avatar_url: matched.avatar_url }
                  : prev
              );
            }
          }
        } catch {
          // Keep cached friendship status on network error
        }
      };

      void checkFriendship();

      try {
        const res = await fetch(
          `${origin}/api/profile/${encodeURIComponent(clean)}`
        );
        if (res.ok && active) {
          const data = (await res.json()) as Partial<UserProfile>;
          const resolvedUsername = data.username || fallbackProfile.username;
          const resolvedLower = resolvedUsername.toLowerCase();
          if (
            !isSelf &&
            cachedFriends.some((f) => f.username.toLowerCase() === resolvedLower)
          ) {
            setIsFriend(true);
          }
          setProfile((prev) => ({
            username: resolvedUsername,
            display_name: data.display_name || fallbackProfile.display_name,
            avatar_color: data.avatar_color || fallbackProfile.avatar_color,
            avatar_url:
              data.avatar_url ||
              prev?.avatar_url ||
              fallbackProfile.avatar_url,
            bio: data.bio ?? fallbackProfile.bio,
            status_text: data.status_text ?? fallbackProfile.status_text,
            banner_color: data.banner_color || fallbackProfile.banner_color,
            favorite_movie: data.favorite_movie ?? fallbackProfile.favorite_movie,
            badges: Array.isArray(data.badges)
              ? data.badges
              : fallbackProfile.badges,
            best_scores:
              data.best_scores && typeof data.best_scores === "object"
                ? data.best_scores
                : fallbackProfile.best_scores,
          }));
        }
      } catch {
        // Keep instant fallback profile on network error
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadProfile();
    return () => {
      active = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [targetUsername, serverWsUrl, session.user.username]);

  if (!targetUsername) return null;

  const isOwnProfile =
    profile !== null &&
    profile.username.toLowerCase() === session.user.username.toLowerCase();

  const handleOpenDm = () => {
    if (!profile) return;
    const uname = profile.username;
    setTargetUsername(null);
    window.dispatchEvent(
      new CustomEvent("velvetsync:open-dm", {
        detail: { username: uname },
      })
    );
  };

  const handleAddFriend = async () => {
    if (!profile || addingFriend || friendRequested) return;
    setAddingFriend(true);
    try {
      const origin = wsToHttpOrigin(serverWsUrl);
      const res = await fetch(`${origin}/api/friends/request`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ username: profile.username }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (res.ok) {
        setFriendRequested(true);
        pushToast(
          data.message || `Заявка в друзья отправлена @${profile.username}`,
          "success"
        );
      } else {
        pushToast(data.error || "Не удалось отправить заявку в друзья", "warning");
      }
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setAddingFriend(false);
    }
  };

  const bannerColor = profile?.banner_color || "#f43f5e";
  const initials = (profile?.display_name || targetUsername)
    .slice(0, 2)
    .toUpperCase();
  const scoreEntries = Object.entries(profile?.best_scores || {}).filter(
    ([, val]) => typeof val === "number" && val > 0
  );

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/70 backdrop-blur-md animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setTargetUsername(null);
      }}
    >
      <div className="relative glass-panel glow-border ui-rounded w-full max-w-md max-h-[88vh] overflow-y-auto shadow-2xl animate-modal-in">
        {/* Colored Gradient Banner */}
        <div
          className="relative h-28 w-full overflow-hidden shrink-0"
          style={{
            background: `linear-gradient(135deg, ${bannerColor} 0%, ${bannerColor}99 50%, #0b0d12 100%)`,
          }}
        >
          <div
            className="absolute inset-0 opacity-30 pointer-events-none"
            style={{
              background:
                "radial-gradient(circle at 25% 20%, rgba(255,255,255,0.45), transparent 60%)",
            }}
          />
          <button
            type="button"
            onClick={() => setTargetUsername(null)}
            className="absolute top-3 right-3 z-20 p-2 rounded-full bg-black/50 hover:bg-black/75 text-white/90 hover:text-white backdrop-blur-md border border-white/15 transition-colors"
            aria-label="Закрыть профиль"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 pb-6">
          {/* Perfectly Circular Overlapping Avatar with Online Dot */}
          <div className="relative z-10 -mt-12 mb-3 flex items-end justify-between gap-3">
            <div className="relative shrink-0">
              <div
                className="w-24 h-24 rounded-full overflow-hidden ring-4 ring-[#11141E] shadow-2xl flex items-center justify-center text-2xl font-extrabold text-white"
                style={{
                  backgroundColor: profile?.avatar_color || "#FF4D4D",
                }}
              >
                {profile?.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt={profile.display_name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  initials
                )}
              </div>
              <span
                className="absolute bottom-1 right-1 w-4 h-4 rounded-full bg-[#22C55E] ring-[3px] ring-[#11141E] shadow-md"
                title="В сети"
              />
            </div>

            {loading && (
              <div className="inline-flex items-center gap-1.5 text-xs text-zinc-400 pb-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin accent-text" />
                <span>Обновление...</span>
              </div>
            )}
          </div>

          {profile && (
            <div className="space-y-4">
              {/* Name, Username & Status */}
              <div>
                <h3 className="text-xl font-bold text-white leading-tight truncate">
                  {profile.display_name}
                </h3>
                <div className="text-xs text-zinc-400 font-mono mt-0.5">
                  @{profile.username}
                </div>
                {profile.status_text && (
                  <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.06] border border-white/10 text-xs text-zinc-200">
                    <Sparkles className="w-3 h-3 accent-text shrink-0" />
                    <span className="truncate max-w-[300px]">
                      {profile.status_text}
                    </span>
                  </div>
                )}
              </div>

              {/* Badges */}
              {profile.badges.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {profile.badges.map((b) => {
                    const key = b.toLowerCase();
                    const meta = BADGE_LABELS[key];
                    return (
                      <span
                        key={b}
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                          meta
                            ? meta.style
                            : "bg-white/[0.07] border-white/15 text-zinc-200"
                        }`}
                      >
                        {!meta && <Award className="w-3 h-3" />}
                        <span>{meta ? meta.label : b}</span>
                      </span>
                    );
                  })}
                </div>
              )}

              {/* Bio & Favorite Movie */}
              {(profile.bio || profile.favorite_movie) && (
                <div className="glass-card p-3.5 space-y-2.5">
                  {profile.bio && (
                    <div>
                      <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-400 mb-1">
                        О себе
                      </div>
                      <p className="text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap break-words">
                        {profile.bio}
                      </p>
                    </div>
                  )}
                  {profile.favorite_movie && (
                    <div
                      className={
                        profile.bio ? "pt-2 border-t border-white/[0.07]" : ""
                      }
                    >
                      <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-400 mb-1 flex items-center gap-1">
                        <Film className="w-3 h-3 accent-text" />
                        <span>Любимый фильм / трек</span>
                      </div>
                      <div className="text-xs font-medium text-white">
                        {profile.favorite_movie}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Best Mini-Game Scores */}
              {scoreEntries.length > 0 && (
                <div className="glass-card p-3.5 space-y-2">
                  <div className="text-[10px] uppercase tracking-wider font-semibold text-zinc-400 flex items-center gap-1.5">
                    <Trophy className="w-3 h-3 text-amber-400" />
                    <span>Рекорды мини-игр</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {scoreEntries.map(([game, score]) => (
                      <div
                        key={game}
                        className="rounded-xl px-3 py-2 bg-white/[0.04] border border-white/[0.07] flex items-center justify-between gap-2"
                      >
                        <span className="text-[11px] text-zinc-300 truncate">
                          {GAME_LABELS[game.toLowerCase()] || game}
                        </span>
                        <span className="text-xs font-mono font-bold text-amber-300 shrink-0">
                          {score}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              {!isOwnProfile && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handleOpenDm}
                    className="velvet-btn py-2.5 px-3 text-xs"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Написать</span>
                  </button>
                  {isFriend ? (
                    <button
                      type="button"
                      disabled
                      className="py-2.5 px-3 text-xs rounded-xl font-semibold inline-flex items-center justify-center gap-1.5 bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 cursor-default"
                    >
                      <Check className="w-4 h-4 text-emerald-400" />
                      <span>В друзьях</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={addingFriend || friendRequested}
                      onClick={() => void handleAddFriend()}
                      className="glass-btn py-2.5 px-3 text-xs"
                    >
                      {addingFriend ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : friendRequested ? (
                        <Check className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <UserPlus className="w-4 h-4 accent-text" />
                      )}
                      <span>
                        {friendRequested ? "Заявка отправлена" : "В друзья"}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
