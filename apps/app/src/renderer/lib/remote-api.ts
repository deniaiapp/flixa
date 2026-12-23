import { INVOKE_METHODS, type AppApi, type InvokeMethod } from "../../shared/ipc";
import {
  isRemoteMethod,
  REMOTE_HEADER,
  REMOTE_PATHS,
  REMOTE_PUSH_CHANNELS,
} from "../../shared/remote";
import type { Settings, ThreadEvent, ThreadSummary } from "../../shared/types";
import { remoteMessages } from "../messages/remote";
import { messagesFor } from "./i18n";

/**
 * - `online`: the events of the computer arrive.
 * - `reconnecting`: they do not (the phone slept, the network changed, the app is closed).
 * - `signed-out`: this device is no longer paired.
 */
export type RemoteConnection = "connecting" | "online" | "reconnecting" | "signed-out";

type Listener<T> = (value: T) => void;

function listeners<T>() {
  const set = new Set<Listener<T>>();
  return {
    add(listener: Listener<T>): () => void {
      set.add(listener);
      return () => set.delete(listener);
    },
    emit(value: T): void {
      for (const listener of set) {
        listener(value);
      }
    },
  };
}

let connection: RemoteConnection = "connecting";
const connectionChanged = listeners<RemoteConnection>();

function setConnection(next: RemoteConnection): void {
  // Nothing brings a device back but pairing it again.
  if (connection !== next && connection !== "signed-out") {
    connection = next;
    connectionChanged.emit(next);
  }
}

export function remoteConnection(): RemoteConnection {
  return connection;
}

export function onRemoteConnection(listener: Listener<RemoteConnection>): () => void {
  return connectionChanged.add(listener);
}

/** An error this client makes itself, in the language the page shows when it happens. */
function ownError(key: "unreachable" | "notRemote" | "didNotCopy" | "onlyHttps"): Error {
  return new Error(messagesFor(remoteMessages)(key));
}

async function post(path: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", [REMOTE_HEADER]: "1" },
      body: JSON.stringify(body),
    });
  } catch {
    throw ownError("unreachable");
  }
  const reply = (await response.json().catch(() => null)) as {
    ok?: boolean;
    result?: unknown;
    error?: string;
  } | null;
  if (response.status === 401) {
    setConnection("signed-out");
  }
  if (!response.ok || !reply?.ok) {
    throw new Error(
      reply?.error ?? messagesFor(remoteMessages)("answeredWithError", { status: response.status }),
    );
  }
  return reply.result;
}

/** Show this device's pairing secret to the computer; it answers with the session cookie. */
export function pairDevice(secret: string): Promise<unknown> {
  return post(REMOTE_PATHS.pair, { secret });
}

/** Whether this device is paired; false also when the computer says it is not. */
export async function isPaired(): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(REMOTE_PATHS.session, { credentials: "same-origin" });
  } catch {
    throw ownError("unreachable");
  }
  return response.ok;
}

/** Unpair this device. */
export async function signOutDevice(): Promise<void> {
  await post(REMOTE_PATHS.signOut, {}).catch(() => undefined);
  setConnection("signed-out");
}

// ── Notifications ─────────────────────────────────────────────────────────

const NOTIFY_KEY = "flixa.remote.notifications";
const WORKER_URL = "/remote-sw.js";

/**
 * - `unsupported`: this browser shows no notifications for a page.
 * - `insecure`: it would, over HTTPS; this page was loaded over plain HTTP.
 */
export type NotificationState = "unsupported" | "insecure" | "off" | "blocked" | "on";

export function notificationState(): NotificationState {
  if (!window.isSecureContext) {
    return "insecure";
  }
  if (!("Notification" in window)) {
    return "unsupported";
  }
  if (Notification.permission === "denied") {
    return "blocked";
  }
  return Notification.permission === "granted" && localStorage.getItem(NOTIFY_KEY) === "1"
    ? "on"
    : "off";
}

/** The worker only shows notifications (phones' browsers take them from nowhere else). */
function registerWorker(): void {
  if (window.isSecureContext && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register(WORKER_URL).catch(() => undefined);
  }
}

/** Ask the browser's permission, on the user's tap. */
export async function enableNotifications(): Promise<NotificationState> {
  if (notificationState() === "off") {
    if ((await Notification.requestPermission()) === "granted") {
      localStorage.setItem(NOTIFY_KEY, "1");
      registerWorker();
    }
  }
  return notificationState();
}

export function disableNotifications(): NotificationState {
  localStorage.removeItem(NOTIFY_KEY);
  return notificationState();
}

async function notify(title: string, body: string, tag: string): Promise<void> {
  if (notificationState() !== "on" || document.visibilityState === "visible") {
    return;
  }
  const options = { body: body.slice(0, 200), tag };
  try {
    const registration = await navigator.serviceWorker?.getRegistration(WORKER_URL);
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
    new Notification(title, options);
  } catch {
    // This browser shows none for a page in the background.
  }
}

