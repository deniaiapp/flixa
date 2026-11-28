import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { CheckIcon, CopyIcon } from "./Icons";

/** Copies text through the main process and shows a check for a moment. */
export function CopyButton({
  getText,
  label = "Copy",
  className = "",
}: {
  getText: () => string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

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
      aria-label={copied ? "Copied" : label}
      data-tooltip={copied ? "Copied" : label}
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
