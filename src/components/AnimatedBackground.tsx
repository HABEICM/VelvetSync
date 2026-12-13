import React, { useEffect, useRef } from "react";
import { useSettingsStore } from "../store/settingsStore";
import type { BackgroundStyle } from "../types/protocol";

export type { BackgroundStyle };

interface Star {
  x: number;
  y: number;
  z: number;
  r: number;
  speed: number;
  twinklePhase: number;
  tinted: boolean;
}

const StarfieldCanvas: React.FC<{ count?: number }> = ({ count = 95 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let mouseX = 0;
    let mouseY = 0;
    let smoothX = 0;
    let smoothY = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const stars: Star[] = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      z: 0.35 + Math.random() * 0.95,
      r: 0.65 + Math.random() * 1.45,
      speed: 0.08 + Math.random() * 0.24,
      twinklePhase: Math.random() * Math.PI * 2,
      tinted: Math.random() < 0.24,
    }));

    const onPointerMove = (e: PointerEvent) => {
      mouseX = (e.clientX / Math.max(1, width) - 0.5) * 18;
      mouseY = (e.clientY / Math.max(1, height) - 0.5) * 14;
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    let accentColor = "#7C5CFF";
    let lastThemeRead = 0;

    const render = (now: number) => {
      if (now - lastThemeRead > 800) {
        lastThemeRead = now;
        const val = getComputedStyle(document.documentElement)
          .getPropertyValue("--accent-text")
          .trim();
        if (val) accentColor = val;
      }

      smoothX += (mouseX - smoothX) * 0.04;
      smoothY += (mouseY - smoothY) * 0.04;

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        s.y -= s.speed * s.z;
        s.x += s.speed * 0.18 * s.z;

        if (s.y < -12) {
          s.y = height + 12;
          s.x = Math.random() * width;
        }
        if (s.x > width + 12) {
          s.x = -12;
        }

        const px = s.x + smoothX * s.z;
        const py = s.y + smoothY * s.z;
        const twinkle =
          0.45 + 0.55 * Math.sin(now * 0.0014 + s.twinklePhase);

        ctx.beginPath();
        ctx.arc(px, py, s.r, 0, Math.PI * 2);
        ctx.globalAlpha = Math.min(0.85, (0.25 + 0.55 * s.z) * twinkle);
        ctx.fillStyle = s.tinted ? accentColor : "#E4E7F2";
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [count]);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

interface SakuraPetal {
  x: number;
  y: number;
  depth: number;
  size: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  swayPhase: number;
  swayAmp: number;
  hue: string;
}

const SakuraRainCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const palette = ["#F9A8D4", "#F472B6", "#FBCFE8", "#FDA4AF", "#FFE4E6"];
    const petals: SakuraPetal[] = Array.from({ length: 54 }, () => {
      const depth = 0.35 + Math.random() * 0.9;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        depth,
        size: (5 + Math.random() * 7) * depth,
        vx: (0.25 + Math.random() * 0.55) * depth,
        vy: (0.55 + Math.random() * 0.95) * depth,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.025,
        swayPhase: Math.random() * Math.PI * 2,
        swayAmp: 0.4 + Math.random() * 0.8,
        hue: palette[Math.floor(Math.random() * palette.length)],
      };
    });

    window.addEventListener("resize", resize);

    const render = (now: number) => {
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < petals.length; i++) {
        const p = petals[i];
        p.x += p.vx + Math.sin(now * 0.0011 + p.swayPhase) * p.swayAmp;
        p.y += p.vy;
        p.angle += p.spin;

        if (p.y > height + 24) {
          p.y = -20;
          p.x = Math.random() * width;
        }
        if (p.x > width + 24) {
          p.x = -20;
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        const tilt = 0.55 + 0.45 * Math.sin(now * 0.0018 + p.swayPhase);
        ctx.scale(1, tilt);
        ctx.globalAlpha = Math.min(0.85, 0.22 + p.depth * 0.55);
        ctx.shadowColor = "rgba(244, 114, 182, 0.55)";
        ctx.shadowBlur = 10 * p.depth;
        ctx.fillStyle = p.hue;

        ctx.beginPath();
        ctx.moveTo(0, -p.size * 0.65);
        ctx.bezierCurveTo(
          p.size * 0.75,
          -p.size * 0.6,
          p.size * 0.85,
          p.size * 0.45,
          0,
          p.size * 0.75
        );
        ctx.bezierCurveTo(
          -p.size * 0.85,
          p.size * 0.45,
          -p.size * 0.75,
          -p.size * 0.6,
          0,
          -p.size * 0.65
        );
        ctx.fill();
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

const CyberMatrixCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    const fontSize = 15;
    let columns = Math.max(1, Math.floor(width / fontSize));
    let drops: number[] = [];
    let speeds: number[] = [];

    const initColumns = () => {
      columns = Math.max(1, Math.floor(width / fontSize));
      drops = Array.from({ length: columns }, () => Math.random() * -40);
      speeds = Array.from({ length: columns }, () => 0.35 + Math.random() * 0.65);
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initColumns();
    };
    resize();

    const glyphs = "01アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホVS";
    let accentColor = "#FF4D4D";
    let accentText = "#FF8578";
    let lastThemeRead = 0;
    let lastFrame = 0;

    window.addEventListener("resize", resize);

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      if (now - lastFrame < 42) return;
      lastFrame = now;

      if (now - lastThemeRead > 800) {
        lastThemeRead = now;
        const style = getComputedStyle(document.documentElement);
        const a1 = style.getPropertyValue("--accent-1").trim();
        const at = style.getPropertyValue("--accent-text").trim();
        if (a1) accentColor = a1;
        if (at) accentText = at;
      }

      ctx.fillStyle = "rgba(11, 13, 18, 0.14)";
      ctx.fillRect(0, 0, width, height);

      ctx.font = `600 ${fontSize}px monospace`;
      for (let i = 0; i < columns; i++) {
        if (i % 2 === 1 && columns > 60) continue;
        const ch = glyphs[Math.floor(Math.random() * glyphs.length)];
        const x = i * fontSize;
        const y = drops[i] * fontSize;

        if (y > 0 && y < height + fontSize) {
          ctx.globalAlpha = 0.55;
          ctx.fillStyle = accentText;
          ctx.fillText(ch, x, y);

          ctx.globalAlpha = 0.22;
          ctx.fillStyle = accentColor;
          ctx.fillText(
            glyphs[Math.floor(Math.random() * glyphs.length)],
            x,
            y - fontSize
          );
        }

        drops[i] += speeds[i];
        if (drops[i] * fontSize > height && Math.random() > 0.965) {
          drops[i] = Math.random() * -18;
        }
      }
      ctx.globalAlpha = 1;
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block opacity-75" />;
};

const OceanWavesCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    let accentColor = "#0EA5E9";
    let lastThemeRead = 0;

    window.addEventListener("resize", resize);

    const layers = [
      { amp: 28, freq: 0.0042, speed: 0.0009, yRatio: 0.62, alpha: 0.16, color: "#0284C7" },
      { amp: 22, freq: 0.0056, speed: -0.0012, yRatio: 0.72, alpha: 0.18, color: "#06B6D4" },
      { amp: 18, freq: 0.0072, speed: 0.0015, yRatio: 0.82, alpha: 0.22, color: "accent" },
    ];

    const render = (now: number) => {
      if (now - lastThemeRead > 800) {
        lastThemeRead = now;
        const val = getComputedStyle(document.documentElement)
          .getPropertyValue("--accent-1")
          .trim();
        if (val) accentColor = val;
      }

      ctx.clearRect(0, 0, width, height);

      for (let l = 0; l < layers.length; l++) {
        const layer = layers[l];
        const baseY = height * layer.yRatio;
        const strokeColor = layer.color === "accent" ? accentColor : layer.color;

        ctx.beginPath();
        ctx.moveTo(0, height);
        for (let x = 0; x <= width; x += 24) {
          const y =
            baseY +
            Math.sin(x * layer.freq + now * layer.speed) * layer.amp +
            Math.cos(x * layer.freq * 0.55 - now * layer.speed * 0.7) *
              (layer.amp * 0.45);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(width, height);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, baseY - layer.amp, 0, height);
        grad.addColorStop(0, strokeColor);
        grad.addColorStop(1, "rgba(6, 12, 24, 0.02)");

        ctx.globalAlpha = layer.alpha;
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.globalAlpha = layer.alpha * 1.9;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

interface Firefly {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
  pulseSpeed: number;
  warm: boolean;
}

const FirefliesCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const flies: Firefly[] = Array.from({ length: 48 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.45,
      vy: (Math.random() - 0.5) * 0.4,
      r: 1.8 + Math.random() * 2.8,
      phase: Math.random() * Math.PI * 2,
      pulseSpeed: 0.0016 + Math.random() * 0.0022,
      warm: Math.random() < 0.72,
    }));

    window.addEventListener("resize", resize);

    const render = (now: number) => {
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flies.length; i++) {
        const f = flies[i];
        f.x += f.vx + Math.sin(now * 0.0007 + f.phase) * 0.25;
        f.y += f.vy + Math.cos(now * 0.0006 + f.phase) * 0.22;

        if (f.x < -20) f.x = width + 20;
        if (f.x > width + 20) f.x = -20;
        if (f.y < -20) f.y = height + 20;
        if (f.y > height + 20) f.y = -20;

        const glow = 0.2 + 0.8 * Math.pow(0.5 + 0.5 * Math.sin(now * f.pulseSpeed + f.phase), 2);
        const rad = f.r * (3.2 + glow * 2.4);
        const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);

        if (f.warm) {
          grad.addColorStop(0, `rgba(254, 240, 138, ${0.95 * glow})`);
          grad.addColorStop(0.35, `rgba(250, 204, 21, ${0.42 * glow})`);
          grad.addColorStop(1, "rgba(250, 204, 21, 0)");
        } else {
          grad.addColorStop(0, `rgba(167, 243, 208, ${0.9 * glow})`);
          grad.addColorStop(0.35, `rgba(52, 211, 153, ${0.38 * glow})`);
          grad.addColorStop(1, "rgba(52, 211, 153, 0)");
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(f.x, f.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

export const AnimatedBackground: React.FC = () => {
  const backgroundStyle = useSettingsStore(
    (s) => (s.backgroundStyle ?? "carbon") as BackgroundStyle
  );

  return (
    <div
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#0B0D12]"
      aria-hidden="true"
    >
      {/* Subtle base studio vignette shared across styles */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 85% 58% at 50% -12%, var(--accent-soft) 0%, rgba(11,13,18,0.18) 52%, transparent 78%)",
        }}
      />

      {backgroundStyle === "carbon" && (
        <>
          <div
            className="absolute inset-0 opacity-75"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.018) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.018) 1px, transparent 1px)",
              backgroundSize: "44px 44px",
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(circle at 50% 50%, transparent 45%, rgba(0,0,0,0.58) 100%)",
            }}
          />
        </>
      )}

      {backgroundStyle === "starfield" && (
        <>
          <StarfieldCanvas />
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(ellipse 70% 50% at 85% 95%, var(--accent-soft) 0%, transparent 65%)",
              opacity: 0.45,
            }}
          />
        </>
      )}

      {backgroundStyle === "aurora" && (
        <div className="absolute inset-0 overflow-hidden">
          <div
            className="aurora-ribbon aurora-ribbon-1"
            style={{
              background:
                "radial-gradient(ellipse 65% 45% at 50% 50%, var(--accent-1) 0%, transparent 70%)",
            }}
          />
          <div
            className="aurora-ribbon aurora-ribbon-2"
            style={{
              background:
                "radial-gradient(ellipse 60% 42% at 50% 50%, var(--accent-2) 0%, transparent 72%)",
            }}
          />
          <div
            className="aurora-ribbon aurora-ribbon-3"
            style={{
              background:
                "radial-gradient(ellipse 55% 38% at 50% 50%, #38BDF8 0%, transparent 72%)",
            }}
          />
        </div>
      )}

      {backgroundStyle === "synth-grid" && (
        <div className="absolute inset-0 overflow-hidden">
          {/* Horizon glow */}
          <div
            className="absolute left-0 right-0 top-[46%] h-40 -translate-y-1/2 blur-3xl opacity-35"
            style={{
              background:
                "linear-gradient(90deg, transparent 0%, var(--accent-1) 35%, var(--accent-2) 65%, transparent 100%)",
            }}
          />
          {/* Perspective grid plane */}
          <div className="synth-grid-wrapper">
            <div className="synth-grid-plane" />
          </div>
          {/* Top fade */}
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(180deg, #0B0D12 0%, rgba(11,13,18,0.65) 42%, transparent 68%, rgba(11,13,18,0.6) 100%)",
            }}
          />
        </div>
      )}

      {backgroundStyle === "cinema-bokeh" && (
        <div className="absolute inset-0 overflow-hidden">
          <div
            className="bokeh-orb bokeh-orb-1"
            style={{
              background:
                "radial-gradient(circle, rgba(245,166,35,0.28) 0%, transparent 70%)",
            }}
          />
          <div
            className="bokeh-orb bokeh-orb-2"
            style={{
              background:
                "radial-gradient(circle, var(--accent-glow) 0%, transparent 70%)",
            }}
          />
          <div
            className="bokeh-orb bokeh-orb-3"
            style={{
              background:
                "radial-gradient(circle, rgba(251,191,36,0.22) 0%, transparent 70%)",
            }}
          />
          <div
            className="bokeh-orb bokeh-orb-4"
            style={{
              background:
                "radial-gradient(circle, var(--accent-soft) 0%, transparent 70%)",
            }}
          />
        </div>
      )}

      {backgroundStyle === "sakura-rain" && (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 25% 15%, rgba(244,114,182,0.14) 0%, transparent 65%), radial-gradient(ellipse 70% 55% at 80% 85%, rgba(251,113,133,0.12) 0%, transparent 70%)",
          }}
        >
          <SakuraRainCanvas />
        </div>
      )}

      {backgroundStyle === "cyber-matrix" && (
        <div className="absolute inset-0 overflow-hidden bg-[#07090E]">
          <CyberMatrixCanvas />
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(circle at 50% 50%, transparent 40%, rgba(7,9,14,0.72) 100%)",
            }}
          />
        </div>
      )}

      {backgroundStyle === "ocean-waves" && (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            background:
              "linear-gradient(180deg, #060B17 0%, #091529 55%, #07192F 100%)",
          }}
        >
          <div
            className="absolute inset-0 opacity-45"
            style={{
              background:
                "radial-gradient(ellipse 75% 45% at 50% 20%, rgba(14,165,233,0.22) 0%, transparent 70%)",
            }}
          />
          <OceanWavesCanvas />
        </div>
      )}

      {backgroundStyle === "fireflies" && (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            background:
              "radial-gradient(ellipse 85% 65% at 50% 100%, rgba(16, 48, 36, 0.42) 0%, #070B12 68%)",
          }}
        >
          <FirefliesCanvas />
        </div>
      )}

      {backgroundStyle === "cosmic-nebula" && (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            background:
              "radial-gradient(ellipse 90% 70% at 50% 50%, #0E0B1E 0%, #070811 100%)",
          }}
        >
          <div
            className="nebula-cloud"
            style={{
              width: "56vw",
              height: "52vh",
              top: "-8vh",
              left: "-6vw",
              opacity: 0.28,
              background:
                "radial-gradient(circle, rgba(168,85,247,0.65) 0%, rgba(59,130,246,0.28) 48%, transparent 72%)",
            }}
          />
          <div
            className="nebula-cloud"
            style={{
              width: "52vw",
              height: "48vh",
              bottom: "-10vh",
              right: "-6vw",
              opacity: 0.26,
              animationDirection: "reverse",
              animationDuration: "27s",
              background:
                "radial-gradient(circle, var(--accent-1) 0%, rgba(236,72,153,0.32) 48%, transparent 72%)",
            }}
          />
          <div
            className="nebula-cloud"
            style={{
              width: "40vw",
              height: "36vh",
              top: "35vh",
              left: "32vw",
              opacity: 0.18,
              animationDuration: "19s",
              background:
                "radial-gradient(circle, rgba(56,189,248,0.5) 0%, transparent 70%)",
            }}
          />
          <StarfieldCanvas count={110} />
        </div>
      )}
    </div>
  );
};
