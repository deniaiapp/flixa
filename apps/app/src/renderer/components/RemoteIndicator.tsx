import { useEffect, useState } from "react";
import type { RemoteState } from "../../shared/remote";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { IS_REMOTE } from "../lib/platform";
import { remoteMessages } from "../messages/remote";

/**
 * In the sidebar's footer while remote access listens: that it does, and how many devices
 * have the app open. Nothing is shown while it is off.
 */
export function RemoteIndicator({ onOpen }: { onOpen: () => void }) {
  const t = useMessages(remoteMessages);
  const [state, setState] = useState<RemoteState | null>(null);
  useEffect(() => {
    if (IS_REMOTE) {
      return;
    }
    const load = () => void api.remoteState().then(setState, () => undefined);
    load();
    return api.onRemoteChanged(load);
  }, []);
  if (!state?.running) {
    return null;
  }
  const connected = state.sessions.filter((session) => session.connected).length;
  const text = connected === 0 ? t("remoteAccessOn") : t.plural("remoteAccessDevices", connected);
  return (
    <button
      type="button"
      onClick={onOpen}
      data-tooltip={t("listeningOn", {
        address: state.settings.address,
        port: state.settings.port,
      })}
      className="mb-1 flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-ui-12 text-dim hover:bg-hover hover:text-fg"
    >
      <span
        aria-hidden="true"
        className={`ml-1 h-2 w-2 shrink-0 rounded-full ${connected > 0 ? "bg-emerald-500" : "bg-amber-500"}`}
      />
      <span className="min-w-0 flex-1 truncate">{text}</span>
    </button>
  );
}
