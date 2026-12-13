import React, { useState } from "react";
import {
  HeadphoneOff,
  MicOff,
  Monitor,
  MoreVertical,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useSettingsStore } from "../store/settingsStore";
import type { PeerInfo } from "../types/protocol";
import { UserVolumeMenu } from "./UserVolumeMenu";

interface ContextMenuState {
  peer: PeerInfo;
  x: number;
  y: number;
}

export const VoicePanel: React.FC = () => {
  const peers = useRoomStore((s) => s.peers);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);

  const peerVolumes = useSettingsStore((s) => s.peerVolumes);
  const peerMuted = useSettingsStore((s) => s.peerMuted);
  const setPeerVolume = useSettingsStore((s) => s.setPeerVolume);
  const togglePeerMute = useSettingsStore((s) => s.togglePeerMute);
  const resetPeerVolume = useSettingsStore((s) => s.resetPeerVolume);

  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  const openMenuForPeer = (
    e: React.MouseEvent,
    peer: PeerInfo,
    fromButton = false
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (peer.peer_id === selfPeerId) return;
    if (fromButton && menu?.peer.peer_id === peer.peer_id) {
      setMenu(null);
      return;
    }
    let posX = e.clientX;
    let posY = e.clientY;
    if (fromButton && (!posX || !posY)) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      posX = rect.left;
      posY = rect.bottom + 6;
    }
    setMenu({ peer, x: posX, y: posY });
  };

  const activePeer = menu
    ? peers.find((p) => p.peer_id === menu.peer.peer_id) ?? menu.peer
    : null;

  return (
    <div className="flex flex-col border-b border-white/[0.07] max-h-[42%]">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.06]">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
          <Users className="w-3.5 h-3.5 accent-text" />
          <span>Участники и голос</span>
        </div>
        <span className="px-2 py-0.5 rounded-full text-[11px] font-mono accent-pill">
          {peers.length}
        </span>
      </div>

      {/* Participant List */}
      <div className="overflow-y-auto px-2.5 py-2 space-y-1">
        {peers.map((peer) => {
          const isSelf = peer.peer_id === selfPeerId;
          const vol = peerVolumes[peer.peer_id] ?? 100;
          const isLocallyMuted = Boolean(peerMuted[peer.peer_id]);
          const showVolumePill = !isSelf && (isLocallyMuted || vol !== 100);
          const initials = (peer.nickname || "?").slice(0, 2).toUpperCase();

          const openProfile = () => {
            window.dispatchEvent(
              new CustomEvent("velvetsync:open-profile", {
                detail: { username: peer.nickname },
              })
            );
          };

          return (
            <div
              key={peer.peer_id}
              onClick={openProfile}
              onContextMenu={(e) => openMenuForPeer(e, peer)}
              title={
                isSelf
                  ? "ЛКМ — открыть свой профиль"
                  : "ЛКМ — открыть профиль · ПКМ — настроить громкость (0–200%)"
              }
              className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-2xl transition-all duration-150 select-none cursor-pointer ${
                isSelf
                  ? "bg-white/[0.03] hover:bg-white/[0.06]"
                  : "hover:bg-white/[0.06]"
              }`}
            >
              {/* Avatar with speaking ring & optional photo */}
              <div
                className={`relative w-8 h-8 rounded-full overflow-hidden flex items-center justify-center text-[11px] font-bold text-white shrink-0 transition-shadow ${
                  peer.speaking
                    ? "animate-speaking ring-2 ring-[#22C55E]"
                    : "ring-1 ring-white/15"
                }`}
                style={{ backgroundColor: peer.avatar_color || "#FF4D4D" }}
              >
                {peer.avatar_url ? (
                  <img
                    src={peer.avatar_url}
                    alt={peer.nickname}
                    className="w-full h-full object-cover rounded-full"
                  />
                ) : (
                  initials
                )}
                {peer.speaking && (
                  <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#22C55E] ring-2 ring-[#14161B]" />
                )}
              </div>

              {/* Name, custom status & badges */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-zinc-100 truncate">
                    {peer.nickname}
                  </span>
                  {isSelf && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-white/10 text-zinc-300 shrink-0">
                      Вы
                    </span>
                  )}
                </div>

                {peer.status_text && (
                  <div className="text-[10px] text-zinc-400 truncate leading-tight mt-0.5">
                    {peer.status_text}
                  </div>
                )}

                {(peer.screen_sharing || showVolumePill) && (
                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                    {peer.screen_sharing && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-wide accent-pill">
                        <Monitor className="w-2.5 h-2.5" />
                        ЭКРАН
                      </span>
                    )}
                    {showVolumePill && (
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono ${
                          isLocallyMuted
                            ? "bg-[#FF4D4D]/15 text-[#FF8585]"
                            : vol > 100
                            ? "bg-[#F5A623]/15 text-[#F5A623]"
                            : "bg-white/10 text-zinc-300"
                        }`}
                      >
                        {isLocallyMuted ? (
                          <>
                            <VolumeX className="w-2.5 h-2.5" />
                            <span>Заглушен</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-2.5 h-2.5" />
                            <span>{vol}%</span>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Right Status Icons & Context Button */}
              <div className="flex items-center gap-1 shrink-0">
                {peer.muted && (
                  <span
                    className="p-1 rounded-lg bg-[#FF4D4D]/15 text-[#FF6B6B]"
                    title="Микрофон выключен"
                  >
                    <MicOff className="w-3.5 h-3.5" />
                  </span>
                )}
                {peer.deafened && (
                  <span
                    className="p-1 rounded-lg bg-[#FF4D4D]/15 text-[#FF6B6B]"
                    title="Звук отключён"
                  >
                    <HeadphoneOff className="w-3.5 h-3.5" />
                  </span>
                )}
                {!isSelf && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => openMenuForPeer(e, peer, true)}
                    className={`p-1 rounded-lg transition-all ${
                      menu?.peer.peer_id === peer.peer_id
                        ? "text-white bg-white/15 opacity-100"
                        : "text-zinc-400 opacity-75 group-hover:opacity-100 hover:text-white hover:bg-white/10"
                    }`}
                    title="Настроить громкость"
                    aria-label={`Громкость ${peer.nickname}`}
                  >
                    <MoreVertical className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Subtle hint */}
      {peers.length > 1 && (
        <div className="px-3.5 py-1.5 text-[10px] text-zinc-500 border-t border-white/[0.04]">
          ЛКМ — профиль · ПКМ — громкость (0–200%)
        </div>
      )}

      {/* Floating Right-Click Context Menu */}
      {menu && activePeer && (
        <UserVolumeMenu
          peer={activePeer}
          x={menu.x}
          y={menu.y}
          volume={peerVolumes[activePeer.peer_id] ?? 100}
          muted={Boolean(peerMuted[activePeer.peer_id])}
          onVolumeChange={(v) => setPeerVolume(activePeer.peer_id, v)}
          onToggleMute={() => togglePeerMute(activePeer.peer_id)}
          onReset={() => resetPeerVolume(activePeer.peer_id)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
};
