import React, { useEffect, useRef } from "react";
import { useSettingsStore } from "../store/settingsStore";

export type BackgroundStyle =
  | "carbon"
  | "starfield"
  | "aurora"
  | "synth-grid"
  | "cinema-bokeh";

interface Star {
  x: number;
  y: number;
  z: number;
  r: number;
  speed: number;
  twinklePhase: number;
  tinted: boolean;
}

const StarfieldCanvas: React.FC = () => {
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

    const STAR_COUNT = 95;
    const stars: Star[] = Array.from({ length: STAR_COUNT }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      z: 0.35 + Math.random() * 0.95,
      r: 0.65 + Math.random() * 1.45,
      speed: 0.08 + Math.random() * 0.24,
      twinklePhase: Math.random() * Math.PI * 2,
      tinted: Math.random() < 0.22,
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
  }, []);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
};

export const AnimatedBackground: React.FC = () => {
  const backgroundStyle = useSettingsStore(
    (s) =>
      ((s as typeof s & { backgroundStyle?: BackgroundStyle })
        .backgroundStyle ?? "carbon") as BackgroundStyle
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
    </div>
  );
};
