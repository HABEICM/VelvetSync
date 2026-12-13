import React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useRoomStore } from "../store/roomStore";

export const ToastContainer: React.FC = () => {
  const toasts = useRoomStore((s) => s.toasts);
  const dismissToast = useRoomStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-[60] flex flex-col gap-2.5 w-80 max-w-[calc(100vw-2rem)] pointer-events-none">
      {toasts.map((toast) => {
        const styleMap = {
          info: {
            border: "border-white/15",
            icon: <Info className="w-4 h-4 text-[#FF6B4A] shrink-0" />,
          },
          success: {
            border: "border-emerald-500/40",
            icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />,
          },
          warning: {
            border: "border-[#F5A623]/45",
            icon: <AlertTriangle className="w-4 h-4 text-[#F5A623] shrink-0" />,
          },
          error: {
            border: "border-[#FF4D4D]/50",
            icon: <AlertCircle className="w-4 h-4 text-[#FF4D4D] shrink-0" />,
          },
        }[toast.kind];

        return (
          <div
            key={toast.id}
            className={`pointer-events-auto glass-panel rounded-2xl px-3.5 py-3 flex items-start gap-2.5 border ${styleMap.border} animate-toast-in`}
          >
            <div className="mt-0.5">{styleMap.icon}</div>
            <p className="text-xs text-zinc-100 leading-relaxed flex-1 break-words">
              {toast.text}
            </p>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors shrink-0"
              aria-label="Закрыть уведомление"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
