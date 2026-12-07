import { useState } from "react";
import type { ProviderId, ProviderStatus } from "../../shared/types";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { licensesMessages } from "../messages/licenses";
import { SpinnerIcon } from "./Icons";

/**
 * The button that installs an agent the app did not find, with the agent's own installer.
 * It shows only while the provider says it can be installed (`ProviderStatus.install`);
 * when the installer ends, the main process tells every view to read the status again.
 */
export function InstallAgent({
  provider,
  label,
  status,
  compact = false,
  onError,
}: {
  provider: ProviderId;
  /** The agent's name, for the button. */
  label: string;
  status: ProviderStatus | null | undefined;
  /** Only the button, for a place with no room for the command under it. */
  compact?: boolean;
  onError: (error: unknown) => void;
}) {
  const t = useMessages(licensesMessages);
  const [installing, setInstalling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const command = status?.state === "unavailable" ? status.install : undefined;
  if (!command && !installing) {
    return null;
  }

  const install = () => {
    setInstalling(true);
    setFailure(null);
    api
      .installAgent(provider)
      .then((result) => {
        if (!result.ok) {
          setFailure(result.error ?? t("installerFailed"));
          if (compact) {
            onError(result.error ?? t("installerFailed"));
          }
        }
      }, onError)
      .finally(() => setInstalling(false));
  };

  const button = (
    <button
      type="button"
      disabled={installing}
      onClick={install}
      data-tooltip={command ? t("installerHint", { agent: label, command }) : undefined}
      className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-ui-12 font-medium text-white hover:bg-accent-strong disabled:opacity-70"
    >
      {installing ? <SpinnerIcon className="h-3.5 w-3.5" /> : null}
      {installing ? t("installing") : t("install", { agent: label })}
    </button>
  );
  if (compact) {
    return button;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {button}
        {command ? (
          <span className="min-w-0 text-ui-12 text-dim">
            {t.rich("runsCommand", {
              command: <code className="font-mono text-ui-11.5">{command}</code>,
            })}
          </span>
        ) : null}
      </div>
      {installing ? (
        <p className="text-ui-12 text-dim" role="status">
          {t("installingText")}
        </p>
      ) : null}
      {failure ? (
        <p className="text-ui-12 whitespace-pre-wrap text-red-600 dark:text-red-400" role="alert">
          {failure}
        </p>
      ) : null}
    </div>
  );
}
