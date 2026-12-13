import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Gamepad2,
  Pause,
  Play,
  RotateCcw,
  Trophy,
  Zap,
} from "lucide-react";
import { playUiSound } from "../hooks/useUiSounds";

const HIGH_SCORE_KEY = "velvetsync_highscore_v1";
const COLS = 20;
const ROWS = 16;
const CELL = 30;
const BOARD_W = COLS * CELL;
const BOARD_H = ROWS * CELL;

type Dir = "UP" | "DOWN" | "LEFT" | "RIGHT";
type GameStatus = "idle" | "playing" | "paused" | "gameover";

interface Point {
  x: number;
  y: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface ScorePopup {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

interface GoldenTicket {
  x: number;
  y: number;
  expiresAt: number;
  durationMs: number;
}

function loadHighScore(): number {
  try {
    const raw = localStorage.getItem(HIGH_SCORE_KEY);
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  } catch {
    return 0;
  }
}

function saveHighScore(score: number): void {
  try {
    localStorage.setItem(HIGH_SCORE_KEY, String(Math.floor(score)));
  } catch {
    // Ignore storage errors
  }
}

function isOpposite(a: Dir, b: Dir): boolean {
  return (
    (a === "UP" && b === "DOWN") ||
    (a === "DOWN" && b === "UP") ||
    (a === "LEFT" && b === "RIGHT") ||
    (a === "RIGHT" && b === "LEFT")
  );
}

interface MiniGameProps {
  compact?: boolean;
}

export const MiniGame: React.FC<MiniGameProps> = ({ compact = false }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [status, setStatus] = useState<GameStatus>("idle");
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() => loadHighScore());
  const [level, setLevel] = useState(1);

  // Mutable simulation state inside ref for 60fps loop
  const simRef = useRef<{
    status: GameStatus;
    snake: Point[];
    prevSnake: Point[];
    dir: Dir;
    dirQueue: Dir[];
    popcorn: Point;
    ticket: GoldenTicket | null;
    popcornCount: number;
    score: number;
    highScore: number;
    level: number;
    lastTickMs: number;
    tickIntervalMs: number;
    particles: Particle[];
    popups: ScorePopup[];
  }>({
    status: "idle",
    snake: [
      { x: 10, y: 8 },
      { x: 9, y: 8 },
      { x: 8, y: 8 },
      { x: 7, y: 8 },
    ],
    prevSnake: [
      { x: 10, y: 8 },
      { x: 9, y: 8 },
      { x: 8, y: 8 },
      { x: 7, y: 8 },
    ],
    dir: "RIGHT",
    dirQueue: [],
    popcorn: { x: 14, y: 8 },
    ticket: null,
    popcornCount: 0,
    score: 0,
    highScore: loadHighScore(),
    level: 1,
    lastTickMs: 0,
    tickIntervalMs: 135,
    particles: [],
    popups: [],
  });

  const spawnFreeCell = useCallback((occupied: Point[]): Point => {
    const taken = new Set(occupied.map((p) => `${p.x},${p.y}`));
    const free: Point[] = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!taken.has(`${x},${y}`)) {
          free.push({ x, y });
        }
      }
    }
    if (free.length === 0) return { x: 0, y: 0 };
    return free[Math.floor(Math.random() * free.length)];
  }, []);

  const spawnBurst = useCallback(
    (gridX: number, gridY: number, colors: string[], count: number) => {
      const cx = (gridX + 0.5) * CELL;
      const cy = (gridY + 0.5) * CELL;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
        const speed = 1.4 + Math.random() * 3.6;
        simRef.current.particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 1,
          maxLife: 0.55 + Math.random() * 0.35,
          color: colors[Math.floor(Math.random() * colors.length)],
          size: 2.5 + Math.random() * 3.2,
        });
      }
    },
    []
  );

  const resetAndStart = useCallback(() => {
    const startSnake: Point[] = [
      { x: 10, y: 8 },
      { x: 9, y: 8 },
      { x: 8, y: 8 },
      { x: 7, y: 8 },
    ];
    const s = simRef.current;
    s.snake = startSnake.map((p) => ({ ...p }));
    s.prevSnake = startSnake.map((p) => ({ ...p }));
    s.dir = "RIGHT";
    s.dirQueue = [];
    s.popcorn = spawnFreeCell(startSnake);
    s.ticket = null;
    s.popcornCount = 0;
    s.score = 0;
    s.level = 1;
    s.tickIntervalMs = 135;
    s.lastTickMs = performance.now();
    s.particles = [];
    s.popups = [];
    s.status = "playing";

    setScore(0);
    setLevel(1);
    setStatus("playing");
  }, [spawnFreeCell]);

  const togglePause = useCallback(() => {
    const s = simRef.current;
    if (s.status === "idle" || s.status === "gameover") {
      resetAndStart();
      return;
    }
    if (s.status === "playing") {
      s.status = "paused";
      setStatus("paused");
    } else if (s.status === "paused") {
      s.status = "playing";
      s.lastTickMs = performance.now();
      setStatus("playing");
    }
  }, [resetAndStart]);

  const enqueueDirection = useCallback((nextDir: Dir) => {
    const s = simRef.current;
    if (s.status === "idle") {
      resetAndStart();
    }
    if (s.status !== "playing") return;
    const lastPlanned =
      s.dirQueue.length > 0 ? s.dirQueue[s.dirQueue.length - 1] : s.dir;
    if (nextDir !== lastPlanned && !isOpposite(nextDir, lastPlanned)) {
      if (s.dirQueue.length < 2) {
        s.dirQueue.push(nextDir);
      }
    }
  }, [resetAndStart]);

  // Keyboard controls (WASD / Arrow Keys / Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      switch (e.key) {
        case "ArrowUp":
        case "w":
        case "W":
        case "ц":
        case "Ц":
          e.preventDefault();
          enqueueDirection("UP");
          break;
        case "ArrowDown":
        case "s":
        case "S":
        case "ы":
        case "Ы":
          e.preventDefault();
          enqueueDirection("DOWN");
          break;
        case "ArrowLeft":
        case "a":
        case "A":
        case "ф":
        case "Ф":
          e.preventDefault();
          enqueueDirection("LEFT");
          break;
        case "ArrowRight":
        case "d":
        case "D":
        case "в":
        case "В":
          e.preventDefault();
          enqueueDirection("RIGHT");
          break;
        case " ":
          e.preventDefault();
          togglePause();
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enqueueDirection, togglePause]);

  // 60 FPS Simulation & Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const stepSimulation = (now: number) => {
      const s = simRef.current;
      if (s.status !== "playing") return;

      // Expire golden ticket
      if (s.ticket && now >= s.ticket.expiresAt) {
        s.ticket = null;
      }

      if (now - s.lastTickMs < s.tickIntervalMs) return;
      s.lastTickMs = now;

      if (s.dirQueue.length > 0) {
        const next = s.dirQueue.shift()!;
        if (!isOpposite(next, s.dir)) {
          s.dir = next;
        }
      }

      s.prevSnake = s.snake.map((p) => ({ ...p }));

      const head = s.snake[0];
      const nextHead: Point = {
        x:
          head.x + (s.dir === "RIGHT" ? 1 : s.dir === "LEFT" ? -1 : 0),
        y:
          head.y + (s.dir === "DOWN" ? 1 : s.dir === "UP" ? -1 : 0),
      };

      // Wall or self collision
      const hitWall =
        nextHead.x < 0 ||
        nextHead.x >= COLS ||
        nextHead.y < 0 ||
        nextHead.y >= ROWS;
      const hitSelf = s.snake
        .slice(0, -1)
        .some((seg) => seg.x === nextHead.x && seg.y === nextHead.y);

      if (hitWall || hitSelf) {
        s.status = "gameover";
        setStatus("gameover");
        spawnBurst(head.x, head.y, ["#FF4D4D", "#FF6B4A", "#FFFFFF"], 28);
        playUiSound("pause");
        return;
      }

      const atePopcorn =
        nextHead.x === s.popcorn.x && nextHead.y === s.popcorn.y;
      const ateTicket =
        s.ticket !== null &&
        nextHead.x === s.ticket.x &&
        nextHead.y === s.ticket.y;

      s.snake.unshift(nextHead);
      if (!atePopcorn && !ateTicket) {
        s.snake.pop();
      } else {
        // Keep prevSnake same length for smooth tail interpolation
        s.prevSnake.push({ ...s.prevSnake[s.prevSnake.length - 1] });
      }

      if (atePopcorn) {
        s.popcornCount += 1;
        s.score += 10;
        spawnBurst(
          nextHead.x,
          nextHead.y,
          ["#FF4D4D", "#FF6B4A", "#F5A623", "#FFF3D6"],
          18
        );
        s.popups.push({
          x: (nextHead.x + 0.5) * CELL,
          y: (nextHead.y + 0.2) * CELL,
          text: "+10",
          color: "#FF8066",
          life: 1,
        });

        const occupied = [
          ...s.snake,
          ...(s.ticket ? [{ x: s.ticket.x, y: s.ticket.y }] : []),
        ];
        s.popcorn = spawnFreeCell(occupied);

        // Spawn timed Golden Ticket every 4 popcorns
        if (s.popcornCount % 4 === 0 && !s.ticket) {
          const spot = spawnFreeCell([...s.snake, s.popcorn]);
          s.ticket = {
            x: spot.x,
            y: spot.y,
            durationMs: 7500,
            expiresAt: now + 7500,
          };
        }

        playUiSound("reaction");
      }

      if (ateTicket && s.ticket) {
        const bonus = 50 + s.level * 5;
        s.score += bonus;
        s.ticket = null;
        spawnBurst(
          nextHead.x,
          nextHead.y,
          ["#F5A623", "#FDE047", "#FFFFFF", "#FF6B4A"],
          30
        );
        s.popups.push({
          x: (nextHead.x + 0.5) * CELL,
          y: (nextHead.y + 0.2) * CELL,
          text: `+${bonus}!`,
          color: "#F5A623",
          life: 1.2,
        });
        playUiSound("reaction");
      }

      if (atePopcorn || ateTicket) {
        const nextLevel = Math.min(8, 1 + Math.floor(s.score / 70));
        s.level = nextLevel;
        s.tickIntervalMs = Math.max(68, 135 - (nextLevel - 1) * 9);
        setScore(s.score);
        setLevel(nextLevel);
        if (s.score > s.highScore) {
          s.highScore = s.score;
          setHighScore(s.score);
          saveHighScore(s.score);
        }
      }
    };

    const render = (now: number) => {
      stepSimulation(now);
      const s = simRef.current;

      // Clear background
      ctx.fillStyle = "#0E1015";
      ctx.fillRect(0, 0, BOARD_W, BOARD_H);

      // Subtle grid
      ctx.strokeStyle = "rgba(255, 255, 255, 0.032)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= COLS; x++) {
        ctx.moveTo(x * CELL + 0.5, 0);
        ctx.lineTo(x * CELL + 0.5, BOARD_H);
      }
      for (let y = 0; y <= ROWS; y++) {
        ctx.moveTo(0, y * CELL + 0.5);
        ctx.lineTo(BOARD_W, y * CELL + 0.5);
      }
      ctx.stroke();

      // Interpolation factor between ticks
      const t =
        s.status === "playing"
          ? Math.min(1, Math.max(0, (now - s.lastTickMs) / s.tickIntervalMs))
          : 1;

      // Draw Popcorn 🍿
      {
        const px = (s.popcorn.x + 0.5) * CELL;
        const py = (s.popcorn.y + 0.5) * CELL;
        const pulse = 1 + Math.sin(now * 0.007) * 0.1;

        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 11 * pulse, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255, 77, 77, 0.18)";
        ctx.fill();

        ctx.font = `${Math.round(19 * pulse)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("🍿", px, py + 1);
        ctx.restore();
      }

      // Draw Golden Ticket 🎟️ with countdown ring
      if (s.ticket) {
        const tx = (s.ticket.x + 0.5) * CELL;
        const ty = (s.ticket.y + 0.5) * CELL;
        const remainFrac = Math.max(
          0,
          (s.ticket.expiresAt - now) / s.ticket.durationMs
        );
        const pulse = 1 + Math.sin(now * 0.012) * 0.12;

        ctx.save();
        ctx.beginPath();
        ctx.arc(tx, ty, 14, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(245, 166, 35, 0.2)";
        ctx.fill();

        // Countdown arc
        ctx.beginPath();
        ctx.arc(
          tx,
          ty,
          13,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * remainFrac
        );
        ctx.strokeStyle = "#F5A623";
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.font = `${Math.round(18 * pulse)}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("🎟️", tx, ty + 1);
        ctx.restore();
      }

      // Draw Snake (tail -> head for clean overlap)
      for (let i = s.snake.length - 1; i >= 0; i--) {
        const curr = s.snake[i];
        const prev = s.prevSnake[i] ?? curr;
        const gx = prev.x + (curr.x - prev.x) * t;
        const gy = prev.y + (curr.y - prev.y) * t;

        const cx = (gx + 0.5) * CELL;
        const cy = (gy + 0.5) * CELL;
        const frac = i / Math.max(1, s.snake.length - 1);
        const pad = i === 0 ? 2 : 3 + frac * 3.5;
        const size = CELL - pad * 2;

        ctx.save();
        if (i === 0) {
          ctx.shadowColor = "rgba(255, 77, 77, 0.55)";
          ctx.shadowBlur = 12;
          ctx.fillStyle = "#FF4D4D";
        } else {
          const r = Math.round(255 - frac * 30);
          const g = Math.round(92 + frac * 52);
          const b = Math.round(74 - frac * 20);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        }

        ctx.beginPath();
        ctx.roundRect(cx - size / 2, cy - size / 2, size, size, i === 0 ? 8 : 7);
        ctx.fill();

        // Head eyes
        if (i === 0) {
          ctx.shadowBlur = 0;
          ctx.fillStyle = "#FFFFFF";
          const eyeOffset = 5;
          const forward = 4;
          let e1 = { x: cx + forward, y: cy - eyeOffset };
          let e2 = { x: cx + forward, y: cy + eyeOffset };
          if (s.dir === "LEFT") {
            e1 = { x: cx - forward, y: cy - eyeOffset };
            e2 = { x: cx - forward, y: cy + eyeOffset };
          } else if (s.dir === "UP") {
            e1 = { x: cx - eyeOffset, y: cy - forward };
            e2 = { x: cx + eyeOffset, y: cy - forward };
          } else if (s.dir === "DOWN") {
            e1 = { x: cx - eyeOffset, y: cy + forward };
            e2 = { x: cx + eyeOffset, y: cy + forward };
          }
          ctx.beginPath();
          ctx.arc(e1.x, e1.y, 2.5, 0, Math.PI * 2);
          ctx.arc(e2.x, e2.y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Update & draw particles
      for (let i = s.particles.length - 1; i >= 0; i--) {
        const p = s.particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.94;
        p.vy *= 0.94;
        p.life -= 0.025;
        if (p.life <= 0) {
          s.particles.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * p.life, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Update & draw score popups
      for (let i = s.popups.length - 1; i >= 0; i--) {
        const pop = s.popups[i];
        pop.y -= 0.9;
        pop.life -= 0.022;
        if (pop.life <= 0) {
          s.popups.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.min(1, pop.life);
        ctx.font = 'bold 14px "Inter", sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = pop.color;
        ctx.fillText(pop.text, pop.x, pop.y);
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [spawnBurst, spawnFreeCell]);

  return (
    <div
      className={`flex flex-col items-center gap-4 ${
        compact ? "w-full" : "max-w-3xl mx-auto animate-fade-slide-up"
      }`}
    >
      {/* Top Scoreboard Bar */}
      <div className="w-full glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shadow-md">
            <Gamepad2 className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="text-sm font-bold text-white leading-tight">
              Popcorn Rush
            </div>
            <div className="text-[11px] text-zinc-400">
              🍿 +10 · 🎟️ Золотой билет +50
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="px-3 py-1.5 rounded-xl bg-[#101217] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
              Счёт
            </div>
            <div className="text-sm font-mono font-bold text-white">
              {score}
            </div>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-[#101217] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1 justify-center">
              <Zap className="w-2.5 h-2.5 text-[#FF6B4A]" />
              <span>Ур.</span>
            </div>
            <div className="text-sm font-mono font-bold text-[#FF6B4A]">
              {level}
            </div>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-[#F5A623]/10 border border-[#F5A623]/30 text-center">
            <div className="text-[10px] uppercase tracking-wider text-[#F5A623] flex items-center gap-1 justify-center">
              <Trophy className="w-2.5 h-2.5" />
              <span>Рекорд</span>
            </div>
            <div className="text-sm font-mono font-bold text-amber-200">
              {highScore}
            </div>
          </div>
        </div>
      </div>

      {/* Canvas Stage */}
      <div className="relative w-full max-w-[600px] rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-[#0E1015]">
        <canvas
          ref={canvasRef}
          width={BOARD_W}
          height={BOARD_H}
          className="w-full h-auto block"
        />

        {/* Overlay for Idle / Paused / Game Over */}
        {status !== "playing" && (
          <div className="absolute inset-0 bg-[#0C0D10]/75 backdrop-blur-[3px] flex flex-col items-center justify-center p-6 text-center animate-fade-in">
            {status === "idle" && (
              <>
                <div className="text-4xl mb-2">🍿</div>
                <h3 className="text-xl font-bold text-white">Popcorn Rush</h3>
                <p className="text-xs text-zinc-300 mt-1 max-w-xs">
                  Собирайте попкорн и ловите золотые билеты, пока ждёте друзей на
                  паузе! Управление: WASD / Стрелки, Пробел — пауза.
                </p>
                <button
                  type="button"
                  onClick={resetAndStart}
                  className="velvet-btn mt-4 px-6 py-2.5 text-sm"
                >
                  <Play className="w-4 h-4 fill-white" />
                  <span>Начать игру</span>
                </button>
              </>
            )}

            {status === "paused" && (
              <>
                <h3 className="text-xl font-bold text-white">Пауза</h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Нажмите Пробел или кнопку ниже, чтобы продолжить
                </p>
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePause}
                    className="velvet-btn px-5 py-2.5 text-sm"
                  >
                    <Play className="w-4 h-4 fill-white" />
                    <span>Продолжить</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetAndStart}
                    className="glass-btn px-4 py-2.5 text-sm"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Заново</span>
                  </button>
                </div>
              </>
            )}

            {status === "gameover" && (
              <>
                <div className="text-3xl mb-1">🎬</div>
                <h3 className="text-xl font-bold text-white">Финальные титры!</h3>
                <p className="text-sm text-zinc-300 mt-1">
                  Итоговый счёт:{" "}
                  <span className="font-mono font-bold text-[#FF6B4A]">
                    {score}
                  </span>
                </p>
                <button
                  type="button"
                  onClick={resetAndStart}
                  className="velvet-btn mt-4 px-6 py-2.5 text-sm"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Сыграть ещё</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls: Pause + On-Screen Directional Pad */}
      <div className="w-full max-w-[600px] flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePause}
            className="glass-btn px-3.5 py-2 text-xs rounded-xl"
          >
            {status === "playing" ? (
              <>
                <Pause className="w-3.5 h-3.5" />
                <span>Пауза (Space)</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>{status === "paused" ? "Продолжить" : "Старт"}</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={resetAndStart}
            className="glass-btn px-3 py-2 text-xs rounded-xl"
            title="Начать заново"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Mouse / Touch D-Pad */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => enqueueDirection("LEFT")}
            className="glass-btn p-2 rounded-xl"
            aria-label="Влево"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => enqueueDirection("UP")}
              className="glass-btn p-2 rounded-xl"
              aria-label="Вверх"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => enqueueDirection("DOWN")}
              className="glass-btn p-2 rounded-xl"
              aria-label="Вниз"
            >
              <ArrowDown className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => enqueueDirection("RIGHT")}
            className="glass-btn p-2 rounded-xl"
            aria-label="Вправо"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
