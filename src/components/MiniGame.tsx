import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Gamepad2,
  Heart,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Trophy,
  Zap,
} from "lucide-react";
import { playUiSound } from "../hooks/useUiSounds";

const SNAKE_HIGH_SCORE_KEY = "velvetsync_highscore_v1";
const ARKANOID_HIGH_SCORE_KEY = "velvetsync_arkanoid_highscore_v1";
const FLAPPY_HIGH_SCORE_KEY = "velvetsync_flappy_highscore_v1";

const COLS = 20;
const ROWS = 16;
const CELL = 30;
const BOARD_W = COLS * CELL; // 600
const BOARD_H = ROWS * CELL; // 480

type GameMode = "snake" | "arkanoid" | "flappy";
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

interface ArkanoidBall {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  fireball: boolean;
}

interface ArkanoidBrick {
  x: number;
  y: number;
  w: number;
  h: number;
  hp: number;
  maxHp: number;
  color: string;
  gold: boolean;
}

type PowerUpKind = "W" | "3x" | "F";

interface ArkanoidPowerUp {
  x: number;
  y: number;
  vy: number;
  kind: PowerUpKind;
}

function loadHighScore(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  } catch {
    return 0;
  }
}

function saveHighScore(key: string, score: number): void {
  try {
    localStorage.setItem(key, String(Math.floor(score)));
  } catch {
    // Ignore storage errors
  }
}

