import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { commonMessages } from "../messages/common";
import { CheckIcon, CopyIcon } from "./Icons";

/** Copies text through the main process and shows a check for a moment. */
export function CopyButton({
  getText,
  label,
  className = "",
}: {
  getText: () => string;
  /** What it copies, already in the window's language; "Copy" without it. */
  label?: string;
  className?: string;
}) {
  const t = useMessages(commonMessages);
  const [copied, setCopied] = useState(false);
  const name = copied ? t("copied") : (label ?? t("copy"));

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      aria-label={name}
      data-tooltip={name}
      onClick={() => {
        void api.copyText(getText()).then(
          () => setCopied(true),
          () => undefined,
        );
      }}
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-hover hover:text-fg ${className}`}
    >
      {copied ? (
        <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />
      ) : (
        <CopyIcon className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
