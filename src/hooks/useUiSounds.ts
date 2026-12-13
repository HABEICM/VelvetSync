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

let cachedNoiseBuffer: AudioBuffer | null = null;

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (
    cachedNoiseBuffer &&
    cachedNoiseBuffer.sampleRate === ctx.sampleRate &&
    cachedNoiseBuffer.length >= ctx.sampleRate * 1.5
  ) {
    return cachedNoiseBuffer;
  }
  const length = Math.ceil(ctx.sampleRate * 1.5);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    channel[i] = Math.random() * 2 - 1;
  }
  cachedNoiseBuffer = buffer;
  return buffer;
}

function scheduleNoiseBurst(
  ctx: AudioContext,
  start: number,
  duration: number,
  gainAmount: number,
  filterType: BiquadFilterType,
  filterFreq: number,
  filterQ = 1.0
): void {
  const noise = ctx.createBufferSource();
  noise.buffer = getNoiseBuffer(ctx);

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(filterFreq, start);
  filter.Q.setValueAtTime(filterQ, start);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(
    gainAmount,
    start + Math.min(0.01, duration * 0.2)
  );
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  noise.start(start, Math.random() * 0.35, duration + 0.02);
  noise.stop(start + duration + 0.02);
}

function scheduleSoundboardEffect(ctx: AudioContext, soundId: string): void {
  const t0 = ctx.currentTime + 0.01;

  switch (soundId) {
    case "badumtss": {
      // "Ba" — punchy tom-tom
      const tomOsc = ctx.createOscillator();
      const tomGain = ctx.createGain();
      tomOsc.type = "sine";
      tomOsc.frequency.setValueAtTime(180, t0);
      tomOsc.frequency.exponentialRampToValueAtTime(88, t0 + 0.13);
      tomGain.gain.setValueAtTime(0.0001, t0);
      tomGain.gain.linearRampToValueAtTime(0.26, t0 + 0.008);
      tomGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      tomOsc.connect(tomGain);
      tomGain.connect(ctx.destination);
      tomOsc.start(t0);
      tomOsc.stop(t0 + 0.15);

      // "Dum" — crisp snare hit (body + wire rattle)
      const snareStart = t0 + 0.14;
      const snareOsc = ctx.createOscillator();
      const snareGain = ctx.createGain();
      snareOsc.type = "triangle";
      snareOsc.frequency.setValueAtTime(225, snareStart);
      snareOsc.frequency.exponentialRampToValueAtTime(125, snareStart + 0.11);
      snareGain.gain.setValueAtTime(0.0001, snareStart);
      snareGain.gain.linearRampToValueAtTime(0.22, snareStart + 0.006);
      snareGain.gain.exponentialRampToValueAtTime(0.0001, snareStart + 0.12);
      snareOsc.connect(snareGain);
      snareGain.connect(ctx.destination);
      snareOsc.start(snareStart);
      snareOsc.stop(snareStart + 0.13);
      scheduleNoiseBurst(ctx, snareStart, 0.14, 0.2, "bandpass", 1900, 1.1);

      // "Tss" — bright crash cymbal noise burst
      scheduleNoiseBurst(ctx, t0 + 0.31, 0.58, 0.18, "highpass", 5200, 0.7);
      scheduleNoiseBurst(ctx, t0 + 0.31, 0.42, 0.08, "bandpass", 8800, 1.5);
      break;
    }

    case "applause": {
      // Layered crowd hand-claps with organic timing and envelope swell
      const clapCount = 22;
      for (let i = 0; i < clapCount; i++) {
        const progress = i / (clapCount - 1);
        const offset =
          progress * 1.15 + (Math.random() - 0.5) * 0.055;
        const start = t0 + Math.max(0, offset);
        const envelope = Math.sin(Math.min(1, progress * 0.9 + 0.1) * Math.PI);
        const amp = 0.06 + envelope * 0.095;
        const freq = 1050 + Math.random() * 1450;
        const dur = 0.06 + Math.random() * 0.05;
        scheduleNoiseBurst(ctx, start, dur, amp, "bandpass", freq, 1.8);
      }
      break;
    }

    case "fanfare": {
      // Triumphant brass-like C-E-G-C chord arpeggio
      const playBrassNote = (
        freq: number,
        startOffset: number,
        duration: number,
        gainAmount: number
      ) => {
        const start = t0 + startOffset;
        const end = start + duration;

        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(freq, start);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(600, start);
        filter.frequency.exponentialRampToValueAtTime(2600, start + 0.04);
        filter.frequency.exponentialRampToValueAtTime(1400, end);
        filter.Q.setValueAtTime(1.5, start);

        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(gainAmount, start + 0.02);
        gain.gain.setValueAtTime(gainAmount * 0.85, end - Math.min(0.08, duration * 0.35));
        gain.gain.exponentialRampToValueAtTime(0.0001, end);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(end + 0.02);
      };

      playBrassNote(261.63, 0.0, 0.13, 0.13); // C4
      playBrassNote(329.63, 0.12, 0.13, 0.13); // E4
      playBrassNote(392.0, 0.24, 0.14, 0.14); // G4
      // Held triumphant C major chord
      playBrassNote(261.63, 0.38, 0.68, 0.09); // C4
      playBrassNote(329.63, 0.38, 0.68, 0.09); // E4
      playBrassNote(392.0, 0.38, 0.68, 0.095); // G4
      playBrassNote(523.25, 0.38, 0.72, 0.12); // C5
      break;
    }

    case "drama": {
      // Classic dun-dun-DUUUUN low brass/sawtooth minor drop
      const playDramaHit = (
        freqs: number[],
        startOffset: number,
        duration: number,
        gainPerVoice: number,
        pitchDrop = 1
      ) => {
        const start = t0 + startOffset;
        const end = start + duration;

        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(1150, start);
        filter.frequency.exponentialRampToValueAtTime(340, end);
        filter.Q.setValueAtTime(2.2, start);
        filter.connect(ctx.destination);

        for (const freq of freqs) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(freq, start);
          if (pitchDrop !== 1) {
            osc.frequency.exponentialRampToValueAtTime(
              Math.max(20, freq * pitchDrop),
              end
            );
          }

          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(gainPerVoice, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);

          osc.connect(gain);
          gain.connect(filter);

          osc.start(start);
          osc.stop(end + 0.02);
        }
      };

      playDramaHit([98.0, 196.0], 0.0, 0.22, 0.12); // G2 + G3
      playDramaHit([92.5, 185.0], 0.26, 0.22, 0.12); // F#2 + F#3
      playDramaHit([77.78, 116.54, 155.56], 0.54, 1.05, 0.11, 0.96); // Eb minor drop
      break;
    }

    case "airhorn": {
      // Classic hype airhorn triad (short-short-long)
      const bursts = [
        { offset: 0.0, duration: 0.11 },
        { offset: 0.14, duration: 0.11 },
        { offset: 0.28, duration: 0.62 },
      ];
      const hornFreqs = [349.23, 353.0, 440.0, 523.25];

      for (const burst of bursts) {
        const start = t0 + burst.offset;
        const end = start + burst.duration;

        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(1450, start);
        filter.Q.setValueAtTime(0.9, start);
        filter.connect(ctx.destination);

        for (const freq of hornFreqs) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(freq * 0.93, start);
          osc.frequency.exponentialRampToValueAtTime(freq, start + 0.03);

          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(0.07, start + 0.012);
          gain.gain.setValueAtTime(0.065, Math.max(start + 0.02, end - 0.04));
          gain.gain.exponentialRampToValueAtTime(0.0001, end);

          osc.connect(gain);
          gain.connect(filter);

          osc.start(start);
          osc.stop(end + 0.02);
        }
      }
      break;
    }

    case "crickets": {
      // Rhythmic high-pitched cricket chirps (3 clusters of 3 pulses)
      const clusterStarts = [0.0, 0.48, 0.96];
      for (const clusterOffset of clusterStarts) {
        for (let pulse = 0; pulse < 3; pulse++) {
          const start = t0 + clusterOffset + pulse * 0.058;
          const end = start + 0.038;

          const osc = ctx.createOscillator();
          const harmonic = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = "sine";
          osc.frequency.setValueAtTime(4250, start);
          osc.frequency.linearRampToValueAtTime(4450, end);

          harmonic.type = "triangle";
          harmonic.frequency.setValueAtTime(8500, start);

          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.linearRampToValueAtTime(0.09, start + 0.006);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);

          const harmonicGain = ctx.createGain();
          harmonicGain.gain.setValueAtTime(0.25, start);

          osc.connect(gain);
          harmonic.connect(harmonicGain);
          harmonicGain.connect(gain);
          gain.connect(ctx.destination);

          osc.start(start);
          harmonic.start(start);
          osc.stop(end + 0.01);
          harmonic.stop(end + 0.01);
        }
      }
      break;
    }

    default:
      break;
  }
}

export function playSoundboard(soundId: string): void {
  const settings = useSettingsStore.getState();
  if (settings.deafened) {
    return;
  }

  const ctx = getUiAudioContext();
  if (!ctx) return;

  const sinkId = settings.selectedSpeakerId || "";

  if (typeof ctx.setSinkId === "function" && lastAppliedSinkId !== sinkId) {
    void applySinkIfNeeded(ctx, sinkId).then(() => {
      try {
        scheduleSoundboardEffect(ctx, soundId);
      } catch {
        // Ignore audio scheduling errors
      }
    });
    return;
  }

  try {
    scheduleSoundboardEffect(ctx, soundId);
  } catch {
    // Ignore audio scheduling errors
  }
}