function getThemeColors(): { accent1: string; accent2: string; glow: string } {
  try {
    const style = getComputedStyle(document.documentElement);
    const accent1 = style.getPropertyValue("--accent-1").trim() || "#FF4D4D";
    const accent2 = style.getPropertyValue("--accent-2").trim() || "#FF6B4A";
    const glow =
      style.getPropertyValue("--accent-glow").trim() || "rgba(255,77,77,0.45)";
    return { accent1, accent2, glow };
  } catch {
    return {
      accent1: "#FF4D4D",
      accent2: "#FF6B4A",
      glow: "rgba(255,77,77,0.45)",
    };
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

/* =========================================================
   GAME 1: POPCORN RUSH (Smooth 60 FPS Snake)
   ========================================================= */
const PopcornRushGame: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [status, setStatus] = useState<GameStatus>("idle");
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() =>
    loadHighScore(SNAKE_HIGH_SCORE_KEY)
  );
  const [level, setLevel] = useState(1);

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
    highScore: loadHighScore(SNAKE_HIGH_SCORE_KEY),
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

  const enqueueDirection = useCallback(
    (nextDir: Dir) => {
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
    },
    [resetAndStart]
  );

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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const stepSimulation = (now: number) => {
      const s = simRef.current;
      if (s.status !== "playing") return;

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
        x: head.x + (s.dir === "RIGHT" ? 1 : s.dir === "LEFT" ? -1 : 0),
        y: head.y + (s.dir === "DOWN" ? 1 : s.dir === "UP" ? -1 : 0),
      };

      const hitWall =
        nextHead.x < 0 ||
        nextHead.x >= COLS ||
        nextHead.y < 0 ||
        nextHead.y >= ROWS;
      const hitSelf = s.snake
        .slice(0, -1)
        .some((seg) => seg.x === nextHead.x && seg.y === nextHead.y);

      const theme = getThemeColors();

      if (hitWall || hitSelf) {
        s.status = "gameover";
        setStatus("gameover");
        spawnBurst(head.x, head.y, [theme.accent1, theme.accent2, "#FFFFFF"], 28);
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
        s.prevSnake.push({ ...s.prevSnake[s.prevSnake.length - 1] });
      }

      if (atePopcorn) {
        s.popcornCount += 1;
        s.score += 10;
        spawnBurst(
          nextHead.x,
          nextHead.y,
          [theme.accent1, theme.accent2, "#F5A623", "#FFF3D6"],
          18
        );
        s.popups.push({
          x: (nextHead.x + 0.5) * CELL,
          y: (nextHead.y + 0.2) * CELL,
          text: "+10",
          color: theme.accent1,
          life: 1,
        });

        const occupied = [
          ...s.snake,
          ...(s.ticket ? [{ x: s.ticket.x, y: s.ticket.y }] : []),
        ];
        s.popcorn = spawnFreeCell(occupied);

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
          ["#F5A623", "#FDE047", "#FFFFFF", theme.accent1],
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
          saveHighScore(SNAKE_HIGH_SCORE_KEY, s.score);
        }
      }
    };

    const render = (now: number) => {
      stepSimulation(now);
      const s = simRef.current;
      const theme = getThemeColors();

      ctx.fillStyle = "#0E1016";
      ctx.fillRect(0, 0, BOARD_W, BOARD_H);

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

      const t =
        s.status === "playing"
          ? Math.min(1, Math.max(0, (now - s.lastTickMs) / s.tickIntervalMs))
          : 1;

      // Popcorn
      {
        const px = (s.popcorn.x + 0.5) * CELL;
        const py = (s.popcorn.y + 0.5) * CELL;
        const pulse = 1 + Math.sin(now * 0.007) * 0.1;

        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 11 * pulse, 0, Math.PI * 2);
        ctx.fillStyle = theme.glow;
        ctx.globalAlpha = 0.35;
        ctx.fill();
        ctx.globalAlpha = 1;

        ctx.font = `${Math.round(
          19 * pulse
        )}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("🍿", px, py + 1);
        ctx.restore();
      }

      // Golden Ticket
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

        ctx.font = `${Math.round(
          18 * pulse
        )}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("🎟️", tx, ty + 1);
        ctx.restore();
      }

      // Snake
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
          ctx.shadowColor = theme.glow;
          ctx.shadowBlur = 14;
          ctx.fillStyle = theme.accent1;
        } else {
          ctx.fillStyle = i % 2 === 0 ? theme.accent1 : theme.accent2;
          ctx.globalAlpha = Math.max(0.45, 1 - frac * 0.45);
        }

        ctx.beginPath();
        ctx.roundRect(cx - size / 2, cy - size / 2, size, size, i === 0 ? 8 : 7);
        ctx.fill();

        if (i === 0) {
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 1;
          ctx.fillStyle = "#0B0D12";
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

      // Particles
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

      // Score popups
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
    <>
      {/* Top Scoreboard Bar */}
      <div className="w-full glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shadow-md">
            <Gamepad2 className="w-5 h-5" />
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
          <div className="px-3 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
              Счёт
            </div>
            <div className="text-sm font-mono font-bold text-white">{score}</div>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1 justify-center">
              <Zap className="w-2.5 h-2.5 accent-text" />
              <span>Ур.</span>
            </div>
            <div className="text-sm font-mono font-bold accent-text">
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
      <div className="relative w-full max-w-[600px] rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-[#0E1016]">
        <canvas
          ref={canvasRef}
          width={BOARD_W}
          height={BOARD_H}
          className="w-full h-auto block"
        />

        {status !== "playing" && (
          <div className="absolute inset-0 bg-[#0B0D12]/78 backdrop-blur-[3px] flex flex-col items-center justify-center p-6 text-center animate-fade-in">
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
                  <Play className="w-4 h-4 fill-current" />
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
                    <Play className="w-4 h-4 fill-current" />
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
                  <span className="font-mono font-bold accent-text">{score}</span>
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

      {/* Bottom Controls */}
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
    </>
  );
};

/* =========================================================
   GAME 2: NEON BRICK BREAKER (Кино-Арканоид, 60 FPS Canvas)
   ========================================================= */
const NeonBrickBreakerGame: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [status, setStatus] = useState<GameStatus>("idle");
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() =>
    loadHighScore(ARKANOID_HIGH_SCORE_KEY)
  );
  const [level, setLevel] = useState(1);
  const [lives, setLives] = useState(3);

  const buildLevelBricks = useCallback((lvl: number): ArkanoidBrick[] => {
    const theme = getThemeColors();
    const rowColors = [
      theme.accent1,
      theme.accent2,
      "#38BDF8",
      "#A855F7",
      "#22C55E",
      "#F59E0B",
    ];
    const rows = Math.min(6, 4 + Math.floor((lvl - 1) / 2));
    const cols = 10;
    const padX = 24;
    const gap = 7;
    const brickW = (BOARD_W - padX * 2 - gap * (cols - 1)) / cols;
    const brickH = 20;
    const topOffset = 46;

    const list: ArkanoidBrick[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Fun patterned gaps on even levels
        if (lvl % 2 === 0 && r === 2 && (c === 4 || c === 5)) continue;
        const isGold =
          (r === 0 && (c % 3 === 1 || lvl >= 3)) ||
          (lvl >= 2 && r === 1 && c % 4 === 0);
        const maxHp = isGold ? Math.min(3, 2 + Math.floor(lvl / 3)) : 1;
        list.push({
          x: padX + c * (brickW + gap),
          y: topOffset + r * (brickH + gap),
          w: brickW,
          h: brickH,
          hp: maxHp,
          maxHp,
          color: isGold ? "#F5A623" : rowColors[(r + lvl - 1) % rowColors.length],
          gold: isGold,
        });
      }
    }
    return list;
  }, []);

  const simRef = useRef<{
    status: GameStatus;
    paddleX: number;
    paddleW: number;
    basePaddleW: number;
    wideUntil: number;
    fireUntil: number;
    keys: { left: boolean; right: boolean };
    balls: ArkanoidBall[];
    bricks: ArkanoidBrick[];
    powerUps: ArkanoidPowerUp[];
    particles: Particle[];
    popups: ScorePopup[];
    score: number;
    highScore: number;
    level: number;
    lives: number;
    lastFrameMs: number;
  }>({
    status: "idle",
    paddleX: BOARD_W / 2 - 52,
    paddleW: 104,
    basePaddleW: 104,
    wideUntil: 0,
    fireUntil: 0,
    keys: { left: false, right: false },
    balls: [],
    bricks: buildLevelBricks(1),
    powerUps: [],
    particles: [],
    popups: [],
    score: 0,
    highScore: loadHighScore(ARKANOID_HIGH_SCORE_KEY),
    level: 1,
    lives: 3,
    lastFrameMs: 0,
  });

  const createBall = (lvl: number, x = BOARD_W / 2, y = BOARD_H - 54): ArkanoidBall => {
    const speed = Math.min(7.4, 4.7 + (lvl - 1) * 0.42);
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 0.65;
    return {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 7,
      fireball: false,
    };
  };

  const spawnArkanoidBurst = (
    x: number,
    y: number,
    colors: string[],
    count: number
  ) => {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.2 + Math.random() * 4.2;
      simRef.current.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 1,
        maxLife: 0.6 + Math.random() * 0.35,
        color: colors[Math.floor(Math.random() * colors.length)],
        size: 2 + Math.random() * 3.2,
      });
    }
  };

  const resetAndStart = useCallback(() => {
    const s = simRef.current;
    s.level = 1;
    s.lives = 3;
    s.score = 0;
    s.basePaddleW = 104;
    s.paddleW = 104;
    s.paddleX = BOARD_W / 2 - s.paddleW / 2;
    s.wideUntil = 0;
    s.fireUntil = 0;
    s.bricks = buildLevelBricks(1);
    s.balls = [createBall(1)];
    s.powerUps = [];
    s.particles = [];
    s.popups = [];
    s.lastFrameMs = performance.now();
    s.status = "playing";

    setScore(0);
    setLevel(1);
    setLives(3);
    setStatus("playing");
  }, [buildLevelBricks]);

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
      s.lastFrameMs = performance.now();
      setStatus("playing");
    }
  }, [resetAndStart]);

  // Keyboard controls (Arrows / A-D / Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (
        e.key === "ArrowLeft" ||
        e.key === "a" ||
        e.key === "A" ||
        e.key === "ф" ||
        e.key === "Ф"
      ) {
        e.preventDefault();
        simRef.current.keys.left = true;
      } else if (
        e.key === "ArrowRight" ||
        e.key === "d" ||
        e.key === "D" ||
        e.key === "в" ||
        e.key === "В"
      ) {
        e.preventDefault();
        simRef.current.keys.right = true;
      } else if (e.key === " ") {
        e.preventDefault();
        togglePause();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowLeft" ||
        e.key === "a" ||
        e.key === "A" ||
        e.key === "ф" ||
        e.key === "Ф"
      ) {
        simRef.current.keys.left = false;
      } else if (
        e.key === "ArrowRight" ||
        e.key === "d" ||
        e.key === "D" ||
        e.key === "в" ||
        e.key === "В"
      ) {
        simRef.current.keys.right = false;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [togglePause]);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * BOARD_W;
    const s = simRef.current;
    s.paddleX = Math.max(8, Math.min(BOARD_W - s.paddleW - 8, relX - s.paddleW / 2));
  };

  // 60 FPS Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const addScore = (pts: number, x: number, y: number, color: string) => {
      const s = simRef.current;
      s.score += pts;
      setScore(s.score);
      s.popups.push({ x, y, text: `+${pts}`, color, life: 1 });
      if (s.score > s.highScore) {
        s.highScore = s.score;
        setHighScore(s.score);
        saveHighScore(ARKANOID_HIGH_SCORE_KEY, s.score);
      }
    };

    const step = (now: number) => {
      const s = simRef.current;
      if (s.status !== "playing") return;

      const dt = Math.min(2.2, Math.max(0.5, (now - s.lastFrameMs) / 16.67));
      s.lastFrameMs = now;

      // Active power-up timers
      const targetW = now < s.wideUntil ? 156 : s.basePaddleW;
      if (Math.abs(s.paddleW - targetW) > 0.5) {
        const center = s.paddleX + s.paddleW / 2;
        s.paddleW += (targetW - s.paddleW) * 0.2;
        s.paddleX = Math.max(
          8,
          Math.min(BOARD_W - s.paddleW - 8, center - s.paddleW / 2)
        );
      }

      const fireActive = now < s.fireUntil;
      for (const b of s.balls) {
        b.fireball = fireActive;
      }

      // Keyboard paddle movement
      const paddleSpeed = 8.2 * dt;
      if (s.keys.left) s.paddleX -= paddleSpeed;
      if (s.keys.right) s.paddleX += paddleSpeed;
      s.paddleX = Math.max(8, Math.min(BOARD_W - s.paddleW - 8, s.paddleX));

      const paddleY = BOARD_H - 30;
      const paddleH = 12;
      const theme = getThemeColors();

      // Update balls
      for (let bi = s.balls.length - 1; bi >= 0; bi--) {
        const ball = s.balls[bi];
        ball.x += ball.vx * dt;
        ball.y += ball.vy * dt;

        // Walls
        if (ball.x - ball.r <= 0) {
          ball.x = ball.r;
          ball.vx = Math.abs(ball.vx);
        } else if (ball.x + ball.r >= BOARD_W) {
          ball.x = BOARD_W - ball.r;
          ball.vx = -Math.abs(ball.vx);
        }
        if (ball.y - ball.r <= 0) {
          ball.y = ball.r;
          ball.vy = Math.abs(ball.vy);
        }

        // Paddle bounce
        if (
          ball.vy > 0 &&
          ball.y + ball.r >= paddleY &&
          ball.y - ball.r <= paddleY + paddleH &&
          ball.x + ball.r >= s.paddleX &&
          ball.x - ball.r <= s.paddleX + s.paddleW
        ) {
          const hitNorm =
            (ball.x - (s.paddleX + s.paddleW / 2)) / (s.paddleW / 2);
          const clamped = Math.max(-0.92, Math.min(0.92, hitNorm));
          const speed = Math.min(8.6, Math.hypot(ball.vx, ball.vy) * 1.015);
          const angle = -Math.PI / 2 + clamped * 1.12;
          ball.vx = Math.cos(angle) * speed;
          ball.vy = Math.sin(angle) * speed;
          ball.y = paddleY - ball.r - 0.5;
          spawnArkanoidBurst(ball.x, paddleY, [theme.accent1, "#FFFFFF"], 6);
        }

        // Brick collisions
        for (let k = s.bricks.length - 1; k >= 0; k--) {
          const br = s.bricks[k];
          const closestX = Math.max(br.x, Math.min(ball.x, br.x + br.w));
          const closestY = Math.max(br.y, Math.min(ball.y, br.y + br.h));
          const dx = ball.x - closestX;
          const dy = ball.y - closestY;
          if (dx * dx + dy * dy <= ball.r * ball.r) {
            if (!ball.fireball) {
              const overlapX =
                ball.r - Math.abs(ball.x - (br.x + br.w / 2)) + br.w / 2;
              const overlapY =
                ball.r - Math.abs(ball.y - (br.y + br.h / 2)) + br.h / 2;
              if (overlapX < overlapY) {
                ball.vx = -ball.vx;
              } else {
                ball.vy = -ball.vy;
              }
            }

            br.hp -= ball.fireball ? 2 : 1;
            if (br.hp <= 0) {
              const cx = br.x + br.w / 2;
              const cy = br.y + br.h / 2;
              spawnArkanoidBurst(cx, cy, [br.color, "#FFFFFF", theme.accent2], 14);
              addScore(br.gold ? 40 : 15, cx, cy, br.gold ? "#F5A623" : br.color);
              playUiSound("reaction");

              // 22% power-up drop chance
              if (Math.random() < 0.22) {
                const roll = Math.random();
                const kind: PowerUpKind =
                  roll < 0.4 ? "W" : roll < 0.72 ? "3x" : "F";
                s.powerUps.push({ x: cx, y: cy, vy: 2.35, kind });
              }
              s.bricks.splice(k, 1);
            } else {
              spawnArkanoidBurst(
                ball.x,
                ball.y,
                ["#FDE047", "#FFFFFF"],
                7
              );
            }
            if (!ball.fireball) break;
          }
        }

        // Bottom out
        if (ball.y - ball.r > BOARD_H + 10) {
          s.balls.splice(bi, 1);
        }
      }

      // Lost all balls
      if (s.balls.length === 0) {
        s.lives -= 1;
        setLives(s.lives);
        playUiSound("pause");
        if (s.lives <= 0) {
          s.status = "gameover";
          setStatus("gameover");
          return;
        } else {
          s.balls = [
            createBall(s.level, s.paddleX + s.paddleW / 2, paddleY - 14),
          ];
        }
      }

      // Update falling power-ups
      for (let i = s.powerUps.length - 1; i >= 0; i--) {
        const pu = s.powerUps[i];
        pu.y += pu.vy * dt;
        if (pu.y > BOARD_H + 20) {
          s.powerUps.splice(i, 1);
          continue;
        }
        if (
          pu.y + 11 >= paddleY &&
          pu.y - 11 <= paddleY + paddleH &&
          pu.x + 14 >= s.paddleX &&
          pu.x - 14 <= s.paddleX + s.paddleW
        ) {
          if (pu.kind === "W") {
            s.wideUntil = now + 10000;
            s.popups.push({
              x: pu.x,
              y: paddleY - 8,
              text: "ШИРОКАЯ!",
              color: "#38BDF8",
              life: 1.2,
            });
          } else if (pu.kind === "F") {
            s.fireUntil = now + 7500;
            s.popups.push({
              x: pu.x,
              y: paddleY - 8,
              text: "ОГНЕННЫЙ ШАР!",
              color: "#F97316",
              life: 1.2,
            });
          } else if (pu.kind === "3x") {
            const refBall = s.balls[0] ?? createBall(s.level);
            const sp = Math.hypot(refBall.vx, refBall.vy) || 5.2;
            s.balls.push(
              {
                ...refBall,
                vx: Math.cos(-Math.PI / 3) * sp,
                vy: -Math.abs(Math.sin(-Math.PI / 3) * sp),
              },
              {
                ...refBall,
                vx: Math.cos((-2 * Math.PI) / 3) * sp,
                vy: -Math.abs(Math.sin((-2 * Math.PI) / 3) * sp),
              }
            );
            s.popups.push({
              x: pu.x,
              y: paddleY - 8,
              text: "МУЛЬТИШАР x3!",
              color: "#C8FF00",
              life: 1.2,
            });
          }
          spawnArkanoidBurst(pu.x, paddleY, ["#FFFFFF", theme.accent1], 14);
          playUiSound("join");
          s.powerUps.splice(i, 1);
        }
      }

      // Level cleared!
      if (s.bricks.length === 0) {
        s.level += 1;
        setLevel(s.level);
        addScore(100 * s.level, BOARD_W / 2, BOARD_H / 2, "#F5A623");
        s.bricks = buildLevelBricks(s.level);
        s.powerUps = [];
        s.balls = [createBall(s.level, s.paddleX + s.paddleW / 2, paddleY - 14)];
        playUiSound("join");
      }
    };

    const render = (now: number) => {
      step(now);
      const s = simRef.current;
      const theme = getThemeColors();

      // Background
      ctx.fillStyle = "#0B0D13";
      ctx.fillRect(0, 0, BOARD_W, BOARD_H);

      // Subtle architectural grid
      ctx.strokeStyle = "rgba(255,255,255,0.025)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= BOARD_W; x += 30) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, BOARD_H);
      }
      for (let y = 0; y <= BOARD_H; y += 30) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(BOARD_W, y + 0.5);
      }
      ctx.stroke();

      // Bricks
      for (const br of s.bricks) {
        ctx.save();
        ctx.shadowColor = br.gold ? "rgba(245,166,35,0.55)" : br.color;
        ctx.shadowBlur = br.gold ? 12 : 8;
        ctx.fillStyle = br.color;
        ctx.globalAlpha = br.hp < br.maxHp ? 0.65 : 0.96;
        ctx.beginPath();
        ctx.roundRect(br.x, br.y, br.w, br.h, 6);
        ctx.fill();

        // Top glass sheen
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255,255,255,0.22)";
        ctx.fillRect(br.x + 3, br.y + 2, br.w - 6, 3);

        // Multi-hit crack/HP indicator on gold bricks
        if (br.gold && br.hp > 1) {
          ctx.fillStyle = "#0B0D12";
          ctx.font = 'bold 10px "Inter", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(`★${br.hp}`, br.x + br.w / 2, br.y + br.h / 2 + 1);
        }
        ctx.restore();
      }

      // Power-ups
      for (const pu of s.powerUps) {
        const bg =
          pu.kind === "W"
            ? "#0EA5E9"
            : pu.kind === "3x"
            ? "#84CC16"
            : "#F97316";
        ctx.save();
        ctx.shadowColor = bg;
        ctx.shadowBlur = 12;
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(pu.x - 16, pu.y - 10, 32, 20, 10);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "#050507";
        ctx.font = 'bold 11px "Inter", sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pu.kind, pu.x, pu.y + 0.5);
        ctx.restore();
      }

      // Paddle
      {
        const paddleY = BOARD_H - 30;
        const grad = ctx.createLinearGradient(
          s.paddleX,
          paddleY,
          s.paddleX + s.paddleW,
          paddleY
        );
        grad.addColorStop(0, theme.accent1);
        grad.addColorStop(1, theme.accent2);

        ctx.save();
        ctx.shadowColor = theme.glow;
        ctx.shadowBlur = 16;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(s.paddleX, paddleY, s.paddleW, 12, 6);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255,255,255,0.35)";
        ctx.fillRect(s.paddleX + 6, paddleY + 2, s.paddleW - 12, 2.5);
        ctx.restore();
      }

      // Balls
      for (const ball of s.balls) {
        ctx.save();
        ctx.shadowColor = ball.fireball ? "#F97316" : theme.accent1;
        ctx.shadowBlur = ball.fireball ? 18 : 12;
        ctx.fillStyle = ball.fireball ? "#FDE047" : "#FFFFFF";
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Particles
      for (let i = s.particles.length - 1; i >= 0; i--) {
        const p = s.particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.94;
        p.vy *= 0.94;
        p.life -= 0.026;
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

      // Score popups
      for (let i = s.popups.length - 1; i >= 0; i--) {
        const pop = s.popups[i];
        pop.y -= 0.85;
        pop.life -= 0.022;
        if (pop.life <= 0) {
          s.popups.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.min(1, pop.life);
        ctx.font = 'bold 12px "Inter", sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = pop.color;
        ctx.fillText(pop.text, pop.x, pop.y);
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [buildLevelBricks]);

  return (
    <>
      {/* Top Scoreboard Bar */}
      <div className="w-full glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shadow-md">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <div className="text-sm font-bold text-white leading-tight">
              Кино-Арканоид
            </div>
            <div className="text-[11px] text-zinc-400">
              Бонусы: W (шире) · 3x (мультишар) · F (огненный)
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="px-2.5 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] flex items-center gap-1">
            {Array.from({ length: 3 }).map((_, idx) => (
              <Heart
                key={idx}
                className={`w-3.5 h-3.5 ${
                  idx < lives
                    ? "text-[#FF4D4D] fill-[#FF4D4D]"
                    : "text-zinc-700"
                }`}
              />
            ))}
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
              Счёт
            </div>
            <div className="text-sm font-mono font-bold text-white">{score}</div>
          </div>

          <div className="px-3 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
              Ур.
            </div>
            <div className="text-sm font-mono font-bold accent-text">{level}</div>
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
      <div className="relative w-full max-w-[600px] rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-[#0B0D13]">
        <canvas
          ref={canvasRef}
          width={BOARD_W}
          height={BOARD_H}
          onPointerMove={handlePointerMove}
          className="w-full h-auto block cursor-ew-resize touch-none"
        />

        {status !== "playing" && (
          <div className="absolute inset-0 bg-[#0B0D12]/78 backdrop-blur-[3px] flex flex-col items-center justify-center p-6 text-center animate-fade-in">
            {status === "idle" && (
              <>
                <div className="text-4xl mb-2">🧱</div>
                <h3 className="text-xl font-bold text-white">
                  Neon Brick Breaker
                </h3>
                <p className="text-xs text-zinc-300 mt-1 max-w-xs">
                  Разбивайте неоновые блоки, ловите бонусы W / 3x / F!
                  Управление: мышью или клавишами ← → / A D, Пробел — пауза.
                </p>
                <button
                  type="button"
                  onClick={resetAndStart}
                  className="velvet-btn mt-4 px-6 py-2.5 text-sm"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Начать игру</span>
                </button>
              </>
            )}

            {status === "paused" && (
              <>
                <h3 className="text-xl font-bold text-white">Пауза</h3>
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePause}
                    className="velvet-btn px-5 py-2.5 text-sm"
                  >
                    <Play className="w-4 h-4 fill-current" />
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
                <div className="text-3xl mb-1">💥</div>
                <h3 className="text-xl font-bold text-white">Игра окончена!</h3>
                <p className="text-sm text-zinc-300 mt-1">
                  Итоговый счёт:{" "}
                  <span className="font-mono font-bold accent-text">{score}</span>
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

      {/* Bottom Controls */}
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

        <span className="text-[11px] text-zinc-400">
          Ведите мышью по полю или жмите ← → / A D
        </span>
      </div>
    </>
  );
};

/* =========================================================
   GAME 3: FLAPPY POPCORN (60 FPS Canvas Arcade)
   ========================================================= */
interface FlappyPipe {
  x: number;
  w: number;
  gapY: number;
  gapH: number;
  passed: boolean;
  hasRing: boolean;
  ringY: number;
  ringCollected: boolean;
}

const FLAPPY_MILESTONES: Array<{ score: number; text: string }> = [
  { score: 5, text: "Разогрев пошёл! 🍿" },
  { score: 10, text: "Оскар за полёт! 🏆" },
  { score: 20, text: "Кинокритики в шоке! 🎬" },
  { score: 35, text: "Блокбастер года! 🔥" },
  { score: 50, text: "Легенда кинозала! 👑" },
];

const FlappyPopcornGame: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [status, setStatus] = useState<GameStatus>("idle");
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() =>
    loadHighScore(FLAPPY_HIGH_SCORE_KEY)
  );
  const [milestoneBanner, setMilestoneBanner] = useState<string | null>(null);
  const milestoneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const simRef = useRef<{
    status: GameStatus;
    birdX: number;
    birdY: number;
    birdVy: number;
    birdR: number;
    flapPulse: number;
    pipes: FlappyPipe[];
    particles: Particle[];
    popups: ScorePopup[];
    stars: Array<{ x: number; y: number; r: number; speed: number }>;
    score: number;
    highScore: number;
    shownMilestones: Set<number>;
    lastFrameMs: number;
    trailAccum: number;
  }>({
    status: "idle",
    birdX: 156,
    birdY: BOARD_H / 2,
    birdVy: 0,
    birdR: 15,
    flapPulse: 0,
    pipes: [],
    particles: [],
    popups: [],
    stars: Array.from({ length: 32 }, () => ({
      x: Math.random() * BOARD_W,
      y: Math.random() * BOARD_H,
      r: 0.8 + Math.random() * 1.4,
      speed: 14 + Math.random() * 26,
    })),
    score: 0,
    highScore: loadHighScore(FLAPPY_HIGH_SCORE_KEY),
    shownMilestones: new Set(),
    lastFrameMs: 0,
    trailAccum: 0,
  });

  useEffect(() => {
    return () => {
      if (milestoneTimerRef.current) clearTimeout(milestoneTimerRef.current);
    };
  }, []);

  const triggerMilestone = useCallback((nextScore: number) => {
    const s = simRef.current;
    for (const m of FLAPPY_MILESTONES) {
      if (nextScore >= m.score && !s.shownMilestones.has(m.score)) {
        s.shownMilestones.add(m.score);
        setMilestoneBanner(m.text);
        if (milestoneTimerRef.current) clearTimeout(milestoneTimerRef.current);
        milestoneTimerRef.current = setTimeout(
          () => setMilestoneBanner(null),
          2200
        );
      }
    }
  }, []);

  const spawnPipe = useCallback((startX: number, currentScore: number): FlappyPipe => {
    const gapH = Math.max(122, 156 - Math.min(28, Math.floor(currentScore / 4) * 3));
    const minTop = 58;
    const maxTop = BOARD_H - 58 - gapH;
    const gapY = minTop + Math.random() * Math.max(40, maxTop - minTop);
    const hasRing = Math.random() < 0.45;
    const ringOffset = (Math.random() - 0.5) * Math.min(36, gapH * 0.28);
    return {
      x: startX,
      w: 56,
      gapY,
      gapH,
      passed: false,
      hasRing,
      ringY: gapY + gapH / 2 + ringOffset,
      ringCollected: false,
    };
  }, []);

  const spawnFlappyBurst = useCallback(
    (x: number, y: number, colors: string[], count: number) => {
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
        const speed = 1.4 + Math.random() * 3.8;
        simRef.current.particles.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 1,
          maxLife: 0.7,
          color: colors[Math.floor(Math.random() * colors.length)],
          size: 2.4 + Math.random() * 3,
        });
      }
    },
    []
  );

  const resetAndStart = useCallback(() => {
    const s = simRef.current;
    s.birdY = BOARD_H / 2 - 12;
    s.birdVy = -300;
    s.flapPulse = 1;
    s.pipes = [spawnPipe(BOARD_W + 80, 0), spawnPipe(BOARD_W + 320, 0)];
    s.particles = [];
    s.popups = [];
    s.score = 0;
    s.shownMilestones = new Set();
    s.lastFrameMs = performance.now();
    s.status = "playing";

    setScore(0);
    setMilestoneBanner(null);
    setStatus("playing");
    playUiSound("play");
  }, [spawnPipe]);

  const flap = useCallback(() => {
    const s = simRef.current;
    if (s.status === "idle" || s.status === "gameover") {
      resetAndStart();
      return;
    }
    if (s.status === "paused") {
      s.status = "playing";
      s.lastFrameMs = performance.now();
      setStatus("playing");
    }
    if (s.status !== "playing") return;

    s.birdVy = -315;
    s.flapPulse = 1;
    const theme = getThemeColors();
    spawnFlappyBurst(
      s.birdX - 10,
      s.birdY + 6,
      [theme.accent1, "#FDE68A", "#FFFFFF"],
      7
    );
    playUiSound("play");
  }, [resetAndStart, spawnFlappyBurst]);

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
      s.lastFrameMs = performance.now();
      setStatus("playing");
    }
  }, [resetAndStart]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (
        e.key === " " ||
        e.key === "ArrowUp" ||
        e.key === "w" ||
        e.key === "W" ||
        e.key === "ц" ||
        e.key === "Ц"
      ) {
        e.preventDefault();
        flap();
      } else if (e.key === "p" || e.key === "P" || e.key === "з" || e.key === "З") {
        e.preventDefault();
        togglePause();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flap, togglePause]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;

    const addPoints = (pts: number, label: string, color: string, px: number, py: number) => {
      const s = simRef.current;
      s.score += pts;
      setScore(s.score);
      triggerMilestone(s.score);
      s.popups.push({ x: px, y: py, text: label, color, life: 1.15 });
      if (s.score > s.highScore) {
        s.highScore = s.score;
        setHighScore(s.score);
        saveHighScore(FLAPPY_HIGH_SCORE_KEY, s.score);
      }
    };

    const drawFilmPipe = (
      x: number,
      y: number,
      w: number,
      h: number,
      isTop: boolean,
      accent1: string
    ) => {
      if (h <= 0) return;
      ctx.save();
      // Metallic dark film strip body
      const grad = ctx.createLinearGradient(x, 0, x + w, 0);
      grad.addColorStop(0, "#141824");
      grad.addColorStop(0.5, "#1E2436");
      grad.addColorStop(1, "#11141F");
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, w, h);

      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

      // Cinema sprocket holes along left & right edges
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      const holeW = 6;
      const holeH = 9;
      const step = 18;
      const startY = isTop ? y + h - 24 : y + 14;
      if (isTop) {
        for (let hy = startY; hy > y + 4; hy -= step) {
          ctx.fillRect(x + 4, hy, holeW, holeH);
          ctx.fillRect(x + w - 4 - holeW, hy, holeW, holeH);
        }
      } else {
        for (let hy = startY; hy < y + h - 12; hy += step) {
          ctx.fillRect(x + 4, hy, holeW, holeH);
          ctx.fillRect(x + w - 4 - holeW, hy, holeW, holeH);
        }
      }

      // Glowing theme-accent lip cap
      const capH = 12;
      const capY = isTop ? y + h - capH : y;
      ctx.fillStyle = accent1;
      ctx.shadowColor = accent1;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.roundRect(x - 4, capY, w + 8, capH, 4);
      ctx.fill();
      ctx.restore();
    };

    const render = (now: number) => {
      const s = simRef.current;
      const theme = getThemeColors();
      const dt = s.lastFrameMs
        ? Math.min(0.035, Math.max(0.004, (now - s.lastFrameMs) / 1000))
        : 0.016;
      s.lastFrameMs = now;

      // Update background stars
      for (const st of s.stars) {
        st.x -= st.speed * dt * (s.status === "playing" ? 1.5 : 0.45);
        if (st.x < -4) {
          st.x = BOARD_W + 4;
          st.y = Math.random() * BOARD_H;
        }
      }

      if (s.status === "idle") {
        s.birdY = BOARD_H / 2 + Math.sin(now * 0.0045) * 10;
      }

      if (s.status === "playing") {
        const gravity = 920;
        const speed = Math.min(270, 175 + s.score * 2.2);

        s.birdVy = Math.min(460, s.birdVy + gravity * dt);
        s.birdY += s.birdVy * dt;
        s.flapPulse = Math.max(0, s.flapPulse - dt * 4.5);

        // Glowing particle trail
        s.trailAccum += dt;
        if (s.trailAccum >= 0.032) {
          s.trailAccum = 0;
          s.particles.push({
            x: s.birdX - 11,
            y: s.birdY + (Math.random() - 0.5) * 6,
            vx: -1.4 - Math.random() * 0.8,
            vy: (Math.random() - 0.5) * 0.6,
            life: 0.85,
            maxLife: 0.85,
            color: Math.random() < 0.45 ? theme.accent1 : "#FDE68A",
            size: 2.2 + Math.random() * 2,
          });
        }

        // Move pipes & check scoring / collisions
        let crashed =
          s.birdY - s.birdR < 0 || s.birdY + s.birdR > BOARD_H;

        for (let i = s.pipes.length - 1; i >= 0; i--) {
          const p = s.pipes[i];
          p.x -= speed * dt;

          // Score for passing pipe
          if (!p.passed && p.x + p.w < s.birdX) {
            p.passed = true;
            addPoints(1, "+1", theme.accent1, s.birdX, s.birdY - 22);
            playUiSound("reaction");
          }

          // Check golden ticket bonus ring (+5)
          if (p.hasRing && !p.ringCollected) {
            const rx = p.x + p.w / 2;
            const ry = p.ringY;
            const dx = s.birdX - rx;
            const dy = s.birdY - ry;
            if (dx * dx + dy * dy <= (s.birdR + 15) * (s.birdR + 15)) {
              p.ringCollected = true;
              addPoints(5, "+5 🎟️", "#F5A623", rx, ry - 12);
              spawnFlappyBurst(
                rx,
                ry,
                ["#F5A623", "#FDE047", "#FFFFFF", theme.accent1],
                22
              );
              playUiSound("reaction");
            }
          }

          // Pipe collision (forgiving 2px inset hitbox)
          const r = s.birdR - 2;
          const withinX = s.birdX + r > p.x && s.birdX - r < p.x + p.w;
          if (withinX) {
            if (
              s.birdY - r < p.gapY ||
              s.birdY + r > p.gapY + p.gapH
            ) {
              crashed = true;
            }
          }

          if (p.x + p.w < -20) {
            s.pipes.splice(i, 1);
          }
        }

        // Spawn next pipe
        const rightmost = s.pipes.reduce((mx, p) => Math.max(mx, p.x), 0);
        if (rightmost < BOARD_W - 220) {
          s.pipes.push(spawnPipe(BOARD_W + 40, s.score));
        }

        if (crashed) {
          s.status = "gameover";
          setStatus("gameover");
          spawnFlappyBurst(
            s.birdX,
            s.birdY,
            [theme.accent1, "#F5A623", "#FFFFFF"],
            30
          );
          playUiSound("pause");
        }
      }

      // Draw dark cinema sky backdrop
      ctx.fillStyle = "#0D1017";
      ctx.fillRect(0, 0, BOARD_W, BOARD_H);

      // Subtle horizon glow
      const bgGrad = ctx.createRadialGradient(
        BOARD_W * 0.5,
        BOARD_H * 0.85,
        20,
        BOARD_W * 0.5,
        BOARD_H * 0.85,
        340
      );
      bgGrad.addColorStop(0, theme.glow);
      bgGrad.addColorStop(1, "rgba(13, 16, 23, 0)");
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, BOARD_W, BOARD_H);
      ctx.restore();

      // Background drifting stars
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      for (const st of s.stars) {
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Film-reel pipes & Golden Ticket bonus rings
      for (const p of s.pipes) {
        drawFilmPipe(p.x, 0, p.w, p.gapY, true, theme.accent1);
        drawFilmPipe(
          p.x,
          p.gapY + p.gapH,
          p.w,
          BOARD_H - (p.gapY + p.gapH),
          false,
          theme.accent1
        );

        if (p.hasRing && !p.ringCollected) {
          const rx = p.x + p.w / 2;
          const ry = p.ringY + Math.sin(now * 0.006 + p.x * 0.02) * 5;
          const pulse = 1 + Math.sin(now * 0.01) * 0.1;

          ctx.save();
          ctx.beginPath();
          ctx.arc(rx, ry, 16 * pulse, 0, Math.PI * 2);
          ctx.strokeStyle = "#F5A623";
          ctx.lineWidth = 2.6;
          ctx.shadowColor = "rgba(245,166,35,0.75)";
          ctx.shadowBlur = 12;
          ctx.stroke();

          ctx.shadowBlur = 0;
          ctx.font = '15px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("🎟️", rx, ry + 1);
          ctx.restore();
        }
      }

      // Particles
      for (let i = s.particles.length - 1; i >= 0; i--) {
        const p = s.particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.96;
        p.vy *= 0.96;
        p.life -= 0.028;
        if (p.life <= 0) {
          s.particles.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.6, p.size * p.life), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Cute Glowing Popcorn Kernel Bird
      {
        const tilt =
          s.status === "playing"
            ? Math.max(-0.48, Math.min(0.85, s.birdVy / 420))
            : 0;
        const scalePop = 1 + s.flapPulse * 0.12;

        ctx.save();
        ctx.translate(s.birdX, s.birdY);
        ctx.rotate(tilt);
        ctx.scale(scalePop, 2 - scalePop);

        // Outer aura
        ctx.shadowColor = theme.glow;
        ctx.shadowBlur = 18;

        // Fluffy popcorn lobes
        ctx.fillStyle = "#FFF7DC";
        ctx.beginPath();
        ctx.arc(-6, -5, 10, 0, Math.PI * 2);
        ctx.arc(6, -6, 9.5, 0, Math.PI * 2);
        ctx.arc(8, 5, 9, 0, Math.PI * 2);
        ctx.arc(-5, 6, 9.5, 0, Math.PI * 2);
        ctx.arc(0, 0, 11, 0, Math.PI * 2);
        ctx.fill();

        // Warm buttery kernel core accent
        ctx.shadowBlur = 0;
        ctx.fillStyle = "#F5A623";
        ctx.beginPath();
        ctx.arc(-3, 5, 4.5, 0, Math.PI * 2);
        ctx.fill();

        // Expressive eyes
        ctx.fillStyle = "#0B0D12";
        ctx.beginPath();
        ctx.arc(5, -2, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(6, -2.8, 0.9, 0, Math.PI * 2);
        ctx.fill();

        // Little rosy cheek
        ctx.fillStyle = "rgba(255, 107, 129, 0.55)";
        ctx.beginPath();
        ctx.ellipse(3, 3, 2.8, 1.6, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }

      // Score popups
      for (let i = s.popups.length - 1; i >= 0; i--) {
        const pop = s.popups[i];
        pop.y -= 1.05;
        pop.life -= 0.022;
        if (pop.life <= 0) {
          s.popups.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.min(1, pop.life);
        ctx.font = 'bold 15px "Inter", sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = pop.color;
        ctx.fillText(pop.text, pop.x, pop.y);
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [spawnPipe, spawnFlappyBurst, triggerMilestone]);

  return (
    <>
      {/* Top Scoreboard Bar */}
      <div className="w-full glass-card rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl velvet-gradient flex items-center justify-center shadow-md text-base">
            🐦
          </div>
          <div>
            <div className="text-sm font-bold text-white leading-tight">
              Flappy Popcorn
            </div>
            <div className="text-[11px] text-zinc-400">
              🎬 Плёнка +1 · 🎟️ Золотое кольцо +5
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="px-3 py-1.5 rounded-xl bg-[#0F1219] border border-white/[0.07] text-center">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500">
              Счёт
            </div>
            <div className="text-sm font-mono font-bold text-white">{score}</div>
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
      <div className="relative w-full max-w-[600px] rounded-3xl overflow-hidden border border-white/10 shadow-2xl bg-[#0D1017] select-none">
        <canvas
          ref={canvasRef}
          width={BOARD_W}
          height={BOARD_H}
          onPointerDown={() => flap()}
          className="w-full h-auto block cursor-pointer"
        />

        {/* Funny Russian Milestone Toast Banner */}
        {milestoneBanner && status === "playing" && (
          <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full glass-panel glow-border text-xs font-bold text-white shadow-xl animate-fade-slide-up">
            {milestoneBanner}
          </div>
        )}

        {status !== "playing" && (
          <div className="absolute inset-0 bg-[#0B0D12]/76 backdrop-blur-[3px] flex flex-col items-center justify-center p-6 text-center animate-fade-in">
            {status === "idle" && (
              <>
                <div className="text-4xl mb-2">🐦🍿</div>
                <h3 className="text-xl font-bold text-white">Flappy Popcorn</h3>
                <p className="text-xs text-zinc-300 mt-1 max-w-xs">
                  Кликайте по экрану или жмите Пробел, чтобы пролететь сквозь
                  киноплёнки и собрать золотые кольца (+5)!
                </p>
                <button
                  type="button"
                  onClick={resetAndStart}
                  className="velvet-btn mt-4 px-6 py-2.5 text-sm"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Полетели!</span>
                </button>
              </>
            )}

            {status === "paused" && (
              <>
                <h3 className="text-xl font-bold text-white">Пауза</h3>
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePause}
                    className="velvet-btn px-5 py-2.5 text-sm"
                  >
                    <Play className="w-4 h-4 fill-current" />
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
                <h3 className="text-xl font-bold text-white">Стоп, снято!</h3>
                <p className="text-sm text-zinc-300 mt-1">
                  Итоговый счёт:{" "}
                  <span className="font-mono font-bold accent-text">{score}</span>
                </p>
                <button
                  type="button"
                  onClick={resetAndStart}
                  className="velvet-btn mt-4 px-6 py-2.5 text-sm"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Дубль два!</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls */}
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
                <span>Пауза (P)</span>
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

        <span className="text-[11px] text-zinc-400">
          Клик мышью или Пробел / ↑ — взмах
        </span>
      </div>
    </>
  );
};

/* =========================================================
   MINI-GAME WRAPPER WITH TOP GAME SWITCHER
   ========================================================= */
interface MiniGameProps {
  compact?: boolean;
}

export const MiniGame: React.FC<MiniGameProps> = ({ compact = false }) => {
  const [gameMode, setGameMode] = useState<GameMode>("snake");

  return (
    <div
      className={`flex flex-col items-center gap-4 ${
        compact ? "w-full" : "max-w-3xl mx-auto animate-fade-slide-up"
      }`}
    >
      {/* Sleek 3-Tab Game Switcher */}
      <div className="inline-flex items-center p-1 rounded-2xl bg-[#0F1219] border border-white/[0.08] gap-1 flex-wrap justify-center">
        <button
          type="button"
          onClick={() => setGameMode("snake")}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all duration-150 ${
            gameMode === "snake"
              ? "accent-pill-active"
              : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
          }`}
        >
          🍿 Popcorn Rush
        </button>
        <button
          type="button"
          onClick={() => setGameMode("arkanoid")}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all duration-150 ${
            gameMode === "arkanoid"
              ? "accent-pill-active"
              : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
          }`}
        >
          🧱 Кино-Арканоид
        </button>
        <button
          type="button"
          onClick={() => setGameMode("flappy")}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all duration-150 ${
            gameMode === "flappy"
              ? "accent-pill-active"
              : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]"
          }`}
        >
          🐦 Flappy Popcorn
        </button>
      </div>

      {gameMode === "snake" ? (
        <PopcornRushGame />
      ) : gameMode === "arkanoid" ? (
        <NeonBrickBreakerGame />
      ) : (
        <FlappyPopcornGame />
      )}
    </div>
  );
};
