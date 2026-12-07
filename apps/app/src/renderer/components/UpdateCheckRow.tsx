import { useState } from "react";
import type { UpdateCheck } from "../../shared/types";
import type { Locale } from "../../shared/i18n";
import { api, describeError } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { licensesMessages } from "../messages/licenses";
import { SpinnerIcon } from "./Icons";

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-ui-13 hover:bg-hover disabled:opacity-50";
const primaryClass =
  "h-8 shrink-0 rounded-lg bg-accent px-3 text-ui-13 font-medium text-white hover:bg-accent-strong disabled:opacity-50";

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; result: UpdateCheck }
  | { kind: "failed"; message: string };

function releaseDate(publishedAt: string, locale: Locale): string {
  const time = Date.parse(publishedAt);
  return Number.isNaN(time) ? "" : new Date(time).toLocaleDateString(locale);
}

/**
 * Settings → About: asks GitHub for a newer release when the button is clicked, and only
 * then. The app installs nothing; a newer release gets a link to its page.
 */
export function UpdateCheckRow({ onError }: { onError: (error: unknown) => void }) {
  const t = useMessages(licensesMessages);
  const [state, setState] = useState<State>({ kind: "idle" });

  const check = () => {
    setState({ kind: "checking" });
    api.checkForUpdate().then(
      (result) => setState({ kind: "done", result }),
      (error: unknown) => setState({ kind: "failed", message: describeError(error) }),
    );
  };

  const latest = state.kind === "done" ? state.result.latest : null;
  const date = latest ? releaseDate(latest.publishedAt, t.locale) : "";

  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          disabled={state.kind === "checking"}
          onClick={check}
        >
          {t("checkForUpdates")}
        </button>
        {latest ? (
          <button
            type="button"
            className={primaryClass}
            onClick={() => void api.openExternal(latest.url).catch(onError)}
          >
            {t("openDownloadPage")}
          </button>
        ) : null}
        <span role="status" className="flex min-w-0 items-center gap-1.5 text-ui-13">
          {state.kind === "checking" ? (
            <>
              <SpinnerIcon className="h-3.5 w-3.5" /> {t("askingGitHub")}
            </>
          ) : null}
          {state.kind === "done" && !latest ? t("newestVersion") : null}
          {latest
            ? t.rich(date ? "versionAvailableReleased" : "versionAvailable", {
                version: <span className="font-mono text-ui-12">{latest.version}</span>,
                date,
              })
            : null}
          {state.kind === "failed" ? (
            <span className="text-red-600 dark:text-red-400">{state.message}</span>
          ) : null}
        </span>
      </div>
      <p className="text-ui-12 leading-relaxed text-dim">{t("updateCheckText")}</p>
    </div>
  );
}
