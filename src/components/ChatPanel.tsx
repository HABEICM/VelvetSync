import React, { useEffect, useRef, useState } from "react";
import { MessageSquare, Send, Smile } from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { useRoomSocket } from "../hooks/useRoomSocket";

const EMOJI_CATEGORIES = [
  {
    id: "emotions",
    label: "Эмоции",
    emojis: [
      "😂", "🤣", "😍", "🥰", "😱", "🤯", "😭", "😎",
      "🥹", "😳", "😤", "🤔", "😴", "🥶", "🥵", "🤡",
    ],
  },
  {
    id: "cinema",
    label: "Кино и Еда",
    emojis: [
      "🍿", "🎬", "🎥", "🎞️", "🎧", "🎵", "🎸", "🍕",
      "🍔", "🍣", "☕", "🧋", "🍩", "🍪", "🥤", "🍻",
    ],
  },
  {
    id: "memes",
    label: "Мемы и Жесты",
    emojis: [
      "🔥", "💀", "❤️", "👑", "👏", "🙌", "👍", "👎",
      "👀", "💯", "⚡", "✨", "🎉", "🗿", "🫡", "🤝",
    ],
  },
] as const;

function formatClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  return d.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const ChatPanel: React.FC = () => {
  const chat = useRoomStore((s) => s.chat);
  const peers = useRoomStore((s) => s.peers);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const { sendChat } = useRoomSocket();

  const [draft, setDraft] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiCat, setEmojiCat] =
    useState<(typeof EMOJI_CATEGORIES)[number]["id"]>("emotions");

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const emojiPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat.length]);

  useEffect(() => {
    if (!emojiOpen) return;
    const onDown = (e: MouseEvent) => {
      if (
        emojiPopoverRef.current &&
        !emojiPopoverRef.current.contains(e.target as Node)
      ) {
        setEmojiOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [emojiOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    if (sendChat(text)) {
      setDraft("");
    }
  };

  const handleEmojiPick = (emoji: string, e: React.MouseEvent) => {
    if (e.shiftKey) {
      sendChat(emoji);
      setEmojiOpen(false);
      return;
    }
    setDraft((prev) => `${prev}${emoji}`);
    inputRef.current?.focus();
  };

  const getPeerColor = (senderId: string) => {
    const found = peers.find((p) => p.peer_id === senderId);
    return found?.avatar_color || "#FF4D4D";
  };

  const activeCategory =
    EMOJI_CATEGORIES.find((c) => c.id === emojiCat) ?? EMOJI_CATEGORIES[0];

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.07]">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
          <MessageSquare className="w-3.5 h-3.5 text-[#F5A623]" />
          <span>Чат комнаты</span>
        </div>
        <span className="text-[11px] text-zinc-500 font-mono">
          {chat.length}
        </span>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {chat.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8 text-zinc-500">
            <MessageSquare className="w-7 h-7 mb-2 opacity-30" />
            <p className="text-xs">Пока нет сообщений</p>
            <p className="text-[11px] text-zinc-500/80 mt-0.5">
              Напишите что-нибудь или отправьте эмодзи
            </p>
          </div>
        ) : (
          chat.map((msg) => {
            if (msg.system) {
              return (
                <div key={msg.id} className="flex justify-center my-1">
                  <span className="px-3 py-1 rounded-full text-[11px] text-zinc-300/90 bg-white/[0.045] border border-white/[0.06] text-center">
                    {msg.text}
                  </span>
                </div>
              );
            }

            const isSelf = msg.sender_id === selfPeerId;
            const dotColor = getPeerColor(msg.sender_id);

            return (
              <div
                key={msg.id}
                className={`rounded-2xl px-3 py-2 border transition-colors ${
                  isSelf
                    ? "bg-[#FF4D4D]/12 border-[#FF4D4D]/25 ml-3"
                    : "bg-[#1A1D24] border-white/[0.06] mr-2"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span className="text-xs font-semibold text-zinc-100 truncate">
                      {msg.sender_nickname}
                    </span>
                  </div>
                  <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                    {formatClock(msg.timestamp_ms)}
                  </span>
                </div>
                <p className="text-xs text-zinc-200/95 leading-relaxed break-words whitespace-pre-wrap">
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      {/* Input + Emoji Picker */}
      <form
        onSubmit={handleSubmit}
        className="relative p-3 border-t border-white/[0.07] flex items-center gap-1.5"
      >
        <div className="relative" ref={emojiPopoverRef}>
          <button
            type="button"
            onClick={() => setEmojiOpen((v) => !v)}
            className={`p-2 rounded-xl border transition-colors ${
              emojiOpen
                ? "bg-[#F5A623]/20 border-[#F5A623]/50 text-[#F5A623]"
                : "bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.08]"
            }`}
            title="Эмодзи (Shift+клик — отправить сразу)"
            aria-label="Выбрать эмодзи"
          >
            <Smile className="w-4 h-4" />
          </button>

          {emojiOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-64 glass-panel glow-border rounded-2xl p-2.5 z-40 animate-modal-in">
              {/* Category tabs */}
              <div className="grid grid-cols-3 gap-1 mb-2 p-0.5 rounded-xl bg-black/40 border border-white/[0.07]">
                {EMOJI_CATEGORIES.map((cat) => {
                  const active = cat.id === emojiCat;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setEmojiCat(cat.id)}
                      className={`py-1 px-1 rounded-lg text-[10px] font-semibold truncate transition-colors ${
                        active
                          ? "bg-[#FF4D4D]/25 text-white border border-[#FF4D4D]/40"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {cat.label}
                    </button>
                  );
                })}
              </div>

              {/* Emoji grid */}
              <div className="grid grid-cols-8 gap-1">
                {activeCategory.emojis.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={(e) => handleEmojiPick(emoji, e)}
                    className="h-7 w-7 flex items-center justify-center rounded-lg text-base hover:bg-white/10 hover:scale-115 active:scale-95 transition-transform"
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              <div className="mt-2 pt-1.5 border-t border-white/[0.06] text-[10px] text-zinc-500 text-center">
                Shift + клик — отправить сразу
              </div>
            </div>
          )}
        </div>

        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Сообщение в чат..."
          maxLength={600}
          className="glass-input py-2 px-3 text-xs rounded-2xl flex-1"
        />

        <button
          type="submit"
          disabled={!draft.trim()}
          className="velvet-btn p-2.5 rounded-2xl shrink-0"
          aria-label="Отправить сообщение"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
};
