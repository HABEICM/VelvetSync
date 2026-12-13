import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Crown,
  ExternalLink,
  Film,
  Globe,
  Image as ImageIcon,
  Loader2,
  Lock,
  Megaphone,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { useRoomStore } from "../store/roomStore";
import { wsToHttpOrigin, type AuthSession } from "./AuthScreen";
import type { AdBanner, RoomMode } from "../types/protocol";

interface AdminPanelModalProps {
  open: boolean;
  onClose: () => void;
  session: AuthSession;
  serverWsUrl: string;
  currentAd: AdBanner | null;
  onAdUpdated: (next: AdBanner) => void;
}

interface AdminRoomSummary {
  room_id: string;
  name: string;
  mode: RoomMode;
  peer_count: number;
  is_private: boolean;
}

interface AdminStatsResponse {
  online_peers: number;
  total_users: number;
  active_rooms: number;
  rooms: AdminRoomSummary[];
}

type AdminTab = "ads" | "broadcast" | "stats";

const MAX_AD_MEDIA_BYTES = 6 * 1024 * 1024; // 6 MB

function inferAdMediaType(url: string, mime?: string): AdBanner["media_type"] {
  const m = (mime || "").toLowerCase();
  const u = url.trim().toLowerCase();
  if (!u) return "none";
  if (
    m === "video/mp4" ||
    m === "video/webm" ||
    u.startsWith("data:video/") ||
    /\.(mp4|webm)(\?.*)?$/.test(u)
  ) {
    return "video";
  }
  if (
    m === "image/gif" ||
    u.startsWith("data:image/gif") ||
    /\.gif(\?.*)?$/.test(u)
  ) {
    return "gif";
  }
  return "image";
}

const DEFAULT_AD: AdBanner = {
  active: false,
  title: "Здесь могла быть ваша реклама",
  description:
    "Разместите свой проект, канал или бренд на главном экране VelvetSync",
  image_url: "",
  link_url: "",
  cta_text: "Подробнее",
  badge: "РЕКЛАМА",
  accent_color: "#FF4D4D",
  updated_at: 0,
  media_type: "none",
};

