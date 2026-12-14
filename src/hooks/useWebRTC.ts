import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import type {
  NativeScreenFrame,
  RemoteScreenStream,
  ScreenShareOptions,
} from "../types/protocol";
import {
  roomSocket,
  type RtcSignalMessage,
  type ScreenAudioMessage,
  type ScreenFrameMessage,
  type VoiceAudioMessage,
} from "./useRoomSocket";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
      "turns:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

const MAX_ICE_RESTART_RETRIES = 2;
const SPEAKING_HOLD_MS = 280;
const SPEAKING_POLL_MS = 60;

const RELAY_SAMPLE_RATE = 32000;
const RELAY_BUFFER_SIZE = 2048;
const RELAY_VAD_HANGOVER_MS = 350;
const RELAY_FALLBACK_DELAY_MS = 5500;
const RELAY_CHECK_INTERVAL_MS = 500;
const MIC_MAX_BITRATE_BPS = 96000;
const SCREEN_WS_MAX_BUFFERED_BYTES = 512 * 1024;
const NATIVE_SCREEN_MAX_BUFFERED_BYTES = 350_000;
const BROWSER_SCREEN_RELAY_FPS = 15;
const BROWSER_SCREEN_RELAY_MAX_WIDTH = 1280;
const BROWSER_SCREEN_RELAY_MAX_HEIGHT = 720;

function noiseGateToRms(threshold: number): number {
  const clamped = Math.max(0, Math.min(100, threshold));
  return 0.001 + (clamped / 100) * 0.044;
}

interface NativeScreenFramePayload {
  data_b64: string;
  width: number;
  height: number;
}

interface NativeScreenAudioPayload {
  pcm_b64: string;
  sample_rate: number;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export type VoiceTransport = "idle" | "connecting" | "p2p" | "relay";

interface RemoteVoicePipeline {
  streamId: string;
  stream: MediaStream;
  audioEl: HTMLAudioElement;
  sourceNode: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  analyserNode: AnalyserNode;
  gainConnected: boolean;
}

interface RelayPeerAudio {
  inputNode: AudioNode;
  workletNode: AudioWorkletNode | null;
  highpassNode: BiquadFilterNode | null;
  compressorNode: DynamicsCompressorNode | null;
  gainNode: GainNode;
  studioMode: boolean;
  nextPlayTime: number;
}

interface ScreenAudioPeer {
  workletNode: AudioWorkletNode | null;
  gainNode: GainNode;
  nextPlayTime: number;
}

interface PeerConnectionEntry {
  peerId: string;
  pc: RTCPeerConnection;
  createdAt: number;
  polite: boolean;
  makingOffer: boolean;
  needsNegotiation: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  iceRestartCount: number;
  pendingIce: RTCIceCandidateInit[];
  micSender: RTCRtpSender | null;
  screenSenders: RTCRtpSender[];
  remoteVoice: RemoteVoicePipeline | null;
  remoteScreenStream: MediaStream | null;
  remoteScreenStreamId: string | null;
}

export interface UseWebRTCReturn {
  voiceActive: boolean;
  voiceTransport: VoiceTransport;
  localMicLevel: number;
  startVoice: () => Promise<void>;
  stopVoice: () => void;
  toggleMic: () => void;
  toggleDeafen: () => void;
  screenSharing: boolean;
  localScreenStream: MediaStream | null;
  remoteScreenStreams: Record<string, RemoteScreenStream>;
  localNativeScreenFrame: NativeScreenFrame | null;
  remoteNativeScreens: Record<string, NativeScreenFrame>;
  startScreenShare: (options: ScreenShareOptions) => Promise<void>;
  stopScreenShare: () => void;
  audioDevices: MediaDeviceInfo[];
  speakerDevices: MediaDeviceInfo[];
  refreshAudioDevices: (requestPermission?: boolean) => Promise<void>;
}

type SinkableAudioContext = AudioContext & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

type SinkableAudioElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

function isIceConnected(pc: RTCPeerConnection): boolean {
  return (
    pc.iceConnectionState === "connected" ||
    pc.iceConnectionState === "completed"
  );
}

const VOICE_WORKLET_PROCESSOR_NAME = "velvetsync-voice-worklet";

const VOICE_WORKLET_CODE = `
class VelvetSyncVoiceWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = Math.max(24000, Math.ceil(sampleRate * 0.55));
    this.ring = new Float32Array(this.capacity);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
    this.primed = false;
    this.targetBufferSamples = Math.round(sampleRate * 0.055);
    this.fadeInTotal = Math.max(32, Math.round(sampleRate * 0.002));
    this.fadeInRemaining = 0;
    this.lastOutSample = 0;
    this.underrunSamples = 0;
    this.reprimeThreshold = Math.round(sampleRate * 0.02);

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;
      if (data.type === "reset") {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.available = 0;
        this.primed = false;
        this.fadeInRemaining = 0;
        this.lastOutSample = 0;
        this.underrunSamples = 0;
        return;
      }
      const samples = data.samples;
      if (!samples || samples.length === 0) return;
      const inRate =
        typeof data.sampleRate === "number" && data.sampleRate > 0
          ? data.sampleRate
          : 32000;
      this.pushResampled(samples, inRate);
    };
  }

  pushSample(val) {
    if (this.available >= this.capacity) {
      this.readIdx = (this.readIdx + 1) % this.capacity;
      this.available--;
    }
    this.ring[this.writeIdx] = val;
    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    this.available++;
  }

  pushResampled(samples, inRate) {
    const len = samples.length;
    if (inRate === sampleRate) {
      for (let i = 0; i < len; i++) {
        this.pushSample(samples[i]);
      }
      return;
    }

    const ratio = inRate / sampleRate;
    const outLen = Math.max(1, Math.round(len / ratio));
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx0 = Math.floor(pos);
      const c0 = idx0 < len ? idx0 : len - 1;
      const c1 = c0 + 1 < len ? c0 + 1 : len - 1;
      const frac = pos - idx0;
      const s0 = samples[c0];
      const s1 = samples[c1];
      this.pushSample(s0 + (s1 - s0) * frac);
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;
    const channel = output[0];

    if (!this.primed) {
      if (this.available >= this.targetBufferSamples) {
        this.primed = true;
        this.fadeInRemaining = Math.min(this.fadeInTotal, this.available);
        this.underrunSamples = 0;
      } else {
        for (let i = 0; i < channel.length; i++) {
          this.lastOutSample *= 0.92;
          if (Math.abs(this.lastOutSample) < 1e-5) this.lastOutSample = 0;
          channel[i] = this.lastOutSample;
        }
        return true;
      }
    }

    for (let i = 0; i < channel.length; i++) {
      if (this.available > 0) {
        let s = this.ring[this.readIdx];
        this.readIdx = (this.readIdx + 1) % this.capacity;
        this.available--;
        if (this.fadeInRemaining > 0) {
          const gain =
            (this.fadeInTotal - this.fadeInRemaining) / this.fadeInTotal;
          s *= gain;
          this.fadeInRemaining--;
        }
        this.lastOutSample = s;
        channel[i] = s;
        this.underrunSamples = 0;
      } else {
        this.lastOutSample *= 0.92;
        if (Math.abs(this.lastOutSample) < 1e-5) this.lastOutSample = 0;
        channel[i] = this.lastOutSample;
        this.underrunSamples++;
      }
    }

    if (this.available === 0 && this.underrunSamples >= this.reprimeThreshold) {
      this.primed = false;
      this.underrunSamples = 0;
    }

    return true;
  }
}
registerProcessor("${VOICE_WORKLET_PROCESSOR_NAME}", VelvetSyncVoiceWorklet);
`;

const voiceWorkletStateMap = new WeakMap<
  AudioContext,
  "pending" | "ready" | "failed"
>();

function ensureVoiceWorkletLoaded(ctx: AudioContext): void {
  const existing = voiceWorkletStateMap.get(ctx);
  if (existing) return;

  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") {
    voiceWorkletStateMap.set(ctx, "failed");
    return;
  }

  voiceWorkletStateMap.set(ctx, "pending");
  let blobUrl = "";
  try {
    const blob = new Blob([VOICE_WORKLET_CODE], {
      type: "application/javascript",
    });
    blobUrl = URL.createObjectURL(blob);
  } catch {
    voiceWorkletStateMap.set(ctx, "failed");
    return;
  }

  ctx.audioWorklet
    .addModule(blobUrl)
    .then(() => {
      voiceWorkletStateMap.set(ctx, "ready");
    })
    .catch(() => {
      voiceWorkletStateMap.set(ctx, "failed");
    })
    .finally(() => {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    });
}

function downsampleToInt16LE(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number
): Int16Array {
  if (inputSampleRate <= targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      // Soft analog tanh limiter eliminates harsh digital clipping even at 150-200% mic gain
      const limited = Math.tanh(input[i] * 0.92);
      out[i] = limited < 0 ? limited * 0x8000 : limited * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);

  // Linear interpolation preserves crisp high frequencies without muffled boxcar roll-off
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = pos - idx0;
    const sample = input[idx0] * (1 - frac) + input[idx1] * frac;
    const limited = Math.tanh(sample * 0.92);
    out[i] = limited < 0 ? limited * 0x8000 : limited * 0x7fff;
  }

  return out;
}

function disconnectScreenAudioPeer(screenPeer: ScreenAudioPeer): void {
  try {
    if (screenPeer.workletNode) {
      screenPeer.workletNode.port.postMessage({ type: "reset" });
      screenPeer.workletNode.disconnect();
    }
  } catch {
    // Ignore disconnect errors
  }
  try {
    screenPeer.gainNode.disconnect();
  } catch {
    // Ignore disconnect errors
  }
}

function disconnectRelayPeerNodes(peerAudio: RelayPeerAudio): void {
  try {
    if (peerAudio.workletNode) {
      peerAudio.workletNode.port.postMessage({ type: "reset" });
      peerAudio.workletNode.disconnect();
    }
  } catch {
    // Ignore
  }
  try {
    peerAudio.highpassNode?.disconnect();
  } catch {
    // Ignore
  }
  try {
    peerAudio.compressorNode?.disconnect();
  } catch {
    // Ignore
  }
  try {
    peerAudio.gainNode.disconnect();
  } catch {
    // Ignore
  }
}

