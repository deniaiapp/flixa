import { useMessages } from "../lib/i18n";
import { useUpdates } from "../lib/use-updates";
import { updatesMessages } from "../messages/updates";

/**
 * In the sidebar's footer while a check has found something newer: a release of the app, or
 * versions of the agents. Nothing is shown otherwise.
 */
export function UpdateIndicator({ onOpen }: { onOpen: () => void }) {
  const t = useMessages(updatesMessages);
  const updates = useUpdates();
  const release = updates?.app.latest;
  const agents = updates?.agents.programs?.filter((program) => program.updateAvailable).length ?? 0;
  if (!release && agents === 0) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      data-tooltip={t("openUpdates")}
      className="mb-1 flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-ui-12 text-dim hover:bg-hover hover:text-fg"
    >
      <span aria-hidden="true" className="ml-1 h-2 w-2 shrink-0 rounded-full bg-accent" />
      <span className="min-w-0 flex-1 truncate">
        {release
          ? t("indicatorApp", { version: release.version })
          : t.plural("indicatorAgents", agents)}
      </span>
    </button>
  );
}
