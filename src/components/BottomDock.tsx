import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  Bell,
  Check,
  Copy,
  HeadphoneOff,
  Headphones,
  LogOut,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Volume2,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import { playUiSound } from "../hooks/useUiSounds";
import type { UseWebRTCReturn } from "../hooks/useWebRTC";

interface BottomDockProps {
  webrtc: UseWebRTCReturn;
  onOpenScreenShare: () => void;
  onLeaveRoom: () => void;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  webrtc,
  onOpenScreenShare,
  onLeaveRoom,
}) => {
  const roomId = useRoomStore((s) => s.roomId);
  const serverUrl = useRoomStore((s) => s.serverUrl);
  const localServerInfo = useRoomStore((s) => s.localServerInfo);
  const pushToast = useRoomStore((s) => s.pushToast);

  const micMuted = useSettingsStore((s) => s.micMuted);
  const deafened = useSettingsStore((s) => s.deafened);
  const selectedMicId = useSettingsStore((s) => s.selectedMicId);
  const setSelectedMicId = useSettingsStore((s) => s.setSelectedMicId);
  const selectedSpeakerId = useSettingsStore((s) => s.selectedSpeakerId);
  const setSelectedSpeakerId = useSettingsStore((s) => s.setSelectedSpeakerId);
  const soundEffectsEnabled = useSettingsStore((s) => s.soundEffectsEnabled);
  const setSoundEffectsEnabled = useSettingsStore(
    (s) => s.setSoundEffectsEnabled
  );
  const pushToTalkEnabled = useSettingsStore(
    (s) =>
      Boolean(
        (s as typeof s & { pushToTalkEnabled?: boolean }).pushToTalkEnabled
      )
  );
  const setPushToTalkEnabled = useSettingsStore(
    (s) =>
      (s as typeof s & { setPushToTalkEnabled?: (b: boolean) => void })
        .setPushToTalkEnabled
  );

  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [refreshingDevices, setRefreshingDevices] = useState(false);
  const audioPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!audioMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        audioPopoverRef.current &&
        !audioPopoverRef.current.contains(e.target as Node)
      ) {
        setAudioMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [audioMenuOpen]);

  const handleRefreshDevices = async () => {
    setRefreshingDevices(true);
    try {
      await webrtc.refreshAudioDevices(true);
    } finally {
      setRefreshingDevices(false);
    }
  };

  const handleCopyInvite = async () => {
    const shareUrl =
      localServerInfo?.running && localServerInfo.local_ips.length > 0
        ? `ws://${localServerInfo.local_ips[0]}:${localServerInfo.port}/ws`
        : serverUrl;
    const inviteText = `VelvetSync · Комната: ${roomId} · Сервер: ${shareUrl}`;
    try {
      await navigator.clipboard.writeText(inviteText);
      setCopiedInvite(true);
      pushToast("Приглашение скопировано в буфер обмена", "success");
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      pushToast("Не удалось скопировать приглашение", "warning");
    }
  };

  const micLevel = Math.min(100, Math.max(0, Math.round(webrtc.localMicLevel)));
  const voiceTransport = (
    webrtc as UseWebRTCReturn & {
      voiceTransport?: "p2p" | "relay" | "connecting" | "off";
    }
  ).voiceTransport;

  return (
    <div className="shrink-0 flex justify-center pt-1 pb-1">
      <div className="glass-panel rounded-2xl px-3 py-2 flex items-center gap-2 flex-wrap justify-center">
        {/* Voice Join / Leave */}
        <button
          type="button"
          onClick={() =>
            webrtc.voiceActive ? webrtc.stopVoice() : void webrtc.startVoice()
          }
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all border ${
            webrtc.voiceActive
              ? "bg-[#22C55E]/15 border-[#22C55E]/45 text-emerald-200 hover:bg-[#FF4D4D]/20 hover:border-[#FF4D4D]/45 hover:text-red-200"
              : "velvet-btn py-2 px-3.5 rounded-xl"
          }`}
          title={
            webrtc.voiceActive
              ? "Отключиться от голосового чата"
              : "Подключиться к голосовому чату"
          }
        >
          {webrtc.voiceActive ? (
            <>
              <PhoneOff className="w-4 h-4" />
              <span className="hidden sm:inline">В голосе</span>
              {voiceTransport === "p2p" && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#22C55E]/20 border border-[#22C55E]/40 text-emerald-200 leading-none"
                  title="Прямое P2P соединение"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  <span>P2P</span>
                </span>
              )}
              {voiceTransport === "relay" && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#38BDF8]/20 border border-[#38BDF8]/40 text-sky-200 leading-none"
                  title="Голос через сервер (Relay)"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />
                  <span>Сервер</span>
                </span>
              )}
              {voiceTransport === "connecting" && (
                <span
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-400/20 border border-amber-400/40 text-amber-200 leading-none"
                  title="Подключение к голосовому каналу..."
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                  <span>Подкл...</span>
                </span>
              )}
            </>
          ) : (
            <>
              <Phone className="w-4 h-4" />
              <span className="hidden sm:inline">Войти в голос</span>
            </>
          )}
        </button>

        {/* Mic Mute */}
        <button
          type="button"
          onClick={webrtc.toggleMic}
          className={`p-2.5 rounded-xl border transition-all ${
            micMuted || deafened
              ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/45 text-[#FF8585] hover:bg-[#FF4D4D]/30"
              : "bg-white/[0.05] border-white/[0.09] text-zinc-100 hover:bg-white/[0.11]"
          }`}
          title={micMuted ? "Включить микрофон" : "Выключить микрофон"}
        >
          {micMuted || deafened ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
        </button>

        {/* Deafen Toggle */}
        <button
          type="button"
          onClick={webrtc.toggleDeafen}
          className={`p-2.5 rounded-xl border transition-all ${
            deafened
              ? "bg-[#FF4D4D]/20 border-[#FF4D4D]/45 text-[#FF8585] hover:bg-[#FF4D4D]/30"
              : "bg-white/[0.05] border-white/[0.09] text-zinc-100 hover:bg-white/[0.11]"
          }`}
          title={deafened ? "Включить звук" : "Отключить весь звук (Deafen)"}
        >
          {deafened ? (
            <HeadphoneOff className="w-4 h-4" />
          ) : (
            <Headphones className="w-4 h-4" />
          )}
        </button>

        {/* Audio Devices & Sound Settings Popover */}
        <div className="relative" ref={audioPopoverRef}>
          <button
            type="button"
            onClick={() => {
              if (!audioMenuOpen) {
                void handleRefreshDevices();
              }
              setAudioMenuOpen((v) => !v);
            }}
            className={`p-2.5 rounded-xl border transition-all ${
              audioMenuOpen
                ? "accent-pill-active"
                : "bg-white/[0.05] border-white/[0.09] text-zinc-300 hover:text-white hover:bg-white/[0.11]"
            }`}
            title="Настройки микрофона, наушников и звуков UI"
            aria-label="Настройки аудио"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>

          {audioMenuOpen && (
            <div className="absolute bottom-full left-1/2 -translate-x-1/2 sm:left-0 sm:translate-x-0 mb-2.5 w-80 glass-panel glow-border rounded-2xl p-4 space-y-4 z-40 animate-modal-in">
              <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
                <span className="text-xs font-semibold text-white">
                  Настройки аудио
                </span>
                <button
                  type="button"
                  onClick={() => void handleRefreshDevices()}
                  disabled={refreshingDevices}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
                  title="Обновить устройства (с запросом доступа к микрофону)"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
                      refreshingDevices ? "animate-spin" : ""
                    }`}
                  />
                  <span>Обновить</span>
                </button>
              </div>

              {/* Microphone Input */}
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <Mic className="w-3.5 h-3.5 accent-text" />
                  <span>Микрофон (Ввод)</span>
                </label>
                <select
                  value={selectedMicId}
                  onChange={(e) => setSelectedMicId(e.target.value)}
                  className="glass-input py-2 px-3 text-xs rounded-xl bg-[#0F1219]"
                >
                  <option value="">По умолчанию (Системный)</option>
                  {webrtc.audioDevices.map((dev, i) => (
                    <option key={dev.deviceId || i} value={dev.deviceId}>
                      {dev.label || `Микрофон ${i + 1}`}
                    </option>
                  ))}
                </select>

                {/* Real-time Mic Input Level Meter */}
                <div className="pt-1.5 space-y-1">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="inline-flex items-center gap-1 text-zinc-400">
                      <Activity className="w-3 h-3 text-[#22C55E]" />
                      <span>Уровень микрофона</span>
                    </span>
                    <span className="font-mono text-zinc-300">
                      {webrtc.voiceActive
                        ? micMuted || deafened
                          ? "Выкл."
                          : `${micLevel}%`
                        : "Войдите в голос"}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden border border-white/[0.06]">
                    <div
                      className="h-full rounded-full transition-all duration-75"
                      style={{
                        width: `${
                          webrtc.voiceActive && !micMuted && !deafened
                            ? micLevel
                            : 0
                        }%`,
                        background:
                          micLevel > 78
                            ? "linear-gradient(90deg, #22C55E 0%, #F59E0B 65%, #EF4444 100%)"
                            : "linear-gradient(90deg, #22C55E 0%, var(--accent-1) 100%)",
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Speaker / Headphones Output */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                    <Volume2 className="w-3.5 h-3.5 text-[#F5A623]" />
                    <span>Динамики / Наушники (Вывод)</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => playUiSound("test")}
                    className="text-[11px] font-medium accent-text hover:underline transition-colors"
                  >
                    Проверить звук
                  </button>
                </div>
                <select
                  value={selectedSpeakerId}
                  onChange={(e) => setSelectedSpeakerId(e.target.value)}
                  className="glass-input py-2 px-3 text-xs rounded-xl bg-[#0F1219]"
                >
                  <option value="">По умолчанию (Системный)</option>
                  {webrtc.speakerDevices.map((dev, i) => (
                    <option key={dev.deviceId || i} value={dev.deviceId}>
                      {dev.label || `Динамики ${i + 1}`}
                    </option>
                  ))}
                </select>
              </div>

              {/* Push-to-Talk Toggle */}
              <div className="pt-2 border-t border-white/[0.08] space-y-2">
                <button
                  type="button"
                  onClick={() => setPushToTalkEnabled?.(!pushToTalkEnabled)}
                  className="w-full flex items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Radio className="w-3.5 h-3.5 accent-text shrink-0" />
                    <span className="text-xs text-zinc-200 leading-tight">
                      Режим рации (Push-to-Talk, клавиша V)
                    </span>
                  </div>
                  <div
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      pushToTalkEnabled ? "bg-[#22C55E]" : "bg-white/15"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        pushToTalkEnabled ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </div>
                </button>
                <div className="text-[10px] text-zinc-500 font-mono">
                  Ctrl+M — микрофон · Ctrl+D — звук
                </div>
              </div>

              {/* UI Sound Effects Toggle */}
              <button
                type="button"
                onClick={() => setSoundEffectsEnabled(!soundEffectsEnabled)}
                className="w-full flex items-center justify-between gap-2 pt-2 border-t border-white/[0.08] text-left"
              >
                <div className="flex items-center gap-2">
                  <Bell className="w-3.5 h-3.5 text-zinc-400" />
                  <span className="text-xs text-zinc-200">
                    Звуковые эффекты UI
                  </span>
                </div>
                <div
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    soundEffectsEnabled ? "bg-[#22C55E]" : "bg-white/15"
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                      soundEffectsEnabled ? "translate-x-4" : "translate-x-0"
                    }`}
                  />
                </div>
              </button>
            </div>
          )}
        </div>

        {/* Divider */}
        <div className="w-px h-6 bg-white/10 mx-0.5 hidden sm:block" />

        {/* Screen Share Toggle */}
        <button
          type="button"
          onClick={() =>
            webrtc.screenSharing ? webrtc.stopScreenShare() : onOpenScreenShare()
          }
          className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border transition-all ${
            webrtc.screenSharing
              ? "accent-pill-active"
              : "bg-white/[0.05] border-white/[0.09] text-zinc-100 hover:bg-white/[0.11]"
          }`}
          title={
            webrtc.screenSharing
              ? "Остановить демонстрацию экрана"
              : "Начать демонстрацию экрана"
          }
        >
          {webrtc.screenSharing ? (
            <>
              <MonitorOff className="w-4 h-4" />
              <span className="hidden md:inline">Стоп экран</span>
            </>
          ) : (
            <>
              <MonitorUp className="w-4 h-4 text-[#F5A623]" />
              <span className="hidden md:inline">Экран</span>
            </>
          )}
        </button>

        {/* Copy Invite */}
        <button
          type="button"
          onClick={handleCopyInvite}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white/[0.05] border border-white/[0.09] text-zinc-200 hover:bg-white/[0.11] hover:text-white transition-all"
          title="Скопировать код комнаты и адрес сервера"
        >
          {copiedInvite ? (
            <Check className="w-4 h-4 text-[#22C55E]" />
          ) : (
            <Copy className="w-4 h-4 accent-text" />
          )}
          <span className="hidden md:inline">Пригласить</span>
        </button>

        {/* Leave Room */}
        <button
          type="button"
          onClick={onLeaveRoom}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-[#FF4D4D]/15 border border-[#FF4D4D]/35 text-red-200 hover:bg-[#FF4D4D]/30 hover:text-white transition-all"
          title="Покинуть комнату"
        >
          <LogOut className="w-4 h-4" />
          <span className="hidden sm:inline">Выйти</span>
        </button>
      </div>
    </div>
  );
};
