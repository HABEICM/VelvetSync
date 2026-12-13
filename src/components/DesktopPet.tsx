import React, { useEffect, useRef, useState } from "react";
import { useSettingsStore } from "../store/settingsStore";
import { playUiSound } from "../hooks/useUiSounds";

export type PetType = "none" | "cat" | "fox" | "bot" | "slime";

interface DesktopPetProps {
  hidden?: boolean;
}

interface FloatingParticle {
  id: number;
  symbol: string;
  dx: number;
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
  const petType = useSettingsStore(
    (s) =>
      ((s as typeof s & { petType?: PetType }).petType ?? "none") as PetType
  );

  const [offsetX, setOffsetX] = useState(14);
  const [dragging, setDragging] = useState(false);
  const [excited, setExcited] = useState(false);
  const [quip, setQuip] = useState<string | null>(null);
  const [particles, setParticles] = useState<FloatingParticle[]>([]);

  const dragRef = useRef<{
    startClientX: number;
    startOffsetX: number;
    moved: boolean;
  } | null>(null);
  const quipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const excitedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const particleIdRef = useRef(0);

  useEffect(() => {
    return () => {
      if (quipTimerRef.current) clearTimeout(quipTimerRef.current);
      if (excitedTimerRef.current) clearTimeout(excitedTimerRef.current);
    };
  }, []);

  if (hidden || petType === "none") return null;

