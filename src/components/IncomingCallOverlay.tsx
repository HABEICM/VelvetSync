import React, { useEffect } from "react";
import { PhoneCall, PhoneOff } from "lucide-react";
import type { IncomingCall } from "../types/protocol";

interface IncomingCallOverlayProps {
  call: IncomingCall | null;
  onAccept: (call: IncomingCall) => void;
  onDecline: (call: IncomingCall) => void;
}

export const IncomingCallOverlay: React.FC<IncomingCallOverlayProps> = ({
  call,
  onAccept,
  onDecline,
}) => {
  // Pleasant melodic WebAudio ringtone (soft 2-note chord every 2.4s, auto-stops on close)
  useEffect(() => {
    if (!call) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtx();
    } catch {
      return;
    }

    const playRingChord = () => {
      if (!ctx || ctx.state === "closed") return;
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      const playTone = (
        freq: number,
        startOffset: number,
        duration: number,
        peakGain: number
      ) => {
        if (!ctx) return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + startOffset);

        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(
          peakGain,
          now + startOffset + 0.05
        );
        gain.gain.exponentialRampToValueAtTime(
          0.0001,
          now + startOffset + duration
        );

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };

      // First soft 2-note chord (C5 + E5)
      playTone(523.25, 0, 0.55, 0.07);
      playTone(659.25, 0.02, 0.55, 0.055);
      // Second answering 2-note chord (G5 + B5)
      playTone(783.99, 0.28, 0.65, 0.065);
      playTone(987.77, 0.3, 0.65, 0.045);
    };

    playRingChord();
    const timer = setInterval(playRingChord, 2400);

    return () => {
      clearInterval(timer);
      if (ctx && ctx.state !== "closed") {
        void ctx.close().catch(() => {});
      }
    };
  }, [call?.id]);

  if (!call) return null;

  const displayName = call.from_display_name || call.from_username;
  const initials = displayName.slice(0, 2).toUpperCase();
  const avatarColor = call.from_avatar_color || "#FF4D4D";

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/65 backdrop-blur-md animate-fade-in">
      <div className="relative glass-panel glow-border rounded-3xl p-7 w-full max-w-sm text-center shadow-2xl overflow-hidden animate-modal-in">
        {/* Soft ambient glow */}
        <div
          className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-64 h-64 rounded-full blur-3xl opacity-25"
          style={{ backgroundColor: avatarColor }}
        />

        {/* Pulsing Rings + Circular Avatar */}
        <div className="relative mx-auto w-28 h-28 flex items-center justify-center mb-5">
          <span
            className="absolute inset-0 rounded-full animate-ping opacity-25"
            style={{ backgroundColor: avatarColor, animationDuration: "2.2s" }}
          />
          <span
            className="absolute inset-2 rounded-full animate-pulse opacity-35"
            style={{ backgroundColor: avatarColor }}
          />
          <div
            className="relative w-20 h-20 rounded-full flex items-center justify-center text-2xl font-extrabold text-white shadow-2xl ring-2 ring-white/25"
            style={{ backgroundColor: avatarColor }}
          >
            {initials}
          </div>
        </div>

        <h3 className="text-xl font-bold text-white truncate px-2">
          {displayName}
        </h3>
        <p className="text-xs text-zinc-400 mt-0.5">@{call.from_username}</p>

        <div className="mt-3 inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.06] border border-white/10 text-xs font-medium text-emerald-300">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Входящий звонок VelvetSync...</span>
        </div>

        {/* Big Tactile Accept / Decline Buttons */}
        <div className="mt-7 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onDecline(call)}
            className="flex items-center justify-center gap-2 py-3.5 px-4 rounded-2xl bg-red-500/20 hover:bg-red-500/35 border border-red-500/45 text-red-100 hover:text-white text-sm font-bold shadow-lg shadow-red-500/15 transition-all active:scale-95"
          >
            <PhoneOff className="w-4 h-4" />
            <span>✖ Отклонить</span>
          </button>

          <button
            type="button"
            onClick={() => onAccept(call)}
            className="liquid-sheen flex items-center justify-center gap-2 py-3.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-500 via-green-500 to-teal-400 hover:brightness-110 text-[#04120A] text-sm font-extrabold shadow-xl shadow-emerald-500/30 border border-white/25 transition-all active:scale-95"
          >
            <PhoneCall className="w-4 h-4" />
            <span>📞 Принять</span>
          </button>
        </div>
      </div>
    </div>
  );
};
