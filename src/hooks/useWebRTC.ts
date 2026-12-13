import { useCallback, useEffect, useRef, useState } from "react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import type { RemoteScreenStream, ScreenShareOptions } from "../types/protocol";
import { roomSocket, type RtcSignalMessage } from "./useRoomSocket";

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
const SPEAKING_RMS_THRESHOLD = 0.02;
const SPEAKING_HOLD_MS = 280;
const SPEAKING_POLL_MS = 60;

interface RemoteVoicePipeline {
  streamId: string;
  stream: MediaStream;
  audioEl: HTMLAudioElement;
  sourceNode: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  analyserNode: AnalyserNode;
}

interface PeerConnectionEntry {
  peerId: string;
  pc: RTCPeerConnection;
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
  remoteScreenStreamId: string | null;
}

export interface UseWebRTCReturn {
  voiceActive: boolean;
  localMicLevel: number;
  startVoice: () => Promise<void>;
  stopVoice: () => void;
  toggleMic: () => void;
  toggleDeafen: () => void;
  screenSharing: boolean;
  localScreenStream: MediaStream | null;
  remoteScreenStreams: Record<string, RemoteScreenStream>;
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

  const [voiceActive, setVoiceActive] = useState(false);
  const [localMicLevel, setLocalMicLevel] = useState(0);
  const [screenSharing, setScreenSharing] = useState(false);
  const [localScreenStream, setLocalScreenStream] =
    useState<MediaStream | null>(null);
  const [remoteScreenStreams, setRemoteScreenStreams] = useState<
    Record<string, RemoteScreenStream>
  >({});
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [speakerDevices, setSpeakerDevices] = useState<MediaDeviceInfo[]>([]);

  const peersMapRef = useRef<Map<string, PeerConnectionEntry>>(new Map());
  const prevRoomIdRef = useRef<string>("");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const localMicStreamRef = useRef<MediaStream | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const screenOptionsRef = useRef<ScreenShareOptions | null>(null);