export const AdminPanelModal: React.FC<AdminPanelModalProps> = ({
  open,
  onClose,
  session,
  serverWsUrl,
  currentAd,
  onAdUpdated,
}) => {
  const pushToast = useRoomStore((s) => s.pushToast);
  const origin = wsToHttpOrigin(serverWsUrl);

  const [tab, setTab] = useState<AdminTab>("ads");
  const [adDraft, setAdDraft] = useState<AdBanner>(() =>
    currentAd ? { ...DEFAULT_AD, ...currentAd } : { ...DEFAULT_AD }
  );
  const [savingAd, setSavingAd] = useState(false);
  const [uploadedMediaName, setUploadedMediaName] = useState<string | null>(
    null
  );
  const mediaFileInputRef = useRef<HTMLInputElement>(null);

  const [broadcastText, setBroadcastText] = useState("");
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [lastBroadcastResult, setLastBroadcastResult] = useState<string | null>(
    null
  );

  const [stats, setStats] = useState<AdminStatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [closingRoomId, setClosingRoomId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (currentAd) {
      setAdDraft({ ...DEFAULT_AD, ...currentAd });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, currentAd, onClose]);

  const fetchStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const res = await fetch(
        `${origin}/api/admin/stats?token=${encodeURIComponent(session.token)}`,
        {
          headers: { Authorization: `Bearer ${session.token}` },
        }
      );
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        pushToast(err.error || "Не удалось загрузить статистику", "error");
        return;
      }
      const data = (await res.json()) as AdminStatsResponse;
      setStats(data);
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setLoadingStats(false);
    }
  }, [origin, session.token, pushToast]);

  useEffect(() => {
    if (open && tab === "stats") {
      void fetchStats();
    }
  }, [open, tab, fetchStats]);

  if (!open) return null;

  const publishAd = async (banner: AdBanner, successMsg: string) => {
    setSavingAd(true);
    try {
      const res = await fetch(`${origin}/api/admin/ads`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          token: session.token,
          ad: banner,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        ad?: AdBanner;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        pushToast(data.error || "Не удалось сохранить рекламу", "error");
        return;
      }
      const saved = data.ad ?? banner;
      setAdDraft(saved);
      onAdUpdated(saved);
      pushToast(successMsg, "success");
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setSavingAd(false);
    }
  };

  const handlePublishAd = async () => {
    await publishAd(
      {
        ...adDraft,
        updated_at: Date.now(),
      },
      adDraft.active
        ? "Рекламный баннер опубликован для всех!"
        : "Настройки баннера сохранены (заглушка активна)"
    );
  };

  const handleResetAd = async () => {
    const resetBanner: AdBanner = {
      ...DEFAULT_AD,
      active: false,
      updated_at: Date.now(),
    };
    setUploadedMediaName(null);
    await publishAd(resetBanner, "Баннер сброшен к заглушке");
  };

  const handleAdMediaFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.size > MAX_AD_MEDIA_BYTES) {
      pushToast("Файл слишком большой — максимум 6 МБ", "error");
      return;
    }

    const mediaType = inferAdMediaType(file.name, file.type);
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        pushToast("Не удалось прочитать файл", "error");
        return;
      }
      setUploadedMediaName(
        `${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} МБ)`
      );
      setAdDraft((prev) => ({
        ...prev,
        image_url: dataUrl,
        media_type: mediaType,
      }));
      pushToast(
        mediaType === "video"
          ? "Видео загружено в баннер!"
          : mediaType === "gif"
          ? "GIF-анимация загружена в баннер!"
          : "Изображение загружено в баннер!",
        "success"
      );
    };
    reader.onerror = () => {
      pushToast("Ошибка чтения файла", "error");
    };
    reader.readAsDataURL(file);
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = broadcastText.trim();
    if (!clean) return;
    setSendingBroadcast(true);
    setLastBroadcastResult(null);
    try {
      const res = await fetch(`${origin}/api/admin/broadcast`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          token: session.token,
          text: clean,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        rooms_notified?: number;
        peers_notified?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        pushToast(data.error || "Не удалось отправить объявление", "error");
        return;
      }
      const summary = `Доставлено в ${data.rooms_notified ?? 0} комн. (${data.peers_notified ?? 0} онлайн)`;
      setLastBroadcastResult(summary);
      setBroadcastText("");
      pushToast(`📣 Объявление отправлено! ${summary}`, "success");
    } catch {
      pushToast("Сервер недоступен", "error");
    } finally {
      setSendingBroadcast(false);
    }
  };

  const handleCloseRoom = async (roomId: string) => {
    setClosingRoomId(roomId);
    try {
      const res = await fetch(
        `${origin}/api/admin/rooms/${encodeURIComponent(roomId)}?token=${encodeURIComponent(session.token)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.token}` },
        }
      );
      if (res.ok) {
        pushToast(`Комната ${roomId} закрыта`, "success");
        void fetchStats();
      } else {
        pushToast("Не удалось закрыть комнату", "error");
      }
    } catch {
      pushToast("Ошибка сети", "error");
    } finally {
      setClosingRoomId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="glass-panel glow-border w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-modal-in">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-black flex items-center justify-center shadow-lg shadow-amber-500/25">
              <Crown className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <span>Админ-панель VelvetSync</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-400/20 border border-amber-400/40 text-amber-300">
                  👑 HABEICM
                </span>
              </h2>
              <p className="text-xs text-zinc-400">
                Управление рекламой, глобальными объявлениями и сервером
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-6 pt-4 shrink-0">
          <div className="inline-flex items-center p-1 rounded-2xl bg-black/35 border border-white/[0.08] gap-1 flex-wrap">
            <button
              type="button"
              onClick={() => setTab("ads")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                tab === "ads"
                  ? "accent-pill-active"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>📢 Управление рекламой</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("broadcast")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                tab === "broadcast"
                  ? "accent-pill-active"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Megaphone className="w-3.5 h-3.5" />
              <span>📣 Глобальное объявление</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("stats")}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                tab === "stats"
                  ? "accent-pill-active"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>📊 Сервер и комнаты</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto flex-1 min-h-0 space-y-5">
          {tab === "ads" && (
            <div className="space-y-4">
              {/* Active Toggle */}
              <button
                type="button"
                onClick={() =>
                  setAdDraft((prev) => ({ ...prev, active: !prev.active }))
                }
                className={`w-full flex items-center justify-between gap-3 rounded-2xl p-3.5 border transition-all text-left ${
                  adDraft.active
                    ? "accent-pill-active"
                    : "bg-white/[0.04] border-white/[0.08]"
                }`}
              >
                <div>
                  <div className="text-sm font-semibold text-white">
                    Показывать рекламу (вкл/выкл)
                  </div>
                  <div className="text-xs text-zinc-400 mt-0.5">
                    {adDraft.active
                      ? "Активный баннер отображается на главном экране всех пользователей"
                      : "Показывается заглушка «Здесь могла быть ваша реклама»"}
                  </div>
                </div>
                <div
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    adDraft.active ? "velvet-gradient" : "bg-white/15"
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      adDraft.active ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </div>
              </button>

              {/* Form Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1.5 block">
                  <span className="text-xs text-zinc-300 font-medium">
                    Заголовок
                  </span>
                  <input
                    type="text"
                    value={adDraft.title}
                    onChange={(e) =>
                      setAdDraft((p) => ({ ...p, title: e.target.value }))
                    }
                    className="glass-input"
                    placeholder="Название проекта или акции"
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs text-zinc-300 font-medium">
                    Бейдж
                  </span>
                  <input
                    type="text"
                    value={adDraft.badge}
                    onChange={(e) =>
                      setAdDraft((p) => ({ ...p, badge: e.target.value }))
                    }
                    className="glass-input"
                    placeholder="РЕКЛАМА / ПАРТНЁР / НОВИНКА"
                  />
                </label>

                <label className="space-y-1.5 block sm:col-span-2">
                  <span className="text-xs text-zinc-300 font-medium">
                    Описание
                  </span>
                  <textarea
                    rows={2}
                    value={adDraft.description}
                    onChange={(e) =>
                      setAdDraft((p) => ({ ...p, description: e.target.value }))
                    }
                    className="glass-input resize-none"
                    placeholder="Краткое описание предложения..."
                  />
                </label>

                <div className="space-y-1.5 sm:col-span-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs text-zinc-300 font-medium">
                      Медиа баннера: фото, GIF или видео (MP4/WebM до 6 МБ)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => mediaFileInputRef.current?.click()}
                        className="glass-btn px-3 py-1.5 text-xs"
                      >
                        <Upload className="w-3.5 h-3.5 accent-text" />
                        <span>Загрузить с ПК</span>
                      </button>
                      {adDraft.image_url && (
                        <button
                          type="button"
                          onClick={() => {
                            setUploadedMediaName(null);
                            setAdDraft((p) => ({
                              ...p,
                              image_url: "",
                              media_type: "none",
                            }));
                          }}
                          className="glass-btn px-2.5 py-1.5 text-xs text-zinc-400 hover:text-red-300"
                          title="Удалить медиа"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    ref={mediaFileInputRef}
                    type="file"
                    accept="image/*,video/mp4,video/webm"
                    onChange={handleAdMediaFileChange}
                    className="hidden"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={
                        adDraft.image_url.startsWith("data:")
                          ? uploadedMediaName || "Загруженный локальный медиафайл"
                          : adDraft.image_url
                      }
                      readOnly={adDraft.image_url.startsWith("data:")}
                      onChange={(e) => {
                        const val = e.target.value;
                        setUploadedMediaName(null);
                        setAdDraft((p) => ({
                          ...p,
                          image_url: val,
                          media_type: inferAdMediaType(val),
                        }));
                      }}
                      className="glass-input flex-1"
                      placeholder="https://... или нажмите «Загрузить с ПК»"
                    />
                    {adDraft.image_url && (
                      <span className="px-2.5 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 text-[10px] font-mono uppercase text-zinc-300 inline-flex items-center gap-1 shrink-0">
                        {adDraft.media_type === "video" ? (
                          <Film className="w-3 h-3 accent-text" />
                        ) : (
                          <ImageIcon className="w-3 h-3 accent-text" />
                        )}
                        <span>{adDraft.media_type || "image"}</span>
                      </span>
                    )}
                  </div>
                </div>

                <label className="space-y-1.5 block sm:col-span-2">
                  <span className="text-xs text-zinc-300 font-medium">
                    Ссылка кнопки
                  </span>
                  <input
                    type="url"
                    value={adDraft.link_url}
                    onChange={(e) =>
                      setAdDraft((p) => ({ ...p, link_url: e.target.value }))
                    }
                    className="glass-input"
                    placeholder="https://t.me/..."
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs text-zinc-300 font-medium">
                    Текст кнопки
                  </span>
                  <input
                    type="text"
                    value={adDraft.cta_text}
                    onChange={(e) =>
                      setAdDraft((p) => ({ ...p, cta_text: e.target.value }))
                    }
                    className="glass-input"
                    placeholder="Перейти / Подробнее"
                  />
                </label>

                <label className="space-y-1.5 block">
                  <span className="text-xs text-zinc-300 font-medium">
                    Цвет акцента
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={adDraft.accent_color || "#FF4D4D"}
                      onChange={(e) =>
                        setAdDraft((p) => ({
                          ...p,
                          accent_color: e.target.value,
                        }))
                      }
                      className="w-11 h-10 rounded-xl bg-transparent border border-white/15 cursor-pointer"
                    />
                    <input
                      type="text"
                      value={adDraft.accent_color}
                      onChange={(e) =>
                        setAdDraft((p) => ({
                          ...p,
                          accent_color: e.target.value,
                        }))
                      }
                      className="glass-input font-mono text-xs"
                    />
                  </div>
                </label>
              </div>

              {/* Live Preview */}
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wider text-zinc-400 font-semibold">
                  Предпросмотр баннера
                </div>
                <div
                  className="glass-card liquid-sheen p-4 flex items-center justify-between gap-4 flex-wrap"
                  style={{
                    borderColor: adDraft.active
                      ? `${adDraft.accent_color || "#FF4D4D"}66`
                      : undefined,
                  }}
                >
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    {adDraft.active && adDraft.image_url ? (
                      adDraft.media_type === "video" ? (
                        <video
                          src={adDraft.image_url}
                          autoPlay
                          loop
                          muted
                          playsInline
                          className="w-24 h-16 rounded-2xl object-cover border border-white/15 shrink-0"
                        />
                      ) : (
                        <img
                          src={adDraft.image_url}
                          alt={adDraft.title}
                          className="w-24 h-16 rounded-2xl object-cover border border-white/15 shrink-0"
                        />
                      )
                    ) : (
                      <div
                        className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 text-white"
                        style={{
                          backgroundColor: adDraft.active
                            ? adDraft.accent_color || "#FF4D4D"
                            : "rgba(255,255,255,0.08)",
                        }}
                      >
                        <Sparkles className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <span
                        className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase mb-1"
                        style={{
                          backgroundColor: `${adDraft.accent_color || "#FF4D4D"}26`,
                          color: adDraft.accent_color || "#FF8578",
                        }}
                      >
                        {adDraft.active ? adDraft.badge || "РЕКЛАМА" : "РЕКЛАМА"}
                      </span>
                      <div className="text-sm font-bold text-white truncate">
                        {adDraft.active
                          ? adDraft.title || "Без заголовка"
                          : "✨ Здесь могла быть ваша реклама"}
                      </div>
                      <div className="text-xs text-zinc-300/85 line-clamp-2">
                        {adDraft.active
                          ? adDraft.description
                          : "Разместите свой проект, канал или бренд на главном экране VelvetSync"}
                      </div>
                    </div>
                  </div>
                  <span
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white shrink-0"
                    style={{
                      backgroundColor: adDraft.active
                        ? adDraft.accent_color || "#FF4D4D"
                        : "rgba(255,255,255,0.1)",
                    }}
                  >
                    <span>
                      {adDraft.active
                        ? adDraft.cta_text || "Подробнее"
                        : "✏️ Настроить"}
                    </span>
                    {adDraft.active && <ExternalLink className="w-3.5 h-3.5" />}
                  </span>
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={savingAd}
                  onClick={() => void handleResetAd()}
                  className="glass-btn px-4 py-2.5 text-xs"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Сбросить к заглушке</span>
                </button>
                <button
                  type="button"
                  disabled={savingAd}
                  onClick={() => void handlePublishAd()}
                  className="velvet-btn px-5 py-2.5 text-xs"
                >
                  {savingAd ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>Опубликовать для всех</span>
                </button>
              </div>
            </div>
          )}

          {tab === "broadcast" && (
            <form onSubmit={handleSendBroadcast} className="space-y-4">
              <div className="glass-card p-4 space-y-3">
                <div className="text-sm font-semibold text-white">
                  Мгновенное уведомление всем онлайн-пользователям
                </div>
                <p className="text-xs text-zinc-400">
                  Сообщение появится как системное уведомление во всех активных
                  комнатах на сервере от имени 👑 HABEICM.
                </p>
                <textarea
                  rows={4}
                  value={broadcastText}
                  onChange={(e) => setBroadcastText(e.target.value)}
                  className="glass-input resize-none"
                  placeholder="Например: Вышло обновление VelvetSync v1.1.0! Перезапустите приложение для установки."
                />
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  {lastBroadcastResult ? (
                    <span className="text-xs text-emerald-300 font-medium">
                      ✓ {lastBroadcastResult}
                    </span>
                  ) : (
                    <span className="text-[11px] text-zinc-500">
                      Будет отправлено через POST /api/admin/broadcast
                    </span>
                  )}
                  <button
                    type="submit"
                    disabled={sendingBroadcast || !broadcastText.trim()}
                    className="velvet-btn px-5 py-2.5 text-xs"
                  >
                    {sendingBroadcast ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Megaphone className="w-4 h-4" />
                    )}
                    <span>Отправить всем онлайн</span>
                  </button>
                </div>
              </div>
            </form>
          )}

          {tab === "stats" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="text-xs text-zinc-400">
                  Живая статистика сервера ({origin})
                </div>
                <button
                  type="button"
                  onClick={() => void fetchStats()}
                  disabled={loadingStats}
                  className="glass-btn px-3 py-1.5 text-xs rounded-xl"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${loadingStats ? "animate-spin" : ""}`}
                  />
                  <span>Обновить</span>
                </button>
              </div>

              {loadingStats && !stats ? (
                <div className="py-12 flex items-center justify-center gap-2 text-xs text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin accent-text" />
                  <span>Загрузка статистики сервера...</span>
                </div>
              ) : stats ? (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="glass-card p-4 text-center">
                      <div className="text-[11px] text-zinc-400 uppercase tracking-wider">
                        Онлайн в комнатах
                      </div>
                      <div className="text-2xl font-mono font-bold text-emerald-400 mt-1">
                        {stats.online_peers}
                      </div>
                    </div>
                    <div className="glass-card p-4 text-center">
                      <div className="text-[11px] text-zinc-400 uppercase tracking-wider">
                        Всего аккаунтов
                      </div>
                      <div className="text-2xl font-mono font-bold text-white mt-1">
                        {stats.total_users}
                      </div>
                    </div>
                    <div className="glass-card p-4 text-center">
                      <div className="text-[11px] text-zinc-400 uppercase tracking-wider">
                        Активных комнат
                      </div>
                      <div className="text-2xl font-mono font-bold accent-text mt-1">
                        {stats.active_rooms}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-zinc-300">
                      Активные комнаты
                    </div>
                    {stats.rooms.length === 0 ? (
                      <div className="glass-card py-8 text-center text-xs text-zinc-400">
                        Сейчас нет активных комнат
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                        {stats.rooms.map((rm) => (
                          <div
                            key={rm.room_id}
                            className="glass-card px-4 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <Radio className="w-4 h-4 text-emerald-400 shrink-0" />
                              <div className="min-w-0">
                                <div className="text-xs font-mono font-bold text-white flex items-center gap-2">
                                  <span>{rm.room_id}</span>
                                  <span className="px-2 py-0.5 rounded-lg text-[10px] bg-white/10 text-zinc-200 font-sans">
                                    {rm.mode}
                                  </span>
                                  {rm.is_private ? (
                                    <Lock className="w-3 h-3 text-amber-400" />
                                  ) : (
                                    <Globe className="w-3 h-3 text-emerald-400" />
                                  )}
                                </div>
                                <div className="text-[11px] text-zinc-400 flex items-center gap-1 mt-0.5">
                                  <Users className="w-3 h-3" />
                                  <span>{rm.peer_count} чел.</span>
                                </div>
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={closingRoomId === rm.room_id}
                              onClick={() => void handleCloseRoom(rm.room_id)}
                              className="glass-btn px-3 py-1.5 text-xs text-red-300 border-red-500/30 hover:bg-red-500/20"
                            >
                              {closingRoomId === rm.room_id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                              <span>Закрыть</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