  const triggerReaction = () => {
    playUiSound("reaction");
    setExcited(true);
    if (excitedTimerRef.current) clearTimeout(excitedTimerRef.current);
    excitedTimerRef.current = setTimeout(() => setExcited(false), 620);

    const list = PET_QUIPS[petType];
    const nextQuip = list[Math.floor(Math.random() * list.length)];
    setQuip(nextQuip);
    if (quipTimerRef.current) clearTimeout(quipTimerRef.current);
    quipTimerRef.current = setTimeout(() => setQuip(null), 2600);

    const symbols = PET_PARTICLES[petType];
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
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    dragRef.current = {
      startClientX: e.clientX,
      startOffsetX: offsetX,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragRef.current) return;
    const dx = e.clientX - dragRef.current.startClientX;
    if (Math.abs(dx) > 5) {
      dragRef.current.moved = true;
    }
    const maxOffset = Math.max(16, window.innerWidth - 76);
    const next = Math.max(8, Math.min(maxOffset, dragRef.current.startOffsetX + dx));
    setOffsetX(next);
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

  return (
    <div
      className="fixed bottom-3 z-30 select-none touch-none"
      style={{ left: offsetX }}
    >
      {/* Speech Bubble */}
      {quip && (
        <div className="pointer-events-none absolute bottom-full left-1 mb-2 whitespace-nowrap rounded-2xl px-3 py-1.5 text-[11px] font-medium text-white glass-panel glow-border shadow-xl animate-fade-slide-up">
          {quip}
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

      {/* Pet Interactive Container (~56px compact footprint) */}
      <div
        role="button"
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            triggerReaction();
          }
        }}
        title="Нажмите, чтобы погладить · Тяните влево/вправо, чтобы переместить"
        className={`group relative w-14 h-14 flex items-center justify-center rounded-2xl transition-transform duration-150 ${
          dragging ? "cursor-grabbing scale-105" : "cursor-grab hover:scale-110"
        } ${
          excited
            ? petType === "slime"
              ? "pet-anim-squish"
              : "pet-anim-hop"
            : "pet-anim-idle"
        }`}
      >
        {/* Soft ambient ground shadow */}
        <div
          className="pointer-events-none absolute bottom-0.5 left-1/2 -translate-x-1/2 w-9 h-2 rounded-full blur-[3px] opacity-60"
          style={{ background: "var(--accent-glow)" }}
        />

        {petType === "cat" && (
          <svg
            viewBox="0 0 64 64"
            className="w-14 h-14 drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
          >
            {/* Wagging tail */}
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
            {/* Body */}
            <ellipse cx="30" cy="46" rx="15" ry="11" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
            {/* Ears */}
            <polygon points="17,24 14,10 26,18" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
            <polygon points="43,24 46,10 34,18" fill="#1E2230" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
            <polygon points="18,21 16.5,13.5 23.5,18.5" fill="var(--accent-1)" opacity="0.8" />
            <polygon points="42,21 43.5,13.5 36.5,18.5" fill="var(--accent-1)" opacity="0.8" />
            {/* Head */}
            <circle cx="30" cy="29" r="14" fill="#252A3B" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" />
            {/* Cyber visor strip */}
            <rect x="19" y="24" width="22" height="7" rx="3.5" fill="#0B0D12" />
            {/* Blinking glowing eyes */}
            <g className="pet-blink origin-[30px_27.5px]">
              <circle cx="24.5" cy="27.5" r="2.2" fill="var(--accent-1)" />
              <circle cx="35.5" cy="27.5" r="2.2" fill="var(--accent-1)" />
            </g>
            {/* Cute nose & mouth */}
            <polygon points="28.5,33 31.5,33 30,34.8" fill="#F472B6" />
            <path d="M27.5 36 Q30 38 32.5 36" fill="none" stroke="#E4E7F2" strokeWidth="1.2" strokeLinecap="round" />
            {/* Paws */}
            <ellipse cx="23" cy="54" rx="4" ry="2.5" fill="#2D3347" />
            <ellipse cx="37" cy="54" rx="4" ry="2.5" fill="#2D3347" />
          </svg>
        )}

        {petType === "fox" && (
          <svg
            viewBox="0 0 64 64"
            className="w-14 h-14 drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
          >
            {/* Fluffy tail */}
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
            {/* Body */}
            <ellipse cx="29" cy="46" rx="14" ry="11" fill="#EA580C" />
            <ellipse cx="29" cy="48" rx="8" ry="7" fill="#FFF7ED" />
            {/* Big ears */}
            <polygon points="16,25 11,8 25,18" fill="#F97316" />
            <polygon points="42,25 47,8 33,18" fill="#F97316" />
            <polygon points="16,21 13.5,12 22,18" fill="#1E1B18" />
            <polygon points="42,21 44.5,12 36,18" fill="#1E1B18" />
            {/* Head */}
            <ellipse cx="29" cy="29" rx="14" ry="12" fill="#F97316" />
            {/* White cheeks */}
            <path d="M15 30 Q22 39 29 36 Q36 39 43 30 Q36 32 29 32 Q22 32 15 30 Z" fill="#FFF7ED" />
            {/* Eyes */}
            <g className="pet-blink origin-[29px_28px]">
              <circle cx="23.5" cy="27.5" r="2.1" fill="#18181B" />
              <circle cx="34.5" cy="27.5" r="2.1" fill="#18181B" />
              <circle cx="24.2" cy="26.8" r="0.7" fill="#FFFFFF" />
              <circle cx="35.2" cy="26.8" r="0.7" fill="#FFFFFF" />
            </g>
            {/* Nose */}
            <circle cx="29" cy="33" r="2" fill="#18181B" />
          </svg>
        )}

        {petType === "bot" && (
          <svg
            viewBox="0 0 64 64"
            className="w-14 h-14 drop-shadow-[0_6px_14px_rgba(0,0,0,0.7)]"
          >
            {/* Antenna */}
            <line x1="32" y1="14" x2="32" y2="7" stroke="#94A3B8" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="32" cy="6" r="3" fill="var(--accent-1)" />
            {/* Head */}
            <rect
              x="14"
              y="14"
              width="36"
              height="26"
              rx="10"
              fill="#1E2333"
              stroke="var(--accent-border)"
              strokeWidth="1.8"
            />
            {/* LED Screen */}
            <rect x="19" y="19" width="26" height="15" rx="6" fill="#090B10" />
            {/* LED Eyes */}
            <g className="pet-blink origin-[32px_26px]">
              {excited ? (
                <>
                  <path d="M23 27 Q26 23 29 27" fill="none" stroke="var(--accent-1)" strokeWidth="2.4" strokeLinecap="round" />
                  <path d="M35 27 Q38 23 41 27" fill="none" stroke="var(--accent-1)" strokeWidth="2.4" strokeLinecap="round" />
                </>
              ) : (
                <>
                  <rect x="23" y="23.5" width="5" height="6" rx="2.5" fill="var(--accent-1)" />
                  <rect x="36" y="23.5" width="5" height="6" rx="2.5" fill="var(--accent-1)" />
                </>
              )}
            </g>
            {/* Hovering Body */}
            <rect x="21" y="42" width="22" height="12" rx="6" fill="#252B3D" stroke="rgba(255,255,255,0.14)" strokeWidth="1.4" />
            <circle cx="32" cy="48" r="2.5" fill="var(--accent-1)" />
            {/* Little Arms */}
            <line
              x1="14"
              y1="46"
              x2="9"
              y2={excited ? "38" : "50"}
              stroke="#94A3B8"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <line
              x1="50"
              y1="46"
              x2="55"
              y2={excited ? "38" : "50"}
              stroke="#94A3B8"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
        )}

        {petType === "slime" && (
          <svg
            viewBox="0 0 64 64"
            className="w-14 h-14 drop-shadow-[0_6px_14px_rgba(0,0,0,0.65)]"
          >
            {/* Translucent jelly blob */}
            <path
              d="M11 46 C11 26, 20 16, 32 16 C44 16, 53 26, 53 46 C53 54, 44 56, 32 56 C20 56, 11 54, 11 46 Z"
              fill="var(--accent-1)"
              opacity="0.9"
              stroke="rgba(255,255,255,0.3)"
              strokeWidth="1.6"
            />
            {/* Glossy highlight */}
            <ellipse cx="23" cy="26" rx="5.5" ry="3" transform="rotate(-24 23 26)" fill="#FFFFFF" opacity="0.45" />
            <circle cx="19" cy="32" r="1.6" fill="#FFFFFF" opacity="0.38" />
            {/* Cute face */}
            <g className="pet-blink origin-[32px_38px]">
              <circle cx="24.5" cy="38" r="2.8" fill="#0B0D12" />
              <circle cx="39.5" cy="38" r="2.8" fill="#0B0D12" />
              <circle cx="25.4" cy="37" r="1" fill="#FFFFFF" />
              <circle cx="40.4" cy="37" r="1" fill="#FFFFFF" />
            </g>
            {/* Blush cheeks */}
            <ellipse cx="19.5" cy="42" rx="2.6" ry="1.4" fill="#FDA4AF" opacity="0.65" />
            <ellipse cx="44.5" cy="42" rx="2.6" ry="1.4" fill="#FDA4AF" opacity="0.65" />
            {/* Smile */}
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
  );
};
