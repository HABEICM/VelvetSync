import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSettingsStore } from "../store/settingsStore";
import { useRoomStore } from "../store/roomStore";
import { playUiSound } from "../hooks/useUiSounds";
import type { PetType } from "../types/protocol";

export type { PetType };

export interface PetEventDetail {
  type?: "dm" | "call" | "invite" | "friend_request" | "info" | "media";
  title?: string;
  text: string;
  fromUsername?: string;
}

interface DesktopPetProps {
  hidden?: boolean;
}

interface FloatingParticle {
  id: number;
  symbol: string;
  dx: number;
}

interface PetStats {
  level: number;
  xp: number;
  mood: number;
  lastCareAt: number;
}

type PetBehavior = "idle" | "walking" | "sitting" | "sleeping";

const PET_STATS_KEY = "velvetsync_pet_stats_v1";

function clampPetPos(x: number, y: number): { x: number; y: number } {
  const maxX = Math.max(40, window.innerWidth - 110);
  const maxY = Math.max(60, window.innerHeight - 110);
  return {
    x: Math.max(40, Math.min(maxX, x)),
    y: Math.max(60, Math.min(maxY, y)),
  };
}

function getInitialPetPos(): { x: number; y: number } {
  const x = Math.max(80, window.innerWidth - 150);
  const y = Math.max(80, window.innerHeight - 135);
  return clampPetPos(x, y);
}

function loadPetStats(): PetStats {
  try {
    const raw = localStorage.getItem(PET_STATS_KEY);
    if (!raw) return { level: 1, xp: 0, mood: 80, lastCareAt: Date.now() };
    const parsed = JSON.parse(raw) as Partial<PetStats>;
    return {
      level: Math.max(1, Math.floor(Number(parsed.level) || 1)),
      xp: Math.max(0, Math.floor(Number(parsed.xp) || 0)),
      mood: Math.min(100, Math.max(15, Math.floor(Number(parsed.mood) || 80))),
      lastCareAt: Number(parsed.lastCareAt) || Date.now(),
    };
  } catch {
    return { level: 1, xp: 0, mood: 80, lastCareAt: Date.now() };
  }
}

