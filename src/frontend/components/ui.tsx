// 极简 UI 组件库：玻璃风设计系统的组件封装
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { zhCN } from "../i18n/zh-CN";

export const t = zhCN; // 预留 locale 切换点

export function GlassCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

type ButtonVariant = "primary" | "danger" | "ghost";

export function Button({
  children,
  onClick,
  variant = "primary",
  type = "button",
  disabled = false,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: ButtonVariant;
  type?: "button" | "submit";
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button type={type} className={`btn btn-${variant}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

interface FieldProps {
  label: string;
  children: ReactNode;
  hint?: string;
}

export function Field({ label, children, hint }: FieldProps) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "success" | "danger" }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Loading({ text = t.common.loading }: { text?: string }) {
  return <p className="hint center">{text}</p>;
}

/**
 * 通用提示卡片。
 * @param title 标题
 * @param hint 说明文字（可选）
 * @param children 额外内容（如登录入口等操作区，可选）
 */
export function ErrorState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <GlassCard>
      <h1>{title}</h1>
      {hint ? <p className="subtitle">{hint}</p> : null}
      {children}
    </GlassCard>
  );
}

// ---- Toast ----

interface ToastItem {
  id: number;
  message: string;
  tone: "info" | "error";
}

const ToastContext = createContext<{ showToast: (message: string, tone?: "info" | "error") => void }>({
  showToast: () => undefined,
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const showToast = useCallback((message: string, tone: "info" | "error" = "info") => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, message, tone }]);
    setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 4000);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div className="toast-container" role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className={`toast toast-${item.tone}`}>
            {item.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

// ---- Confirm 对话框 ----

export function Confirm({
  title,
  message,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="card modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h2>{title}</h2>
        <p className="subtitle">{message}</p>
        <div className="actions">
          <Button variant="ghost" onClick={onCancel}>
            取消
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {t.admin.delete}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function useConfirm(): {
  confirmState: { title: string; message: string; onConfirm: () => void } | null;
  ask: (title: string, message: string, onConfirm: () => void) => void;
  close: () => void;
} {
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; onConfirm: () => void } | null>(
    null,
  );
  useEffect(() => undefined, []);
  return {
    confirmState,
    ask: (title, message, onConfirm) => setConfirmState({ title, message, onConfirm }),
    close: () => setConfirmState(null),
  };
}
