import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { endAgentSessions } from "@deniai/flixa-core/node";
import { app, BrowserWindow, nativeTheme, Notification, session, shell } from "electron";
import { PUSH_CHANNELS } from "../shared/ipc";
import {
  baseProviderId,
  isAcpPresetId,
  isApiProviderId,
  type AcpPresetId,
  type ExtraProvider,
  type FlixaLoginEvent,
  type ProviderId,
  type TerminalEvent,
  type ThreadEvent,
} from "../shared/types";
import { snapshotTree } from "./git";
import { registerIpc } from "./ipc";
import { Attachments } from "./attachments";
import { readProviderEnv } from "./provider-settings";
import type { EnvSource, Provider } from "./providers/types";
import { ApiProvider } from "./providers/api";
import { createAcpPresetProvider } from "./providers/acp-agents";
import { createAntigravityProvider } from "./providers/antigravity";
import { ClaudeCodeProvider } from "./providers/claude-code";
import { CodexProvider } from "./providers/codex";
import { FlixaProvider } from "./providers/flixa";
import { ProviderRegistry } from "./providers/registry";
import { RunManager, type RunNotice } from "./runs";
import { Secrets } from "./secrets";
import { Store } from "./store";
import { TerminalManager, type PtySpawn } from "./terminals";

/** Vite dev server URL, set by `pnpm dev` only. */
const DEV_SERVER_URL = process.env["FLIXA_APP_DEV_URL"];
const RENDERER_FILE = join(import.meta.dirname, "../renderer/index.html");
const PRELOAD_FILE = join(import.meta.dirname, "../preload/index.cjs");

// No telemetry: Electron reports nothing unless its crash reporter is started (it never
// is), there is no auto-updater, and spellcheck is off (see webPreferences) because
// Chromium downloads its dictionaries from Google's CDN.

// A run from the source tree (`pnpm dev`, `pnpm start`) keeps its data beside the installed
// app's, in a folder of its own: the two then run at the same time (the single-instance lock
// is per data folder) and neither changes the other's settings, threads, or sign-ins.
// `FLIXA_APP_DATA_DIR` names the folder outright, for either kind of run.
const DATA_DIR_OVERRIDE = process.env["FLIXA_APP_DATA_DIR"]?.trim();
if (DATA_DIR_OVERRIDE) {
  app.setPath("userData", resolve(DATA_DIR_OVERRIDE));
} else if (!app.isPackaged) {
  app.setPath("userData", `${app.getPath("userData")} Dev`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
/** The "Interface scale" setting, in percent. */
let uiScale = 100;

function rendererOrigin(): string {
  return DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : "file://";
}

function isAppUrl(url: string): boolean {
  if (DEV_SERVER_URL) {
    return url.startsWith(rendererOrigin());
  }
  return url.startsWith(pathToFileURL(RENDERER_FILE).toString());
}

function broadcast(channel: string, payload?: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(channel, payload);
  }
}

/**
 * Height of the Windows caption buttons: the renderer's 44px top bar (which doubles as the
 * window's title bar) minus its bottom border, so the border stays visible under them.
 */
const TITLE_BAR_HEIGHT = 43;

/** Window colors matching `--bg` and `--fg` in the renderer's styles.css. */
function chromeColors(): { background: string; symbol: string } {
  return nativeTheme.shouldUseDarkColors
    ? { background: "#151517", symbol: "#ededf0" }
    : { background: "#ffffff", symbol: "#1a1a1c" };
}

/** Repaint the window background and the Windows caption buttons for the current theme. */
function applyChromeColors(window: BrowserWindow): void {
  const colors = chromeColors();
  window.setBackgroundColor(colors.background);
  if (process.platform === "win32") {
    window.setTitleBarOverlay({
      color: colors.background,
      symbolColor: colors.symbol,
      height: TITLE_BAR_HEIGHT,
    });
  }
}

function createWindow(): BrowserWindow {
  const colors = chromeColors();
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: "Deni AI Flixa App",
    backgroundColor: colors.background,
    // The renderer draws its own top bar: macOS keeps the traffic lights, Windows keeps
    // its caption buttons as an overlay, and Linux keeps the system title bar.
    titleBarStyle:
      process.platform === "darwin"
        ? "hiddenInset"
        : process.platform === "win32"
          ? "hidden"
          : "default",
    ...(process.platform === "win32"
      ? {
          titleBarOverlay: {
            color: colors.background,
            symbolColor: colors.symbol,
            height: TITLE_BAR_HEIGHT,
          },
        }
      : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_FILE,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      webviewTag: false,
    },
  });

  window.once("ready-to-show", () => window.show());
  // The zoom setting is applied to each page as it loads.
  window.webContents.on("did-finish-load", () => {
    window.webContents.setZoomFactor(uiScale / 100);
  });

  // Links open in the default browser; the window never navigates away from the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      if (url.startsWith("https://")) {
        void shell.openExternal(url);
      }
    }
  });

  if (DEV_SERVER_URL) {
    void window.loadURL(DEV_SERVER_URL);
  } else {
    void window.loadFile(RENDERER_FILE);
  }
  return window;
}

