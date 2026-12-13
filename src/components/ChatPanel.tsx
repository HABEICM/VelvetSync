import React, { useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Check,
  MessageSquare,
  Plus,
  Send,
  Smile,
  Trash2,
  X,
} from "lucide-react";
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
  const polls = useRoomStore((s) => s.polls);
  const peers = useRoomStore((s) => s.peers);
  const selfPeerId = useRoomStore((s) => s.selfPeerId);
  const roomSocketApi = useRoomSocket();
  const { sendChat, sendCreatePoll, sendVotePoll } = roomSocketApi;
  const sendDeleteChatMessage = (
    roomSocketApi as typeof roomSocketApi & {
      sendDeleteChatMessage?: (messageId: string) => boolean;
    }
  ).sendDeleteChatMessage;

  const [draft, setDraft] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState<string[]>(["", ""]);
  const [emojiCat, setEmojiCat] =
    useState<(typeof EMOJI_CATEGORIES)[number]["id"]>("emotions");

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const emojiButtonRef = useRef<HTMLButtonElement>(null);
  const emojiPopoverRef = useRef<HTMLDivElement>(null);
  const pollButtonRef = useRef<HTMLButtonElement>(null);
  const pollPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat.length]);

  useEffect(() => {
    if (!emojiOpen && !pollOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        emojiOpen &&
        emojiPopoverRef.current &&
        !emojiPopoverRef.current.contains(target) &&
        !emojiButtonRef.current?.contains(target)
      ) {
        setEmojiOpen(false);
      }
      if (
        pollOpen &&
        pollPopoverRef.current &&
        !pollPopoverRef.current.contains(target) &&
        !pollButtonRef.current?.contains(target)
      ) {
        setPollOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [emojiOpen, pollOpen]);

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

  const handleCreatePoll = (e: React.FormEvent) => {
    e.preventDefault();
    const q = pollQuestion.trim();
    const opts = pollOptions.map((o) => o.trim()).filter(Boolean);
    if (!q || opts.length < 2) return;
    if (sendCreatePoll(q, opts)) {
      setPollQuestion("");
      setPollOptions(["", ""]);
      setPollOpen(false);
    }
  };

  const getPeerColor = (senderId: string) => {
    const found = peers.find((p) => p.peer_id === senderId);
    return found?.avatar_color || "#FF4D4D";
  };

  const activeCategory =
    EMOJI_CATEGORIES.find((c) => c.id === emojiCat) ?? EMOJI_CATEGORIES[0];

  const activePolls = polls.slice(-2);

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

      {/* Pinned Active Polls */}
      {activePolls.length > 0 && (
        <div className="px-3 pt-2.5 pb-1 space-y-2 border-b border-white/[0.06] max-h-[42%] overflow-y-auto bg-black/15">
          {activePolls.map((poll) => {
            const totalVotes = poll.options.reduce(
              (sum, opt) => sum + opt.votes.length,
              0
            );
            return (
              <div
                key={poll.id}
                className="rounded-2xl p-2.5 glass-card border border-white/[0.09] space-y-2 animate-fade-in"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wider accent-text font-semibold flex items-center gap-1">
                      <BarChart3 className="w-3 h-3" />
                      <span>Опрос · {poll.creator_nickname}</span>
                    </div>
                    <div className="text-xs font-semibold text-white mt-0.5 leading-snug">
                      {poll.question}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                    {totalVotes} гол.
                  </span>
                </div>

                <div className="space-y-1">
                  {poll.options.map((opt, idx) => {
                    const count = opt.votes.length;
                    const pct =
                      totalVotes > 0
                        ? Math.round((count / totalVotes) * 100)
                        : 0;
                    const votedByMe =
                      selfPeerId !== null && opt.votes.includes(selfPeerId);

                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => sendVotePoll(poll.id, idx)}
                        className={`relative w-full overflow-hidden rounded-xl px-2.5 py-1.5 text-left text-[11px] border transition-all ${
                          votedByMe
                            ? "border-[var(--accent-border)] text-white"
                            : "border-white/[0.07] text-zinc-200 hover:border-white/20"
                        } bg-[#0F1219]`}
                      >
                        <div
                          className="absolute inset-y-0 left-0 transition-all duration-300 ease-out pointer-events-none"
                          style={{
                            width: `${pct}%`,
                            background: votedByMe
                              ? "var(--accent-soft)"
                              : "rgba(255,255,255,0.08)",
                          }}
                        />
                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 truncate font-medium">
                            {votedByMe && (
                              <Check className="w-3 h-3 accent-solid-text shrink-0" />
                            )}
                            <span className="truncate">{opt.text}</span>
                          </span>
                          <span className="font-mono text-[10px] text-zinc-300 shrink-0">
                            {pct}% ({count})
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
        {chat.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8 text-zinc-500">
            <MessageSquare className="w-7 h-7 mb-2 opacity-30" />
            <p className="text-xs">Пока нет сообщений</p>
            <p className="text-[11px] text-zinc-500/80 mt-0.5">
              Напишите что-нибудь, отправьте эмодзи или создайте опрос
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
                className={`group rounded-2xl px-3 py-2 border transition-colors ${
                  isSelf
                    ? "ml-3"
                    : "bg-[#1A1D26] border-white/[0.06] mr-2"
                }`}
                style={
                  isSelf
                    ? {
                        background: "var(--accent-soft)",
                        borderColor: "var(--accent-border)",
                      }
                    : undefined
                }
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
                  <div className="flex items-center gap-1 shrink-0">
                    {isSelf && (
                      <button
                        type="button"
                        onClick={() => sendDeleteChatMessage?.(msg.id)}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded-md text-zinc-400 hover:text-red-300 hover:bg-white/10 transition-all"
                        title="Удалить сообщение"
                        aria-label="Удалить сообщение"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                    <span className="text-[10px] text-zinc-500 font-mono">
                      {formatClock(msg.timestamp_ms)}
                    </span>
                  </div>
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

      {/* Input + Emoji Picker + Quick Poll Creator */}
      <form
        onSubmit={handleSubmit}
        className="relative p-3 border-t border-white/[0.07] flex items-center gap-1.5"
      >
        {/* Emoji Popover anchored cleanly inside the chat column */}
        {emojiOpen && (
          <div
            ref={emojiPopoverRef}
            className="absolute inset-x-2 bottom-full mb-2 glass-panel glow-border rounded-2xl p-2.5 z-40 animate-modal-in"
          >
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
                        ? "accent-pill-active"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-8 gap-1">
              {activeCategory.emojis.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={(e) => handleEmojiPick(emoji, e)}
                  className="h-7 w-full flex items-center justify-center rounded-lg text-base hover:bg-white/10 hover:scale-115 active:scale-95 transition-transform"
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

        {/* Quick Poll Popover anchored cleanly inside the chat column */}
        {pollOpen && (
          <div
            ref={pollPopoverRef}
            className="absolute inset-x-2 bottom-full mb-2 glass-panel glow-border rounded-2xl p-3.5 z-40 animate-modal-in space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">
                📊 Новый опрос
              </span>
              <button
                type="button"
                onClick={() => setPollOpen(false)}
                className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <input
              type="text"
              value={pollQuestion}
              onChange={(e) => setPollQuestion(e.target.value)}
              placeholder="Что смотрим следующим?"
              maxLength={120}
              className="glass-input py-1.5 px-2.5 text-xs rounded-xl"
            />

            <div className="space-y-1.5">
              {pollOptions.map((opt, idx) => (
                <div key={idx} className="flex items-center gap-1">
                  <input
                    type="text"
                    value={opt}
                    onChange={(e) => {
                      const next = [...pollOptions];
                      next[idx] = e.target.value;
                      setPollOptions(next);
                    }}
                    placeholder={`Вариант ${idx + 1}`}
                    maxLength={60}
                    className="glass-input py-1.5 px-2.5 text-xs rounded-xl flex-1"
                  />
                  {pollOptions.length > 2 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPollOptions((prev) =>
                          prev.filter((_, i) => i !== idx)
                        )
                      }
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-red-300 hover:bg-white/10"
                      aria-label="Удалить вариант"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              {pollOptions.length < 4 ? (
                <button
                  type="button"
                  onClick={() => setPollOptions((prev) => [...prev, ""])}
                  className="inline-flex items-center gap-1 text-[11px] accent-text hover:underline"
                >
                  <Plus className="w-3 h-3" />
                  <span>Добавить вариант</span>
                </button>
              ) : (
                <span className="text-[10px] text-zinc-500">Макс. 4</span>
              )}

              <button
                type="button"
                onClick={handleCreatePoll}
                disabled={
                  !pollQuestion.trim() ||
                  pollOptions.filter((o) => o.trim()).length < 2
                }
                className="velvet-btn px-3 py-1.5 text-xs rounded-xl"
              >
                Создать
              </button>
            </div>
          </div>
        )}

        {/* Emoji Button */}
        <button
          ref={emojiButtonRef}
          type="button"
          onClick={() => {
            setPollOpen(false);
            setEmojiOpen((v) => !v);
          }}
          className={`p-2 rounded-xl border transition-colors shrink-0 ${
            emojiOpen
              ? "accent-pill-active"
              : "bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.08]"
          }`}
          title="Эмодзи (Shift+клик — отправить сразу)"
          aria-label="Выбрать эмодзи"
        >
          <Smile className="w-4 h-4" />
        </button>

        {/* Quick Poll Creator Button */}
        <button
          ref={pollButtonRef}
          type="button"
          onClick={() => {
            setEmojiOpen(false);
            setPollOpen((v) => !v);
          }}
          className={`p-2 rounded-xl border transition-colors shrink-0 ${
            pollOpen
              ? "accent-pill-active"
              : "bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-white hover:bg-white/[0.08]"
          }`}
          title="📊 Создать быстрый опрос"
          aria-label="Создать опрос"
        >
          <BarChart3 className="w-4 h-4" />
        </button>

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
