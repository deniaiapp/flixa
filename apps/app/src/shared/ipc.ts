import type {
  AgentCommand,
  ApiProviderId,
  ExtraProviderId,
  ProviderEnv,
  ApprovalLevel,
  CreatedPullRequest,
  DiffResult,
  DiffSource,
  EditorInfo,
  GitStatus,
  PullRequest,
  PullRequestSummary,
  LicenseList,
  FlixaLoginEvent,
  AgentUsage,
  ExternalToolId,
  ExternalToolStatus,
  FlixaUsage,
  ModelOption,
  NewImage,
  NewPullRequest,
  Project,
  TerminalEvent,
  TerminalInfo,
  ProviderId,
  ProviderInfo,
  ProviderStatus,
  Settings,
  Thread,
  ThreadEvent,
  ThreadSummary,
  AgentProgramId,
  UpdatesState,
} from "./types";
import type { MadeCertificateKind, RemoteState } from "./remote";

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electron: string;
}

export interface CreateThreadInput {
  projectId: string;
  provider: ProviderId;
  model: string;
  approval: ApprovalLevel;
  effort?: string;
  /**
   * Give the thread a git worktree of its own, on a new branch from the commit the project
   * is on. `hint` (the first message) names the branch. Needs a project that is a git
   * repository with a commit.
   */
  worktree?: { hint: string };
}

export interface UpdateThreadInput {
  /**
   * Continue the thread with another provider; `model` must come with it. The new provider
   * gets the conversation as text, without the tool calls made so far. Not while it runs.
   */
  provider?: ProviderId;
  model?: string;
  approval?: ApprovalLevel;
  /** `null` clears the effort. */
  effort?: string | null;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
}

export interface RewindOutcome {
  thread: Thread;
  /** The removed message's text, to edit and send again. */
  text: string;
  /** Files changed by restoring the project folder; null when files were left alone. */
  filesChanged: number | null;
  /** Snapshot of the folder just before the restore; restoring it undoes the restore. */
  undoTree: string | null;
}

/** The API the preload script exposes on `window.flixa`. */
export interface AppApi {
  appInfo(): Promise<AppInfo>;
  openExternal(url: string): Promise<void>;
  /** Copy text to the clipboard (the sandboxed renderer has no clipboard permission). */
  copyText(text: string): Promise<void>;
  /** The app's license and the licenses of the packages shipped with it. */
  listLicenses(): Promise<LicenseList>;
  /** Open Electron's notices for Chromium and its other components in the browser. */
  openChromiumLicenses(): Promise<void>;
  /** Show the folder that holds threads, settings, and attachments in the file manager. */
  openDataFolder(): Promise<void>;
  /** What is known of newer versions of the app and of the agents. Asks nobody. */
  updatesState(): Promise<UpdatesState>;
  /**
   * Ask GitHub whether a newer release of the app exists. Nothing is downloaded. The answer,
   * or why there is none, is in the state it resolves with.
   */
  checkForUpdate(): Promise<UpdatesState>;
  /**
   * Download the release the last check found, compare it with its checksum, install it
   * over this copy, and restart. Only on the user's click; refused while a thread runs.
   */
  installUpdate(): Promise<UpdatesState>;
  /** Look which agents are installed, and their versions. Nothing goes to the network. */
  readAgentVersions(): Promise<UpdatesState>;
  /** The same, and ask where each agent's versions are published for the newest one. */
  checkAgentUpdates(): Promise<UpdatesState>;
  /**
   * Run an agent's own update command (`AgentProgram.command`). Only on the user's click;
   * refused while one of the agent's threads runs.
   */
  updateAgent(id: AgentProgramId): Promise<UpdatesState>;
  /** The file manager, the terminal, and the editors found on PATH. */
  listEditors(): Promise<EditorInfo[]>;
  /**
   * Open one of a project's folders (its main one unless `folder` is given) in the file
   * manager, the terminal, or an editor: an id from `listEditors`. An editor or the file
   * manager becomes the one opened next time (`Settings.preferredEditor`).
   */
  openProjectIn(projectId: string, editorId: string, folder?: string): Promise<void>;
  /*
   * `threadId` below: a thread of the project. When it works in a worktree of its own
   * (`Thread.worktree`), the call is about that folder instead of the project's.
   */

  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;

