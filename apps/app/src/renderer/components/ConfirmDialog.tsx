import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMessages } from "../lib/i18n";
import { exitDelay } from "../lib/use-presence";
import { dialogMessages } from "../messages/dialogs";

export interface ConfirmDialogProps {
  title: string;
  /** What happens on confirm, in a sentence or two. */
  children: ReactNode;
  /** The confirm button's text: the action itself, e.g. "Delete thread". */
  confirmLabel: string;
  /** With this, a checkbox under the text; `onConfirm` is told whether it was ticked. */
  dontAskAgainLabel?: string;
  /** Does the thing; the dialog closes when it settles. */
  onConfirm: (dontAskAgain: boolean) => Promise<void> | void;
  /** The dialog has closed (cancelled or confirmed) and can be removed. */
  onClose: () => void;
}

/**
 * Asks before something that cannot be undone. Opens with Cancel focused, so Enter alone
 * never deletes; Escape and a click outside cancel; Tab stays inside the dialog. It fades
 * out before `onClose`, so the parent removes it only then.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const t = useMessages(dialogMessages);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const textId = useId();

  // Focus goes back to where it was (the row's delete button) when the dialog closes. Read
  // while rendering: by the time an effect runs, Cancel has taken the focus.
  const [previous] = useState(() => document.activeElement);
  useEffect(() => {
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  /** Play the way out, then tell the parent. A timer, since reduced motion plays nothing. */
  const close = () => {
    if (closing) {
      return;
    }
    setClosing(true);
    window.setTimeout(props.onClose, exitDelay());
  };

  const confirm = async () => {
    setBusy(true);
    try {
      await props.onConfirm(dontAskAgain);
    } finally {
      close();
    }
  };
  const idle = !busy && !closing;

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (idle) close();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusable = [
      ...(dialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input") ?? []),
    ];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) {
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className={`no-drag absolute inset-0 z-50 flex items-center justify-center bg-black/30 px-6 ${closing ? "fade-out" : ""}`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && idle) close();
      }}
    >
      <div
        ref={dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        onKeyDown={onKeyDown}
        className={`${closing ? "pop-out" : "pop-in"} shadow-pop flex w-full max-w-sm flex-col gap-2.5 rounded-2xl border border-line bg-canvas p-5 text-ui-13`}
      >
        <h2 id={titleId} className="text-ui-15 font-semibold break-words">
          {props.title}
        </h2>
        <div id={textId} className="leading-relaxed text-dim">
          {props.children}
        </div>
        {props.dontAskAgainLabel ? (
          <label className="mt-1 flex items-center gap-2 text-dim">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(event) => setDontAskAgain(event.target.checked)}
              className="h-4 w-4 accent-(--color-accent)"
            />
            {props.dontAskAgainLabel}
          </label>
        ) : null}
        <div className="mt-2 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={!idle}
            onClick={close}
            className="h-8 rounded-lg border border-line-strong px-3.5 text-ui-13 hover:bg-hover disabled:opacity-50"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={!idle}
            onClick={() => void confirm()}
            className="h-8 rounded-lg bg-red-600 px-3.5 text-ui-13 font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
