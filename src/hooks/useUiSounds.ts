import { useSettingsStore } from "../store/settingsStore";

export type UiSoundKind =
  | "join"
  | "leave"
  | "pause"
  | "play"
  | "reaction"
  | "message"
  | "test";

type SinkableAudioContext = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

let sharedUiAudioCtx: SinkableAudioContext | null = null;
let lastAppliedSinkId: string | null = null;

function getUiAudioContext(): SinkableAudioContext | null {
  if (typeof window === "undefined") return null;

  if (!sharedUiAudioCtx || sharedUiAudioCtx.state === "closed") {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    sharedUiAudioCtx = new AudioCtx() as SinkableAudioContext;
    lastAppliedSinkId = null;
  }

  if (sharedUiAudioCtx.state === "suspended") {
    sharedUiAudioCtx.resume().catch(() => {});
  }

  return sharedUiAudioCtx;
}

async function applySinkIfNeeded(
  ctx: SinkableAudioContext,
  sinkId: string
): Promise<void> {
  if (typeof ctx.setSinkId !== "function") return;
  if (lastAppliedSinkId === sinkId) return;
  try {
    await ctx.setSinkId(sinkId);
    lastAppliedSinkId = sinkId;
  } catch {
    // Ignore unsupported or unavailable output devices
  }
}

interface ToneSpec {
  freq: number;
  endFreq?: number;
  startOffset: number;
  duration: number;
  gain: number;
  type: OscillatorType;
}

function scheduleTones(ctx: AudioContext, tones: ToneSpec[]): void {
  const baseTime = ctx.currentTime + 0.008;

  for (const tone of tones) {
    const start = baseTime + tone.startOffset;
    const end = start + tone.duration;

    const osc = ctx.createOscillator();
    const gainNode = ctx.createGain();

    osc.type = tone.type;
    osc.frequency.setValueAtTime(tone.freq, start);
    if (tone.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, tone.endFreq),
        end
      );
    }

    gainNode.gain.setValueAtTime(0.0001, start);
    gainNode.gain.linearRampToValueAtTime(
      tone.gain,
      start + Math.min(0.015, tone.duration * 0.25)
    );
    gainNode.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(gainNode);
    gainNode.connect(ctx.destination);

    osc.start(start);
    osc.stop(end + 0.01);
  }
}

function getSoundTones(kind: UiSoundKind): ToneSpec[] {
  switch (kind) {
    case "join":
      // Warm ascending wooden fifth chime
      return [
        { freq: 440, startOffset: 0, duration: 0.14, gain: 0.09, type: "sine" },
        { freq: 659.25, startOffset: 0.08, duration: 0.2, gain: 0.085, type: "sine" },
      ];
    case "leave":
      // Gentle descending two-note marimba drop
      return [
        { freq: 523.25, startOffset: 0, duration: 0.12, gain: 0.075, type: "sine" },
        { freq: 349.23, startOffset: 0.08, duration: 0.18, gain: 0.07, type: "sine" },
      ];
    case "pause":
      // Soft muffled double tap
      return [
        { freq: 392, endFreq: 311, startOffset: 0, duration: 0.09, gain: 0.075, type: "triangle" },
        { freq: 293.66, startOffset: 0.07, duration: 0.12, gain: 0.06, type: "sine" },
      ];
    case "play":
      // Soft uplifting woody pop
      return [
        { freq: 392, endFreq: 523.25, startOffset: 0, duration: 0.12, gain: 0.075, type: "sine" },
        { freq: 659.25, startOffset: 0.07, duration: 0.14, gain: 0.06, type: "triangle" },
      ];
    case "reaction":
      // Playful bubble pop
      return [
        { freq: 540, endFreq: 920, startOffset: 0, duration: 0.09, gain: 0.07, type: "sine" },
      ];
    case "message":
      // Subtle soft wooden tick
      return [
        { freq: 784, endFreq: 698.46, startOffset: 0, duration: 0.075, gain: 0.055, type: "sine" },
      ];
    case "test":
      // Pleasant warm 3-note chord arpeggio for speaker test
      return [
        { freq: 440, startOffset: 0, duration: 0.16, gain: 0.1, type: "sine" },
        { freq: 554.37, startOffset: 0.09, duration: 0.18, gain: 0.1, type: "sine" },
        { freq: 659.25, startOffset: 0.18, duration: 0.28, gain: 0.11, type: "sine" },
      ];
  }
}

export function playUiSound(kind: UiSoundKind): void {
  const settings = useSettingsStore.getState();
  if (kind !== "test" && !settings.soundEffectsEnabled) {
    return;
  }

  const ctx = getUiAudioContext();
  if (!ctx) return;

  const tones = getSoundTones(kind);
  const sinkId = settings.selectedSpeakerId || "";

  if (typeof ctx.setSinkId === "function" && lastAppliedSinkId !== sinkId) {
    void applySinkIfNeeded(ctx, sinkId).then(() => {
      try {
        scheduleTones(ctx, tones);
      } catch {
        // Ignore audio scheduling errors
      }
    });
    return;
  }

  try {
    scheduleTones(ctx, tones);
  } catch {
    // Ignore audio scheduling errors
  }
}