  listProjects(): Promise<Project[]>;
  /** Pick a folder for a new project; picking several makes them one project. */
  addProject(): Promise<Project | null>;
  /** Pick more folders for a project's agents to work in. Null when nothing was picked. */
  addProjectFolders(projectId: string): Promise<Project | null>;
  /**
   * A project's folders in a new order, or with some taken out: the first is its main
   * folder. Only folders the project already has. A new main folder is refused while one of
   * the project's threads runs; agents' threads then start a new session there, and the
   * snapshots of earlier turns are dropped.
   */
  setProjectFolders(projectId: string, folders: string[]): Promise<Project>;
  /** Give a project another name (1 to 80 characters). Its folders keep theirs. */
  renameProject(projectId: string, name: string): Promise<Project>;
  removeProject(projectId: string): Promise<void>;

  listThreads(): Promise<ThreadSummary[]>;
  getThread(threadId: string): Promise<Thread | null>;
  createThread(input: CreateThreadInput): Promise<Thread>;
  updateThread(threadId: string, input: UpdateThreadInput): Promise<Thread>;
  deleteThread(threadId: string): Promise<void>;
  /** Starts a run, or queues the message when the thread is already running. */
  sendMessage(threadId: string, text: string, images?: NewImage[]): Promise<void>;
  /** An attached image as a data URL; null when its file is gone. */
  readAttachment(threadId: string, imageId: string): Promise<string | null>;
  /** Project files matching what was typed after `@`, best first. */
  searchFiles(projectId: string, query: string, threadId?: string): Promise<string[]>;
  /**
   * Remove a user message and everything after it. With `restoreFiles`, the project folder
   * goes back to how it was before that message. Refused while the thread is running.
   */
  rewindThread(threadId: string, messageId: string, restoreFiles: boolean): Promise<RewindOutcome>;
  /** Make the project folder match a snapshot (used to undo a rewind's restore). */
  restoreFiles(projectId: string, tree: string, threadId?: string): Promise<number>;
  removeQueuedMessage(threadId: string, messageId: string): Promise<void>;
  /**
   * Send a queued message now. An idle thread starts a run with it; a running one gets it
   * added to the turn in progress, when its provider can (`ProviderInfo.steers`).
   */
  sendQueuedMessage(threadId: string, messageId: string): Promise<void>;
  /** Stop one of the thread's background tasks (`Thread.backgroundTasks`). */
  stopBackgroundTask(threadId: string, taskId: string): Promise<void>;
  stopRun(threadId: string): Promise<void>;
  /**
   * Answer an approval. With `remember` (and `approved`), calls like this one run without
   * asking for the rest of the thread, until the app is closed: the same shell command, or
   * the same tool for anything else. Only where the call offers it (`ToolPart.canRemember`).
   */
  respondApproval(approvalId: string, approved: boolean, remember?: boolean): Promise<void>;
  /**
   * Answer the agent's questions (`ToolPart.questions`): for each question the labels
   * chosen, or what the user wrote instead. `null` dismisses them without an answer.
   */
  respondQuestions(questionsId: string, answers: string[][] | null): Promise<void>;

  /** Branch and changed files of the project folder. */
  gitStatus(projectId: string, threadId?: string): Promise<GitStatus>;
  gitBranches(projectId: string, threadId?: string): Promise<string[]>;
  /** Switch branches, or create one from the current commit. Refused while a run is in progress. */
  gitCheckout(projectId: string, branch: string, create: boolean, threadId?: string): Promise<void>;
  gitDiff(projectId: string, source: DiffSource, threadId?: string): Promise<DiffResult>;
  /**
   * The open pull requests of the project's GitHub repository, through the user's GitHub
   * CLI. Called only when the user opens them.
   */
  listPullRequests(projectId: string, threadId?: string): Promise<PullRequestSummary[]>;
  getPullRequest(projectId: string, number: number, threadId?: string): Promise<PullRequest>;
  /** Stage everything and commit. Resolves to the new commit's short id and subject. */
  gitCommit(projectId: string, message: string, threadId?: string): Promise<string>;
  /**
   * Push the branch the folder is on and open a pull request for it, through the user's
   * git and GitHub CLI. Only on the user's click: it is the one thing here that sends the
   * repository's commits anywhere.
   */
  createPullRequest(
    projectId: string,
    input: NewPullRequest,
    threadId?: string,
  ): Promise<CreatedPullRequest>;

