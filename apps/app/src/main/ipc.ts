import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import { INVOKE_METHODS, invokeChannel, type AppApi, type InvokeMethod } from "../shared/ipc";
import { isLanguage } from "../shared/i18n";
import { isBinding, isKeyActionId } from "../shared/keybindings";
import {
  pickProjectFolder,
  projectFolders,
  CLAUDE_CODE_HARNESSES,
  MAX_PROJECT_NAME,
  MAX_PULL_REQUEST_BODY,
  MAX_PULL_REQUEST_TITLE,
  NO_PROJECT_ID,
  TERMINAL_ID,
  APPROVAL_LEVELS,
  effortKey,
  CHAT_WIDTHS,
  CHAT_FONT_SIZES,
  CODE_FONT_SIZES,
  COMPACT_SIZES,
  MAX_PROVIDER_NAME_LENGTH,
  isBuiltinProviderId,
  type ProviderNames,
  SEND_SHORTCUTS,
  UI_SCALES,
  TEXT_SCALES,
  isFontList,
  MAX_FONTS,
  ACP_PRESET_IDS,
  AGENT_PROGRAM_IDS,
  EXTERNAL_TOOL_IDS,
  BUILTIN_PROVIDER_LABELS,
  baseProviderId,
  isAcpPresetId,
  isAgentProvider,
  type AcpPresetId,
  type ExternalToolId,
  isApiProvider,
  isExtraProviderId,
  isProviderId,
  type AcpAgentConfig,
  type ApiProviderId,
  type ApprovalLevel,
  type ExtraProviderId,
  type Project,
  type ProviderId,
  type Settings,
  type Thread,
} from "../shared/types";
import { toDataUrl, type Attachments } from "./attachments";
import { listEditors, openFolderIn } from "./editors";
import { listProjectFiles, rankFiles } from "./files";
import {
  diffSnapshots,
  diffUncommitted,
  gitBranches,
  gitCheckout,
  gitCommitAll,
  gitPushBranch,
  gitStatus,
  restoreSnapshot,
} from "./git";
import { createPullRequest, getPullRequest, listPullRequests, pullRequestDiff } from "./github";
import {
  cleanEnv,
  cleanExtraProviders,
  readProviderEnv,
  writeProviderEnv,
} from "./provider-settings";
import { AcpProvider } from "./providers/acp";
import { ClaudeCodeProvider } from "./providers/claude-code";
import { CodexProvider } from "./providers/codex";
import type { FlixaProvider } from "./providers/flixa";
import type { ProviderRegistry } from "./providers/registry";
import { chromiumNoticesFile, loadLicenses } from "./licenses";
import { tm } from "./messages";
import type { UpdateService } from "./update-service";
import { moveStoredThread, rewindStoredThread, stateForNewProvider } from "./rewind";
import { cleanRemoteSettings } from "./remote/policy";
import type { RemoteAccess } from "./remote/service";
import type { RunManager } from "./runs";
import type { Secrets } from "./secrets";
import type { Store } from "./store";
import { TERMINAL_SIZE, type TerminalManager } from "./terminals";
import { programVersion } from "./tool-setup";
import { createThreadWorktree, removeThreadWorktree } from "./worktrees";

/** The longest text one call may send to a terminal's shell (a large paste). */
const MAX_TERMINAL_INPUT = 1_000_000;

type Handlers = {
  [K in InvokeMethod]: (...args: Parameters<AppApi[K]>) => ReturnType<AppApi[K]>;
};

