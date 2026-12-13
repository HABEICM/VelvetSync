import React, { useEffect, useState } from "react";

const logoUrl = new URL("../assets/velvetsync-logo.png", import.meta.url).href;

export const SplashScreen: React.FC = () => {
  const [exiting, setExiting] = useState(false);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const exitTimer = setTimeout(() => {
      setExiting(true);
    }, 950);

    const unmountTimer = setTimeout(() => {
      setVisible(false);
    }, 1250);

    return () => {
      clearTimeout(exitTimer);
      clearTimeout(unmountTimer);
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[#0C0D10] select-none transition-all duration-300 ease-out ${
        exiting ? "opacity-0 scale-105 pointer-events-none" : "opacity-100 scale-100"
      }`}
      style={{
        backgroundImage:
          "radial-gradient(circle 420px at 50% 46%, var(--accent-soft) 0%, rgba(12, 13, 16, 0.35) 52%, transparent 78%)",
      }}
    >
      <div className="relative flex flex-col items-center">
        {/* Logo + subtle warm ring pulse */}
        <div className="relative mb-5">
          <div
            className="absolute -inset-2.5 rounded-[30px] animate-splash-ring pointer-events-none"
            style={{
              border: "1.5px solid var(--accent-border)",
              boxShadow: "0 0 36px -6px var(--accent-glow)",
            }}
          />
          <div className="relative w-24 h-24 rounded-[24px] overflow-hidden bg-[#151820] border border-white/12 shadow-[0_24px_60px_-14px_rgba(0,0,0,0.9)] animate-splash-logo">
            <img
              src={logoUrl}
              alt="VelvetSync"
              className="w-full h-full object-cover"
            />
          </div>
        </div>

        {/* Crisp Wordmark */}
        <div className="flex flex-col items-center animate-splash-text">
          <div className="text-[28px] font-bold tracking-tight text-white leading-none">
            Velvet
            <span style={{ color: "var(--accent-1)" }}>Sync</span>
          </div>

          {/* Sleek thin animated accent progress bar */}
          <div className="mt-4 w-36 h-[3px] rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full animate-splash-bar"
              style={{
                background:
                  "linear-gradient(90deg, var(--accent-1) 0%, var(--accent-2) 100%)",
                boxShadow: "0 0 12px var(--accent-glow)",
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