  /** The terminal panel's shells that are running, of every project. */
  listTerminals(): Promise<TerminalInfo[]>;
  /** Start the user's shell in a folder of the project (its main one unless given). */
  openTerminal(
    projectId: string,
    size: { cols: number; rows: number },
    folder?: string,
  ): Promise<TerminalInfo>;
  /** The end of what a terminal's shell has written so far, and where that ends. */
  readTerminal(id: string): Promise<{ data: string; end: number }>;
  /** Send keys or pasted text to a terminal's shell. */
  writeTerminal(id: string, data: string): Promise<void>;
  resizeTerminal(id: string, cols: number, rows: number): Promise<void>;
  /** End a terminal's shell and what runs in it. */
  closeTerminal(id: string): Promise<void>;

  listProviders(): Promise<ProviderInfo[]>;
  providerStatus(provider: ProviderId): Promise<ProviderStatus>;
  /** projectId: the project the list is shown for (Claude Code reads its settings). */
  listModels(provider: ProviderId, projectId?: string): Promise<ModelOption[]>;
  /**
   * The slash commands of a provider's agent, for the project in view. Empty for a
   * provider whose agent has none (Flixa, the API-key providers) or cannot say.
   */
  listCommands(provider: ProviderId, projectId?: string): Promise<AgentCommand[]>;
  startFlixaLogin(): Promise<void>;
  cancelFlixaLogin(): Promise<void>;
  signOutFlixa(): Promise<void>;
  /** Plan and usage pool of the signed-in Deni AI account; null when signed out. */
  flixaUsage(): Promise<FlixaUsage | null>;
  /** Whether Claude Code, Codex and OpenCode are set up to send their requests to Flixa. */
  externalTools(): Promise<ExternalToolStatus[]>;
  /**
   * Point a tool at Flixa with this app's sign-in: Flixa's address and key go into the
   * tool's own settings, and each file that is replaced is kept beside it as `*.bak`.
   * Only on the user's click. Resolves with every tool's state after it.
   */
  connectExternalTool(tool: ExternalToolId): Promise<ExternalToolStatus[]>;
  /** Take Flixa out of a tool's settings again; a key or provider of the user's own stays. */
  disconnectExternalTool(tool: ExternalToolId): Promise<ExternalToolStatus[]>;
  /**
   * How much of its plan's limits an agent's account has used (Codex, Claude Code, and
   * the ones added again); null when the provider does not report any. With `refresh`,
   * the agent reads it now (the user asked): Claude Code otherwise gives what it last
   * reported.
   */
  agentUsage(provider: ProviderId, refresh?: boolean): Promise<AgentUsage | null>;
  /**
   * Opens Codex's own ChatGPT sign-in in the browser; resolves when it finishes.
   * `provider`: Codex, or a Codex added again, which signs in on its own.
   */
  startCodexLogin(provider: ProviderId): Promise<{ ok: boolean; error: string | null }>;
  signOutCodex(provider: ProviderId): Promise<void>;
  /**
   * Runs the own sign-in of an agent that speaks ACP (Antigravity: a Google account, in
   * the browser); resolves when it finishes. The app sees none of what the agent gets.
   */
  startAgentLogin(provider: ProviderId): Promise<{ ok: boolean; error: string | null }>;
  /**
   * Run the own installer of an agent that is not installed (Claude Code: Anthropic's,
   * from claude.ai); resolves when it ends. Only on the user's click.
   */
  installAgent(provider: ProviderId): Promise<{ ok: boolean; error: string | null }>;
  /** A built-in API-key provider, or one added again: each has its own key. */
  setApiKey(provider: ApiProviderId | ExtraProviderId, key: string): Promise<void>;
  clearApiKey(provider: ApiProviderId | ExtraProviderId): Promise<void>;
  /** The environment variables set for an agent's process (Codex, Claude Code, ACP agents). */
  getProviderEnv(provider: ProviderId): Promise<ProviderEnv>;
  /** Replace an agent's environment variables. Its running processes are ended. */
  setProviderEnv(provider: ProviderId, env: ProviderEnv): Promise<void>;

