import { useState } from "react";
import type { UpdateCheck } from "../../shared/types";
import { api, describeError } from "../lib/api";
import { SpinnerIcon } from "./Icons";

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-[13px] hover:bg-hover disabled:opacity-50";
const primaryClass =
  "h-8 shrink-0 rounded-lg bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-strong disabled:opacity-50";

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; result: UpdateCheck }
  | { kind: "failed"; message: string };

function releaseDate(publishedAt: string): string {
  const time = Date.parse(publishedAt);
  return Number.isNaN(time) ? "" : new Date(time).toLocaleDateString();
}

/**
 * Settings → About: asks GitHub for a newer release when the button is clicked, and only
 * then. The app installs nothing; a newer release gets a link to its page.
 */
export function UpdateCheckRow({ onError }: { onError: (error: unknown) => void }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  const check = () => {
    setState({ kind: "checking" });
    api.checkForUpdate().then(
      (result) => setState({ kind: "done", result }),
      (error: unknown) => setState({ kind: "failed", message: describeError(error) }),
    );
  };

  const latest = state.kind === "done" ? state.result.latest : null;
  const date = latest ? releaseDate(latest.publishedAt) : "";

  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClass}
          disabled={state.kind === "checking"}
          onClick={check}
        >
          Check for updates
        </button>
        {latest ? (
          <button
            type="button"
            className={primaryClass}
            onClick={() => void api.openExternal(latest.url).catch(onError)}
          >
            Open the download page
          </button>
        ) : null}
        <span role="status" className="flex min-w-0 items-center gap-1.5 text-[13px]">
          {state.kind === "checking" ? (
            <>
              <SpinnerIcon className="h-3.5 w-3.5" /> Asking GitHub…
            </>
          ) : null}
          {state.kind === "done" && !latest ? "You have the newest version." : null}
          {latest ? (
            <>
              Version <span className="font-mono text-[12px]">{latest.version}</span> is available
              {date ? ` (released ${date})` : ""}.
            </>
          ) : null}
          {state.kind === "failed" ? (
            <span className="text-red-600 dark:text-red-400">{state.message}</span>
          ) : null}
        </span>
      </div>
      <p className="text-[12px] leading-relaxed text-dim">
        The app never checks by itself. A click asks GitHub for the public list of releases, without
        your version, an identifier, or an account. Nothing is downloaded or installed: to update,
        get the installer from the release page and install it over this version.
      </p>
    </div>
  );
}
