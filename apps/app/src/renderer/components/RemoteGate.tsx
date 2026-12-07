import { useEffect, useState, type ReactNode } from "react";
import { useMessages } from "../lib/i18n";
import { onRemoteConnection, remoteConnection } from "../lib/remote-api";
import { remoteMessages } from "../messages/remote";

/** The connection to the computer, as it changes. */
export function useRemoteConnection() {
  const [state, setState] = useState(remoteConnection);
  useEffect(() => {
    setState(remoteConnection());
    return onRemoteConnection(setState);
  }, []);
  return state;
}

/** A screen in place of the app: this device is not paired, or the computer is away. */
export function RemoteMessage(props: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-ui-22 leading-tight font-semibold tracking-tight">{props.title}</h1>
      <p className="max-w-sm text-ui-14 leading-relaxed text-dim">{props.children}</p>
      {props.action}
    </div>
  );
}

export function NotPaired({ reason }: { reason?: string }) {
  const t = useMessages(remoteMessages);
  return (
    <RemoteMessage title={t("notPaired")}>
      {reason ? t("howToPairAfter", { reason }) : t("howToPair")}
    </RemoteMessage>
  );
}

/**
 * Over the app while the computer cannot be heard: a line at the top while it reconnects,
 * the whole screen once this device was unpaired.
 */
export function RemoteBanner() {
  const t = useMessages(remoteMessages);
  const state = useRemoteConnection();
  // The app moves down by the line's height, so the line covers none of it (styles.css).
  useEffect(() => {
    document.documentElement.classList.toggle("remote-offline", state === "reconnecting");
  }, [state]);
  if (state === "signed-out") {
    return (
      <div className="fixed inset-0 z-[100] bg-canvas">
        <NotPaired reason={t("removedOrSignedOut")} />
      </div>
    );
  }
  if (state !== "reconnecting") {
    return null;
  }
  return (
    <div
      role="status"
      className="remote-banner fixed top-0 right-0 left-0 z-[90] truncate bg-amber-500 px-3 text-center text-ui-12 font-medium text-black"
    >
      {t("reconnecting")}
    </div>
  );
}