function createRelayPeerAudio(
  ctx: AudioContext,
  targetGain: number,
  studioMode: boolean
): RelayPeerAudio {
  const gainNode = ctx.createGain();
  gainNode.gain.value = targetGain;
  gainNode.connect(ctx.destination);

  let inputNode: AudioNode = gainNode;
  let highpassNode: BiquadFilterNode | null = null;
  let compressorNode: DynamicsCompressorNode | null = null;

  if (studioMode) {
    highpassNode = ctx.createBiquadFilter();
    highpassNode.type = "highpass";
    highpassNode.frequency.value = 80;

    compressorNode = ctx.createDynamicsCompressor();
    compressorNode.threshold.value = -14;
    compressorNode.knee.value = 18;
    compressorNode.ratio.value = 2.5;
    compressorNode.attack.value = 0.008;
    compressorNode.release.value = 0.15;

    highpassNode.connect(compressorNode);
    compressorNode.connect(gainNode);
    inputNode = highpassNode;
  }

  let workletNode: AudioWorkletNode | null = null;
  if (voiceWorkletStateMap.get(ctx) === "ready") {
    try {
      workletNode = new AudioWorkletNode(ctx, VOICE_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      workletNode.connect(inputNode);
    } catch {
      workletNode = null;
    }
  }

  return {
    inputNode,
    workletNode,
    highpassNode,
    compressorNode,
    gainNode,
    studioMode,
    nextPlayTime: 0,
  };
}

function int16ToBase64LE(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, samples[i], true);
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64LEToFloat32(b64: string): Float32Array | null {
  try {
    const binary = atob(b64);
    const sampleCount = Math.floor(binary.length / 2);
    if (sampleCount <= 0) return null;
    const bytes = new Uint8Array(sampleCount * 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const view = new DataView(bytes.buffer);
    const out = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      out[i] = view.getInt16(i * 2, true) / 0x8000;
    }
    return out;
  } catch {
    return null;
  }
}

function applyRemoteVoiceOutput(
  pipeline: RemoteVoicePipeline,
  targetGain: number,
  ctx: AudioContext | null
): void {
  const clamped = Math.min(2, Math.max(0, targetGain));
  pipeline.gainNode.gain.value = clamped;

  if (clamped <= 1.0) {
    // Direct <audio> playback (0%..100%) — guaranteed audible in Windows WebView2
    pipeline.audioEl.muted = false;
    pipeline.audioEl.volume = clamped;
    if (pipeline.audioEl.paused) {
      pipeline.audioEl.play().catch(() => {});
    }
    if (pipeline.gainConnected) {
      try {
        pipeline.gainNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      pipeline.gainConnected = false;
    }
  } else {
    // Boosted playback (101%..200%) via Web Audio GainNode
    pipeline.audioEl.muted = true;
    pipeline.audioEl.volume = 0;
    if (pipeline.audioEl.paused) {
      pipeline.audioEl.play().catch(() => {});
    }
    if (!pipeline.gainConnected && ctx) {
      try {
        pipeline.gainNode.connect(ctx.destination);
        pipeline.gainConnected = true;
      } catch {
        // Ignore connect errors
      }
    }
  }
}

function getPeerNickname(peerId: string): string {
  const peer = useRoomStore.getState().peers.find((p) => p.peer_id === peerId);
  return peer?.nickname || peerId;
}

function filterAudioDevices(
  devices: MediaDeviceInfo[],
  kind: "audioinput" | "audiooutput"
): MediaDeviceInfo[] {
  const byKind = devices.filter((d) => d.kind === kind);
  const realDevices = byKind.filter(
    (d) =>
      d.deviceId &&
      d.deviceId !== "default" &&
      d.deviceId !== "communications"
  );
  const source =
    realDevices.length > 0
      ? realDevices
      : byKind.filter((d) => d.deviceId !== "communications");
  const seen = new Set<string>();
  const result: MediaDeviceInfo[] = [];
  for (const d of source) {
    const key = d.deviceId || `${d.kind}:${d.label}:${result.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(d);
  }
  return result;
}

async function applyMicAudioEncoding(sender: RTCRtpSender): Promise<void> {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = MIC_MAX_BITRATE_BPS;
    await sender.setParameters(params);
  } catch {
    // Some WebView/browser builds reject audio encoding params; ignore gracefully
  }
}

async function applyScreenVideoEncoding(
  sender: RTCRtpSender,
  options: ScreenShareOptions
): Promise<void> {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = Math.max(100, options.maxBitrateKbps) * 1000;
    params.encodings[0].maxFramerate = Math.max(5, options.fps);
    await sender.setParameters(params);
  } catch {
    // Some WebView/browser builds reject specific encoding params; ignore gracefully
  }
}

export function useWebRTC(): UseWebRTCReturn {
  const connected = useRoomStore((s) => s.connected);
  const roomId = useRoomStore((s) => s.roomId);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const peers = useRoomStore((s) => s.peers);

  const peerVolumes = useSettingsStore((s) => s.peerVolumes);
  const peerMuted = useSettingsStore((s) => s.peerMuted);
  const micMuted = useSettingsStore((s) => s.micMuted);
  const deafened = useSettingsStore((s) => s.deafened);
  const selectedMicId = useSettingsStore((s) => s.selectedMicId);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const pushToTalkEnabled = useSettingsStore((s) => s.pushToTalkEnabled);
  const pushToTalkKey = useSettingsStore((s) => s.pushToTalkKey);
  const voiceStudioMode = useSettingsStore((s) => s.voiceStudioMode);
  const voiceEchoCancellation = useSettingsStore(
    (s) => s.voiceEchoCancellation
  );
  const voiceNoiseSuppression = useSettingsStore(
    (s) => s.voiceNoiseSuppression
  );
  const voiceAutoGain = useSettingsStore((s) => s.voiceAutoGain);
  const screenAudioVolume = useSettingsStore((s) => s.screenAudioVolume);
  const micInputGain = useSettingsStore((s) => s.micInputGain);

  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceTransport, setVoiceTransport] = useState<VoiceTransport>("idle");
  const [localMicLevel, setLocalMicLevel] = useState(0);
  const [screenSharing, setScreenSharing] = useState(false);
  const [localScreenStream, setLocalScreenStream] =
    useState<MediaStream | null>(null);
  const [remoteScreenStreams, setRemoteScreenStreams] = useState<
    Record<string, RemoteScreenStream>
  >({});
  const [localNativeScreenFrame, setLocalNativeScreenFrame] =
    useState<NativeScreenFrame | null>(null);
  const [remoteNativeScreens, setRemoteNativeScreens] = useState<
    Record<string, NativeScreenFrame>
  >({});
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = useState<MediaDeviceInfo[]>([]);

  const peersMapRef = useRef<Map<string, PeerConnectionEntry>>(new Map());
  const prevRoomIdRef = useRef<string>("");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const localMicStreamRef = useRef<MediaStream | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const screenOptionsRef = useRef<ScreenShareOptions | null>(null);
  const appliedMicConfigRef = useRef<{
    micId: string;
    echoCancellation: boolean;
    noiseSuppression: boolean;
    autoGainControl: boolean;
  } | null>(null);

  // Native Tauri screen capture & browser canvas relay refs
  const nativeScreenActiveRef = useRef(false);
  const nativeUnlistenFrameRef = useRef<UnlistenFn | null>(null);
  const nativeUnlistenAudioRef = useRef<UnlistenFn | null>(null);
  const browserRelayTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );
  const browserRelayVideoRef = useRef<HTMLVideoElement | null>(null);
  const browserRelayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenAudioPeersRef = useRef<Map<string, ScreenAudioPeer>>(new Map());

  // Local speaking detection & WebSocket PCM relay refs
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const localSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const localMicGainRef = useRef<GainNode | null>(null);
  const localRelayProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const localRelaySilentGainRef = useRef<GainNode | null>(null);
  const speakingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );
  const speakingStateRef = useRef(false);
  const micLevelRef = useRef(0);
  const lastSpokeAtRef = useRef(0);
  const screenSharingRef = useRef(false);

  // Voice transport & relay fallback state refs
  const voiceActiveRef = useRef(false);
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const voiceTransportRef = useRef<VoiceTransport>("idle");
  const voiceStartedAtRef = useRef(0);
  const relaySendActiveRef = useRef(false);
  const relayVadLastSpokeAtRef = useRef(0);
  const relayPeersRef = useRef<Map<string, RelayPeerAudio>>(new Map());

  const applySpeakerSink = useCallback((sinkId: string) => {
    const ctx = audioCtxRef.current as SinkableAudioContext | null;
    if (ctx && typeof ctx.setSinkId === "function") {
      try {
        void ctx.setSinkId(sinkId).catch(() => {});
      } catch {
        // Ignore unsupported setSinkId errors
      }
    }

    for (const entry of peersMapRef.current.values()) {
      const audioEl = entry.remoteVoice?.audioEl as
        | SinkableAudioElement
        | undefined;
      if (audioEl && typeof audioEl.setSinkId === "function") {
        try {
          void audioEl.setSinkId(sinkId).catch(() => {});
        } catch {
          // Ignore unsupported setSinkId errors
        }
      }
    }
  }, []);

  const ensureAudioContext = useCallback((): AudioContext => {
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx() as SinkableAudioContext;
      audioCtxRef.current = ctx;
      ensureVoiceWorkletLoaded(ctx);

      const sinkId = useSettingsStore.getState().selectedSpeakerId;
      if (sinkId && typeof ctx.setSinkId === "function") {
        try {
          void ctx.setSinkId(sinkId).catch(() => {});
        } catch {
          // Ignore unsupported setSinkId errors
        }
      }
    }
    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  // Apply selected output device (speaker/headphones) to WebRTC AudioContext and <audio> elements
  useEffect(() => {
    applySpeakerSink(selectedSpeakerId);
  }, [selectedSpeakerId, applySpeakerSink]);

  // Global user gesture unlock: ensure Web AudioContext resumes if suspended
  // and remote muted <audio> pump elements are playing in Chromium/WebView2.
  useEffect(() => {
    const unlockAudio = () => {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      for (const entry of peersMapRef.current.values()) {
        const audioEl = entry.remoteVoice?.audioEl;
        if (audioEl && audioEl.paused) {
          audioEl.play().catch(() => {});
        }
      }
    };

    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  const broadcastVoiceState = useCallback(
    (overrides?: {
      muted?: boolean;
      deafened?: boolean;
      speaking?: boolean;
      screenSharing?: boolean;
    }) => {
      const settings = useSettingsStore.getState();
      const muted = overrides?.muted ?? settings.micMuted;
      const isDeafened = overrides?.deafened ?? settings.deafened;
      const speaking = overrides?.speaking ?? speakingStateRef.current;
      const sharing = overrides?.screenSharing ?? screenSharingRef.current;

      roomSocket.sendVoiceState(
        muted || isDeafened,
        isDeafened,
        muted || isDeafened ? false : speaking,
        sharing
      );
    },
    []
  );

  const computeGainForPeer = useCallback((peerId: string): number => {
    const settings = useSettingsStore.getState();
    if (settings.deafened) return 0;

    const nickname = getPeerNickname(peerId);
    const isMuted =
      settings.peerMuted[peerId] ?? settings.peerMuted[nickname] ?? false;
    if (isMuted) return 0;

    const vol =
      settings.peerVolumes[peerId] ?? settings.peerVolumes[nickname] ?? 100;
    return Math.min(2, Math.max(0, vol / 100));
  }, []);

  const computeScreenAudioGain = useCallback((): number => {
    const settings = useSettingsStore.getState();
    if (settings.deafened) return 0;
    const baseGain = Math.min(1, Math.max(0, settings.screenAudioVolume / 100));
    // Anti-echo ducking is always active automatically while speaking
    if (speakingStateRef.current) {
      return baseGain * 0.25;
    }
    return baseGain;
  }, []);

  const updateScreenAudioDucking = useCallback(() => {
    const ctx = audioCtxRef.current;
    const targetGain = computeScreenAudioGain();
    for (const screenAudioPeer of screenAudioPeersRef.current.values()) {
      if (ctx && screenAudioPeer.gainNode.context === ctx) {
        screenAudioPeer.gainNode.gain.setTargetAtTime(
          targetGain,
          ctx.currentTime,
          0.04
        );
      } else {
        screenAudioPeer.gainNode.gain.value = targetGain;
      }
    }
  }, [computeScreenAudioGain]);

  const updateAllRemoteGains = useCallback(() => {
    let ctx = audioCtxRef.current;
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    for (const [peerId, entry] of peersMapRef.current.entries()) {
      if (!entry.remoteVoice) continue;
      const targetGain = computeGainForPeer(peerId);
      if (targetGain > 1.0 && !ctx) {
        ctx = ensureAudioContext();
      }
      applyRemoteVoiceOutput(entry.remoteVoice, targetGain, ctx);
    }
    for (const [peerId, relayPeer] of relayPeersRef.current.entries()) {
      relayPeer.gainNode.gain.value = computeGainForPeer(peerId);
    }
    const screenGain = computeScreenAudioGain();
    for (const screenAudioPeer of screenAudioPeersRef.current.values()) {
      if (ctx && screenAudioPeer.gainNode.context === ctx) {
        screenAudioPeer.gainNode.gain.setTargetAtTime(
          screenGain,
          ctx.currentTime,
          0.04
        );
      } else {
        screenAudioPeer.gainNode.gain.value = screenGain;
      }
    }
  }, [computeGainForPeer, computeScreenAudioGain, ensureAudioContext]);

  // Reactively update all remote peer gain nodes when volume/mute/deafen/peers change
  useEffect(() => {
    updateAllRemoteGains();
  }, [
    peerVolumes,
    peerMuted,
    deafened,
    screenAudioVolume,
    peers,
    updateAllRemoteGains,
  ]);

  // Live update local microphone gain node when micInputGain changes
  useEffect(() => {
    if (localMicGainRef.current) {
      localMicGainRef.current.gain.value = Math.max(
        0,
        Math.min(2, micInputGain / 100)
      );
    }
  }, [micInputGain]);

  const teardownRelayPeer = useCallback((peerId: string) => {
    const relayPeer = relayPeersRef.current.get(peerId);
    if (!relayPeer) return;
    disconnectRelayPeerNodes(relayPeer);
    relayPeersRef.current.delete(peerId);
  }, []);

  const teardownAllRelayPeers = useCallback(() => {
    for (const relayPeer of relayPeersRef.current.values()) {
      disconnectRelayPeerNodes(relayPeer);
    }
    relayPeersRef.current.clear();
  }, []);

  const teardownScreenAudioPeer = useCallback((peerId: string) => {
    const screenPeer = screenAudioPeersRef.current.get(peerId);
    if (!screenPeer) return;
    disconnectScreenAudioPeer(screenPeer);
    screenAudioPeersRef.current.delete(peerId);
  }, []);

  const teardownAllScreenAudioPeers = useCallback(() => {
    for (const screenPeer of screenAudioPeersRef.current.values()) {
      disconnectScreenAudioPeer(screenPeer);
    }
    screenAudioPeersRef.current.clear();
  }, []);

  const evaluateVoiceTransport = useCallback(() => {
    if (!voiceActiveRef.current || !connectedRef.current) {
      relaySendActiveRef.current = false;
      if (voiceTransportRef.current !== "idle") {
        voiceTransportRef.current = "idle";
        setVoiceTransport("idle");
      }
      return;
    }

    const entries = Array.from(peersMapRef.current.values());
    if (entries.length === 0) {
      relaySendActiveRef.current = false;
      if (voiceTransportRef.current !== "idle") {
        voiceTransportRef.current = "idle";
        setVoiceTransport("idle");
      }
      return;
    }

    const now = Date.now();
    let allConnected = true;
    let needsRelay = false;

    for (const entry of entries) {
      if (isIceConnected(entry.pc)) {
        continue;
      }
      allConnected = false;
      const state = entry.pc.iceConnectionState;
      const checkStart = Math.max(voiceStartedAtRef.current, entry.createdAt);
      if (
        state === "failed" ||
        state === "disconnected" ||
        now - checkStart >= RELAY_FALLBACK_DELAY_MS
      ) {
        needsRelay = true;
      }
    }

    const nextTransport: VoiceTransport = needsRelay
      ? "relay"
      : allConnected
        ? "p2p"
        : "connecting";

    relaySendActiveRef.current = nextTransport === "relay";
    if (voiceTransportRef.current !== nextTransport) {
      voiceTransportRef.current = nextTransport;
      setVoiceTransport(nextTransport);
    }
  }, []);

  // Periodic transport evaluation while voice is active (handles 5.5s fallback timeout)
  useEffect(() => {
    evaluateVoiceTransport();
    if (!voiceActive || !connected) return;
    const timer = setInterval(() => {
      evaluateVoiceTransport();
    }, RELAY_CHECK_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [voiceActive, connected, peers, evaluateVoiceTransport]);

  const teardownRemoteVoice = useCallback((entry: PeerConnectionEntry) => {
    if (!entry.remoteVoice) return;
    const { audioEl, sourceNode, gainNode, analyserNode } = entry.remoteVoice;
    try {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
    } catch {
      // Ignore cleanup errors
    }
    try {
      sourceNode.disconnect();
      gainNode.disconnect();
      analyserNode.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    entry.remoteVoice = null;
  }, []);

  const attachRemoteVoice = useCallback(
    (entry: PeerConnectionEntry, stream: MediaStream) => {
      // If we already attached this exact stream, just refresh gain
      if (entry.remoteVoice && entry.remoteVoice.streamId === stream.id) {
        updateAllRemoteGains();
        return;
      }

      teardownRemoteVoice(entry);

      const ctx = ensureAudioContext();

      const audioEl = document.createElement("audio") as SinkableAudioElement;
      audioEl.srcObject = stream;
      audioEl.autoplay = true;
      audioEl.style.display = "none";
      audioEl.setAttribute("playsinline", "true");
      document.body.appendChild(audioEl);

      const sinkId = useSettingsStore.getState().selectedSpeakerId;
      if (sinkId && typeof audioEl.setSinkId === "function") {
        try {
          void audioEl.setSinkId(sinkId).catch(() => {});
        } catch {
          // Ignore unsupported setSinkId errors
        }
      }

      const sourceNode = ctx.createMediaStreamSource(stream);
      const gainNode = ctx.createGain();
      const analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 256;

      sourceNode.connect(gainNode);
      sourceNode.connect(analyserNode);

      const pipeline: RemoteVoicePipeline = {
        streamId: stream.id,
        stream,
        audioEl,
        sourceNode,
        gainNode,
        analyserNode,
        gainConnected: false,
      };

      const targetGain = computeGainForPeer(entry.peerId);
      applyRemoteVoiceOutput(pipeline, targetGain, ctx);
      audioEl.play().catch(() => {});

      entry.remoteVoice = pipeline;
    },
    [computeGainForPeer, ensureAudioContext, teardownRemoteVoice, updateAllRemoteGains]
  );

  const removeRemoteScreenStream = useCallback((peerId: string) => {
    setRemoteScreenStreams((prev) => {
      if (!prev[peerId]) return prev;
      const next = { ...prev };
      delete next[peerId];
      return next;
    });
  }, []);

  const removeRemoteNativeScreen = useCallback((peerId: string) => {
    setRemoteNativeScreens((prev) => {
      if (!prev[peerId]) return prev;
      const next = { ...prev };
      delete next[peerId];
      return next;
    });
  }, []);

  const closePeerConnection = useCallback(
    (peerId: string) => {
      const entry = peersMapRef.current.get(peerId);
      if (!entry) return;

      teardownRemoteVoice(entry);
      teardownRelayPeer(peerId);
      teardownScreenAudioPeer(peerId);
      entry.remoteScreenStream = null;
      entry.remoteScreenStreamId = null;
      try {
        entry.pc.onicecandidate = null;
        entry.pc.ontrack = null;
        entry.pc.onnegotiationneeded = null;
        entry.pc.oniceconnectionstatechange = null;
        entry.pc.onsignalingstatechange = null;
        entry.pc.close();
      } catch {
        // Ignore close errors
      }
      peersMapRef.current.delete(peerId);
      removeRemoteScreenStream(peerId);
      removeRemoteNativeScreen(peerId);
      evaluateVoiceTransport();
    },
    [
      evaluateVoiceTransport,
      removeRemoteNativeScreen,
      removeRemoteScreenStream,
      teardownRelayPeer,
      teardownRemoteVoice,
      teardownScreenAudioPeer,
    ]
  );

  const getOrCreatePeer = useCallback(
    (remotePeerId: string): PeerConnectionEntry | null => {
      const myId = useRoomStore.getState().selfPeerId;
      if (!myId || myId === remotePeerId) return null;

      const existing = peersMapRef.current.get(remotePeerId);
      if (existing) return existing;

      // Deterministic glare avoidance: lexicographically smaller ID is impolite offerer
      const isOfferer = myId < remotePeerId;
      const polite = !isOfferer;

      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

      const entry: PeerConnectionEntry = {
        peerId: remotePeerId,
        pc,
        createdAt: Date.now(),
        polite,
        makingOffer: false,
        needsNegotiation: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        iceRestartCount: 0,
        pendingIce: [],
        micSender: null,
        screenSenders: [],
        remoteVoice: null,
        remoteScreenStream: null,
        remoteScreenStreamId: null,
      };

      peersMapRef.current.set(remotePeerId, entry);

      const runNegotiation = async () => {
        if (entry.makingOffer || pc.signalingState !== "stable") {
          entry.needsNegotiation = true;
          return;
        }
        try {
          entry.makingOffer = true;
          entry.needsNegotiation = false;
          await pc.setLocalDescription();
          if (pc.localDescription) {
            roomSocket.sendRtcSignal(remotePeerId, "offer", {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            });
          }
        } catch {
          // Negotiation errors can happen during simultaneous teardown
        } finally {
          entry.makingOffer = false;
        }
      };

      // Keepalive data channel created by the offerer ensures negotiation runs
      // immediately even before either side enables mic/screen.
      if (isOfferer) {
        try {
          pc.createDataChannel("velvetsync-ctl");
        } catch {
          // Ignore
        }
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          roomSocket.sendRtcSignal(
            remotePeerId,
            "ice",
            event.candidate.toJSON()
          );
        }
      };

      pc.onnegotiationneeded = () => {
        void runNegotiation();
      };

      pc.onsignalingstatechange = () => {
        if (
          pc.signalingState === "stable" &&
          entry.needsNegotiation &&
          !entry.makingOffer
        ) {
          void runNegotiation();
        }
      };

      pc.ontrack = (event) => {
        const track = event.track;
        const stream = event.streams[0] ?? new MediaStream([track]);

        const addTrackUnique = (
          target: MediaStream,
          incoming: MediaStreamTrack
        ) => {
          if (!target.getTracks().some((t) => t.id === incoming.id)) {
            target.addTrack(incoming);
          }
        };

        const emitScreenStream = () => {
          if (!entry.remoteScreenStream) return;
          const freshStream = new MediaStream(
            entry.remoteScreenStream.getTracks()
          );
          setRemoteScreenStreams((prev) => ({
            ...prev,
            [remotePeerId]: {
              peerId: remotePeerId,
              nickname: getPeerNickname(remotePeerId),
              stream: freshStream,
            },
          }));
        };

        if (track.kind === "video") {
          // Video track always belongs to a screen share stream.
          // If this stream's audio arrived earlier and was attached to voice,
          // move its audio tracks into remoteScreenStream and tear down remoteVoice.
          const movedAudioTracks: MediaStreamTrack[] = [];
          if (entry.remoteVoice && entry.remoteVoice.streamId === stream.id) {
            movedAudioTracks.push(...entry.remoteVoice.stream.getAudioTracks());
            teardownRemoteVoice(entry);
          }

          if (
            !entry.remoteScreenStream ||
            entry.remoteScreenStreamId !== stream.id
          ) {
            entry.remoteScreenStream = new MediaStream();
          }
          entry.remoteScreenStreamId = stream.id;

          addTrackUnique(entry.remoteScreenStream, track);
          for (const audioTrack of stream.getAudioTracks()) {
            addTrackUnique(entry.remoteScreenStream, audioTrack);
          }
          for (const audioTrack of movedAudioTracks) {
            addTrackUnique(entry.remoteScreenStream, audioTrack);
          }

          emitScreenStream();

          const handleScreenEnded = () => {
            if (entry.remoteScreenStreamId === stream.id) {
              entry.remoteScreenStreamId = null;
              entry.remoteScreenStream = null;
            }
            removeRemoteScreenStream(remotePeerId);
          };

          track.onended = handleScreenEnded;
          stream.onremovetrack = (ev) => {
            if (ev.track.kind === "video" || stream.getVideoTracks().length === 0) {
              handleScreenEnded();
            }
          };
          return;
        }

        if (track.kind === "audio") {
          const isScreenAudio =
            stream.getVideoTracks().length > 0 ||
            entry.remoteScreenStreamId === stream.id;

          if (isScreenAudio) {
            if (
              !entry.remoteScreenStream ||
              (entry.remoteScreenStreamId &&
                entry.remoteScreenStreamId !== stream.id)
            ) {
              entry.remoteScreenStream = new MediaStream();
            }
            entry.remoteScreenStreamId = stream.id;

            addTrackUnique(entry.remoteScreenStream, track);
            for (const videoTrack of stream.getVideoTracks()) {
              addTrackUnique(entry.remoteScreenStream, videoTrack);
            }

            emitScreenStream();

            track.onended = () => {
              if (!entry.remoteScreenStream) return;
              try {
                entry.remoteScreenStream.removeTrack(track);
              } catch {
                // Ignore
              }
              if (entry.remoteScreenStream.getVideoTracks().length > 0) {
                emitScreenStream();
              }
            };
            return;
          }

          attachRemoteVoice(entry, stream);

          track.onended = () => {
            if (entry.remoteVoice && entry.remoteVoice.streamId === stream.id) {
              teardownRemoteVoice(entry);
            }
          };
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (isIceConnected(pc)) {
          entry.iceRestartCount = 0;
        } else if (
          pc.iceConnectionState === "failed" &&
          entry.iceRestartCount < MAX_ICE_RESTART_RETRIES
        ) {
          entry.iceRestartCount += 1;
          try {
            pc.restartIce();
          } catch {
            // Ignore
          }
        }
        evaluateVoiceTransport();
      };

      // Attach existing local microphone stream if voice is already active
      const micStream = localMicStreamRef.current;
      if (micStream) {
        const audioTrack = micStream.getAudioTracks()[0];
        if (audioTrack) {
          entry.micSender = pc.addTrack(audioTrack, micStream);
          void applyMicAudioEncoding(entry.micSender);
        }
      }

      // Attach existing local screen share stream if screen sharing is active
      const screenStream = localScreenStreamRef.current;
      const screenOpts = screenOptionsRef.current;
      if (screenStream) {
        for (const track of screenStream.getTracks()) {
          const sender = pc.addTrack(track, screenStream);
          entry.screenSenders.push(sender);
          if (track.kind === "video" && screenOpts) {
            void applyScreenVideoEncoding(sender, screenOpts);
          }
        }
      }

      return entry;
    },
    [
      attachRemoteVoice,
      evaluateVoiceTransport,
      removeRemoteScreenStream,
      teardownRemoteVoice,
    ]
  );

  // Sync PeerConnections with current room peers list (with clean teardown on room switch)
  useEffect(() => {
    if (!connected || !selfPeerId) {
      prevRoomIdRef.current = "";
      for (const peerId of Array.from(peersMapRef.current.keys())) {
        closePeerConnection(peerId);
      }
      setRemoteScreenStreams({});
      setRemoteNativeScreens({});
      teardownAllScreenAudioPeers();
      return;
    }

    if (prevRoomIdRef.current && prevRoomIdRef.current !== roomId) {
      for (const peerId of Array.from(peersMapRef.current.keys())) {
        closePeerConnection(peerId);
      }
      setRemoteScreenStreams({});
      setRemoteNativeScreens({});
      teardownAllScreenAudioPeers();
    }
    prevRoomIdRef.current = roomId;

    const activePeerIds = new Set(
      peers.filter((p) => p.peer_id !== selfPeerId).map((p) => p.peer_id)
    );

    // Close connections for peers who left
    for (const peerId of Array.from(peersMapRef.current.keys())) {
      if (!activePeerIds.has(peerId)) {
        closePeerConnection(peerId);
      }
    }

    // Create connections for new peers (attaching mic/screen tracks immediately if active)
    for (const peerId of activePeerIds) {
      const entry = getOrCreatePeer(peerId);
      if (entry && localMicStreamRef.current && !entry.micSender) {
        const audioTrack = localMicStreamRef.current.getAudioTracks()[0];
        if (audioTrack) {
          entry.micSender = entry.pc.addTrack(
            audioTrack,
            localMicStreamRef.current
          );
          void applyMicAudioEncoding(entry.micSender);
        }
      }
    }

    // Keep nicknames up-to-date in remoteScreenStreams
    setRemoteScreenStreams((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const peerId of Object.keys(next)) {
        const nick = getPeerNickname(peerId);
        if (next[peerId].nickname !== nick) {
          next[peerId] = { ...next[peerId], nickname: nick };
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    // Prune remoteNativeScreens for peers who left or stopped screen sharing, and keep nicknames fresh
    const peersById = new Map(peers.map((p) => [p.peer_id, p]));
    const now = Date.now();
    setRemoteNativeScreens((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const peerId of Object.keys(next)) {
        const peer = peersById.get(peerId);
        if (
          !peer ||
          (!peer.screen_sharing && now - next[peerId].updatedAt > 1200)
        ) {
          delete next[peerId];
          changed = true;
          continue;
        }
        if (next[peerId].nickname !== peer.nickname) {
          next[peerId] = { ...next[peerId], nickname: peer.nickname };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    connected,
    roomId,
    selfPeerId,
    peers,
    closePeerConnection,
    getOrCreatePeer,
    teardownAllScreenAudioPeers,
  ]);

  // Periodically clear stale native screen frames (>5s without updates or after peer turned off sharing)
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const peersById = new Map(
        useRoomStore.getState().peers.map((p) => [p.peer_id, p])
      );
      setRemoteNativeScreens((prev) => {
        const keys = Object.keys(prev);
        if (keys.length === 0) return prev;
        let changed = false;
        const next = { ...prev };
        for (const peerId of keys) {
          const frame = next[peerId];
          const peer = peersById.get(peerId);
          if (
            !peer ||
            now - frame.updatedAt > 5000 ||
            (!peer.screen_sharing && now - frame.updatedAt > 1200)
          ) {
            delete next[peerId];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => {
      clearInterval(timer);
    };
  }, []);

  // Subscribe to incoming WebRTC signaling messages
  useEffect(() => {
    const handleSignal = async (msg: RtcSignalMessage) => {
      const entry = getOrCreatePeer(msg.from_peer_id);
      if (!entry) return;
      const { pc } = entry;

      let parsed: unknown = msg.payload;
      if (typeof parsed === "string") {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          return;
        }
      }

      try {
        if (msg.signal_type === "offer" || msg.signal_type === "answer") {
          const description = parsed as RTCSessionDescriptionInit;

          const readyForOffer =
            !entry.makingOffer &&
            (pc.signalingState === "stable" ||
              entry.isSettingRemoteAnswerPending);
          const offerCollision =
            description.type === "offer" && !readyForOffer;

          entry.ignoreOffer = !entry.polite && offerCollision;
          if (entry.ignoreOffer) {
            return;
          }

          entry.isSettingRemoteAnswerPending = description.type === "answer";
          await pc.setRemoteDescription(description);
          entry.isSettingRemoteAnswerPending = false;

          // Flush queued ICE candidates now that remoteDescription is set
          if (entry.pendingIce.length > 0) {
            const queued = entry.pendingIce.splice(0);
            for (const candidate of queued) {
              try {
                await pc.addIceCandidate(candidate);
              } catch {
                // Ignore stale ICE candidates
              }
            }
          }

          if (description.type === "offer") {
            await pc.setLocalDescription();
            if (pc.localDescription) {
              roomSocket.sendRtcSignal(msg.from_peer_id, "answer", {
                type: pc.localDescription.type,
                sdp: pc.localDescription.sdp,
              });
            }
          }
        } else if (msg.signal_type === "ice") {
          const candidate = parsed as RTCIceCandidateInit;
          if (!pc.remoteDescription) {
            entry.pendingIce.push(candidate);
          } else {
            try {
              await pc.addIceCandidate(candidate);
            } catch {
              if (!entry.ignoreOffer) {
                // Ignore benign ICE errors
              }
            }
          }
        }
      } catch {
        // Recover cleanly from race conditions during disconnect/renegotiation
      }
    };

    return roomSocket.subscribeRtcSignal((msg) => {
      void handleSignal(msg);
    });
  }, [getOrCreatePeer]);

  // Subscribe to incoming WebSocket PCM voice relay packets
  useEffect(() => {
    const handleVoiceAudio = (msg: VoiceAudioMessage) => {
      const myId = useRoomStore.getState().selfPeerId;
      if (!msg.from_peer_id || msg.from_peer_id === myId) return;

      // Prevent double audio if direct WebRTC P2P is already connected for this peer
      const entry = peersMapRef.current.get(msg.from_peer_id);
      if (entry && isIceConnected(entry.pc)) {
        return;
      }

      const targetGain = computeGainForPeer(msg.from_peer_id);
      const existingPeerAudio = relayPeersRef.current.get(msg.from_peer_id);
      if (targetGain <= 0) {
        if (existingPeerAudio) {
          existingPeerAudio.gainNode.gain.value = 0;
        }
        return;
      }

      const samples = base64LEToFloat32(msg.pcm_b64);
      if (!samples || samples.length === 0) return;

      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      ensureVoiceWorkletLoaded(ctx);

      const studioMode = useSettingsStore.getState().voiceStudioMode;
      let peerAudio = existingPeerAudio;
      if (
        !peerAudio ||
        peerAudio.gainNode.context !== ctx ||
        peerAudio.studioMode !== studioMode
      ) {
        const prevNextPlayTime =
          peerAudio && peerAudio.gainNode.context === ctx
            ? peerAudio.nextPlayTime
            : 0;
        if (peerAudio) {
          disconnectRelayPeerNodes(peerAudio);
        }
        peerAudio = createRelayPeerAudio(ctx, targetGain, studioMode);
        peerAudio.nextPlayTime = prevNextPlayTime;
        relayPeersRef.current.set(msg.from_peer_id, peerAudio);
      } else {
        peerAudio.gainNode.gain.value = targetGain;
        if (!peerAudio.workletNode && voiceWorkletStateMap.get(ctx) === "ready") {
          try {
            const wn = new AudioWorkletNode(ctx, VOICE_WORKLET_PROCESSOR_NAME, {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [1],
            });
            wn.connect(peerAudio.inputNode);
            peerAudio.workletNode = wn;
          } catch {
            // Keep BufferSource fallback
          }
        }
      }

      const sampleRate =
        Number.isFinite(msg.sample_rate) &&
        msg.sample_rate >= 8000 &&
        msg.sample_rate <= 96000
          ? Math.round(msg.sample_rate)
          : RELAY_SAMPLE_RATE;

      try {
        if (peerAudio.workletNode) {
          peerAudio.workletNode.port.postMessage(
            { samples, sampleRate },
            [samples.buffer]
          );
        } else {
          // Smooth fallback without applyEdgeFade and with jitter tolerance
          const buffer = ctx.createBuffer(1, samples.length, sampleRate);
          buffer.getChannelData(0).set(samples);

          const now = ctx.currentTime;
          if (
            peerAudio.nextPlayTime < now - 0.02 ||
            peerAudio.nextPlayTime > now + 0.45
          ) {
            peerAudio.nextPlayTime = now + 0.06;
          }

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(peerAudio.inputNode);
          source.start(peerAudio.nextPlayTime);
          peerAudio.nextPlayTime += buffer.duration;
        }
      } catch {
        // Ignore transient AudioWorklet / AudioBuffer errors
      }
    };

    return roomSocket.subscribeVoiceAudio(handleVoiceAudio);
  }, [computeGainForPeer, ensureAudioContext, voiceStudioMode]);

  // Subscribe to incoming native / relayed screen frames
  useEffect(() => {
    const handleScreenFrame = (msg: ScreenFrameMessage) => {
      const myId = useRoomStore.getState().selfPeerId;
      if (!msg.from_peer_id || msg.from_peer_id === myId || !msg.data_b64) {
        return;
      }
      const dataUrl = msg.data_b64.startsWith("data:")
        ? msg.data_b64
        : `data:image/jpeg;base64,${msg.data_b64}`;
      const width = Number.isFinite(msg.width) && msg.width > 0 ? msg.width : 1280;
      const height =
        Number.isFinite(msg.height) && msg.height > 0 ? msg.height : 720;

      setRemoteNativeScreens((prev) => ({
        ...prev,
        [msg.from_peer_id]: {
          peerId: msg.from_peer_id,
          nickname: getPeerNickname(msg.from_peer_id),
          dataUrl,
          width,
          height,
          updatedAt: Date.now(),
        },
      }));
    };

    return roomSocket.subscribeScreenFrame(handleScreenFrame);
  }, []);

  // Subscribe to incoming native screen share PCM audio
  useEffect(() => {
    const handleScreenAudio = (msg: ScreenAudioMessage) => {
      const myId = useRoomStore.getState().selfPeerId;
      if (!msg.from_peer_id || msg.from_peer_id === myId || !msg.pcm_b64) {
        return;
      }

      const targetGain = computeScreenAudioGain();
      const existing = screenAudioPeersRef.current.get(msg.from_peer_id);
      if (targetGain <= 0) {
        if (existing) {
          existing.gainNode.gain.value = 0;
        }
        return;
      }

      const samples = base64LEToFloat32(msg.pcm_b64);
      if (!samples || samples.length === 0) return;

      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      ensureVoiceWorkletLoaded(ctx);

      let screenPeer = existing;
      if (!screenPeer || screenPeer.gainNode.context !== ctx) {
        if (screenPeer) {
          disconnectScreenAudioPeer(screenPeer);
        }
        const gainNode = ctx.createGain();
        gainNode.gain.value = targetGain;
        gainNode.connect(ctx.destination);

        let workletNode: AudioWorkletNode | null = null;
        if (voiceWorkletStateMap.get(ctx) === "ready") {
          try {
            workletNode = new AudioWorkletNode(
              ctx,
              VOICE_WORKLET_PROCESSOR_NAME,
              {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [1],
              }
            );
            workletNode.connect(gainNode);
          } catch {
            workletNode = null;
          }
        }

        screenPeer = { workletNode, gainNode, nextPlayTime: 0 };
        screenAudioPeersRef.current.set(msg.from_peer_id, screenPeer);
      } else {
        screenPeer.gainNode.gain.setTargetAtTime(
          targetGain,
          ctx.currentTime,
          0.04
        );
        if (
          !screenPeer.workletNode &&
          voiceWorkletStateMap.get(ctx) === "ready"
        ) {
          try {
            const wn = new AudioWorkletNode(ctx, VOICE_WORKLET_PROCESSOR_NAME, {
              numberOfInputs: 0,
              numberOfOutputs: 1,
              outputChannelCount: [1],
            });
            wn.connect(screenPeer.gainNode);
            screenPeer.workletNode = wn;
          } catch {
            // Keep BufferSource fallback
          }
        }
      }

      const sampleRate =
        Number.isFinite(msg.sample_rate) &&
        msg.sample_rate >= 8000 &&
        msg.sample_rate <= 96000
          ? Math.round(msg.sample_rate)
          : 48000;

      try {
        if (screenPeer.workletNode) {
          screenPeer.workletNode.port.postMessage(
            { samples, sampleRate },
            [samples.buffer]
          );
        } else {
          const buffer = ctx.createBuffer(1, samples.length, sampleRate);
          buffer.getChannelData(0).set(samples);

          const now = ctx.currentTime;
          if (
            screenPeer.nextPlayTime < now - 0.02 ||
            screenPeer.nextPlayTime > now + 0.45
          ) {
            screenPeer.nextPlayTime = now + 0.06;
          }

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(screenPeer.gainNode);
          source.start(screenPeer.nextPlayTime);
          screenPeer.nextPlayTime += buffer.duration;
        }
      } catch {
        // Ignore transient AudioBuffer decode/schedule errors
      }
    };

    return roomSocket.subscribeScreenAudio(handleScreenAudio);
  }, [computeScreenAudioGain, ensureAudioContext]);

  const stopSpeakingDetector = useCallback(() => {
    if (speakingIntervalRef.current !== null) {
      clearInterval(speakingIntervalRef.current);
      speakingIntervalRef.current = null;
    }
    if (localRelayProcessorRef.current) {
      localRelayProcessorRef.current.onaudioprocess = null;
    }
    try {
      localSourceRef.current?.disconnect();
      localMicGainRef.current?.disconnect();
      localAnalyserRef.current?.disconnect();
      localRelayProcessorRef.current?.disconnect();
      localRelaySilentGainRef.current?.disconnect();
    } catch {
      // Ignore
    }
    localSourceRef.current = null;
    localMicGainRef.current = null;
    localAnalyserRef.current = null;
    localRelayProcessorRef.current = null;
    localRelaySilentGainRef.current = null;

    if (micLevelRef.current !== 0) {
      micLevelRef.current = 0;
      setLocalMicLevel(0);
    }

    if (speakingStateRef.current) {
      speakingStateRef.current = false;
      updateScreenAudioDucking();
      broadcastVoiceState({ speaking: false });
    }
  }, [broadcastVoiceState, updateScreenAudioDucking]);

  const startSpeakingDetector = useCallback(
    (stream: MediaStream) => {
      stopSpeakingDetector();

      const ctx = ensureAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const micGain = ctx.createGain();
      micGain.gain.value = Math.max(
        0,
        Math.min(2, useSettingsStore.getState().micInputGain / 100)
      );
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(micGain);
      micGain.connect(analyser);

      // Lightweight ScriptProcessorNode for WebSocket PCM relay fallback (active only when relay is needed)
      const processor = ctx.createScriptProcessor(RELAY_BUFFER_SIZE, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;
      micGain.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      processor.onaudioprocess = (event) => {
        if (!relaySendActiveRef.current) return;
        const settings = useSettingsStore.getState();
        if (settings.micMuted || settings.deafened) return;

        const input = event.inputBuffer.getChannelData(0);
        // Apply soft analog tanh limiting on mic input so even 150-200% gain stays loud without crackling
        const limitedInput = new Float32Array(input.length);
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) {
          const s = Math.tanh(input[i]);
          limitedInput[i] = s;
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / limitedInput.length);
        const now = Date.now();
        const gateRms = noiseGateToRms(settings.noiseGateThreshold);

        if (rms > gateRms) {
          relayVadLastSpokeAtRef.current = now;
        } else if (now - relayVadLastSpokeAtRef.current > RELAY_VAD_HANGOVER_MS) {
          return;
        }

        const int16 = downsampleToInt16LE(limitedInput, ctx.sampleRate, RELAY_SAMPLE_RATE);
        if (int16.length === 0) return;
        const b64 = int16ToBase64LE(int16);
        roomSocket.sendVoiceAudio(b64, RELAY_SAMPLE_RATE);
      };

      localSourceRef.current = source;
      localMicGainRef.current = micGain;
      localAnalyserRef.current = analyser;
      localRelayProcessorRef.current = processor;
      localRelaySilentGainRef.current = silentGain;

      const data = new Float32Array(analyser.fftSize);

      speakingIntervalRef.current = setInterval(() => {
        const settings = useSettingsStore.getState();
        if (settings.micMuted || settings.deafened) {
          if (micLevelRef.current !== 0) {
            micLevelRef.current = 0;
            setLocalMicLevel(0);
          }
          if (speakingStateRef.current) {
            speakingStateRef.current = false;
            updateScreenAudioDucking();
            broadcastVoiceState({ speaking: false });
          }
          return;
        }

        analyser.getFloatTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          sumSq += data[i] * data[i];
        }
        const rms = Math.sqrt(sumSq / data.length);
        const now = Date.now();

        // Smooth live microphone level (0..100) for UI mic test meter
        const rawLevel = Math.min(
          100,
          Math.round(Math.pow(Math.min(1, rms * 5), 0.75) * 100)
        );
        const prevLevel = micLevelRef.current;
        const smoothedLevel =
          rawLevel >= prevLevel
            ? rawLevel
            : Math.round(prevLevel * 0.65 + rawLevel * 0.35);
        if (smoothedLevel !== prevLevel) {
          micLevelRef.current = smoothedLevel;
          setLocalMicLevel(smoothedLevel);
        }

        const speakingThreshold = noiseGateToRms(settings.noiseGateThreshold);
        if (rms >= speakingThreshold) {
          lastSpokeAtRef.current = now;
          if (!speakingStateRef.current) {
            speakingStateRef.current = true;
            updateScreenAudioDucking();
            broadcastVoiceState({ speaking: true });
          }
        } else if (
          speakingStateRef.current &&
          now - lastSpokeAtRef.current >= SPEAKING_HOLD_MS
        ) {
          speakingStateRef.current = false;
          updateScreenAudioDucking();
          broadcastVoiceState({ speaking: false });
        }
      }, SPEAKING_POLL_MS);
    },
    [
      broadcastVoiceState,
      ensureAudioContext,
      stopSpeakingDetector,
      updateScreenAudioDucking,
    ]
  );

  const captureMicStream = useCallback(async (deviceId: string): Promise<MediaStream> => {
    const settings = useSettingsStore.getState();
    const baseAudio: MediaTrackConstraints = {
      sampleRate: 48000,
      channelCount: 1,
      echoCancellation: settings.voiceEchoCancellation,
      noiseSuppression: settings.voiceNoiseSuppression,
      autoGainControl: settings.voiceAutoGain,
    };

    if (deviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { ...baseAudio, deviceId: { exact: deviceId } },
          video: false,
        });
      } catch {
        // Fallback to default device if saved deviceId is unplugged
      }
    }

    return navigator.mediaDevices.getUserMedia({
      audio: baseAudio,
      video: false,
    });
  }, []);

  const refreshAudioDevices = useCallback(async (requestPermission = false) => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      let devices = await navigator.mediaDevices.enumerateDevices();
      const needsPermission =
        requestPermission &&
        !localMicStreamRef.current &&
        devices.filter((d) => d.kind === "audioinput").every((d) => !d.label);

      if (needsPermission && navigator.mediaDevices.getUserMedia) {
        try {
          const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
          tmp.getTracks().forEach((t) => t.stop());
          devices = await navigator.mediaDevices.enumerateDevices();
        } catch {
          // User denied mic permission or no mic present; fall back to enumerated list
        }
      }

      setAudioDevices(filterAudioDevices(devices, "audioinput"));
      setSpeakerDevices(filterAudioDevices(devices, "audiooutput"));
    } catch {
      // Ignore permission errors before mic grant
    }
  }, []);

  useEffect(() => {
    void refreshAudioDevices();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices) return;
    const onChange = () => {
      void refreshAudioDevices();
    };
    mediaDevices.addEventListener?.("devicechange", onChange);
    return () => {
      mediaDevices.removeEventListener?.("devicechange", onChange);
    };
  }, [refreshAudioDevices]);

  const startVoice = useCallback(async () => {
    if (localMicStreamRef.current) {
      voiceActiveRef.current = true;
      setVoiceActive(true);
      evaluateVoiceTransport();
      return;
    }

    try {
      const settings = useSettingsStore.getState();
      const stream = await captureMicStream(settings.selectedMicId);
      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error("Микрофон не найден");
      }

      if (settings.pushToTalkEnabled && !settings.micMuted) {
        settings.setMicMuted(true);
      }
      const startMuted = settings.pushToTalkEnabled || settings.micMuted;
      audioTrack.enabled = !startMuted && !settings.deafened;
      localMicStreamRef.current = stream;
      appliedMicConfigRef.current = {
        micId: settings.selectedMicId,
        echoCancellation: settings.voiceEchoCancellation,
        noiseSuppression: settings.voiceNoiseSuppression,
        autoGainControl: settings.voiceAutoGain,
      };
      voiceActiveRef.current = true;
      voiceStartedAtRef.current = Date.now();
      setVoiceActive(true);

      ensureAudioContext();
      startSpeakingDetector(stream);

      const roomState = useRoomStore.getState();
      if (roomState.connected && roomState.selfPeerId) {
        for (const p of roomState.peers) {
          if (p.peer_id !== roomState.selfPeerId) {
            getOrCreatePeer(p.peer_id);
          }
        }
      }

      for (const entry of peersMapRef.current.values()) {
        if (entry.micSender) {
          await entry.micSender.replaceTrack(audioTrack).catch(() => {});
          void applyMicAudioEncoding(entry.micSender);
        } else {
          entry.micSender = entry.pc.addTrack(audioTrack, stream);
          void applyMicAudioEncoding(entry.micSender);
        }
      }

      evaluateVoiceTransport();
      broadcastVoiceState();
      await refreshAudioDevices();
      useRoomStore.getState().pushToast("Голосовой чат подключён", "success");
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Нет доступа к микрофону";
      useRoomStore
        .getState()
        .pushToast(`Ошибка микрофона: ${msg}`, "error");
    }
  }, [
    broadcastVoiceState,
    captureMicStream,
    ensureAudioContext,
    evaluateVoiceTransport,
    getOrCreatePeer,
    refreshAudioDevices,
    startSpeakingDetector,
  ]);

  const stopVoice = useCallback(() => {
    voiceActiveRef.current = false;
    relaySendActiveRef.current = false;
    stopSpeakingDetector();

    const stream = localMicStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      localMicStreamRef.current = null;
    }
    appliedMicConfigRef.current = null;

    for (const entry of peersMapRef.current.values()) {
      if (entry.micSender) {
        try {
          entry.pc.removeTrack(entry.micSender);
        } catch {
          // Ignore
        }
        entry.micSender = null;
      }
    }

    setVoiceActive(false);
    evaluateVoiceTransport();
    broadcastVoiceState({ speaking: false });
  }, [broadcastVoiceState, evaluateVoiceTransport, stopSpeakingDetector]);

  // Switch microphone device or audio processing live if mic settings change while voice is active
  useEffect(() => {
    if (!voiceActive || !localMicStreamRef.current) return;

    const prevCfg = appliedMicConfigRef.current;
    if (
      prevCfg &&
      prevCfg.micId === selectedMicId &&
      prevCfg.echoCancellation === voiceEchoCancellation &&
      prevCfg.noiseSuppression === voiceNoiseSuppression &&
      prevCfg.autoGainControl === voiceAutoGain
    ) {
      return;
    }

    let cancelled = false;
    const switchMic = async () => {
      try {
        const newStream = await captureMicStream(selectedMicId);
        if (cancelled) {
          newStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const newTrack = newStream.getAudioTracks()[0];
        if (!newTrack) {
          newStream.getTracks().forEach((t) => t.stop());
          return;
        }

        const settings = useSettingsStore.getState();
        newTrack.enabled = !settings.micMuted && !settings.deafened;

        const oldStream = localMicStreamRef.current;
        localMicStreamRef.current = newStream;
        appliedMicConfigRef.current = {
          micId: selectedMicId,
          echoCancellation: voiceEchoCancellation,
          noiseSuppression: voiceNoiseSuppression,
          autoGainControl: voiceAutoGain,
        };

        for (const entry of peersMapRef.current.values()) {
          if (entry.micSender) {
            await entry.micSender.replaceTrack(newTrack).catch(() => {});
            void applyMicAudioEncoding(entry.micSender);
          } else {
            entry.micSender = entry.pc.addTrack(newTrack, newStream);
            void applyMicAudioEncoding(entry.micSender);
          }
        }

        startSpeakingDetector(newStream);
        oldStream?.getTracks().forEach((t) => t.stop());
      } catch {
        // Keep previous mic if switching fails
      }
    };

    void switchMic();
    return () => {
      cancelled = true;
    };
  }, [
    selectedMicId,
    voiceEchoCancellation,
    voiceNoiseSuppression,
    voiceAutoGain,
    voiceActive,
    captureMicStream,
    startSpeakingDetector,
  ]);

  // Sync mic track enabled state when micMuted or deafened changes
  useEffect(() => {
    const stream = localMicStreamRef.current;
    if (stream) {
      const enabled = !micMuted && !deafened;
      for (const track of stream.getAudioTracks()) {
        track.enabled = enabled;
      }
    }
    if (connected) {
      broadcastVoiceState({ muted: micMuted, deafened });
    }
  }, [micMuted, deafened, connected, broadcastVoiceState]);

  const toggleMic = useCallback(() => {
    const settings = useSettingsStore.getState();
    const nextMuted = !settings.micMuted;
    settings.setMicMuted(nextMuted);
    if (!nextMuted && settings.deafened) {
      settings.setDeafened(false);
    }
  }, []);

  const toggleDeafen = useCallback(() => {
    const settings = useSettingsStore.getState();
    settings.setDeafened(!settings.deafened);
  }, []);

  // Keep mic muted by default whenever Push-to-Talk is enabled while voice is active
  useEffect(() => {
    if (pushToTalkEnabled && voiceActive) {
      const settings = useSettingsStore.getState();
      if (!settings.micMuted) {
        settings.setMicMuted(true);
      }
    }
  }, [pushToTalkEnabled, voiceActive]);

  // Global hotkeys (Ctrl+M mic mute, Ctrl+D deafen) & Push-to-Talk key hold
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const isModifierKeyCode = (code: string): boolean =>
      code.startsWith("Control") ||
      code.startsWith("Alt") ||
      code.startsWith("Meta") ||
      code.startsWith("Shift");

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;

      // Global shortcuts: Ctrl+M (mic mute), Ctrl+D (deafen)
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.repeat
      ) {
        if (event.code === "KeyM") {
          event.preventDefault();
          toggleMic();
          return;
        }
        if (event.code === "KeyD") {
          event.preventDefault();
          toggleDeafen();
          return;
        }
      }

      // Push-to-Talk: unmute while holding pushToTalkKey
      if (
        pushToTalkEnabled &&
        voiceActiveRef.current &&
        event.code === pushToTalkKey &&
        !event.repeat
      ) {
        if (
          !isModifierKeyCode(pushToTalkKey) &&
          (event.ctrlKey || event.altKey || event.metaKey)
        ) {
          return;
        }
        const settings = useSettingsStore.getState();
        if (settings.micMuted) {
          settings.setMicMuted(false);
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (!pushToTalkEnabled || !voiceActiveRef.current) return;
      if (event.code !== pushToTalkKey) return;
      const settings = useSettingsStore.getState();
      if (!settings.micMuted) {
        settings.setMicMuted(true);
      }
    };

    const onWindowBlur = () => {
      if (!pushToTalkEnabled || !voiceActiveRef.current) return;
      const settings = useSettingsStore.getState();
      if (!settings.micMuted) {
        settings.setMicMuted(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [pushToTalkEnabled, pushToTalkKey, toggleMic, toggleDeafen]);

  const stopBrowserScreenRelay = useCallback(() => {
    if (browserRelayTimerRef.current !== null) {
      clearInterval(browserRelayTimerRef.current);
      browserRelayTimerRef.current = null;
    }
    if (browserRelayVideoRef.current) {
      try {
        browserRelayVideoRef.current.pause();
        browserRelayVideoRef.current.srcObject = null;
      } catch {
        // Ignore cleanup errors
      }
      browserRelayVideoRef.current = null;
    }
    browserRelayCanvasRef.current = null;
  }, []);

  const startBrowserScreenRelay = useCallback(
    (stream: MediaStream) => {
      stopBrowserScreenRelay();

      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      video.play().catch(() => {});

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      browserRelayVideoRef.current = video;
      browserRelayCanvasRef.current = canvas;

      const intervalMs = Math.max(
        40,
        Math.round(1000 / BROWSER_SCREEN_RELAY_FPS)
      );

      browserRelayTimerRef.current = setInterval(() => {
        if (localScreenStreamRef.current !== stream) return;
        if (!ctx || video.readyState < 2) return;

        const roomState = useRoomStore.getState();
        if (!roomState.connected || !roomState.selfPeerId) return;
        const otherPeers = roomState.peers.filter(
          (p) => p.peer_id !== roomState.selfPeerId
        );
        if (otherPeers.length === 0) return;

        // Only relay JPEG frames over WebSocket when at least one peer lacks P2P ICE connectivity
        const needsRelay = otherPeers.some((p) => {
          const entry = peersMapRef.current.get(p.peer_id);
          return !entry || !isIceConnected(entry.pc);
        });
        if (!needsRelay) return;

        if (roomSocket.getBufferedAmount() > SCREEN_WS_MAX_BUFFERED_BYTES) {
          return;
        }

        const srcW = video.videoWidth;
        const srcH = video.videoHeight;
        if (srcW <= 0 || srcH <= 0) return;

        const scale = Math.min(
          1,
          BROWSER_SCREEN_RELAY_MAX_WIDTH / srcW,
          BROWSER_SCREEN_RELAY_MAX_HEIGHT / srcH
        );
        const targetW = Math.max(2, Math.round(srcW * scale));
        const targetH = Math.max(2, Math.round(srcH * scale));

        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }

        try {
          ctx.drawImage(video, 0, 0, targetW, targetH);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
          const commaIdx = dataUrl.indexOf(",");
          if (commaIdx < 0) return;
          const b64 = dataUrl.slice(commaIdx + 1);
          if (b64) {
            roomSocket.sendScreenFrame(b64, targetW, targetH);
          }
        } catch {
          // Ignore transient canvas capture errors
        }
      }, intervalMs);
    },
    [stopBrowserScreenRelay]
  );

  const stopScreenShare = useCallback(() => {
    stopBrowserScreenRelay();

    if (nativeUnlistenFrameRef.current) {
      try {
        nativeUnlistenFrameRef.current();
      } catch {
        // Ignore unlisten errors
      }
      nativeUnlistenFrameRef.current = null;
    }
    if (nativeUnlistenAudioRef.current) {
      try {
        nativeUnlistenAudioRef.current();
      } catch {
        // Ignore unlisten errors
      }
      nativeUnlistenAudioRef.current = null;
    }
    if (nativeScreenActiveRef.current) {
      nativeScreenActiveRef.current = false;
      if (isTauriRuntime()) {
        void invoke("stop_native_screen_share").catch(() => {});
      }
    }

    const stream = localScreenStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      localScreenStreamRef.current = null;
    }
    screenOptionsRef.current = null;
    screenSharingRef.current = false;

    for (const entry of peersMapRef.current.values()) {
      if (entry.screenSenders.length > 0) {
        for (const sender of entry.screenSenders) {
          try {
            entry.pc.removeTrack(sender);
          } catch {
            // Ignore
          }
        }
        entry.screenSenders = [];
      }
    }

    setLocalNativeScreenFrame(null);
    setLocalScreenStream(null);
    setScreenSharing(false);
    broadcastVoiceState({ screenSharing: false });
  }, [broadcastVoiceState, stopBrowserScreenRelay]);

  const startScreenShare = useCallback(
    async (options: ScreenShareOptions) => {
      if (localScreenStreamRef.current || nativeScreenActiveRef.current) {
        stopScreenShare();
      }

      // Native Tauri screen capture path (works reliably for all users without black screens)
      if (!options.useBrowserPicker && options.sourceId && isTauriRuntime()) {
        let unlistenFrame: UnlistenFn | null = null;
        let unlistenAudio: UnlistenFn | null = null;
        try {
          const currentServerUrl = useRoomStore.getState().serverUrl || "";
          const isCloudRelay =
            !currentServerUrl.includes("127.0.0.1") &&
            !currentServerUrl.includes("localhost");
          const isVkCloud = currentServerUrl.includes("89-208-199-117.sslip.io");
          const effectiveMaxWidth = isVkCloud
            ? Math.min(options.width, 2560)
            : isCloudRelay
              ? Math.min(options.width, 1280)
              : options.width;
          const effectiveQuality = isVkCloud
            ? Math.min(options.quality ?? 85, 90)
            : isCloudRelay
              ? Math.min(options.quality ?? 64, 65)
              : (options.quality ?? 84);
          const effectiveFps = isVkCloud
            ? Math.min(options.fps, 60)
            : isCloudRelay
              ? Math.min(options.fps, 30)
              : options.fps;
          const CLOUD_FRAME_INTERVAL_MS = isVkCloud
            ? effectiveMaxWidth > 1920 && options.fps > 30
              ? 33
              : options.fps >= 45
                ? 16
                : 33
            : 42;
          const CLOUD_MAX_BUFFERED_BYTES = isVkCloud ? 1_200_000 : 48_000;
          const LOCAL_PREVIEW_INTERVAL_MS = 75;
          let lastCloudFrameSentAt = 0;
          let lastLocalPreviewAt = 0;

          unlistenFrame = await listen<NativeScreenFramePayload>(
            "native-screen-frame",
            (event) => {
              const payload = event.payload;
              if (!payload?.data_b64) return;
              const now = Date.now();
              const width =
                Number.isFinite(payload.width) && payload.width > 0
                  ? payload.width
                  : effectiveMaxWidth;
              const height =
                Number.isFinite(payload.height) && payload.height > 0
                  ? payload.height
                  : options.height;

              // Throttle streamer's local preview updates to ~13 FPS (75ms) to keep UI buttery smooth
              // while viewers receive full 30-60 FPS stream frames.
              if (now - lastLocalPreviewAt >= LOCAL_PREVIEW_INTERVAL_MS) {
                lastLocalPreviewAt = now;
                const dataUrl = payload.data_b64.startsWith("data:")
                  ? payload.data_b64
                  : `data:image/jpeg;base64,${payload.data_b64}`;
                const roomState = useRoomStore.getState();
                setLocalNativeScreenFrame({
                  peerId: roomState.selfPeerId || "self",
                  nickname: roomState.nickname || "Вы",
                  dataUrl,
                  width,
                  height,
                  updatedAt: now,
                });
              }

              // Backpressure guard: on cloud relay, throttle socket sends and enforce buffer ceiling
              // so the WebSocket never overflows or disconnects.
              if (isCloudRelay) {
                if (
                  now - lastCloudFrameSentAt >= CLOUD_FRAME_INTERVAL_MS &&
                  roomSocket.getBufferedAmount() < CLOUD_MAX_BUFFERED_BYTES
                ) {
                  lastCloudFrameSentAt = now;
                  roomSocket.sendScreenFrame(payload.data_b64, width, height);
                }
              } else if (
                roomSocket.getBufferedAmount() <= NATIVE_SCREEN_MAX_BUFFERED_BYTES
              ) {
                roomSocket.sendScreenFrame(payload.data_b64, width, height);
              }
            }
          );

          unlistenAudio = await listen<NativeScreenAudioPayload>(
            "native-screen-audio",
            (event) => {
              const payload = event.payload;
              if (!payload?.pcm_b64) return;
              const maxAudioBuffered = isCloudRelay
                ? CLOUD_MAX_BUFFERED_BYTES
                : SCREEN_WS_MAX_BUFFERED_BYTES;
              if (roomSocket.getBufferedAmount() < maxAudioBuffered) {
                roomSocket.sendScreenAudio(
                  payload.pcm_b64,
                  payload.sample_rate
                );
              }
            }
          );

          nativeUnlistenFrameRef.current = unlistenFrame;
          nativeUnlistenAudioRef.current = unlistenAudio;

          await invoke("start_native_screen_share", {
            sourceId: options.sourceId,
            sourceType: options.sourceType ?? "monitor",
            maxWidth: effectiveMaxWidth,
            fps: effectiveFps,
            quality: effectiveQuality,
            includeAudio: options.includeAudio,
          });

          nativeScreenActiveRef.current = true;
          screenOptionsRef.current = options;
          screenSharingRef.current = true;
          setScreenSharing(true);
          broadcastVoiceState({ screenSharing: true });
          useRoomStore
            .getState()
            .pushToast("Демонстрация экрана запущена", "success");
          return;
        } catch (err) {
          if (unlistenFrame) {
            try {
              unlistenFrame();
            } catch {
              // Ignore
            }
          }
          if (unlistenAudio) {
            try {
              unlistenAudio();
            } catch {
              // Ignore
            }
          }
          nativeUnlistenFrameRef.current = null;
          nativeUnlistenAudioRef.current = null;
          nativeScreenActiveRef.current = false;
          setLocalNativeScreenFrame(null);
          const msg =
            err instanceof Error
              ? err.message
              : typeof err === "string"
                ? err
                : "Не удалось запустить нативный захват экрана";
          useRoomStore.getState().pushToast(msg, "error");
          return;
        }
      }

      const isAbortCancel = (err: unknown): boolean =>
        err instanceof DOMException && err.name === "AbortError";

      try {
        let displayStream: MediaStream;
        let fellBackToNoAudio = false;

        // 3-step bulletproof getDisplayMedia fallback for Windows WebView2 / browsers
        const step1Constraints = {
          video: {
            width: { ideal: options.width },
            height: { ideal: options.height },
            frameRate: { ideal: options.fps, max: options.fps },
          },
          audio: options.includeAudio ? true : false,
          ...(options.includeAudio ? { systemAudio: "include" } : {}),
        } as DisplayMediaStreamOptions;

        try {
          displayStream =
            await navigator.mediaDevices.getDisplayMedia(step1Constraints);
        } catch (step1Err) {
          if (isAbortCancel(step1Err)) {
            throw step1Err;
          }
          try {
            displayStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: options.includeAudio,
            });
          } catch (step2Err) {
            if (isAbortCancel(step2Err) || !options.includeAudio) {
              throw step2Err;
            }
            displayStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: false,
            });
            fellBackToNoAudio = true;
          }
        }

        const videoTrack = displayStream.getVideoTracks()[0];
        if (!videoTrack) {
          displayStream.getTracks().forEach((t) => t.stop());
          throw new Error("Видеопоток экрана недоступен");
        }

        if (fellBackToNoAudio) {
          useRoomStore
            .getState()
            .pushToast(
              "Захват системного звука не поддерживается — экран запущен без звука",
              "warning"
            );
        } else if (
          options.includeAudio &&
          displayStream.getAudioTracks().length === 0
        ) {
          useRoomStore
            .getState()
            .pushToast(
              "Звук экрана не захвачен: выберите «Весь экран» и поставьте галочку «Поделиться системным звуком»",
              "warning"
            );
        }

        if ("contentHint" in videoTrack) {
          videoTrack.contentHint = options.fps >= 45 ? "motion" : "detail";
        }

        videoTrack.onended = () => {
          stopScreenShare();
        };

        // Ensure PeerConnections exist for ALL remote peers before attaching tracks
        const roomState = useRoomStore.getState();
        if (roomState.connected && roomState.selfPeerId) {
          for (const p of roomState.peers) {
            if (p.peer_id !== roomState.selfPeerId) {
              getOrCreatePeer(p.peer_id);
            }
          }
        }

        localScreenStreamRef.current = displayStream;
        screenOptionsRef.current = options;
        screenSharingRef.current = true;
        setLocalScreenStream(displayStream);
        setScreenSharing(true);

        for (const entry of peersMapRef.current.values()) {
          if (entry.screenSenders.length > 0) continue;
          for (const track of displayStream.getTracks()) {
            const sender = entry.pc.addTrack(track, displayStream);
            entry.screenSenders.push(sender);
            if (track.kind === "video") {
              void applyScreenVideoEncoding(sender, options);
            }
          }
        }

        // Start automatic 15 FPS 720p JPEG canvas relay fallback whenever WebRTC P2P is not connected
        startBrowserScreenRelay(displayStream);

        broadcastVoiceState({ screenSharing: true });
        useRoomStore
          .getState()
          .pushToast("Демонстрация экрана запущена", "success");
      } catch (err) {
        if (isAbortCancel(err)) {
          return;
        }
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          const msgLower = (err.message || "").toLowerCase();
          if (msgLower.includes("cancel")) {
            return;
          }
          useRoomStore
            .getState()
            .pushToast(
              `Доступ к демонстрации экрана отклонён (${err.message || "NotAllowedError"}). Разрешите захват экрана или выберите окно.`,
              "error"
            );
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : "Не удалось запустить демонстрацию экрана";
        useRoomStore.getState().pushToast(msg, "error");
      }
    },
    [
      broadcastVoiceState,
      getOrCreatePeer,
      startBrowserScreenRelay,
      stopScreenShare,
    ]
  );

  // Full cleanup when leaving room or unmounting
  useEffect(() => {
    if (!connected) {
      stopVoice();
      stopScreenShare();
      teardownAllRelayPeers();
      teardownAllScreenAudioPeers();
      setRemoteNativeScreens({});
    }
  }, [
    connected,
    stopVoice,
    stopScreenShare,
    teardownAllRelayPeers,
    teardownAllScreenAudioPeers,
  ]);

  useEffect(() => {
    return () => {
      voiceActiveRef.current = false;
      relaySendActiveRef.current = false;
      stopSpeakingDetector();
      stopBrowserScreenRelay();
      teardownAllRelayPeers();
      teardownAllScreenAudioPeers();
      if (nativeUnlistenFrameRef.current) {
        try {
          nativeUnlistenFrameRef.current();
        } catch {
          // Ignore
        }
        nativeUnlistenFrameRef.current = null;
      }
      if (nativeUnlistenAudioRef.current) {
        try {
          nativeUnlistenAudioRef.current();
        } catch {
          // Ignore
        }
        nativeUnlistenAudioRef.current = null;
      }
      if (nativeScreenActiveRef.current) {
        nativeScreenActiveRef.current = false;
        if (isTauriRuntime()) {
          void invoke("stop_native_screen_share").catch(() => {});
        }
      }
      if (localMicStreamRef.current) {
        localMicStreamRef.current.getTracks().forEach((t) => t.stop());
        localMicStreamRef.current = null;
      }
      if (localScreenStreamRef.current) {
        localScreenStreamRef.current.getTracks().forEach((t) => t.stop());
        localScreenStreamRef.current = null;
      }
      for (const peerId of Array.from(peersMapRef.current.keys())) {
        closePeerConnection(peerId);
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [
    closePeerConnection,
    stopBrowserScreenRelay,
    stopSpeakingDetector,
    teardownAllRelayPeers,
    teardownAllScreenAudioPeers,
  ]);

  return {
    voiceActive,
    voiceTransport,
    localMicLevel,
    startVoice,
    stopVoice,
    toggleMic,
    toggleDeafen,
    screenSharing,
    localScreenStream,
    remoteScreenStreams,
    localNativeScreenFrame,
    remoteNativeScreens,
    startScreenShare,
    stopScreenShare,
    audioDevices,
    speakerDevices,
    refreshAudioDevices,
  };
}
