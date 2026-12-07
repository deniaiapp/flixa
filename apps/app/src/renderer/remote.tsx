import { StrictMode, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { NotPaired, RemoteBanner, RemoteMessage } from "./components/RemoteGate";
import { useAppLocale, useMessages } from "./lib/i18n";
import { createRemoteApi, isPaired, pairDevice } from "./lib/remote-api";
import { remoteMessages } from "./messages/remote";
import "./lib/font-faces";
import "./styles.css";

/**
 * What is shown before the app: in the browser's language, since the language set in the
 * app is known only once this device is paired and `App` has read the settings.
 */
function BrowserLanguage({ children }: { children?: ReactNode }) {
  useAppLocale(undefined);
  return children;
}

function CannotReach({ detail }: { detail: string }) {
  const t = useMessages(remoteMessages);
  return (
    <RemoteMessage
      title={t("cannotReachTitle")}
      action={
        <button
          type="button"
          onClick={() => location.reload()}
          className="mt-2 h-10 rounded-lg bg-accent px-5 text-ui-14 font-medium text-white"
        >
          {t("tryAgain")}
        </button>
      }
    >
      {detail}
    </RemoteMessage>
  );
}

/**
 * The page a paired device opens (remote access). It pairs with the secret in the link's
 * fragment, then shows the app itself over `createRemoteApi` in place of the preload API.
 */
async function start(): Promise<void> {
  const container = document.getElementById("root");
  if (!container) {
    return;
  }
  const root = createRoot(container);
  document.documentElement.classList.add("remote");
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  document.documentElement.classList.toggle("dark", dark.matches);

  // The secret is in the fragment, which no request carries. It leaves the address bar
  // (and the history) before anything else happens.
  const secret = location.hash.slice(1);
  if (secret) {
    history.replaceState(null, "", location.pathname);
  }
  // A pairing link opened where the page already is only changes the fragment: start over
  // with it.
  window.addEventListener("hashchange", () => {
    if (location.hash.length > 1) {
      location.reload();
    }
  });

  // The language is set before the first request, so its error is in it too.
  flushSync(() => root.render(<BrowserLanguage />));

  try {
    let reason: string | undefined;
    if (secret) {
      await pairDevice(secret).catch((error: unknown) => {
        reason = error instanceof Error ? error.message : String(error);
      });
    }
    if (!(await isPaired())) {
      root.render(
        <BrowserLanguage>
          <NotPaired reason={reason} />
        </BrowserLanguage>,
      );
      return;
    }
  } catch (error) {
    root.render(
      <BrowserLanguage>
        <CannotReach detail={error instanceof Error ? error.message : String(error)} />
      </BrowserLanguage>,
    );
    return;
  }

  // The app's modules read `window.flixa` as they load, so it is there first.
  window.flixa = createRemoteApi();
  const [{ App }, { TooltipLayer }] = await Promise.all([
    import("./App"),
    import("./components/Tooltip"),
  ]);
  root.render(
    <StrictMode>
      <App />
      <TooltipLayer />
      <RemoteBanner />
    </StrictMode>,
  );
}

void start();