/** What an event of a thread is worth a notification for, if anything. */
export function noticeOf(event: ThreadEvent["event"]): string | null {
  const t = messagesFor(remoteMessages);
  if (event.type === "approval_requested") {
    return t("notifyApproval", { note: event.note });
  }
  if (event.type === "questions_asked") {
    return event.questions[0]?.question ?? t("agentHasQuestion");
  }
  if (event.type === "run_finished" && event.status !== "cancelled") {
    return event.status === "completed" ? event.summary || t("notifyFinished") : t("notifyFailed");
  }
  return null;
}

// ── The API ───────────────────────────────────────────────────────────────

function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text);
  }
  // Over plain HTTP a page has no clipboard API; a selected text box still copies.
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(box);
  box.select();
  const copied = document.execCommand("copy");
  box.remove();
  return copied ? Promise.resolve() : Promise.reject(ownError("didNotCopy"));
}

/**
 * `window.flixa` for a browser on a paired device: the methods a device may call go to the
 * computer over HTTP, its events come back as server-sent events, and what only makes
 * sense here (links, the clipboard) is done here. The rest is refused, as the server would.
 */
export function createRemoteApi(): AppApi {
  const invoke = (method: InvokeMethod, args: unknown[]) =>
    isRemoteMethod(method)
      ? post(`${REMOTE_PATHS.invoke}${method}`, args)
      : Promise.reject(ownError("notRemote"));

  const threadEvents = listeners<ThreadEvent>();
  const changed = {
    threadsChanged: listeners<void>(),
    providersChanged: listeners<void>(),
    settingsChanged: listeners<void>(),
  };
  const resync = listeners<void>();
  /** Thread titles, as the thread list last gave them: what a notification is headed. */
  const titles = new Map<string, string>();

  let source: EventSource | null = null;
  let everOnline = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** The session is being asked about. */
  let checking = false;

  const connect = () => {
    if (connection === "signed-out") {
      return;
    }
    source?.close();
    const stream = new EventSource(REMOTE_PATHS.events);
    source = stream;
    stream.addEventListener("ready", () => {
      setConnection("online");
      if (everOnline) {
        // Events were missed while it was away: everything shown is read again.
        resync.emit();
        changed.threadsChanged.emit();
        changed.providersChanged.emit();
        changed.settingsChanged.emit();
      }
      everOnline = true;
    });
    stream.addEventListener("threadEvent", (message) => {
      const event = JSON.parse((message as MessageEvent<string>).data) as ThreadEvent;
      threadEvents.emit(event);
      const notice = noticeOf(event.event);
      if (notice) {
        void notify(titles.get(event.threadId) ?? "Flixa", notice, event.threadId);
      }
    });
    for (const channel of REMOTE_PUSH_CHANNELS) {
      if (channel !== "threadEvent") {
        stream.addEventListener(channel, () => changed[channel].emit());
      }
    }
    // Sent only while the app runs from `pnpm dev`: the page was built again.
    stream.addEventListener("devReload", () => location.reload());
    stream.addEventListener("error", () => {
      setConnection("reconnecting");
      // The browser retries by itself, except after an answer that was no event stream
      // (the session was revoked, or something else answers there now): then this does.
      const reconnect = () => {
        if (stream.readyState === EventSource.CLOSED && source === stream && retry === null) {
          retry = setTimeout(() => {
            retry = null;
            connect();
          }, 3_000);
        }
      };
      // Whether the device was unpaired is known at once, not after the retries.
      if (!checking) {
        checking = true;
        void isPaired()
          .then((paired) => (paired ? reconnect() : setConnection("signed-out")), reconnect)
          .finally(() => {
            checking = false;
          });
      }
    });
  };
  connect();
  // A phone that wakes up may hold a stream that died without an error.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && connection !== "online") {
      connect();
    }
  });
  if (notificationState() === "on") {
    registerWorker();
  }

  const methods = Object.fromEntries(
    INVOKE_METHODS.map((method) => [method, (...args: unknown[]) => invoke(method, args)]),
  ) as unknown as AppApi;

  return {
    ...methods,
    remote: true,
    listThreads: async () => {
      const threads = (await invoke("listThreads", [])) as ThreadSummary[];
      titles.clear();
      for (const thread of threads) {
        titles.set(thread.id, thread.title);
      }
      return threads;
    },
    openExternal: async (url) => {
      if (new URL(url).protocol !== "https:") {
        throw ownError("onlyHttps");
      }
      window.open(url, "_blank", "noopener,noreferrer");
    },
    copyText,
    // The window saves the picks of a new thread as they are made; the computer remembers
    // them when the thread is created, so nothing is lost by not sending them from here.
    updateSettings: () => invoke("getSettings", []) as Promise<Settings>,
    // Nothing of these exists for a remote device; modules that ask when they load get none.
    listEditors: async () => [],
    listTerminals: async () => [],
    onThreadEvent: (listener) => threadEvents.add(listener),
    onThreadsChanged: (listener) => changed.threadsChanged.add(listener),
    onProvidersChanged: (listener) => changed.providersChanged.add(listener),
    onSettingsChanged: (listener) => changed.settingsChanged.add(listener),
    onResync: (listener) => resync.add(listener),
    onFlixaLogin: () => () => undefined,
    onTerminalEvent: () => () => undefined,
    onRemoteChanged: () => () => undefined,
    onUpdatesChanged: () => () => undefined,
  };
}