export interface IpcDependencies {
  store: Store;
  secrets: Secrets;
  runs: RunManager;
  attachments: Attachments;
  providers: ProviderRegistry;
  flixa: FlixaProvider;
  terminals: TerminalManager;
  /** The folder that holds the worktrees of threads. */
  worktreesDir: string;
  /** Remote access from a browser on another device (Settings → Remote access). */
  remote: Pick<
    RemoteAccess,
    | "state"
    | "newPairingLink"
    | "revoke"
    | "tailscaleCertificate"
    | "makeCertificate"
    | "deleteAuthority"
  >;
  /** Newer versions of the app and of the agents (Settings → Updates). */
  updates: UpdateService;
  /** True when the IPC sender is this app's own renderer. */
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  pushFlixaLogin: (event: Parameters<Parameters<AppApi["onFlixaLogin"]>[0]>[0]) => void;
  threadsChanged: () => void;
  providersChanged: () => void;
  /** The theme setting changed; the window chrome follows it. */
  themeChanged: (theme: Settings["theme"]) => void;
  /** The window zoom setting changed. */
  uiScaleChanged: (scale: Settings["uiScale"]) => void;
}

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be a string.`);
  }
}

/** A terminal's width or height in character cells. */
function assertCells(
  value: unknown,
  name: string,
  min: number,
  max: number,
): asserts value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new TypeError(`${name} must be a whole number from ${min} to ${max}.`);
  }
}

function assertProvider(value: unknown): asserts value is ProviderId {
  if (!isProviderId(value)) {
    throw new TypeError("Unknown provider.");
  }
}

/** An API-key provider: a built-in one, or one added again with a key of its own. */
function assertApiProvider(value: unknown): asserts value is ApiProviderId | ExtraProviderId {
  if (!isProviderId(value) || !isApiProvider(value)) {
    throw new TypeError("Unknown API provider.");
  }
}

/** Validate and normalize the ACP agent list from the renderer. */
function cleanAcpAgents(value: unknown): AcpAgentConfig[] {
  if (!Array.isArray(value)) {
    throw new TypeError("acpAgents must be a list.");
  }
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    const agent = (entry ?? {}) as Record<string, unknown>;
    const id = agent["id"];
    const name = agent["name"];
    const command = agent["command"];
    const args = agent["args"];
    if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id) || ids.has(id)) {
      throw new TypeError("Each ACP agent needs a unique id of letters, digits, and dashes.");
    }
    ids.add(id);
    if (typeof name !== "string" || !name.trim()) {
      throw new TypeError("Each ACP agent needs a name.");
    }
    if (typeof command !== "string" || !command.trim()) {
      throw new TypeError("Each ACP agent needs a command.");
    }
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) {
      throw new TypeError("ACP agent arguments must be strings.");
    }
    return { id, name: name.trim(), command: command.trim(), args: args as string[] };
  });
}

function assertApproval(value: unknown): asserts value is ApprovalLevel {
  if (!APPROVAL_LEVELS.includes(value as ApprovalLevel)) {
    throw new TypeError("Unknown approval level.");
  }
}

const SETTINGS_KEYS: ReadonlySet<keyof Settings> = new Set([
  "defaultProvider",
  "defaultModels",
  "defaultEfforts",
  "reasoningModels",
  "hiddenProviders",
  "defaultApproval",
  "claudeCodePath",
  "claudeCodeTelemetry",
  "claudeCodeHarness",
  "codexPath",
  "antigravityPath",
  "agentPaths",
  "openaiCompatibleBaseUrl",
  "acpAgents",
  "extraProviders",
  "theme",
  "language",
  "notifications",
  "preferredEditor",
  "sendShortcut",
  "closeModelMenuOnPick",
  "keybindings",
  "generateTitles",
  "confirmDelete",
  "uiFonts",
  "codeFonts",
  "chatFontSize",
  "codeFontSize",
  "textScale",
  "uiScale",
  "chatWidth",
  "collapseToolCalls",
  "showReasoning",
  "showUsage",
  "turnSnapshots",
  "diffIgnoreWhitespace",
  "flixaCompactAt",
  "providerNames",
  "remoteAccess",
  "autoCheckAppUpdates",
  "autoCheckAgentUpdates",
]);

/** Names for built-in providers from the renderer; an empty one means the provider's label. */
function cleanProviderNames(value: unknown): ProviderNames {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("providerNames must map providers to names.");
  }
  const names: ProviderNames = {};
  for (const [id, name] of Object.entries(value)) {
    if (!isBuiltinProviderId(id) || typeof name !== "string") {
      throw new TypeError("providerNames must map the built-in providers to names.");
    }
    const trimmed = name.trim();
    if (trimmed.length > MAX_PROVIDER_NAME_LENGTH) {
      throw new TypeError("A provider name is too long.");
    }
    if (trimmed) {
      names[id] = trimmed;
    }
  }
  return names;
}

/** A map of remembered choices from the renderer: short strings only. */
function assertChoiceMap(value: unknown, name: string): asserts value is Record<string, string> {
  const entries =
    value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : null;
  if (
    !entries ||
    entries.length > 500 ||
    entries.some(
      ([key, choice]) => key.length > 300 || typeof choice !== "string" || choice.length > 300,
    )
  ) {
    throw new TypeError(`${name} must map names to names.`);
  }
}

const BOOLEAN_SETTINGS = [
  "claudeCodeTelemetry",
  "notifications",
  "generateTitles",
  "confirmDelete",
  "collapseToolCalls",
  "showReasoning",
  "showUsage",
  "turnSnapshots",
  "diffIgnoreWhitespace",
  "closeModelMenuOnPick",
  "autoCheckAppUpdates",
  "autoCheckAgentUpdates",
] as const satisfies readonly (keyof Settings)[];

function assertOneOf<T>(value: unknown, allowed: readonly T[], name: string): asserts value is T {
  if (!allowed.includes(value as T)) {
    throw new TypeError(`Unknown ${name}.`);
  }
}

function assertPullRequestNumber(value: unknown): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("number must be a pull request number.");
  }
}

/** What a branch can be called, loosely: no spaces, no characters git gives a meaning. */
function isBranchName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 250 &&
    !value.startsWith("-") &&
    !value.includes("..") &&
    /^[^\s~^:?*[\\]+$/.test(value)
  );
}

export function registerIpc(
  deps: IpcDependencies,
): (method: string, args: unknown[]) => Promise<unknown> {
  const { store, runs, providers } = deps;

  /** The saved thread plus what lives in memory: queued follow-ups and background tasks. */
  const withQueue = (thread: Thread): Thread => ({
    ...thread,
    queued: runs.queued(thread.id),
    backgroundTasks: runs.backgroundTasks(thread.id),
  });

  /**
   * Remember the model (and its effort) a thread now uses, so the next new thread with that
   * provider starts from it. `effort` null forgets the model's remembered effort.
   */
  const rememberChoice = (provider: ProviderId, model: string, effort?: string | null) =>
    store.changeSettings((current) => {
      const defaultEfforts = { ...current.defaultEfforts };
      if (typeof effort === "string") {
        defaultEfforts[effortKey(provider, model)] = effort;
      } else if (effort === null) {
        delete defaultEfforts[effortKey(provider, model)];
      }
      return { defaultModels: { ...current.defaultModels, [provider]: model }, defaultEfforts };
    });

  /** The folders the user picks in the system's folder dialog; none when it is cancelled. */
  const pickFolders = async (title: string): Promise<string[]> => {
    const window = BrowserWindow.getFocusedWindow();
    const options = {
      title,
      properties: ["openDirectory", "createDirectory", "multiSelections"] as Array<
        "openDirectory" | "createDirectory" | "multiSelections"
      >,
    };
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  };

  /** Codex, or a Codex added again: each signs in on its own. */
  const codexProvider = async (id: unknown): Promise<CodexProvider> => {
    assertProvider(id);
    const provider = await providers.get(id);
    if (!(provider instanceof CodexProvider)) {
      throw new TypeError("This provider is not Codex.");
    }
    return provider;
  };

  /**
   * Providers taken out of Settings leave nothing behind: their key and environment
   * variables are deleted, and the settings that named them forget them.
   */
  /** A provider to read from, once no update replaces its agent's program: it would start it. */
  const settledProvider = async (id: ProviderId) => {
    const base = baseProviderId(id);
    if (base) {
      await deps.updates.agents.settled(base);
    }
    return providers.get(id);
  };
  /** Refuse a message for an agent whose program is being replaced. */
  const assertNotUpdating = async (threadId: string): Promise<void> => {
    const stored = await store.getThread(threadId);
    if (!stored) {
      throw new Error("Thread not found.");
    }
    const base = baseProviderId(stored.thread.provider);
    if (base && deps.updates.agents.isUpdating(base)) {
      throw new Error(`${BUILTIN_PROVIDER_LABELS[base]} is being updated. Try again in a moment.`);
    }
  };
  /**
   * A tool whose settings changed under it (it was pointed at Flixa, or taken off it) is
   * started anew, the ones added again for it too: a running process still has the old ones.
   */
  const restartProvidersOf = async (tool: ExternalToolId): Promise<void> => {
    for (const { id } of await providers.list()) {
      if (baseProviderId(id) === tool) {
        (await providers.get(id)).restart?.();
      }
    }
    deps.providersChanged();
  };
  const forgetProviders = async (removed: readonly ProviderId[]): Promise<void> => {
    for (const id of removed) {
      await deps.secrets.delete(`env:${id}`);
      if (isExtraProviderId(id)) {
        await deps.secrets.delete(`apiKey:${id}`);
      }
    }
    await store.changeSettings((current) => {
      const defaultModels = { ...current.defaultModels };
      for (const id of removed) {
        delete defaultModels[id];
      }
      return {
        defaultModels,
        hiddenProviders: current.hiddenProviders.filter((id) => !removed.includes(id)),
        ...(removed.includes(current.defaultProvider) ? { defaultProvider: "flixa" } : {}),
      };
    });
  };

  const projectPath = async (projectId: unknown): Promise<string> => {
    assertString(projectId, "projectId");
    const project = await store.getProject(projectId);
    if (!project) {
      throw new Error("Project not found.");
    }
    return project.path;
  };

  /**
   * The folder a call is about: the project's main one, or the worktree of the thread
   * named with it (a thread of that project).
   */
  const workFolder = async (projectId: unknown, threadId: unknown): Promise<string> => {
    const path = await projectPath(projectId);
    if (threadId === undefined || threadId === null) {
      return path;
    }
    assertString(threadId, "threadId");
    const stored = await store.getThread(threadId);
    if (!stored || stored.thread.projectId !== projectId) {
      throw new Error("Thread not found.");
    }
    return stored.thread.worktree?.path ?? path;
  };

  /** Whether one of the project's threads that work in `folder` is running. */
  const folderBusy = async (projectId: string, folder: string): Promise<boolean> => {
    const main = await projectPath(projectId);
    return (await store.projectThreads(projectId)).some(
      ({ thread }) => runs.isRunning(thread.id) && (thread.worktree?.path ?? main) === folder,
    );
  };

  /**
   * A folder of the project to open something in: one of its own, or the worktree of one
   * of its threads. Null for any other.
   */
  const openableFolder = async (project: Project, folder: unknown): Promise<string | null> => {
    if (folder !== undefined && folder !== null && typeof folder !== "string") {
      return null;
    }
    const own = pickProjectFolder(project, folder);
    if (own !== null || !folder) {
      return own;
    }
    const threads = await store.projectThreads(project.id);
    return threads.some(({ thread }) => thread.worktree?.path === folder) ? folder : null;
  };

  /** Delete a thread's worktree, after the shells the user opened in it. */
  const dropWorktree = async (thread: Thread): Promise<void> => {
    if (!thread.worktree) {
      return;
    }
    deps.terminals.closeFolder(thread.worktree.path);
    await removeThreadWorktree(await store.getProject(thread.projectId), thread.worktree);
  };

  const handlers: Handlers = {
    appInfo: async () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron ?? "",
    }),
    openExternal: async (url) => {
      assertString(url, "url");
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") {
        throw new Error("Only https links can be opened.");
      }
      await shell.openExternal(parsed.toString());
    },

    copyText: async (text) => {
      assertString(text, "text");
      clipboard.writeText(text);
    },
    listLicenses: () => loadLicenses(),
    openChromiumLicenses: async () => {
      const file = chromiumNoticesFile();
      if (!file) {
        throw new Error("The notices file is not included in this build.");
      }
      const failure = await shell.openPath(file);
      if (failure) {
        throw new Error(failure);
      }
    },
    openDataFolder: async () => {
      const failure = await shell.openPath(app.getPath("userData"));
      if (failure) {
        throw new Error(failure);
      }
    },
    updatesState: async () => deps.updates.state(),
    checkForUpdate: async () => {
      await deps.updates.app.check();
      return deps.updates.state();
    },
    installUpdate: async () => {
      await deps.updates.app.install();
      return deps.updates.state();
    },
    readAgentVersions: async () => {
      await deps.updates.agents.readVersions();
      return deps.updates.state();
    },
    checkAgentUpdates: async () => {
      await deps.updates.agents.check();
      return deps.updates.state();
    },
    updateAgent: async (id) => {
      assertOneOf(id, AGENT_PROGRAM_IDS, "agent");
      await deps.updates.agents.update(id);
      return deps.updates.state();
    },
    listEditors: async () => listEditors(),
    openProjectIn: async (projectId, editorId, folder) => {
      assertString(projectId, "projectId");
      assertString(editorId, "editorId");
      const project = await store.getProject(projectId);
      if (!project) {
        throw new Error("Project not found.");
      }
      const target = await openableFolder(project, folder);
      if (target === null) {
        throw new Error("That folder is not part of the project.");
      }
      await openFolderIn(target, editorId);
      // The terminal has its own shortcut; "the one used last" is an editor or the files.
      if (editorId !== TERMINAL_ID) {
        await store.updateSettings({ preferredEditor: editorId });
      }
    },

    getSettings: () => store.getSettings(),
    updateSettings: async (patch) => {
      const clean: Partial<Settings> = {};
      for (const [key, value] of Object.entries(patch ?? {})) {
        if (SETTINGS_KEYS.has(key as keyof Settings)) {
          (clean as Record<string, unknown>)[key] = value;
        }
      }
      if (clean.defaultProvider !== undefined) assertProvider(clean.defaultProvider);
      if (clean.defaultApproval !== undefined) assertApproval(clean.defaultApproval);
      if (clean.defaultModels !== undefined) assertChoiceMap(clean.defaultModels, "defaultModels");
      if (clean.defaultEfforts !== undefined) {
        assertChoiceMap(clean.defaultEfforts, "defaultEfforts");
      }
      if (clean.reasoningModels !== undefined) {
        const entries =
          clean.reasoningModels && typeof clean.reasoningModels === "object"
            ? Object.entries(clean.reasoningModels)
            : null;
        if (
          !entries ||
          entries.length > 500 ||
          entries.some(([key, value]) => key.length > 300 || typeof value !== "boolean")
        ) {
          throw new TypeError("reasoningModels must map models to true or false.");
        }
      }
      if (clean.hiddenProviders !== undefined) {
        if (!Array.isArray(clean.hiddenProviders) || clean.hiddenProviders.length > 100) {
          throw new TypeError("hiddenProviders must be a list of providers.");
        }
        clean.hiddenProviders.forEach(assertProvider);
        clean.hiddenProviders = [...new Set(clean.hiddenProviders)];
      }
      if (clean.claudeCodePath !== undefined) assertString(clean.claudeCodePath, "claudeCodePath");
      if (clean.codexPath !== undefined) assertString(clean.codexPath, "codexPath");
      if (clean.antigravityPath !== undefined) {
        assertString(clean.antigravityPath, "antigravityPath");
      }
      if (clean.agentPaths !== undefined) {
        const paths = clean.agentPaths;
        if (typeof paths !== "object" || paths === null || Array.isArray(paths)) {
          throw new TypeError("agentPaths must map agents to paths.");
        }
        const kept: Partial<Record<AcpPresetId, string>> = {};
        for (const [id, path] of Object.entries(paths)) {
          if (!isAcpPresetId(id)) {
            throw new TypeError("agentPaths names an unknown agent.");
          }
          assertString(path, `agentPaths.${id}`);
          if (path.trim()) {
            kept[id] = path.trim();
          }
        }
        clean.agentPaths = kept;
      }
      if (clean.openaiCompatibleBaseUrl !== undefined) {
        assertString(clean.openaiCompatibleBaseUrl, "openaiCompatibleBaseUrl");
        const url = clean.openaiCompatibleBaseUrl.trim();
        if (url && !/^https?:\/\//.test(url)) {
          throw new TypeError("The server URL must start with http:// or https://.");
        }
      }
      if (clean.acpAgents !== undefined) clean.acpAgents = cleanAcpAgents(clean.acpAgents);
      if (clean.extraProviders !== undefined) {
        clean.extraProviders = cleanExtraProviders(clean.extraProviders);
      }
      if (clean.theme !== undefined && !["system", "light", "dark"].includes(clean.theme)) {
        throw new TypeError("Unknown theme.");
      }
      if (clean.language !== undefined && !isLanguage(clean.language)) {
        throw new TypeError("Unknown language.");
      }
      for (const key of BOOLEAN_SETTINGS) {
        if (clean[key] !== undefined && typeof clean[key] !== "boolean") {
          throw new TypeError(`${key} must be true or false.`);
        }
      }
      if (clean.claudeCodeHarness !== undefined) {
        assertOneOf(clean.claudeCodeHarness, CLAUDE_CODE_HARNESSES, "Claude Code tools");
      }
      if (clean.sendShortcut !== undefined) {
        assertOneOf(clean.sendShortcut, SEND_SHORTCUTS, "send shortcut");
      }
      if (clean.keybindings !== undefined) {
        const entries =
          clean.keybindings && typeof clean.keybindings === "object"
            ? Object.entries(clean.keybindings)
            : null;
        if (
          !entries ||
          Array.isArray(clean.keybindings) ||
          entries.some(
            ([action, binding]) =>
              !isKeyActionId(action) || !(binding === null || isBinding(binding)),
          )
        ) {
          throw new TypeError("keybindings must map the app's actions to key combinations.");
        }
        clean.keybindings = Object.fromEntries(entries);
      }
      for (const key of ["uiFonts", "codeFonts"] as const) {
        const fonts: unknown = clean[key];
        if (fonts === undefined) {
          continue;
        }
        const names = Array.isArray(fonts)
          ? [...new Set(fonts.map((name) => (typeof name === "string" ? name.trim() : name)))]
          : fonts;
        if (!isFontList(names)) {
          throw new TypeError(`${key} must list up to ${MAX_FONTS} font family names.`);
        }
        clean[key] = names;
      }
      if (clean.textScale !== undefined) assertOneOf(clean.textScale, TEXT_SCALES, "text size");
      if (clean.uiScale !== undefined) assertOneOf(clean.uiScale, UI_SCALES, "interface scale");
      if (clean.chatWidth !== undefined) assertOneOf(clean.chatWidth, CHAT_WIDTHS, "chat width");
      if (clean.chatFontSize !== undefined) {
        assertOneOf(clean.chatFontSize, CHAT_FONT_SIZES, "chat text size");
      }
      if (clean.codeFontSize !== undefined) {
        assertOneOf(clean.codeFontSize, CODE_FONT_SIZES, "code text size");
      }
      if (clean.providerNames !== undefined) {
        clean.providerNames = cleanProviderNames(clean.providerNames);
      }
      if (clean.flixaCompactAt !== undefined) {
        assertOneOf(clean.flixaCompactAt, COMPACT_SIZES, "compaction size");
      }
      if (clean.preferredEditor !== undefined) {
        assertString(clean.preferredEditor, "preferredEditor");
      }
      if (clean.remoteAccess !== undefined) {
        clean.remoteAccess = cleanRemoteSettings(clean.remoteAccess);
      }
      const before = await store.getSettings();
      let next = await store.updateSettings(clean);
      const removed: ProviderId[] = [
        ...before.extraProviders
          .filter((extra) => !next.extraProviders.some((kept) => kept.id === extra.id))
          .map((extra) => extra.id),
        ...before.acpAgents
          .filter((agent) => !next.acpAgents.some((kept) => kept.id === agent.id))
          .map((agent): ProviderId => `acp:${agent.id}`),
      ];
      if (removed.length > 0) {
        await forgetProviders(removed);
        next = await store.getSettings();
      }
      if (clean.theme !== undefined) {
        deps.themeChanged(next.theme);
      }
      if (clean.uiScale !== undefined) {
        deps.uiScaleChanged(next.uiScale);
      }
      if (clean.codexPath !== undefined) {
        (await providers.get("codex")).restart?.();
      }
      if (clean.antigravityPath !== undefined) {
        (await providers.get("antigravity")).restart?.();
      }
      if (clean.agentPaths !== undefined) {
        for (const id of ACP_PRESET_IDS) {
          if ((clean.agentPaths[id] ?? "") !== (before.agentPaths[id] ?? "")) {
            (await providers.get(id)).restart?.();
          }
        }
      }
      if (
        clean.acpAgents !== undefined ||
        clean.extraProviders !== undefined ||
        clean.codexPath !== undefined ||
        clean.antigravityPath !== undefined ||
        clean.agentPaths !== undefined ||
        clean.claudeCodePath !== undefined ||
        clean.claudeCodeTelemetry !== undefined ||
        clean.reasoningModels !== undefined ||
        clean.openaiCompatibleBaseUrl !== undefined
      ) {
        deps.providersChanged();
      }
      return next;
    },

    listProjects: () => store.listProjects(),
    addProject: async () => {
      // Several folders picked together are one project: the first is its main folder.
      const [path, ...extraPaths] = await pickFolders(tm("openProjectFolder"));
      if (!path) {
        return null;
      }
      return store.addProject(path, basename(path) || path, extraPaths);
    },
    addProjectFolders: async (projectId) => {
      assertString(projectId, "projectId");
      const project = (await store.listProjects()).find((candidate) => candidate.id === projectId);
      if (!project) {
        throw new Error("Folders can only be added to a project.");
      }
      const picked = await pickFolders(tm("addFoldersTo", { name: project.name }));
      if (picked.length === 0) {
        return null;
      }
      return store.setProjectFolders(projectId, [...projectFolders(project), ...picked]);
    },
    setProjectFolders: async (projectId, folders) => {
      assertString(projectId, "projectId");
      const project = (await store.listProjects()).find((candidate) => candidate.id === projectId);
      if (!project) {
        throw new Error("Project not found.");
      }
      // New folders come from the folder dialog (`addProjectFolders`), never from here.
      const known = projectFolders(project);
      if (
        !Array.isArray(folders) ||
        folders.length === 0 ||
        folders.some((folder) => typeof folder !== "string" || !known.includes(folder)) ||
        new Set(folders).size !== folders.length
      ) {
        throw new TypeError("folders must be some of the project's folders, each once.");
      }
      if (folders[0] === project.path) {
        return store.setProjectFolders(projectId, folders);
      }
      const threads = await store.projectThreads(projectId);
      if (threads.some((stored) => runs.isRunning(stored.thread.id))) {
        throw new Error("Stop the project's running threads before changing its main folder.");
      }
      const next = await store.setProjectFolders(projectId, folders);
      for (const stored of threads) {
        runs.clearQueue(stored.thread.id);
        // Agents' live sessions belong to the old folder.
        await providers.forgetThread(stored.thread.id);
        moveStoredThread(stored);
        await store.saveThread(stored);
      }
      deps.threadsChanged();
      return next;
    },
    renameProject: async (projectId, name) => {
      assertString(projectId, "projectId");
      assertString(name, "name");
      const clean = name.trim();
      if (!clean || clean.length > MAX_PROJECT_NAME) {
        throw new TypeError(`A project's name has 1 to ${MAX_PROJECT_NAME} characters.`);
      }
      // Only saved projects: the built-in one of threads without a project is not found.
      return store.renameProject(projectId, clean);
    },
    removeProject: async (projectId) => {
      assertString(projectId, "projectId");
      if (projectId === NO_PROJECT_ID) {
        throw new Error("Threads without a project cannot be removed as a project.");
      }
      for (const thread of await store.listThreads(runs.runningThreadIds())) {
        if (thread.projectId === projectId) {
          runs.clearQueue(thread.id);
          runs.stop(thread.id);
          // What the thread's agent left running in the background ends with it.
          await providers.forgetThread(thread.id);
          await deps.attachments.removeThread(thread.id);
          const stored = await store.getThread(thread.id);
          if (stored) {
            // A worktree that cannot be deleted does not keep the project from being removed.
            await dropWorktree(stored.thread).catch(() => undefined);
          }
        }
      }
      deps.terminals.closeProject(projectId);
      await store.removeProject(projectId);
      deps.threadsChanged();
    },

    listThreads: () => store.listThreads(runs.runningThreadIds()),
    getThread: async (threadId) => {
      assertString(threadId, "threadId");
      const stored = await store.getThread(threadId);
      return stored ? withQueue(stored.thread) : null;
    },
    createThread: async (input) => {
      assertString(input.projectId, "projectId");
      assertProvider(input.provider);
      assertString(input.model, "model");
      assertApproval(input.approval);
      const project = await store.getProject(input.projectId);
      if (!project) {
        throw new Error("Project not found.");
      }
      const provider = await providers.get(input.provider);
      const now = Date.now();
      const id = randomUUID();
      const asked: unknown = input.worktree;
      const hint: unknown = asked ? (asked as { hint?: unknown }).hint : undefined;
      // Made first: a thread that asked for a worktree and got none would work in the
      // project folder after all.
      const worktree = asked
        ? await createThreadWorktree(
            deps.worktreesDir,
            project,
            id,
            typeof hint === "string" ? hint.slice(0, 200) : "",
          )
        : undefined;
      const thread: Thread = {
        id,
        projectId: input.projectId,
        title: tm("newThread"),
        provider: input.provider,
        providerLabel: provider.label,
        model: input.model,
        approval: input.approval,
        effort: typeof input.effort === "string" ? input.effort : undefined,
        createdAt: now,
        updatedAt: now,
        ...(worktree ? { worktree } : {}),
        messages: [],
      };
      await store.saveThread({ thread, state: {} });
      await store.updateSettings({
        defaultProvider: input.provider,
        defaultApproval: input.approval,
      });
      await rememberChoice(input.provider, input.model, thread.effort);
      deps.threadsChanged();
      return thread;
    },
    updateThread: async (threadId, input) => {
      assertString(threadId, "threadId");
      const stored = await store.getThread(threadId);
      if (!stored) {
        throw new Error("Thread not found.");
      }
      if (input.provider !== undefined && input.provider !== stored.thread.provider) {
        assertProvider(input.provider);
        assertString(input.model, "model");
        if (runs.isRunning(threadId)) {
          throw new Error("Stop the run before changing the provider.");
        }
        const provider = await providers.get(input.provider);
        runs.clearQueue(threadId);
        // The provider being left drops what it kept for the thread (an agent's process).
        await providers.forgetThread(threadId);
        stored.state = stateForNewProvider(input.provider, stored.thread.messages);
        // Marks into the old provider's history mean nothing in the new one; without them a
        // rewind rebuilds the history from the kept messages.
        stored.thread.messages = stored.thread.messages.map((message) =>
          message.role === "assistant" && message.checkpoint?.stateMark !== undefined
            ? { ...message, checkpoint: { ...message.checkpoint, stateMark: undefined } }
            : message,
        );
        stored.thread.provider = input.provider;
        stored.thread.providerLabel = provider.label;
        // The effort was one of the old model's levels.
        stored.thread.effort = undefined;
        await store.updateSettings({ defaultProvider: input.provider });
      }
      if (input.model !== undefined) {
        assertString(input.model, "model");
        stored.thread.model = input.model;
      }
      if (input.approval !== undefined) {
        assertApproval(input.approval);
        if (input.approval !== stored.thread.approval) {
          // What was allowed "always" was allowed under the mode the thread had.
          runs.forgetApprovals(threadId);
        }
        stored.thread.approval = input.approval;
      }
      if (input.effort !== undefined) {
        stored.thread.effort = typeof input.effort === "string" ? input.effort : undefined;
      }
      if (input.model !== undefined || input.effort !== undefined) {
        // The model and effort last picked are where the next new thread starts.
        await rememberChoice(
          stored.thread.provider,
          stored.thread.model,
          input.effort === undefined ? undefined : (stored.thread.effort ?? null),
        );
      }
      if (input.title !== undefined) {
        assertString(input.title, "title");
        stored.thread.title = input.title.trim() || stored.thread.title;
      }
      if (input.pinned !== undefined) {
        stored.thread.pinned = input.pinned === true;
      }
      if (input.archived !== undefined) {
        stored.thread.archived = input.archived === true;
        if (stored.thread.archived) {
          stored.thread.pinned = false;
        }
      }
      await store.saveThread(stored);
      deps.threadsChanged();
      return withQueue(stored.thread);
    },
    deleteThread: async (threadId) => {
      assertString(threadId, "threadId");
      const stored = await store.getThread(threadId);
      runs.clearQueue(threadId);
      runs.stop(threadId);
      runs.forgetApprovals(threadId);
      await providers.forgetThread(threadId);
      await store.deleteThread(threadId);
      await deps.attachments.removeThread(threadId);
      deps.threadsChanged();
      if (stored?.thread.worktree) {
        const { root } = stored.thread.worktree;
        await dropWorktree(stored.thread).catch(() => {
          throw new Error(
            `The thread was deleted, but its worktree folder could not be: ${root}\nClose what has it open and delete the folder yourself.`,
          );
        });
      }
    },
    sendMessage: async (threadId, text, images) => {
      assertString(threadId, "threadId");
      assertString(text, "text");
      await assertNotUpdating(threadId);
      await runs.submit(threadId, text, await deps.attachments.save(threadId, images));
    },
    readAttachment: async (threadId, imageId) => {
      assertString(threadId, "threadId");
      assertString(imageId, "imageId");
      const image = await deps.attachments.read(threadId, imageId);
      return image ? toDataUrl(image) : null;
    },
    searchFiles: async (projectId, query, threadId) => {
      const path = await workFolder(projectId, threadId);
      assertString(query, "query");
      return rankFiles(await listProjectFiles(path), query.slice(0, 200));
    },
    rewindThread: async (threadId, messageId, restoreFiles) => {
      assertString(threadId, "threadId");
      assertString(messageId, "messageId");
      if (runs.isRunning(threadId)) {
        throw new Error("Stop the run before rewinding.");
      }
      const stored = await store.getThread(threadId);
      if (!stored) {
        throw new Error("Thread not found.");
      }
      const index = stored.thread.messages.findIndex((message) => message.id === messageId);
      const reply = stored.thread.messages[index + 1];
      const before = reply?.role === "assistant" ? reply.checkpoint?.before : undefined;
      // Files first: if that fails, the thread is left as it is.
      let restored: { undoTree: string; changed: number } | null = null;
      if (restoreFiles === true) {
        if (!before) {
          throw new Error("This turn has no saved snapshot.");
        }
        const path = await workFolder(stored.thread.projectId, threadId);
        if (await folderBusy(stored.thread.projectId, path)) {
          throw new Error("Stop the runs in this folder before restoring its files.");
        }
        restored = await restoreSnapshot(path, before);
      }
      const result = rewindStoredThread(stored, messageId);
      // Agents hold the conversation in a live session; the next message starts a new one.
      await providers.forgetThread(threadId);
      await store.saveThread(stored);
      deps.threadsChanged();
      return {
        thread: withQueue(stored.thread),
        text: result.text,
        filesChanged: restored ? restored.changed : null,
        undoTree: restored && restored.changed > 0 ? restored.undoTree : null,
      };
    },
    restoreFiles: async (projectId, tree, threadId) => {
      const path = await workFolder(projectId, threadId);
      assertString(tree, "tree");
      if (await folderBusy(projectId, path)) {
        throw new Error("Stop the runs in this folder before restoring its files.");
      }
      return (await restoreSnapshot(path, tree)).changed;
    },
    removeQueuedMessage: async (threadId, messageId) => {
      assertString(threadId, "threadId");
      assertString(messageId, "messageId");
      runs.removeQueued(threadId, messageId);
    },
    sendQueuedMessage: async (threadId, messageId) => {
      assertString(threadId, "threadId");
      assertString(messageId, "messageId");
      await assertNotUpdating(threadId);
      await runs.sendQueued(threadId, messageId);
    },
    stopBackgroundTask: async (threadId, taskId) => {
      assertString(threadId, "threadId");
      assertString(taskId, "taskId");
      await runs.stopBackgroundTask(threadId, taskId);
    },
    stopRun: async (threadId) => {
      assertString(threadId, "threadId");
      runs.stop(threadId);
    },
    respondApproval: async (approvalId, approved, remember) => {
      assertString(approvalId, "approvalId");
      runs.respondApproval(approvalId, approved === true, remember === true);
    },
    respondQuestions: async (questionsId, answers) => {
      assertString(questionsId, "questionsId");
      const given: unknown = answers;
      // What the renderer sends is not trusted to be what its type says.
      const valid =
        given === null ||
        (Array.isArray(given) &&
          given.length <= 8 &&
          given.every(
            (answer) =>
              Array.isArray(answer) &&
              answer.length <= 8 &&
              answer.every((part) => typeof part === "string" && part.length <= 4_000),
          ));
      if (!valid) {
        throw new Error("answers must be a list of answers, or null");
      }
      runs.respondQuestions(questionsId, given as string[][] | null);
    },

    gitStatus: async (projectId, threadId) => gitStatus(await workFolder(projectId, threadId)),
    gitBranches: async (projectId, threadId) => gitBranches(await workFolder(projectId, threadId)),
    gitCheckout: async (projectId, branch, create, threadId) => {
      const path = await workFolder(projectId, threadId);
      assertString(branch, "branch");
      if (await folderBusy(projectId, path)) {
        throw new Error("Stop the runs in this folder before switching branches.");
      }
      await gitCheckout(path, branch, create === true);
    },
    gitDiff: async (projectId, source, threadId) => {
      // A turn's changes are in the folder of the turn's own thread.
      const path = await workFolder(
        projectId,
        source?.kind === "turn" ? source.threadId : threadId,
      );
      const options = { ignoreWhitespace: (await store.getSettings()).diffIgnoreWhitespace };
      if (source?.kind === "uncommitted") {
        return diffUncommitted(path, options);
      }
      if (source?.kind === "pr") {
        assertPullRequestNumber(source.number);
        return pullRequestDiff(path, source.number);
      }
      if (source?.kind !== "turn") {
        throw new TypeError("Unknown diff source.");
      }
      assertString(source.threadId, "threadId");
      assertString(source.messageId, "messageId");
      const stored = await store.getThread(source.threadId);
      if (!stored || stored.thread.projectId !== projectId) {
        throw new Error("Thread not found.");
      }
      const message = stored.thread.messages.find((candidate) => candidate.id === source.messageId);
      const checkpoint = message?.role === "assistant" ? message.checkpoint : undefined;
      return diffSnapshots(path, checkpoint?.before ?? "", checkpoint?.after ?? "", options);
    },
    listPullRequests: async (projectId, threadId) =>
      listPullRequests(await workFolder(projectId, threadId)),
    getPullRequest: async (projectId, number, threadId) => {
      const path = await workFolder(projectId, threadId);
      assertPullRequestNumber(number);
      return getPullRequest(path, number);
    },
    gitCommit: async (projectId, message, threadId) => {
      const path = await workFolder(projectId, threadId);
      assertString(message, "message");
      return gitCommitAll(path, message);
    },
    createPullRequest: async (projectId, input, threadId) => {
      const path = await workFolder(projectId, threadId);
      const given = (input ?? {}) as unknown as Record<string, unknown>;
      const title = given["title"];
      const body = given["body"];
      const base = given["base"];
      assertString(title, "title");
      assertString(body, "body");
      if (!title.trim() || title.length > MAX_PULL_REQUEST_TITLE || /[\r\n]/.test(title)) {
        throw new TypeError(
          `A pull request's title is one line of 1 to ${MAX_PULL_REQUEST_TITLE} characters.`,
        );
      }
      if (body.length > MAX_PULL_REQUEST_BODY) {
        throw new TypeError("The pull request's description is too long.");
      }
      if (base !== undefined) {
        assertString(base, "base");
        if (!isBranchName(base)) {
          throw new TypeError("That is not a branch name.");
        }
      }
      const branch = await gitPushBranch(path);
      return createPullRequest(path, branch, {
        title: title.trim(),
        body,
        draft: given["draft"] === true,
        ...(base ? { base } : {}),
      });
    },

    listTerminals: async () => deps.terminals.list(),
    openTerminal: async (projectId, size, folder) => {
      assertString(projectId, "projectId");
      const { cols, rows } = (size ?? {}) as { cols?: unknown; rows?: unknown };
      assertCells(cols, "cols", TERMINAL_SIZE.minCols, TERMINAL_SIZE.maxCols);
      assertCells(rows, "rows", TERMINAL_SIZE.minRows, TERMINAL_SIZE.maxRows);
      const project = await store.getProject(projectId);
      if (!project) {
        throw new Error("Project not found.");
      }
      const target = await openableFolder(project, folder);
      if (target === null) {
        throw new Error("That folder is not part of the project.");
      }
      return deps.terminals.open({ projectId, folder: target, cols, rows });
    },
    readTerminal: async (id) => {
      assertString(id, "id");
      return deps.terminals.read(id);
    },
    writeTerminal: async (id, data) => {
      assertString(id, "id");
      assertString(data, "data");
      if (data.length > MAX_TERMINAL_INPUT) {
        throw new Error("That is too much text to paste into the terminal at once.");
      }
      deps.terminals.write(id, data);
    },
    resizeTerminal: async (id, cols, rows) => {
      assertString(id, "id");
      assertCells(cols, "cols", TERMINAL_SIZE.minCols, TERMINAL_SIZE.maxCols);
      assertCells(rows, "rows", TERMINAL_SIZE.minRows, TERMINAL_SIZE.maxRows);
      deps.terminals.resize(id, cols, rows);
    },
    closeTerminal: async (id) => {
      assertString(id, "id");
      deps.terminals.close(id);
    },

    listProviders: () => providers.list(),
    providerStatus: async (provider) => {
      assertProvider(provider);
      return (await settledProvider(provider)).status();
    },
    listModels: async (provider, projectId) => {
      assertProvider(provider);
      if (projectId !== undefined) assertString(projectId, "projectId");
      const project = projectId ? await store.getProject(projectId) : undefined;
      return (await settledProvider(provider)).listModels({ projectPath: project?.path });
    },
    listCommands: async (provider, projectId) => {
      assertProvider(provider);
      if (projectId !== undefined) assertString(projectId, "projectId");
      const project = projectId ? await store.getProject(projectId) : undefined;
      const agent = await settledProvider(provider);
      return (await agent.listCommands?.({ projectPath: project?.path })) ?? [];
    },
    startFlixaLogin: async () => {
      void deps.flixa.startLogin((event) => {
        // The key is saved by now: the status, the models, and the usage are read again,
        // or the window would go on showing the provider as signed out.
        if (event.type === "done" && event.ok) {
          deps.providersChanged();
        }
        deps.pushFlixaLogin(event);
      });
    },
    cancelFlixaLogin: async () => {
      deps.flixa.cancelLogin();
    },
    signOutFlixa: async () => {
      await deps.flixa.signOut();
      deps.providersChanged();
    },
    flixaUsage: () => deps.flixa.usage(),
    externalTools: async () => deps.flixa.externalTools(),
    connectExternalTool: async (tool) => {
      assertOneOf(tool, EXTERNAL_TOOL_IDS, "tool");
      const version =
        tool === "opencode"
          ? await programVersion("opencode", (await store.getSettings()).agentPaths.opencode ?? "")
          : null;
      await deps.flixa.connectTool(tool, version);
      await restartProvidersOf(tool);
      return deps.flixa.externalTools();
    },
    disconnectExternalTool: async (tool) => {
      assertOneOf(tool, EXTERNAL_TOOL_IDS, "tool");
      await deps.flixa.disconnectTool(tool);
      await restartProvidersOf(tool);
      return deps.flixa.externalTools();
    },
    agentUsage: async (provider, refresh) => {
      assertProvider(provider);
      if (refresh !== undefined && typeof refresh !== "boolean") {
        throw new Error("refresh must be a boolean.");
      }
      return (
        (await (await settledProvider(provider)).planUsage?.({ refresh: refresh === true })) ?? null
      );
    },
    startCodexLogin: async (provider) => {
      const login = await (await codexProvider(provider)).startLogin();
      await shell.openExternal(login.authUrl);
      const result = await login.done;
      deps.providersChanged();
      return result;
    },
    signOutCodex: async (provider) => (await codexProvider(provider)).logout(),
    installAgent: async (provider) => {
      assertProvider(provider);
      const agent = await providers.get(provider);
      if (!(agent instanceof ClaudeCodeProvider)) {
        throw new TypeError("The app cannot install this provider.");
      }
      const result = await agent.install();
      deps.providersChanged();
      return result;
    },
    startAgentLogin: async (provider) => {
      assertProvider(provider);
      const agent = await providers.get(provider);
      if (!(agent instanceof AcpProvider)) {
        throw new TypeError("This provider has no sign-in of this kind.");
      }
      try {
        // The agent opens its own page and keeps what it gets; the provider tells the
        // window to read its status again.
        await agent.signIn();
        return { ok: true, error: null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    getProviderEnv: async (provider) => {
      assertProvider(provider);
      return readProviderEnv(deps.secrets, provider);
    },
    setProviderEnv: async (provider, env) => {
      assertProvider(provider);
      if (!isAgentProvider(provider)) {
        throw new TypeError("Only agents take environment variables.");
      }
      // Fails for a provider that is no longer in Settings.
      const target = await providers.get(provider);
      await writeProviderEnv(deps.secrets, provider, cleanEnv(env));
      // Its processes were started with the old variables.
      target.restart?.();
      deps.providersChanged();
    },
    setApiKey: async (provider, key) => {
      assertApiProvider(provider);
      assertString(key, "key");
      const trimmed = key.trim();
      if (!trimmed) {
        throw new Error("The API key is empty.");
      }
      await deps.secrets.set(`apiKey:${provider}`, trimmed);
      deps.providersChanged();
    },
    clearApiKey: async (provider) => {
      assertApiProvider(provider);
      await deps.secrets.delete(`apiKey:${provider}`);
      deps.providersChanged();
    },

    remoteState: () => deps.remote.state(),
    remoteNewPairingLink: () => deps.remote.newPairingLink(),
    remoteRevoke: async (sessionId) => {
      if (sessionId !== null) assertString(sessionId, "sessionId");
      return deps.remote.revoke(sessionId);
    },
    remoteTailscaleCertificate: () => deps.remote.tailscaleCertificate(),
    remoteMakeCertificate: async (kind) => {
      if (kind !== "authority" && kind !== "self-signed") {
        throw new TypeError("The app makes an authority's certificate or a self-signed one.");
      }
      return deps.remote.makeCertificate(kind);
    },
    remoteDeleteAuthority: () => deps.remote.deleteAuthority(),
  };

  for (const method of INVOKE_METHODS) {
    const handler = handlers[method] as (...args: unknown[]) => Promise<unknown>;
    ipcMain.handle(invokeChannel(method), (event, ...args: unknown[]) => {
      if (!deps.isTrustedSender(event)) {
        throw new Error("Untrusted sender.");
      }
      return handler(...args);
    });
  }
  // For another way in than the window (remote access): the same handlers, with the same
  // checks of what they are given. Which methods it may call is that caller's to decide.
  return (method, args) => {
    if (!(INVOKE_METHODS as readonly string[]).includes(method)) {
      return Promise.reject(new Error("Unknown method."));
    }
    const handler = handlers[method as InvokeMethod] as (...args: unknown[]) => Promise<unknown>;
    return handler(...args);
  };
}
