import type { InvokeMethod } from "./ipc";
import type { ApprovalLevel, Settings } from "./types";

/**
 * Remote access: a browser on another device (a phone) follows and steers the threads of
 * this app while it runs. Off unless the user turns it on; nothing listens until then.
 */
export interface RemoteSettings {
  enabled: boolean;
  /** The address of this computer the server listens on: one of its interfaces', never all. */
  address: string;
  port: number;
  /**
   * Other names this computer is reached by (a MagicDNS name, the name a reverse proxy
   * serves it under). Requests for any other `Host` are refused.
   */
  hosts: string[];
  /** Paired devices may pick a thread's approval mode. Off: they answer, but cannot loosen. */
  allowApprovalChanges: boolean;
  /**
   * A certificate (PEM) and its private key, as paths on this computer: with both, the
   * server speaks HTTPS. Empty: plain HTTP, which only loopback and Tailscale addresses
   * may have (`needsCertificate`).
   */
  certFile: string;
  keyFile: string;
}

/**
 * Whether an address of this kind is served only over HTTPS. A network's own address is:
 * on ordinary Wi-Fi anyone could read and change plain HTTP. Tailscale encrypts what it
 * carries, and loopback leaves the computer only through a proxy the user set up.
 */
export function needsCertificate(kind: RemoteAddress["kind"]): boolean {
  return kind === "lan";
}

/** Not a port another well-known program listens on by default. */
export const DEFAULT_REMOTE_PORT = 47821;

export const DEFAULT_REMOTE_SETTINGS: RemoteSettings = {
  enabled: false,
  address: "127.0.0.1",
  port: DEFAULT_REMOTE_PORT,
  hosts: [],
  allowApprovalChanges: false,
  certFile: "",
  keyFile: "",
};

export const MAX_REMOTE_HOSTS = 8;
/** How many devices can be paired at once. */
export const MAX_REMOTE_SESSIONS = 10;
/** Wrong pairing secrets in a row before the link stops working until a new one is made. */
export const MAX_PAIRING_FAILURES = 5;

/** A host name as a `Host` header carries it, without a port. */
export function isHostName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(
      value,
    )
  );
}

export function isRemotePort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;
}

/** An address of this computer that the server can listen on. */
export interface RemoteAddress {
  address: string;
  /** The interface's name, as the system gives it. */
  name: string;
  kind: "tailscale" | "loopback" | "lan";
}

/** A device that was paired. */
export interface RemoteSessionInfo {
  /** Names the session in `remoteRevoke`; not what the device holds. */
  id: string;
  /** From its User-Agent: `Safari on iPhone`. */
  device: string;
  createdAt: number;
  lastSeenAt: number;
  /** It has the app open now. */
  connected: boolean;
}

/**
 * Why remote access is not listening, for Settings to say in its own language. `other`
 * carries the system's or the certificate's own words.
 */
export type RemoteError =
  | { kind: "portInUse"; port: number }
  | { kind: "portDenied"; port: number }
  | { kind: "addressGone"; address: string }
  | { kind: "needsCertificate" }
  | { kind: "notBuilt" }
  | { kind: "other"; message: string };

/**
 * Where the certificate in use comes from: Tailscale's (`remoteTailscaleCertificate`), one
 * the app made with its own authority or self-signed (`remoteMakeCertificate`), or files
 * of the user's own.
 */
export type CertificateKind = "tailscale" | "authority" | "self-signed" | "files";
/** The certificates the app can make itself. */
export type MadeCertificateKind = "authority" | "self-signed";

/** Where a device downloads the app's own authority, to install it. */
export const AUTHORITY_PATH = "/flixa-local-authority.crt";

/** What Settings shows about remote access. */
export interface RemoteState {
  settings: RemoteSettings;
  /** The server is listening. */
  running: boolean;
  /** Why it is not, when it should be (the port is taken, the address is gone). */
  error: RemoteError | null;
  /**
   * The certificate the server speaks HTTPS with: the names and addresses it is for and the
   * ISO time it expires. Null over plain HTTP, and while the server is off.
   */
  certificate: { names: string[]; addresses: string[]; validTo: string } | null;
  /** Where the certificate in the settings comes from; null without one. */
  certificateKind: CertificateKind | null;
  /**
   * The app's own authority, once made: its SHA-256 fingerprint, for the user to compare on
   * the device, and the setup page a device opens to install it (plain HTTP on a port
   * of its own), while the server uses it.
   */
  authority: { fingerprint: string; url: string | null } | null;
  /** This computer has a Wi-Fi or wired address on a private network to make one for. */
  canMakeCertificate: boolean;
  /** The addresses of this computer to pick from: Tailscale's first. */
  addresses: RemoteAddress[];
  /**
   * The link a new device opens to pair: `http://<address>:<port>/#<secret>`. Null while
   * the server is off, and after too many wrong secrets (`pairingLocked`).
   */
  pairingUrl: string | null;
  pairingLocked: boolean;
  sessions: RemoteSessionInfo[];
}