async function main(): Promise<void> {
  await app.whenReady();

  // The renderer needs no camera, microphone, notifications, or other permissions.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  session.defaultSession.setPermissionCheckHandler(() => false);

  const dataDir = app.getPath("userData");
  const store = new Store(dataDir);
  await store.init();
  const secrets = new Secrets(dataDir);
  const attachments = new Attachments(dataDir);

  // The theme setting drives `prefers-color-scheme` in the renderer and the window chrome.
  const initial = await store.getSettings();
  nativeTheme.themeSource = initial.theme;
  uiScale = initial.uiScale;
  nativeTheme.on("updated", () => {
    for (const window of BrowserWindow.getAllWindows()) {
      applyChromeColors(window);
    }
  });

  const settings = () => store.getSettings();
  const threadsChanged = () => broadcast(PUSH_CHANNELS.threadsChanged);
  const providersChanged = () => broadcast(PUSH_CHANNELS.providersChanged);
  store.onSettingsChanged = () => broadcast(PUSH_CHANNELS.settingsChanged);

  /** The environment variables the user set for an agent, read each time it starts a process. */
  const envOf =
    (id: ProviderId): EnvSource =>
    () =>
      readProviderEnv(secrets, id);
  const flixa = new FlixaProvider(
    secrets,
    app.getVersion(),
    async () => (await settings()).flixaCompactAt,
  );
  const codex = new CodexProvider(
    async () => (await settings()).codexPath,
    app.getVersion(),
    providersChanged,
    { env: envOf("codex") },
  );
  const compatibleUrl = async () => (await settings()).openaiCompatibleBaseUrl;
  const noBaseUrl = async () => "";
  const reasoningModels = async () => (await settings()).reasoningModels;
  const claudeCodeTelemetry = async () => (await settings()).claudeCodeTelemetry;
  const claudeCodeHarness = async () => (await settings()).claudeCodeHarness;
  /** A built-in provider added again in Settings: the same program or API, set up on its own. */
  const createExtra = (extra: ExtraProvider): Provider => {
    const base = baseProviderId(extra.id);
    const identity = {
      id: extra.id,
      label: extra.name,
      env: envOf(extra.id),
      harness: claudeCodeHarness,
    };
    if (base === "codex") {
      return new CodexProvider(
        async () => extra.path,
        app.getVersion(),
        providersChanged,
        identity,
      );
    }
    if (base === "claude-code") {
      return new ClaudeCodeProvider(
        async () => extra.path,
        claudeCodeTelemetry,
        undefined,
        identity,
      );
    }
    if (base === "antigravity") {
      return createAntigravityProvider({
        ...identity,
        path: async () => extra.path,
        onChanged: providersChanged,
      });
    }
    if (isAcpPresetId(base)) {
      return createAcpPresetProvider(base, {
        ...identity,
        path: async () => extra.path,
        onChanged: providersChanged,
      });
    }
    if (isApiProviderId(base)) {
      return new ApiProvider(base, secrets, async () => extra.baseUrl, reasoningModels, identity);
    }
    throw new Error("This provider cannot be added again.");
  };
  /** OpenCode, Grok Build or Pi, at the path Settings has for it. */
  const acpPreset = (id: AcpPresetId) =>
    createAcpPresetProvider(id, {
      path: async () => (await settings()).agentPaths[id] ?? "",
      onChanged: providersChanged,
      env: envOf(id),
    });
  const providers = new ProviderRegistry(
    {
      flixa,
      codex,
      "claude-code": new ClaudeCodeProvider(
        async () => (await settings()).claudeCodePath,
        claudeCodeTelemetry,
        undefined,
        { env: envOf("claude-code"), harness: claudeCodeHarness },
      ),
      antigravity: createAntigravityProvider({
        path: async () => (await settings()).antigravityPath,
        onChanged: providersChanged,
        env: envOf("antigravity"),
      }),
      opencode: acpPreset("opencode"),
      grok: acpPreset("grok"),
      pi: acpPreset("pi"),
      anthropic: new ApiProvider("anthropic", secrets, noBaseUrl, reasoningModels),
      openai: new ApiProvider("openai", secrets, noBaseUrl, reasoningModels),
      google: new ApiProvider("google", secrets, noBaseUrl, reasoningModels),
      openrouter: new ApiProvider("openrouter", secrets, noBaseUrl, reasoningModels),
      "openai-compatible": new ApiProvider(
        "openai-compatible",
        secrets,
        compatibleUrl,
        reasoningModels,
      ),
    },
    settings,
    createExtra,
    envOf,
  );

  // A local system notification, only while the window is in the background.
  const notify = (notice: RunNotice) => {
    void settings().then((current) => {
      if (!current.notifications || !Notification.isSupported() || mainWindow?.isFocused()) {
        return;
      }
      const body =
        notice.kind === "approval"
          ? `Needs approval: ${notice.note}`
          : notice.status === "completed"
            ? "The run finished."
            : "The run failed.";
      const notification = new Notification({ title: notice.title, body: body.slice(0, 200) });
      notification.on("click", () => {
        if (mainWindow?.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow?.show();
        mainWindow?.focus();
      });
      notification.show();
    });
  };

  const runs = new RunManager(
    store,
    providers,
    (event: ThreadEvent) => broadcast(PUSH_CHANNELS.threadEvent, event),
    threadsChanged,
    notify,
    async (projectPath) => ((await settings()).turnSnapshots ? snapshotTree(projectPath) : null),
    attachments,
    async () => (await settings()).generateTitles,
  );
  providers.connect({
    backgroundTasksChanged: (threadId, tasks) => runs.setBackgroundTasks(threadId, tasks),
    wake: (threadId) => runs.wake(threadId),
  });

  // The pseudoterminal library is a native module with a prebuilt binary per platform;
  // it is loaded when the first terminal is opened, so a build without one still starts.
  const terminals = new TerminalManager(
    async () => {
      const pty = await import("@lydell/node-pty");
      return (pty.default ?? pty).spawn as PtySpawn;
    },
    (event: TerminalEvent) => broadcast(PUSH_CHANNELS.terminalEvent, event),
  );

  registerIpc({
    store,
    terminals,
    secrets,
    runs,
    attachments,
    providers,
    flixa,
    threadsChanged,
    providersChanged,
    themeChanged: (theme) => {
      nativeTheme.themeSource = theme;
    },
    uiScaleChanged: (scale) => {
      uiScale = scale;
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.setZoomFactor(scale / 100);
      }
    },
    pushFlixaLogin: (event: FlixaLoginEvent) => broadcast(PUSH_CHANNELS.flixaLogin, event),
    isTrustedSender: (event) => {
      const url = event.senderFrame?.url ?? "";
      return isAppUrl(url);
    },
  });

  mainWindow = createWindow();

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
  app.on("before-quit", () => {
    // The user's SessionEnd hooks, for the threads that ran. Not waited for: the app quits.
    void endAgentSessions("exit");
    runs.stopAll();
    providers.dispose();
    terminals.dispose();
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}

void main();
