import { useState } from "react";
import type { ProviderKind } from "../../shared/types";
import { useMessages } from "../lib/i18n";
import { dialogMessages } from "../messages/dialogs";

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
  const t = useMessages(dialogMessages);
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
        className={`${props.closing ? "pop-out" : "pop-in"} shadow-pop flex w-full max-w-md flex-col gap-3 rounded-2xl border border-line bg-canvas p-5 text-ui-13`}
      >
        <h2 id="rewind-title" className="text-ui-15 font-semibold">
          {t("rewindTitle")}
        </h2>
        <p className="line-clamp-3 rounded-lg border border-line bg-raised px-3 py-2 whitespace-pre-wrap text-dim">
          {props.preview || t("imagesOnly")}
        </p>
        <p id="rewind-text" className="leading-relaxed text-dim">
          {t.plural("rewindRemoves", props.removedCount)}
        </p>
        {props.providerKind === "agent" ? (
          <p className="leading-relaxed text-dim">
            {t(
              props.carriesConversation
                ? "newSessionWithConversation"
                : "newSessionWithoutConversation",
              { provider: props.providerLabel },
            )}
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
              {t("restoreFiles")}
              <span className="mt-0.5 block text-ui-12 leading-snug text-dim">
                {t("restoreFilesDetail")}
              </span>
            </span>
          </label>
        ) : (
          <p className="text-ui-12 leading-snug text-faint">{t("noSnapshot")}</p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={busy}
            onClick={props.onCancel}
            className="h-8 rounded-lg border border-line-strong px-3.5 text-ui-13 hover:bg-hover disabled:opacity-50"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className="h-8 rounded-lg bg-accent px-3.5 text-ui-13 font-medium text-white hover:bg-accent-strong disabled:opacity-50"
          >
            {t(restoreFiles ? "rewindAndRestore" : "rewind")}
          </button>
        </div>
      </div>
    </div>
  );
}