/**
 * What a paired device may call. Everything else of `INVOKE_METHODS` is in
 * `LOCAL_ONLY_METHODS`: a method in neither fails the build's tests, so a new one is
 * never reachable from the network by accident.
 */
export const REMOTE_METHODS = [
  "appInfo",
  "getSettings",
  "listProjects",
  "listThreads",
  "getThread",
  "createThread",
  "updateThread",
  "sendMessage",
  "readAttachment",
  "searchFiles",
  "removeQueuedMessage",
  "sendQueuedMessage",
  "stopBackgroundTask",
  "stopRun",
  "respondApproval",
  "respondQuestions",
  "gitStatus",
  "gitBranches",
  "gitDiff",
  "listProviders",
  "providerStatus",
  "listModels",
  "listCommands",
  "flixaUsage",
  "agentUsage",
] as const satisfies readonly InvokeMethod[];

export type RemoteMethod = (typeof REMOTE_METHODS)[number];

/** What only the app's own window may call: keys, sign-ins, settings, files, and the rest. */
export const LOCAL_ONLY_METHODS = [
  "openExternal",
  "copyText",
  "openDataFolder",
  "listLicenses",
  "openChromiumLicenses",
  "updatesState",
  "checkForUpdate",
  "installUpdate",
  "readAgentVersions",
  "checkAgentUpdates",
  "updateAgent",
  "listEditors",
  "openProjectIn",
  "updateSettings",
  "addProject",
  "addProjectFolders",
  "setProjectFolders",
  "renameProject",
  "removeProject",
  "deleteThread",
  "rewindThread",
  "restoreFiles",
  "gitCheckout",
  "listPullRequests",
  "getPullRequest",
  "gitCommit",
  "createPullRequest",
  "listTerminals",
  "openTerminal",
  "readTerminal",
  "writeTerminal",
  "resizeTerminal",
  "closeTerminal",
  "startFlixaLogin",
  "cancelFlixaLogin",
  "signOutFlixa",
  "externalTools",
  "connectExternalTool",
  "disconnectExternalTool",
  "startCodexLogin",
  "signOutCodex",
  "startAgentLogin",
  "installAgent",
  "setApiKey",
  "clearApiKey",
  "getProviderEnv",
  "setProviderEnv",
  "remoteState",
  "remoteNewPairingLink",
  "remoteRevoke",
  "remoteTailscaleCertificate",
  "remoteMakeCertificate",
  "remoteDeleteAuthority",
] as const satisfies readonly InvokeMethod[];

export function isRemoteMethod(value: unknown): value is RemoteMethod {
  return (REMOTE_METHODS as readonly unknown[]).includes(value);
}

/** From the one that asks most to the one that asks nothing. */
const APPROVAL_ORDER: readonly ApprovalLevel[] = ["manual", "safe", "auto", "full"];

/** `wanted`, unless it asks less often than `limit` does: then `limit`. */
export function capApproval(wanted: unknown, limit: ApprovalLevel): ApprovalLevel {
  const rank = APPROVAL_ORDER.indexOf(wanted as ApprovalLevel);
  return rank >= 0 && rank <= APPROVAL_ORDER.indexOf(limit) ? (wanted as ApprovalLevel) : limit;
}

/**
 * The settings a paired device gets: what the window needs to draw, and nothing that names
 * a place on this computer (programs' paths, servers' addresses, agents' commands) or how
 * remote access itself is set up beyond what the device may do.
 */
export function settingsForRemote(settings: Settings): Settings {
  return {
    ...settings,
    claudeCodePath: "",
    codexPath: "",
    antigravityPath: "",
    agentPaths: {},
    openaiCompatibleBaseUrl: "",
    acpAgents: settings.acpAgents.map((agent) => ({ ...agent, command: "", args: [] })),
    extraProviders: settings.extraProviders.map((extra) => ({ ...extra, path: "", baseUrl: "" })),
    preferredEditor: "",
    remoteAccess: {
      ...DEFAULT_REMOTE_SETTINGS,
      enabled: true,
      allowApprovalChanges: settings.remoteAccess.allowApprovalChanges,
    },
  };
}

/** The server's events to a device: the channels the window gets, minus the local ones. */
export type RemotePush =
  | { channel: "threadEvent"; payload: unknown }
  | { channel: "threadsChanged" }
  | { channel: "providersChanged" }
  | { channel: "settingsChanged" }
  /**
   * Development only (`pnpm dev`): the page was built again, and devices load it anew. Not
   * one of the window's channels: the main process sends it itself.
   */
  | { channel: "devReload" };

export const REMOTE_PUSH_CHANNELS = [
  "threadEvent",
  "threadsChanged",
  "providersChanged",
  "settingsChanged",
] as const;

/** Sent with every request that changes something: a page of another site cannot set it. */
export const REMOTE_HEADER = "x-flixa-remote";

/** The API's paths. */
export const REMOTE_PATHS = {
  pair: "/api/pair",
  session: "/api/session",
  signOut: "/api/signout",
  events: "/api/events",
  invoke: "/api/invoke/",
} as const;