function savePetStats(stats: PetStats): void {
  try {
    localStorage.setItem(PET_STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage errors
  }
}

const PET_QUIPS: Record<Exclude<PetType, "none">, string[]> = {
  cat: [
    "Мур-р-р! Какой фильм смотрим? 🍿",
    "Погладь ещё! ❤️",
    "Мяу! Синхронизация 100%",
    "Уютный вечер в VelvetSync ✨",
    "Не забудь попкорн! 🎬",
  ],
  fox: [
    "Фыр-фыр! Погнали смотреть! 🦊",
    "Ушки на макушке! ✨",
    "Прыг-скок! Отличный выбор!",
    "Зови друзей в комнату! 🎧",
    "Киновечер начинается! 🍿",
  ],
  bot: [
    "Бип-буп! Пинг идеален ⚡",
    "HABEICM на связи! 🤖",
    "Системы кинозала: 100% ОК",
    "Оптимизирую уют... Готово! ✨",
    "Режим блокбастера активен 🎬",
  ],
  slime: [
    "Буль-буль! Привет! 👾",
    "Мягкий как попкорн! 🍿",
    "Прыг-скок в кинозал!",
    "Желейный кайф ✨",
    "Кликни ещё — я люблю прыгать!",
  ],
};

const PET_PARTICLES: Record<Exclude<PetType, "none">, string[]> = {
  cat: ["❤️", "✨", "💕"],
  fox: ["✨", "🧡", "⭐"],
  bot: ["⚡", "✨", "💠"],
  slime: ["✨", "🫧", "💜"],
};

export const DesktopPet: React.FC<DesktopPetProps> = ({ hidden = false }) => {
  const petType = useSettingsStore((s) => s.petType ?? "none");
  const petNotifications = useSettingsStore((s) => s.petNotifications);

  const connected = useRoomStore((s) => s.connected);
  const roomMode = useRoomStore((s) => s.roomMode);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const mediaPlaying = useRoomStore((s) => s.media.is_playing);
  const currentMediaId = useRoomStore((s) => s.media.current?.id ?? null);
  const currentMediaTitle = useRoomStore((s) => s.media.current?.title ?? "");
  const chatMessages = useRoomStore((s) => s.chat);

  const [pos, setPos] = useState<{ x: number; y: number }>(() =>
    getInitialPetPos()
  );
  const [facing, setFacing] = useState<"left" | "right">("left");
  const [behavior, setBehavior] = useState<PetBehavior>("idle");
  const [dragging, setDragging] = useState(false);
  const [excited, setExcited] = useState(false);
  const [quip, setQuip] = useState<string | null>(null);
  const [dmAlert, setDmAlert] = useState<{
    title: string;
    text: string;
    fromUsername?: string;
  } | null>(null);
  const [hasUnreadBadge, setHasUnreadBadge] = useState(false);
  const [particles, setParticles] = useState<FloatingParticle[]>([]);
  const [careOpen, setCareOpen] = useState(false);
  const [stats, setStats] = useState<PetStats>(() => loadPetStats());

  const posRef = useRef(pos);
  posRef.current = pos;

  const dragRef = useRef<{
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const quipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const excitedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const walkRafRef = useRef<number | null>(null);
  const particleIdRef = useRef(0);
  const careMenuRef = useRef<HTMLDivElement>(null);

  const prevPlayingRef = useRef<boolean | null>(null);
  const prevMediaIdRef = useRef<string | null>(null);
  const prevChatLenRef = useRef<number>(chatMessages.length);

  const stopWalking = useCallback(() => {
    if (walkRafRef.current !== null) {
      cancelAnimationFrame(walkRafRef.current);
      walkRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    savePetStats(stats);
  }, [stats]);

  // Clamp coordinates strictly inside viewport on window resize
  useEffect(() => {
    const onResize = () => {
      setPos((prev) => clampPetPos(prev.x, prev.y));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const spawnParticles = useCallback((symbols: string[]) => {
    const spawned: FloatingParticle[] = Array.from({ length: 3 }, (_, idx) => {
      particleIdRef.current += 1;
      return {
        id: particleIdRef.current,
        symbol: symbols[idx % symbols.length],
        dx: (idx - 1) * 16 + (Math.random() * 8 - 4),
      };
    });
    setParticles((prev) => [...prev, ...spawned]);
    setTimeout(() => {
      const ids = new Set(spawned.map((p) => p.id));
      setParticles((prev) => prev.filter((p) => !ids.has(p.id)));
    }, 950);
  }, []);

  const pulseExcited = useCallback(() => {
    stopWalking();
    setBehavior("idle");
    setExcited(true);
    if (excitedTimerRef.current) clearTimeout(excitedTimerRef.current);
    excitedTimerRef.current = setTimeout(() => setExcited(false), 620);
  }, [stopWalking]);

  const showQuip = useCallback((text: string, durationMs = 2800) => {
    setQuip(text);
    if (quipTimerRef.current) clearTimeout(quipTimerRef.current);
    quipTimerRef.current = setTimeout(() => setQuip(null), durationMs);
  }, []);

  // Cleanup timers & RAF
  useEffect(() => {
    return () => {
      stopWalking();
      if (quipTimerRef.current) clearTimeout(quipTimerRef.current);
      if (dmTimerRef.current) clearTimeout(dmTimerRef.current);
      if (excitedTimerRef.current) clearTimeout(excitedTimerRef.current);
    };
  }, [stopWalking]);

  // Autonomous walking & playful idle behaviors every 4-7 seconds
  useEffect(() => {
    if (hidden || dragging || careOpen || petType === "none") {
      stopWalking();
      return;
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let active = true;

    const scheduleNext = () => {
      if (!active) return;
      const delayMs = 4000 + Math.floor(Math.random() * 3000);
      timeoutId = setTimeout(() => {
        if (!active) return;
        const roll = Math.random();

        if (roll < 0.62) {
          // Walk along the lower portion of the screen
          const minX = 60;
          const maxX = Math.max(100, window.innerWidth - 150);
          const currentX = posRef.current.x;
          let targetX = minX + Math.random() * (maxX - minX);
          if (Math.abs(targetX - currentX) < 70) {
            targetX =
              currentX > (minX + maxX) / 2
                ? Math.max(minX, currentX - 160)
                : Math.min(maxX, currentX + 160);
          }
          const targetY = clampPetPos(
            targetX,
            Math.max(80, window.innerHeight - 135)
          ).y;

          setFacing(targetX >= currentX ? "right" : "left");
          setBehavior("walking");

          let lastTs = performance.now();
          const speedPxPerSec = 92;

          const stepWalk = (now: number) => {
            if (!active) return;
            const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
            lastTs = now;

            const cur = posRef.current;
            const dx = targetX - cur.x;
            const dy = targetY - cur.y;
            const dist = Math.hypot(dx, dy);

            if (dist <= 3) {
              setPos(clampPetPos(targetX, targetY));
              walkRafRef.current = null;
              setBehavior("idle");
              scheduleNext();
              return;
            }

            const move = Math.min(dist, speedPxPerSec * dt);
            const nextX = cur.x + (dx / dist) * move;
            const nextY = cur.y + (dy / dist) * move;
            setPos(clampPetPos(nextX, nextY));
            walkRafRef.current = requestAnimationFrame(stepWalk);
          };

          stopWalking();
          walkRafRef.current = requestAnimationFrame(stepWalk);
        } else if (roll < 0.78) {
          setBehavior("sitting");
          scheduleNext();
        } else if (roll < 0.9) {
          setBehavior("sleeping");
          spawnParticles(["💤", "✨"]);
          scheduleNext();
        } else {
          setBehavior("idle");
          pulseExcited();
          spawnParticles(PET_PARTICLES[petType]);
          scheduleNext();
        }
      }, delayMs);
    };

    scheduleNext();

    return () => {
      active = false;
      if (timeoutId) clearTimeout(timeoutId);
      stopWalking();
    };
  }, [hidden, dragging, careOpen, petType, stopWalking, pulseExcited, spawnParticles]);

  // Close care menu on outside click
  useEffect(() => {
    if (!careOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        careMenuRef.current &&
        !careMenuRef.current.contains(e.target as Node)
      ) {
        setCareOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [careOpen]);

  // Listen to global velvetsync:pet-event bus
  useEffect(() => {
    if (petType === "none") return;
    const onPetEvent = (e: Event) => {
      const custom = e as CustomEvent<PetEventDetail>;
      const detail = custom.detail;
      if (!detail || !detail.text) return;

      const isSocialNotif =
        detail.type === "dm" ||
        detail.type === "call" ||
        detail.type === "invite" ||
        detail.type === "friend_request";

      if (isSocialNotif && !petNotifications) return;

      pulseExcited();
      if (isSocialNotif) {
        playUiSound("message");
        setHasUnreadBadge(true);
        setDmAlert({
          title: detail.title || detail.fromUsername || "Друг",
          text: detail.text,
          fromUsername: detail.fromUsername,
        });
        spawnParticles(
          detail.type === "call" ? ["📞", "✨", "🔔"] : ["💬", "✨", "❤️"]
        );
        if (dmTimerRef.current) clearTimeout(dmTimerRef.current);
        dmTimerRef.current = setTimeout(() => setDmAlert(null), 6500);
      } else {
        showQuip(detail.text, 3200);
        spawnParticles(PET_PARTICLES[petType]);
      }
    };

    window.addEventListener("velvetsync:pet-event", onPetEvent);
    return () => window.removeEventListener("velvetsync:pet-event", onPetEvent);
  }, [petType, petNotifications, pulseExcited, showQuip, spawnParticles]);

  // React to Room media play/pause
  useEffect(() => {
    if (!connected || petType === "none") {
      prevPlayingRef.current = null;
      return;
    }
    if (prevPlayingRef.current === null) {
      prevPlayingRef.current = mediaPlaying;
      return;
    }
    if (prevPlayingRef.current !== mediaPlaying && currentMediaId) {
      prevPlayingRef.current = mediaPlaying;
      pulseExcited();
      if (mediaPlaying) {
        showQuip("🍿 Погнали смотреть!", 2800);
        spawnParticles(["🍿", "✨", "🎬"]);
      } else {
        showQuip("⏸️ Пауза — пора за чайком!", 2800);
        spawnParticles(["☕", "✨", "⏸️"]);
      }
    }
  }, [
    connected,
    petType,
    mediaPlaying,
    currentMediaId,
    pulseExcited,
    showQuip,
    spawnParticles,
  ]);

  // React to Room track / media change
  useEffect(() => {
    if (!connected || petType === "none") {
      prevMediaIdRef.current = null;
      return;
    }
    if (!currentMediaId) {
      prevMediaIdRef.current = null;
      return;
    }
    if (prevMediaIdRef.current && prevMediaIdRef.current !== currentMediaId) {
      pulseExcited();
      if (roomMode === "music") {
        showQuip("🎵 Отличный трек!", 3000);
        spawnParticles(["🎵", "✨", "🎧"]);
      } else {
        const shortTitle =
          currentMediaTitle.length > 26
            ? `${currentMediaTitle.slice(0, 26)}…`
            : currentMediaTitle;
        showQuip(
          shortTitle ? `🎬 Включаем: ${shortTitle}` : "🎬 Новое видео!",
          3000
        );
        spawnParticles(["🎬", "🍿", "✨"]);
      }
    }
    prevMediaIdRef.current = currentMediaId;
  }, [
    connected,
    petType,
    currentMediaId,
    currentMediaTitle,
    roomMode,
    pulseExcited,
    showQuip,
    spawnParticles,
  ]);

  // React to Room chat messages
  useEffect(() => {
    if (!connected || petType === "none") {
      prevChatLenRef.current = chatMessages.length;
      return;
    }
    if (chatMessages.length > prevChatLenRef.current) {
      const latest = chatMessages[chatMessages.length - 1];
      if (latest && !latest.system && latest.sender_id !== selfPeerId) {
        pulseExcited();
        const preview =
          latest.text.length > 30
            ? `${latest.text.slice(0, 30)}…`
            : latest.text;
        showQuip(`💬 ${latest.sender_nickname}: ${preview}`, 3000);
      }
    }
    prevChatLenRef.current = chatMessages.length;
  }, [connected, petType, chatMessages, selfPeerId, pulseExcited, showQuip]);

  if (hidden || petType === "none") return null;

  const xpForNextLevel = stats.level * 50;
  const xpPct = Math.min(100, Math.round((stats.xp / xpForNextLevel) * 100));
  const alignBubbleRight = pos.x > window.innerWidth - 280;

  const applyCareAction = (kind: "feed" | "pet" | "play") => {
    playUiSound("reaction");
    pulseExcited();

    const xpGain = kind === "play" ? 20 : kind === "feed" ? 15 : 10;
    const moodGain = kind === "feed" ? 18 : kind === "play" ? 15 : 12;

    setStats((prev) => {
      let nextXp = prev.xp + xpGain;
      let nextLevel = prev.level;
      let leveledUp = false;
      while (nextXp >= nextLevel * 50) {
        nextXp -= nextLevel * 50;
        nextLevel += 1;
        leveledUp = true;
      }
      if (leveledUp) {
        showQuip(`🎉 Новый уровень! Ур. ${nextLevel}! ✨`, 3400);
      }
      return {
        level: nextLevel,
        xp: nextXp,
        mood: Math.min(100, prev.mood + moodGain),
        lastCareAt: Date.now(),
      };
    });

    if (kind === "feed") {
      showQuip("🍕 Ням-ням! Спасибо за вкусняшку!", 2600);
      spawnParticles(["🍕", "✨", "😋"]);
    } else if (kind === "pet") {
      showQuip("❤️ Мур-р-р! Так приятно!", 2600);
      spawnParticles(["❤️", "💕", "✨"]);
    } else {
      showQuip("🎾 Ура, играем! Поймал!", 2600);
      spawnParticles(["🎾", "⭐", "✨"]);
    }
  };

  const triggerReaction = () => {
    playUiSound("reaction");
    pulseExcited();
    setHasUnreadBadge(false);

    const list = PET_QUIPS[petType];
    const nextQuip = list[Math.floor(Math.random() * list.length)];
    showQuip(nextQuip, 2600);
    spawnParticles(PET_PARTICLES[petType]);
  };

  const handleOpenDmFromAlert = () => {
    const targetUsername = dmAlert?.fromUsername;
    setDmAlert(null);
    setHasUnreadBadge(false);
    window.dispatchEvent(
      new CustomEvent("velvetsync:open-dm", {
        detail: { username: targetUsername || "" },
      })
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    stopWalking();
    setBehavior("idle");
    setDragging(true);
    dragRef.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: pos.x,
      startY: pos.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragRef.current) return;
    const dx = e.clientX - dragRef.current.startClientX;
    const dy = e.clientY - dragRef.current.startClientY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragRef.current.moved = true;
    }
    if (Math.abs(dx) > 2) {
      setFacing(dx >= 0 ? "right" : "left");
    }
    setPos(clampPetPos(dragRef.current.startX + dx, dragRef.current.startY + dy));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const wasMoved = dragRef.current.moved;
    setDragging(false);
    dragRef.current = null;
    if (!wasMoved) {
      triggerReaction();
    }
  };

  const animClass = excited
    ? petType === "slime"
      ? "pet-anim-squish"
      : "pet-anim-hop"
    : behavior === "walking"
    ? "pet-anim-walk"
    : behavior === "sleeping"
    ? "pet-anim-sleep"
    : behavior === "sitting"
    ? "pet-anim-sit"
    : "pet-anim-idle";

  return (
    <div
      className="fixed z-30 select-none touch-none"
      style={{ left: pos.x, top: pos.y }}
      ref={careMenuRef}
    >
      {/* Clickable DM Notification Bubble */}
      {dmAlert && (
        <button
          type="button"
          onClick={handleOpenDmFromAlert}
          className={`absolute bottom-full ${
            alignBubbleRight ? "right-0" : "left-0"
          } mb-2 max-w-[260px] text-left rounded-2xl px-3.5 py-2 text-xs text-white glass-panel glow-border shadow-2xl animate-fade-slide-up hover:scale-[1.02] transition-transform cursor-pointer`}
          title="Нажмите, чтобы открыть чат с другом"
        >
          <div className="flex items-center gap-1.5 font-semibold accent-text truncate">
            <span>💬 {dmAlert.title}</span>
          </div>
          <div className="text-[11px] text-zinc-200 truncate mt-0.5">
            {dmAlert.text}
          </div>
        </button>
      )}

      {/* Regular Speech Bubble */}
      {!dmAlert && quip && !careOpen && (
        <div
          className={`pointer-events-none absolute bottom-full ${
            alignBubbleRight ? "right-0" : "left-1"
          } mb-2 whitespace-nowrap rounded-2xl px-3 py-1.5 text-[11px] font-medium text-white glass-panel glow-border shadow-xl animate-fade-slide-up`}
        >
          {quip}
        </div>
      )}

      {/* Sleeping Zzz indicator */}
      {behavior === "sleeping" && !dmAlert && !quip && !careOpen && (
        <div className="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 text-xs font-bold text-sky-300/90 animate-pulse">
          zZz
        </div>
      )}

      {/* Pet Care Compact Menu */}
      {careOpen && (
        <div
          className={`absolute bottom-full ${
            alignBubbleRight ? "right-0" : "left-0"
          } mb-2.5 w-56 glass-panel glow-border rounded-2xl p-3 shadow-2xl animate-modal-in space-y-2.5`}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-white">Ур. {stats.level}</span>
            <span className="text-[11px] text-zinc-300">
              Настроение {stats.mood}%
            </span>
          </div>
          <div className="space-y-1">
            <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full velvet-gradient transition-all duration-300"
                style={{ width: `${stats.mood}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-zinc-400">
              <span>Опыт (XP)</span>
              <span className="font-mono">
                {stats.xp}/{xpForNextLevel} ({xpPct}%)
              </span>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => applyCareAction("feed")}
              className="glass-btn px-2 py-1.5 rounded-xl text-[11px] flex-col gap-0.5"
            >
              <span>🍕</span>
              <span className="text-[10px]">Покормить</span>
            </button>
            <button
              type="button"
              onClick={() => applyCareAction("pet")}
              className="glass-btn px-2 py-1.5 rounded-xl text-[11px] flex-col gap-0.5"
            >
              <span>❤️</span>
              <span className="text-[10px]">Погладить</span>
            </button>
            <button
              type="button"
              onClick={() => applyCareAction("play")}
              className="glass-btn px-2 py-1.5 rounded-xl text-[11px] flex-col gap-0.5"
            >
              <span>🎾</span>
              <span className="text-[10px]">Поиграть</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating Hearts / Sparks */}
      {particles.map((p) => (
        <span
          key={p.id}
          className="pointer-events-none absolute bottom-10 left-1/2 text-sm pet-heart-rise"
          style={{ marginLeft: p.dx }}
        >
          {p.symbol}
        </span>
      ))}

      {/* Pet Interactive Container + Mini Care Trigger */}
      <div className="relative inline-flex items-end gap-1">
        <div
          role="button"
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(e) => {
            e.preventDefault();
            setCareOpen((v) => !v);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              triggerReaction();
            }
          }}
          title="ЛКМ — погладить · ПКМ — уход за питомцем · Можно перетаскивать"
          className={`group relative w-14 h-14 flex items-center justify-center rounded-2xl transition-transform duration-150 ${
            dragging
              ? "cursor-grabbing scale-105"
              : "cursor-grab hover:scale-110"
          } ${animClass}`}
        >
          {/* Red unread notification badge */}
          {hasUnreadBadge && (
            <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#FF4D4D] ring-2 ring-[#0B0D12] animate-bounce z-10" />
          )}

          {/* Soft ambient ground shadow */}
          <div
            className="pointer-events-none absolute bottom-0.5 left-1/2 -translate-x-1/2 w-9 h-2 rounded-full blur-[3px] opacity-60"
            style={{ background: "var(--accent-glow)" }}
          />

          <div
            className="w-14 h-14 flex items-center justify-center transition-transform duration-200"
            style={{
              transform: facing === "right" ? "scaleX(-1)" : "scaleX(1)",
            }}
          >
            {petType === "cat" && (
              <svg
                viewBox="0 0 64 64"
                className="w-14 h-14 drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
              >
                <path
                  d="M46 44 C56 42, 59 30, 53 24"
                  fill="none"
                  stroke="#2A2F42"
                  strokeWidth="5"
                  strokeLinecap="round"
                  className="pet-tail-wag origin-[46px_44px]"
                />
                <path
                  d="M46 44 C56 42, 59 30, 53 24"
                  fill="none"
                  stroke="var(--accent-1)"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeDasharray="4 4"
                  className="pet-tail-wag origin-[46px_44px]"
                />
                <ellipse cx="30" cy="46" rx="15" ry="11" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
                <polygon points="17,24 14,10 26,18" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
                <polygon points="43,24 46,10 34,18" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
                <polygon points="18,21 16.5,13.5 23.5,18.5" fill="var(--accent-1)" opacity="0.8" />
                <polygon points="42,21 43.5,13.5 36.5,18.5" fill="var(--accent-1)" opacity="0.8" />
                <circle cx="30" cy="29" r="14" fill="#252A3B" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" />
                <rect x="19" y="24" width="22" height="7" rx="3.5" fill="#0B0D12" />
                <g className="pet-blink origin-[30px_27.5px]">
                  {behavior === "sleeping" ? (
                    <>
                      <path d="M22 27.5 Q24.5 29.5 27 27.5" fill="none" stroke="var(--accent-1)" strokeWidth="1.8" strokeLinecap="round" />
                      <path d="M33 27.5 Q35.5 29.5 38 27.5" fill="none" stroke="var(--accent-1)" strokeWidth="1.8" strokeLinecap="round" />
                    </>
                  ) : (
                    <>
                      <circle cx="24.5" cy="27.5" r="2.2" fill="var(--accent-1)" />
                      <circle cx="35.5" cy="27.5" r="2.2" fill="var(--accent-1)" />
                    </>
                  )}
                </g>
                <polygon points="28.5,33 31.5,33 30,34.8" fill="#F472B6" />
                <path d="M27.5 36 Q30 38 32.5 36" fill="none" stroke="#E4E7F2" strokeWidth="1.2" strokeLinecap="round" />
                <ellipse cx="23" cy="54" rx="4" ry="2.5" fill="#2D3347" />
                <ellipse cx="37" cy="54" rx="4" ry="2.5" fill="#2D3347" />
              </svg>
            )}

            {petType === "fox" && (
              <svg
                viewBox="0 0 64 64"
                className="w-14 h-14 drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
              >
                <path
                  d="M44 45 C58 45, 62 30, 52 24 C46 21, 44 32, 43 40"
                  fill="#F97316"
                  className="pet-tail-wag origin-[44px_44px]"
                />
                <path
                  d="M52 24 C56 26, 57 31, 52 33 C49 31, 49 26, 52 24"
                  fill="#FFF7ED"
                  className="pet-tail-wag origin-[44px_44px]"
                />
                <ellipse cx="29" cy="46" rx="14" ry="11" fill="#EA580C" />
                <ellipse cx="29" cy="48" rx="8" ry="7" fill="#FFF7ED" />
                <polygon points="16,25 11,8 25,18" fill="#F97316" />
                <polygon points="42,25 47,8 33,18" fill="#F97316" />
                <polygon points="16,21 13.5,12 22,18" fill="#1E1B18" />
                <polygon points="42,21 44.5,12 36,18" fill="#1E1B18" />
                <ellipse cx="29" cy="29" rx="14" ry="12" fill="#F97316" />
                <path d="M15 30 Q22 39 29 36 Q36 39 43 30 Q36 32 29 32 Q22 32 15 30 Z" fill="#FFF7ED" />
                <g className="pet-blink origin-[29px_28px]">
                  {behavior === "sleeping" ? (
                    <>
                      <path d="M21.5 27.5 Q23.5 29.5 25.5 27.5" fill="none" stroke="#18181B" strokeWidth="1.8" strokeLinecap="round" />
                      <path d="M32.5 27.5 Q34.5 29.5 36.5 27.5" fill="none" stroke="#18181B" strokeWidth="1.8" strokeLinecap="round" />
                    </>
                  ) : (
                    <>
                      <circle cx="23.5" cy="27.5" r="2.1" fill="#18181B" />
                      <circle cx="34.5" cy="27.5" r="2.1" fill="#18181B" />
                      <circle cx="24.2" cy="26.8" r="0.7" fill="#FFFFFF" />
                      <circle cx="35.2" cy="26.8" r="0.7" fill="#FFFFFF" />
                    </>
                  )}
                </g>
                <circle cx="29" cy="33" r="2" fill="#18181B" />
              </svg>
            )}

            {petType === "bot" && (
              <svg
                viewBox="0 0 64 64"
                className="w-14 h-14 drop-shadow-[0_6px_14px_rgba(0,0,0,0.7)]"
              >
                <line x1="32" y1="14" x2="32" y2="7" stroke="#94A3B8" strokeWidth="2.2" strokeLinecap="round" />
                <circle cx="32" cy="6" r="3" fill="var(--accent-1)" />
                <rect x="14" y="14" width="36" height="26" rx="10" fill="#1E2333" stroke="var(--accent-border)" strokeWidth="1.8" />
                <rect x="19" y="19" width="26" height="15" rx="6" fill="#090B10" />
                <g className="pet-blink origin-[32px_26px]">
                  {excited ? (
                    <>
                      <path d="M23 27 Q26 23 29 27" fill="none" stroke="var(--accent-1)" strokeWidth="2.4" strokeLinecap="round" />
                      <path d="M35 27 Q38 23 41 27" fill="none" stroke="var(--accent-1)" strokeWidth="2.4" strokeLinecap="round" />
                    </>
                  ) : behavior === "sleeping" ? (
                    <>
                      <line x1="23" y1="26.5" x2="28" y2="26.5" stroke="var(--accent-1)" strokeWidth="2" strokeLinecap="round" />
                      <line x1="36" y1="26.5" x2="41" y2="26.5" stroke="var(--accent-1)" strokeWidth="2" strokeLinecap="round" />
                    </>
                  ) : (
                    <>
                      <rect x="23" y="23.5" width="5" height="6" rx="2.5" fill="var(--accent-1)" />
                      <rect x="36" y="23.5" width="5" height="6" rx="2.5" fill="var(--accent-1)" />
                    </>
                  )}
                </g>
                <rect x="21" y="42" width="22" height="12" rx="6" fill="#252B3D" stroke="rgba(255,255,255,0.14)" strokeWidth="1.4" />
                <circle cx="32" cy="48" r="2.5" fill="var(--accent-1)" />
                <line x1="14" y1="46" x2="9" y2={excited ? "38" : "50"} stroke="#94A3B8" strokeWidth="3" strokeLinecap="round" />
                <line x1="50" y1="46" x2="55" y2={excited ? "38" : "50"} stroke="#94A3B8" strokeWidth="3" strokeLinecap="round" />
              </svg>
            )}

            {petType === "slime" && (
              <svg
                viewBox="0 0 64 64"
                className="w-14 h-14 drop-shadow-[0_6px_14px_rgba(0,0,0,0.65)]"
              >
                <path
                  d="M11 46 C11 26, 20 16, 32 16 C44 16, 53 26, 53 46 C53 54, 44 56, 32 56 C20 56, 11 54, 11 46 Z"
                  fill="var(--accent-1)"
                  opacity="0.9"
                  stroke="rgba(255,255,255,0.3)"
                  strokeWidth="1.6"
                />
                <ellipse cx="23" cy="26" rx="5.5" ry="3" transform="rotate(-24 23 26)" fill="#FFFFFF" opacity="0.45" />
                <circle cx="19" cy="32" r="1.6" fill="#FFFFFF" opacity="0.38" />
                <g className="pet-blink origin-[32px_38px]">
                  {behavior === "sleeping" ? (
                    <>
                      <path d="M22 38 Q24.5 40 27 38" fill="none" stroke="#0B0D12" strokeWidth="2" strokeLinecap="round" />
                      <path d="M37 38 Q39.5 40 42 38" fill="none" stroke="#0B0D12" strokeWidth="2" strokeLinecap="round" />
                    </>
                  ) : (
                    <>
                      <circle cx="24.5" cy="38" r="2.8" fill="#0B0D12" />
                      <circle cx="39.5" cy="38" r="2.8" fill="#0B0D12" />
                      <circle cx="25.4" cy="37" r="1" fill="#FFFFFF" />
                      <circle cx="40.4" cy="37" r="1" fill="#FFFFFF" />
                    </>
                  )}
                </g>
                <ellipse cx="19.5" cy="42" rx="2.6" ry="1.4" fill="#FDA4AF" opacity="0.65" />
                <ellipse cx="44.5" cy="42" rx="2.6" ry="1.4" fill="#FDA4AF" opacity="0.65" />
                <path
                  d={excited ? "M28 42 Q32 47 36 42" : "M29 42.5 Q32 45 35 42.5"}
                  fill="none"
                  stroke="#0B0D12"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </div>
        </div>

        {/* Mini care menu trigger button */}
        <button
          type="button"
          onClick={() => setCareOpen((v) => !v)}
          className="w-6 h-6 rounded-full glass-panel flex items-center justify-center text-[11px] hover:scale-110 transition-transform mb-1"
          title={`Уход за питомцем (Ур. ${stats.level})`}
        >
          🐾
        </button>
      </div>
    </div>
  );
};