  // Local speaking detection refs
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const localSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const speakingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null
  );
  const speakingStateRef = useRef(false);
  const micLevelRef = useRef(0);
  const lastSpokeAtRef = useRef(0);
  const screenSharingRef = useRef(false);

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

  const updateAllRemoteGains = useCallback(() => {
    const ctx = audioCtxRef.current;
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    for (const [peerId, entry] of peersMapRef.current.entries()) {
      if (!entry.remoteVoice) continue;
      const targetGain = computeGainForPeer(peerId);
      entry.remoteVoice.gainNode.gain.value = targetGain;
    }
  }, [computeGainForPeer]);

  // Reactively update all remote peer gain nodes when volume/mute/deafen/peers change
  useEffect(() => {
    updateAllRemoteGains();
  }, [peerVolumes, peerMuted, deafened, peers, updateAllRemoteGains]);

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

      // Chromium / WebView2 workaround: remote WebRTC MediaStreamAudioSourceNode
      // only pumps audio frames reliably if the stream is also attached to a muted
      // <audio> element mounted in the DOM.
      const audioEl = document.createElement("audio") as SinkableAudioElement;
      audioEl.srcObject = stream;
      audioEl.muted = true;
      audioEl.volume = 0;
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
      audioEl.play().catch(() => {});

      const sourceNode = ctx.createMediaStreamSource(stream);
      const gainNode = ctx.createGain();
      const analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 256;

      gainNode.gain.value = computeGainForPeer(entry.peerId);

      sourceNode.connect(gainNode);
      gainNode.connect(ctx.destination);
      sourceNode.connect(analyserNode);

      entry.remoteVoice = {
        streamId: stream.id,
        stream,
        audioEl,
        sourceNode,
        gainNode,
        analyserNode,
      };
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

  const closePeerConnection = useCallback(
    (peerId: string) => {
      const entry = peersMapRef.current.get(peerId);
      if (!entry) return;

      teardownRemoteVoice(entry);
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
    },
    [removeRemoteScreenStream, teardownRemoteVoice]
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

        if (track.kind === "video") {
          // Video track always belongs to a screen share stream.
          // If this stream's audio arrived earlier and was attached to voice, detach it from voice.
          if (entry.remoteVoice && entry.remoteVoice.streamId === stream.id) {
            teardownRemoteVoice(entry);
          }
          entry.remoteScreenStreamId = stream.id;

          setRemoteScreenStreams((prev) => ({
            ...prev,
            [remotePeerId]: {
              peerId: remotePeerId,
              nickname: getPeerNickname(remotePeerId),
              stream,
            },
          }));

          const handleScreenEnded = () => {
            if (entry.remoteScreenStreamId === stream.id) {
              entry.remoteScreenStreamId = null;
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
            // Update remoteScreenStreams so UI picks up the stream with audio track
            setRemoteScreenStreams((prev) => {
              const current = prev[remotePeerId];
              if (!current) return prev;
              return {
                ...prev,
                [remotePeerId]: {
                  ...current,
                  stream,
                },
              };
            });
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
        if (
          pc.iceConnectionState === "connected" ||
          pc.iceConnectionState === "completed"
        ) {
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
      };

      // Attach existing local microphone stream if voice is already active
      const micStream = localMicStreamRef.current;
      if (micStream) {
        const audioTrack = micStream.getAudioTracks()[0];
        if (audioTrack) {
          entry.micSender = pc.addTrack(audioTrack, micStream);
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
    [attachRemoteVoice, removeRemoteScreenStream, teardownRemoteVoice]
  );

  // Sync PeerConnections with current room peers list (with clean teardown on room switch)
  useEffect(() => {
    if (!connected || !selfPeerId) {
      prevRoomIdRef.current = "";
      for (const peerId of Array.from(peersMapRef.current.keys())) {
        closePeerConnection(peerId);
      }
      setRemoteScreenStreams({});
      return;
    }

    if (prevRoomIdRef.current && prevRoomIdRef.current !== roomId) {
      for (const peerId of Array.from(peersMapRef.current.keys())) {
        closePeerConnection(peerId);
      }
      setRemoteScreenStreams({});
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
  }, [connected, roomId, selfPeerId, peers, closePeerConnection, getOrCreatePeer]);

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

  const stopSpeakingDetector = useCallback(() => {
    if (speakingIntervalRef.current !== null) {
      clearInterval(speakingIntervalRef.current);
      speakingIntervalRef.current = null;
    }
    try {
      localSourceRef.current?.disconnect();
      localAnalyserRef.current?.disconnect();
    } catch {
      // Ignore
    }
    localSourceRef.current = null;
    localAnalyserRef.current = null;

    if (micLevelRef.current !== 0) {
      micLevelRef.current = 0;
      setLocalMicLevel(0);
    }

    if (speakingStateRef.current) {
      speakingStateRef.current = false;
      broadcastVoiceState({ speaking: false });
    }
  }, [broadcastVoiceState]);

  const startSpeakingDetector = useCallback(
    (stream: MediaStream) => {
      stopSpeakingDetector();

      const ctx = ensureAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      localSourceRef.current = source;
      localAnalyserRef.current = analyser;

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

        if (rms >= SPEAKING_RMS_THRESHOLD) {
          lastSpokeAtRef.current = now;
          if (!speakingStateRef.current) {
            speakingStateRef.current = true;
            broadcastVoiceState({ speaking: true });
          }
        } else if (
          speakingStateRef.current &&
          now - lastSpokeAtRef.current >= SPEAKING_HOLD_MS
        ) {
          speakingStateRef.current = false;
          broadcastVoiceState({ speaking: false });
        }
      }, SPEAKING_POLL_MS);
    },
    [broadcastVoiceState, ensureAudioContext, stopSpeakingDetector]
  );

  const captureMicStream = useCallback(async (deviceId: string): Promise<MediaStream> => {
    const baseAudio: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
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
      setVoiceActive(true);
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

      audioTrack.enabled = !settings.micMuted && !settings.deafened;
      localMicStreamRef.current = stream;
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
        } else {
          entry.micSender = entry.pc.addTrack(audioTrack, stream);
        }
      }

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
    getOrCreatePeer,
    refreshAudioDevices,
    startSpeakingDetector,
  ]);

  const stopVoice = useCallback(() => {
    stopSpeakingDetector();

    const stream = localMicStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      localMicStreamRef.current = null;
    }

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
    broadcastVoiceState({ speaking: false });
  }, [broadcastVoiceState, stopSpeakingDetector]);

  // Switch microphone device live if selectedMicId changes while voice is active
  useEffect(() => {
    if (!voiceActive || !localMicStreamRef.current) return;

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

        for (const entry of peersMapRef.current.values()) {
          if (entry.micSender) {
            await entry.micSender.replaceTrack(newTrack).catch(() => {});
          } else {
            entry.micSender = entry.pc.addTrack(newTrack, newStream);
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
  }, [selectedMicId, voiceActive, captureMicStream, startSpeakingDetector]);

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

  const stopScreenShare = useCallback(() => {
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

    setLocalScreenStream(null);
    setScreenSharing(false);
    broadcastVoiceState({ screenSharing: false });
  }, [broadcastVoiceState]);

  const startScreenShare = useCallback(
    async (options: ScreenShareOptions) => {
      if (localScreenStreamRef.current) {
        stopScreenShare();
      }

      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: options.width },
            height: { ideal: options.height },
            frameRate: { ideal: options.fps, max: options.fps },
          },
          audio: options.includeAudio
            ? {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
              }
            : false,
        });

        const videoTrack = displayStream.getVideoTracks()[0];
        if (!videoTrack) {
          displayStream.getTracks().forEach((t) => t.stop());
          throw new Error("Видеопоток экрана недоступен");
        }

        if ("contentHint" in videoTrack) {
          videoTrack.contentHint = options.fps >= 45 ? "motion" : "detail";
        }

        videoTrack.onended = () => {
          stopScreenShare();
        };

        localScreenStreamRef.current = displayStream;
        screenOptionsRef.current = options;
        screenSharingRef.current = true;
        setLocalScreenStream(displayStream);
        setScreenSharing(true);

        for (const entry of peersMapRef.current.values()) {
          for (const track of displayStream.getTracks()) {
            const sender = entry.pc.addTrack(track, displayStream);
            entry.screenSenders.push(sender);
            if (track.kind === "video") {
              void applyScreenVideoEncoding(sender, options);
            }
          }
        }

        broadcastVoiceState({ screenSharing: true });
        useRoomStore.getState().pushToast("Демонстрация экрана запущена", "success");
      } catch (err) {
        // User cancelling screen picker throws AbortError / NotAllowedError
        if (
          err instanceof DOMException &&
          (err.name === "AbortError" || err.name === "NotAllowedError")
        ) {
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : "Не удалось запустить демонстрацию экрана";
        useRoomStore.getState().pushToast(msg, "error");
      }
    },
    [broadcastVoiceState, stopScreenShare]
  );

  // Full cleanup when leaving room or unmounting
  useEffect(() => {
    if (!connected) {
      stopVoice();
      stopScreenShare();
    }
  }, [connected, stopVoice, stopScreenShare]);

  useEffect(() => {
    return () => {
      stopSpeakingDetector();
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
  }, [closePeerConnection, stopSpeakingDetector]);

  return {
    voiceActive,
    localMicLevel,
    startVoice,
    stopVoice,
    toggleMic,
    toggleDeafen,
    screenSharing,
    localScreenStream,
    remoteScreenStreams,
    startScreenShare,
    stopScreenShare,
    audioDevices,
    speakerDevices,
    refreshAudioDevices,
  };
}
