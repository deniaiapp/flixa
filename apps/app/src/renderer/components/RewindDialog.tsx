import { useState } from "react";
import type { ProviderKind } from "../../shared/types";

interface RewindDialogProps {
  /** The message being rewound to, shortened for the dialog. */
  preview: string;
  /** How many messages (this one included) will be removed. */
  removedCount: number;
  /** A snapshot of the project from before the message exists, so files can be restored. */
  canRestoreFiles: boolean;
  providerLabel: string;
  providerKind: ProviderKind;
  /** An agent's new session gets the remaining conversation as text (not Antigravity's). */
  carriesConversation: boolean;
  /** It is playing its way out: shown, but taking no input. */
  closing?: boolean;
  onCancel: () => void;
  onConfirm: (restoreFiles: boolean) => Promise<void>;
}

/** Asks before removing messages, and whether the project's files go back too. */
export function RewindDialog(props: RewindDialogProps) {
  const [restoreFiles, setRestoreFiles] = useState(props.canRestoreFiles);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    try {
      await props.onConfirm(restoreFiles);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      inert={props.closing}
      className={`${props.closing ? "fade-out" : "fade-in"} absolute inset-0 z-50 flex items-center justify-center bg-black/30 px-6`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) props.onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-labelledby="rewind-title"
        aria-describedby="rewind-text"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.stopPropagation();
            props.onCancel();
          }
        }}
        className={`${props.closing ? "pop-out" : "pop-in"} shadow-pop flex w-full max-w-md flex-col gap-3 rounded-2xl border border-line bg-canvas p-5 text-[13px]`}
      >
        <h2 id="rewind-title" className="text-[15px] font-semibold">
          Rewind to this message?
        </h2>
        <p className="line-clamp-3 rounded-lg border border-line bg-raised px-3 py-2 whitespace-pre-wrap text-dim">
          {props.preview || "(Images only)"}
        </p>
        <p id="rewind-text" className="leading-relaxed text-dim">
          This message and everything after it ({props.removedCount}{" "}
          {props.removedCount === 1 ? "message" : "messages"}) are removed from the thread. This
          cannot be undone. The message's text goes back into the box, so you can change it and send
          it again.
        </p>
        {props.providerKind === "agent" ? (
          <p className="leading-relaxed text-dim">
            {props.carriesConversation
              ? `${props.providerLabel} cannot go back inside its own session, so the next message starts a new one and brings the remaining conversation along as text. Its earlier tool calls and their results are not carried over.`
              : `${props.providerLabel} cannot go back inside its own session, so the next message starts a new one that knows nothing of this thread. The remaining messages stay here for you to read; say what it needs to know in your next message.`}
          </p>
        ) : null}
        {props.canRestoreFiles ? (
          <label className="flex items-start gap-2.5 rounded-lg border border-line px-3 py-2.5">
            <input
              type="checkbox"
              checked={restoreFiles}
              onChange={(event) => setRestoreFiles(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-(--color-accent)"
            />
            <span>
              Also put the project's files back to how they were before this message
              <span className="mt-0.5 block text-[12px] leading-snug text-dim">
                Every change since then is reverted, your own edits included; files ignored by git
                are left alone. You can undo this part afterwards.
              </span>
            </span>
          </label>
        ) : (
          <p className="text-[12px] leading-snug text-faint">
            The project's files are left as they are: there is no snapshot from before this message.
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={props.onCancel}
            className="h-8 rounded-lg border border-line-strong px-3.5 text-[13px] hover:bg-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className="h-8 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-white hover:bg-accent-strong disabled:opacity-50"
          >
            {restoreFiles ? "Rewind and restore files" : "Rewind"}
          </button>
        </div>
      </div>
    </div>
  );
}
