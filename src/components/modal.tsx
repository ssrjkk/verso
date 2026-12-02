"use client";

import { useId, useRef, type ReactNode } from "react";
import { useDialogA11y } from "@/lib/dialog-a11y";
import { cn } from "@/lib/utils";

type ModalProps = {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  closeLabel?: string;
};

/**
 * Диалог со всей обязательной обвязкой: role/aria-modal, aria-labelledby,
 * Escape, ловушка фокуса, возврат фокуса на открывший элемент при закрытии.
 *
 * До этого в /collections/[slug] стояли два самодельных слоя с onClick на
 * оверлее: Escape их не закрывал, фокус оставался на кнопке под подложкой и
 * Tab уходил в невидимую таблицу. Само поведение живёт в `useDialogA11y`,
 * так же его получает и ⌘K-палитра.
 */
export function Modal({ title, onClose, children, className, closeLabel = "Закрыть" }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogA11y(panelRef, onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-950/40 p-4"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "mt-10 w-full max-w-2xl rounded-sm border bg-white p-5 shadow-xl outline-none dark:bg-stone-900",
          className,
        )}
      >
        <div className="mb-3 flex items-start gap-3">
          <h2 id={titleId} className="text-lg font-bold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="ml-auto rounded-sm border border-transparent px-2 py-0.5 text-sm leading-none hover:border-ink-950/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent dark:hover:border-white/20"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

type ConfirmDialogProps = {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

/**
 * Подтверждение разрушающего действия. window.confirm блокирует поток UI,
 * не читается скринридерами как часть страницы и не подходит под тему, а
 * удаление записи или коллекции необратимо (каскад на блоки и ревизии).
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = "Отмена",
  destructive,
  pending,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  return (
    <Modal title={title} onClose={onClose} className="max-w-md">
      <div className="text-sm leading-relaxed">{body}</div>
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={pending}
          className={cn(
            "rounded-sm px-4 py-2 text-sm font-semibold text-white disabled:opacity-60",
            destructive
              ? "bg-red-600 hover:bg-red-700"
              : "bg-accent-strong hover:bg-accent-deep",
          )}
        >
          {pending ? "Выполняется…" : confirmLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-sm border px-4 py-2 text-sm font-semibold hover:border-accent"
        >
          {cancelLabel}
        </button>
      </div>
    </Modal>
  );
}
