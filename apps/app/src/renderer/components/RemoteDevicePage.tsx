import { useState } from "react";
import {
  disableNotifications,
  enableNotifications,
  notificationState,
  signOutDevice,
  type NotificationState,
} from "../lib/remote-api";
import { useMessages } from "../lib/i18n";
import { remoteMessages } from "../messages/remote";
import { useRemoteConnection } from "./RemoteGate";
import { TopBar } from "./TopBar";

/** What the page says about each state of its notifications: keys of its messages. */
const NOTIFICATION_NOTES = {
  on: "notificationsOn",
  off: "notificationsOff",
  blocked: "notificationsBlocked",
  insecure: "notificationsInsecure",
  unsupported: "notificationsUnsupported",
} as const satisfies Record<NotificationState, keyof typeof remoteMessages.en>;

/**
 * What a paired device has in place of Settings: its connection, its notifications, and
 * signing out. The app's settings stay on the computer.
 */
export function RemoteDevicePage() {
  const t = useMessages(remoteMessages);
  const connection = useRemoteConnection();
  const [notifications, setNotifications] = useState(notificationState);
  const canToggle = notifications === "on" || notifications === "off";
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar>
        <h1 className="text-ui-13 font-medium">{t("thisDevice")}</h1>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-xl flex-col gap-3 px-4 py-6 text-ui-14">
          <section className="rounded-xl border border-line bg-raised p-5">
            <h2 className="mb-1.5 font-semibold">{t("connection")}</h2>
            <p className="leading-relaxed text-dim">
              {t(connection === "online" ? "connected" : "notConnected")}
            </p>
          </section>
          <section className="rounded-xl border border-line bg-raised p-5">
            <h2 className="mb-1.5 font-semibold">{t("notifications")}</h2>
            <p className="mb-3 leading-relaxed text-dim">{t(NOTIFICATION_NOTES[notifications])}</p>
            {canToggle ? (
              <button
                type="button"
                onClick={() => {
                  if (notifications === "on") {
                    setNotifications(disableNotifications());
                  } else {
                    void enableNotifications().then(setNotifications, () => undefined);
                  }
                }}
                className="h-10 rounded-lg border border-line-strong px-4 hover:bg-hover"
              >
                {t(notifications === "on" ? "turnNotificationsOff" : "turnNotificationsOn")}
              </button>
            ) : null}
          </section>
          <section className="rounded-xl border border-line bg-raised p-5">
            <h2 className="mb-1.5 font-semibold">{t("signOut")}</h2>
            <p className="mb-3 leading-relaxed text-dim">{t("signOutNote")}</p>
            <button
              type="button"
              onClick={() => void signOutDevice()}
              className="h-10 rounded-lg border border-line-strong px-4 hover:bg-hover"
            >
              {t("signOutDevice")}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