  /** Remote access: whether it listens, the pairing link, and the paired devices. */
  remoteState(): Promise<RemoteState>;
  /** Replace the pairing link with a new one; the old one stops working. */
  remoteNewPairingLink(): Promise<RemoteState>;
  /** Unpair one device, or with null all of them. */
  remoteRevoke(sessionId: string | null): Promise<RemoteState>;
  /**
   * Have Tailscale get an HTTPS certificate for this computer's `ts.net` name and use it
   * for remote access, on its Tailscale address. Only on the user's click: Tailscale
   * contacts its own service and Let's Encrypt for it.
   */
  remoteTailscaleCertificate(): Promise<RemoteState>;
  /**
   * Make a certificate for this computer's private network addresses and use it: signed by
   * the app's own authority (made the first time; each device installs it once), or
   * self-signed (browsers warn on every visit). Nothing goes to the network.
   */
  remoteMakeCertificate(kind: MadeCertificateKind): Promise<RemoteState>;
  /** Delete the app's own authority, its key, and the certificate it signed. */
  remoteDeleteAuthority(): Promise<RemoteState>;
  /** True in a browser on a paired device, where the API goes over the network. */
  readonly remote?: boolean;
  /** Remote only: the connection came back, and what is shown may have missed events. */
  onResync?(listener: () => void): () => void;
  /** Remote access started or stopped, or a device paired, connected or left. */
  onRemoteChanged(listener: () => void): () => void;
  /** `updatesState` changed: a check or an update began, went on, or ended. */
  onUpdatesChanged(listener: (state: UpdatesState) => void): () => void;

  onThreadEvent(listener: (event: ThreadEvent) => void): () => void;
  onThreadsChanged(listener: () => void): () => void;
  onFlixaLogin(listener: (event: FlixaLoginEvent) => void): () => void;
  /** A provider's sign-in or configuration changed; refresh its status. */
  onProvidersChanged(listener: () => void): () => void;
  /** Settings were saved, by this window or by the main process; read them again. */
  onSettingsChanged(listener: () => void): () => void;
  onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
}

/** Push channels from the main process to the renderer. */
export const PUSH_CHANNELS = {
  threadEvent: "flixa:thread-event",
  threadsChanged: "flixa:threads-changed",
  flixaLogin: "flixa:flixa-login",
  providersChanged: "flixa:providers-changed",
  settingsChanged: "flixa:settings-changed",
  terminalEvent: "flixa:terminal-event",
  remoteChanged: "flixa:remote-changed",
  updatesChanged: "flixa:updates-changed",
} as const;

/** Request/response methods; each is invoked on the channel `flixa:<method>`. */
export const INVOKE_METHODS = [
  "appInfo",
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
  "getSettings",
  "updateSettings",
  "listProjects",
  "addProject",
  "addProjectFolders",
  "setProjectFolders",
  "renameProject",
  "removeProject",
  "listThreads",
  "getThread",
  "createThread",
  "updateThread",
  "deleteThread",
  "sendMessage",
  "readAttachment",
  "searchFiles",
  "rewindThread",
  "restoreFiles",
  "removeQueuedMessage",
  "sendQueuedMessage",
  "stopBackgroundTask",
  "stopRun",
  "respondApproval",
  "respondQuestions",
  "gitStatus",
  "gitBranches",
  "gitCheckout",
  "gitDiff",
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
  "listProviders",
  "providerStatus",
  "listModels",
  "listCommands",
  "startFlixaLogin",
  "cancelFlixaLogin",
  "signOutFlixa",
  "flixaUsage",
  "externalTools",
  "connectExternalTool",
  "disconnectExternalTool",
  "agentUsage",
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
  "remoteMakeCertificate",
  "remoteDeleteAuthority",
  "remoteTailscaleCertificate",
] as const satisfies readonly (keyof AppApi)[];

export type InvokeMethod = (typeof INVOKE_METHODS)[number];

export function invokeChannel(method: InvokeMethod): string {
  return `flixa:${method}`;
}
