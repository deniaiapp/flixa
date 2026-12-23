import type { Language } from "./i18n";
import type { KeybindingOverrides } from "./keybindings";
import { DEFAULT_REMOTE_SETTINGS, type RemoteSettings } from "./remote";
/** Providers built into the app. ACP agents the user adds get `acp:<id>`. */
export type BuiltinProviderId =
  | "flixa"
  | "codex"
  | "claude-code"
  | "antigravity"
  | AcpPresetId
  | "anthropic"
  | "openai"
  | "google"
  | "openrouter"
  | "openai-compatible";

/**
 * Agents built in through their own Agent Client Protocol server: OpenCode (`opencode
 * acp`), Grok Build (`grok agent stdio`) and Pi (`pi-acp`, its adapter).
 */
export type AcpPresetId = "opencode" | "grok" | "pi";

export const ACP_PRESET_IDS: readonly AcpPresetId[] = ["opencode", "grok", "pi"];

export function isAcpPresetId(id: unknown): id is AcpPresetId {
  return ACP_PRESET_IDS.includes(id as AcpPresetId);
}

export type AcpProviderId = `acp:${string}`;

/** Built-in providers that can be added again in Settings: every one but Flixa. */
export type RepeatableProviderId = Exclude<BuiltinProviderId, "flixa">;

/** A provider added again in Settings: `<built-in id>:<suffix>`, for example `claude-code:2`. */
export type ExtraProviderId = `${RepeatableProviderId}:${string}`;

export type ProviderId = BuiltinProviderId | AcpProviderId | ExtraProviderId;

/** Providers that call a model API with the user's key and run Flixa's own tools. */
export type ApiProviderId = Extract<
  BuiltinProviderId,
  "anthropic" | "openai" | "google" | "openrouter" | "openai-compatible"
>;

export const API_PROVIDER_IDS: readonly ApiProviderId[] = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "openai-compatible",
];

export const BUILTIN_PROVIDER_IDS: readonly BuiltinProviderId[] = [
  "flixa",
  "codex",
  "claude-code",
  "antigravity",
  ...ACP_PRESET_IDS,
  ...API_PROVIDER_IDS,
];

export const BUILTIN_PROVIDER_LABELS: Readonly<Record<BuiltinProviderId, string>> = {
  flixa: "Deni AI Flixa",
  codex: "Codex",
  "claude-code": "Claude Code",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  grok: "Grok Build",
  pi: "Pi",
  anthropic: "Anthropic API",
  openai: "OpenAI API",
  google: "Google Gemini API",
  openrouter: "OpenRouter",
  "openai-compatible": "OpenAI-compatible",
};

/** The user's own names for built-in providers; one without an entry keeps its label. */
export type ProviderNames = Partial<Record<BuiltinProviderId, string>>;

export const MAX_PROVIDER_NAME_LENGTH = 60;

export function isBuiltinProviderId(value: unknown): value is BuiltinProviderId {
  return BUILTIN_PROVIDER_IDS.includes(value as BuiltinProviderId);
}

export function isApiProviderId(value: unknown): value is ApiProviderId {
  return API_PROVIDER_IDS.includes(value as ApiProviderId);
}

export function isAcpProviderId(value: unknown): value is AcpProviderId {
  return typeof value === "string" && /^acp:[A-Za-z0-9-]{1,64}$/.test(value);
}

export function isRepeatableProviderId(value: unknown): value is RepeatableProviderId {
  return value !== "flixa" && isBuiltinProviderId(value);
}

export function isExtraProviderId(value: unknown): value is ExtraProviderId {
  if (typeof value !== "string") {
    return false;
  }
  const colon = value.indexOf(":");
  return (
    isRepeatableProviderId(value.slice(0, colon)) &&
    /^[A-Za-z0-9-]{1,64}$/.test(value.slice(colon + 1))
  );
}

export function isProviderId(value: unknown): value is ProviderId {
  return isBuiltinProviderId(value) || isAcpProviderId(value) || isExtraProviderId(value);
}

/**
 * The built-in provider behind an id: itself, or the one an added provider repeats
 * (`claude-code:2` gives `claude-code`). Null for an ACP agent.
 */
export function baseProviderId(id: ProviderId): BuiltinProviderId | null {
  if (isBuiltinProviderId(id)) {
    return id;
  }
  return isExtraProviderId(id) ? (id.slice(0, id.indexOf(":")) as RepeatableProviderId) : null;
}

/**
 * What a provider is called now: the user's name for a built-in one or its label, the name
 * of one added again or of an ACP agent. Undefined for a provider no longer in Settings.
 */
export function providerLabelOf(
  settings: Pick<Settings, "providerNames" | "extraProviders" | "acpAgents">,
  id: ProviderId,
): string | undefined {
  if (isBuiltinProviderId(id)) {
    return settings.providerNames[id]?.trim() || BUILTIN_PROVIDER_LABELS[id];
  }
  if (isExtraProviderId(id)) {
    return settings.extraProviders.find((extra) => extra.id === id)?.name;
  }
  return settings.acpAgents.find((agent) => `acp:${agent.id}` === id)?.name;
}

/** Whether the provider calls a model API with the user's key (a built-in one or one added again). */
export function isApiProvider(id: ProviderId): boolean {
  return isApiProviderId(baseProviderId(id));
}

/** Providers that start an agent program, which can be given environment variables. */
export function isAgentProvider(id: ProviderId): boolean {
  const base = baseProviderId(id);
  return (
    base === null ||
    base === "codex" ||
    base === "claude-code" ||
    base === "antigravity" ||
    isAcpPresetId(base)
  );
}

/**
 * Whether an agent that starts a new session (after a rewind, a change of provider, a move
 * of the project) is given the conversation so far as text. Antigravity is not: Google
 * allows `agy acp` with a Google account only where a person's own messages are all the
 * session gets, and names context replayed from elsewhere as outside of that.
 */
export function carriesConversation(id: ProviderId): boolean {
  return baseProviderId(id) !== "antigravity";
}

/** The tools on this computer that the app can point at Flixa. */
export type ExternalToolId = "claude-code" | "codex" | "opencode";

export const EXTERNAL_TOOL_IDS: readonly ExternalToolId[] = ["claude-code", "codex", "opencode"];

/** Whether a tool's own settings send it to Flixa. */
export interface ExternalToolStatus {
  tool: ExternalToolId;
  connected: boolean;
  /** The files of the tool that setting it up changes. */
  files: string[];
}

/** How many times each built-in provider can be added again. */
export const MAX_EXTRA_PROVIDERS = 2;

/**
 * A built-in provider added again, to use it with another account or setup beside the
 * first: its own sign-in or key, executable, and environment variables.
 */
export interface ExtraProvider {
  id: ExtraProviderId;
  /** Shown wherever the provider is named. */
  name: string;
  /** An agent on this computer: path to its executable. Empty means auto-detect. */
  path: string;
  /** OpenAI-compatible: the server's base URL. */
  baseUrl: string;
}

/** Environment variables for an agent's process: names to values. */
export type ProviderEnv = Record<string, string>;

export const MAX_ENV_VARIABLES = 64;
export const MAX_ENV_VALUE_LENGTH = 8192;

/** A name every system takes for an environment variable. */
export function isEnvName(value: unknown): boolean {
  return typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value);
}

/**
 * - `flixa`: the Deni AI Flixa API.
 * - `agent`: an agent program on this computer that runs its own tools (Codex, Claude
 *   Code, Antigravity, ACP agents), signed in on its own.
 * - `api`: a model API with the user's key, running Flixa's tools.
 */
export type ProviderKind = "flixa" | "agent" | "api";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: ProviderKind;
  /** A message can be added to a turn in progress (see `SteerPart`). */
  steers: boolean;
}

/** An Agent Client Protocol agent the user added (for example Gemini CLI). */
export interface AcpAgentConfig {
  /** Letters, digits, and dashes. The provider id is `acp:<id>`. */
  id: string;
  name: string;
  /** Executable to start, for example `gemini` or `npx`. */
  command: string;
  args: string[];
}

/** The id an added provider gets: the first free one of `<base>:2`, `<base>:3`, … */
export function nextExtraProviderId(
  base: RepeatableProviderId,
  existing: readonly ExtraProvider[],
): ExtraProviderId {
  for (let n = 2; ; n += 1) {
    const id: ExtraProviderId = `${base}:${n}`;
    if (!existing.some((extra) => extra.id === id)) {
      return id;
    }
  }
}

/**
 * How much the agent may do without asking. Mirrors the Flixa clients' modes:
 * - `manual`: every tool call asks.
 * - `safe`: reads and edits run; shell commands and network calls ask.
 * - `auto`: everything runs; shell commands get an AI safety review first (Flixa) or
 *   Claude Code's auto mode classifier. Providers without a reviewer ask instead.
 * - `full`: everything runs without asking (blocked commands still never run).
 */
export type ApprovalLevel = "manual" | "safe" | "auto" | "full";

export const APPROVAL_LEVELS: readonly ApprovalLevel[] = ["manual", "safe", "auto", "full"];

export interface ModelOption {
  id: string;
  label: string;
  /** Reasoning efforts the model accepts, in the provider's order. */
  efforts?: string[];
  /**
   * The provider's own names for `efforts` (the thinking levels of an ACP agent). With
   * them the efforts are shown in the order given, under these names.
   */
  effortLabels?: Record<string, string>;
  /** The effort the model uses when the thread sets none, when the provider reports it. */
  defaultEffort?: string;
  /** One-line description from the provider. */
  description?: string;
  /** Flixa usage tier (1-5) and how many times each token counts toward the usage pool. */
  usageTier?: number;
  usageMultiplier?: number;
  /** Maximum tokens in one request, and in one reply. */
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Lowest Deni AI plan that can use the model (Go unlocks the `free` models). */
  plan?: ModelPlan;
}

export type ModelPlan = "free" | "plus" | "pro";

export type AccountPlan = "free" | "go" | "plus" | "pro";

/** The signed-in Deni AI account's plan and monthly usage pool (shared with chat and Run). */
export interface FlixaUsage {
  plan: AccountPlan;
  isTeam: boolean;
  /** Pool size and spend in US dollars; `limitUsd` is null when the pool is unlimited. */
  limitUsd: number | null;
  usedUsd: number;
  /** 0-100, or null when unlimited or unknown. */
  usedPercent: number | null;
  /** ISO time the pool resets, when known. */
  periodEnd: string | null;
  maxModeEnabled: boolean;
  /**
   * `usedUsd` by product, when the server reports it: Deni AI chat, Flixa (this app, the
   * CLI, the editor extensions), and Deni Run. The three add up to `usedUsd`.
   */
  products?: Record<UsageProduct, number>;
}

export type UsageProduct = "chat" | "flixa" | "run";
export const USAGE_PRODUCTS: readonly UsageProduct[] = ["flixa", "chat", "run"];

/** One limit of an agent's plan: a share of an allowance that refills when the window ends. */
export interface UsageWindow {
  /** How long the window is, in minutes (300 for five hours); null when the agent does not say. */
  minutes: number | null;
  /**
   * What the limit is for, when it is not for everything the plan covers: the name the
   * agent gives a model with a weekly limit of its own (Claude Code's `Fable`).
   */
  label?: string;
  /** 0-100. */
  usedPercent: number;
  /** ISO time the window ends and the allowance is whole again, when known. */
  resetsAt: string | null;
}

/**
 * How much of its plan's limits an agent's account has used (Codex with a ChatGPT plan,
 * Claude Code with a claude.ai plan), as the agent itself reports it.
 */
export interface AgentUsage {
  /** The plan's name as the agent gives it, when it does. */
  plan?: string;
  /** Shortest window first. */
  windows: UsageWindow[];
  /** When the agent reported it (ms since 1970). */
  readAt: number;
}

export interface Project {
  id: string;
  name: string;
  /**
   * Absolute workspace folder: where agents start, and what git, `@` mentions and snapshots
   * look at.
   */
  path: string;
  /**
   * More folders the project's agents may read and change, as absolute paths. They work
   * from `path` and reach these by their full paths.
   */
  extraPaths?: string[];
  createdAt: number;
}

/**
 * The folder of a project that something is opened in: `folder` when it is one of the
 * project's, the main one when none is named, null for any other. The window knows the
 * project of threads without one (`NO_PROJECT`) with an empty path, and so names none.
 */
export function pickProjectFolder(project: Project, folder?: string | null): string | null {
  if (!folder) {
    return project.path;
  }
  return projectFolders(project).includes(folder) ? folder : null;
}

/** The longest name a project can be given. */
export const MAX_PROJECT_NAME = 80;

/** Every folder of a project: the main one first. */
export function projectFolders(project: Project): string[] {
  return [project.path, ...(project.extraPaths ?? [])];
}

/**
 * The project of threads started without picking a folder. It is not in the saved project
 * list and cannot be removed; its threads work in a scratch folder in the app data folder
 * (`Store.getProject` gives its path).
 */
export const NO_PROJECT_ID = "no-project";

/** The no-project project as the renderer shows it. Its path is known to the main process. */
export const NO_PROJECT: Project = {
  id: NO_PROJECT_ID,
  name: "No project",
  path: "",
  createdAt: 0,
};

export type ToolStatus = "pending_approval" | "running" | "done" | "failed" | "denied";

/** One of the agent's questions to the user (the `AskUserQuestion` tool). */
export interface ToolQuestion {
  question: string;
  /** A few words that name the question. */
  header: string;
  options: Array<{ label: string; description?: string }>;
  /** The user may choose several options. */
  multiSelect: boolean;
}

export interface ToolPart {
  type: "tool";
  callId: string;
  name: string;
  /** Short title such as `Edit src/a.ts`. */
  title: string;
  status: ToolStatus;
  /** Tool output (or streamed shell output while running). */
  output?: string;
  /** Why the call needs approval, or why it was denied. */
  note?: string;
  /** Set while the call waits for the user. */
  approvalId?: string;
  /** The user can allow calls like this one for the rest of the thread (`respondApproval`). */
  canRemember?: boolean;
  /** The agent's questions, while the call waits for the user's answers to them. */
  questions?: { id: string; items: ToolQuestion[] };
  /** The model is still writing the call; its name and title may yet change. */
  writing?: boolean;
  /**
   * What the call was given, in full, where its title shortens it: the whole command of
   * a shell call, the task of a sub-agent.
   */
  input?: string;
  /**
   * A sub-agent's own conversation, in the call that started it: what it wrote, its
   * reasoning and its tool calls, in order.
   */
  transcript?: AssistantPart[];
}

/** Whether a call, or one a sub-agent of it made, waits for the user. */
export function toolAwaitsUser(part: ToolPart): boolean {
  return (
    part.status === "pending_approval" ||
    part.questions !== undefined ||
    (part.transcript ?? []).some((inner) => inner.type === "tool" && toolAwaitsUser(inner))
  );
}

/**
 * A message the user added to the turn while it ran: the agent read it between two of its
 * steps and went on. `id` is the queued message's.
 */
export interface SteerPart {
  type: "steer";
  id: string;
  text: string;
  images?: ImageAttachment[];
}

/**
 * The conversation so far was summarized to make room in the model's context: by Flixa at
 * its compaction size, or by the agent itself (Codex, Claude Code, ACP agents).
 */
export interface CompactionPart {
  type: "compaction";
  /** Tells a turn's compactions apart. */
  id: string;
  status: "running" | "done" | "failed";
  /** The context's size before and after, when the provider reports them. */
  tokensBefore?: number;
  tokensAfter?: number;
  /** What the conversation was replaced with, when the provider shows it. */
  summary?: string;
  /** Why it failed. */
  note?: string;
}

export type AssistantPart =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | ToolPart
  | SteerPart
  | CompactionPart;

export type RunStatus = "running" | "completed" | "cancelled" | "failed";

/** An image attached to a message. The file lives in the app data folder. */
export interface ImageAttachment {
  id: string;
  name: string;
  mediaType: string;
  /** Bytes. */
  size: number;
}

/** An image the renderer sends along with a new message. */
export interface NewImage {
  name: string;
  mediaType: string;
  dataBase64: string;
}

export interface UserMessage {
  id: string;
  role: "user";
  text: string;
  createdAt: number;
  images?: ImageAttachment[];
}

export interface MessageUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Tokens the conversation takes in the model's context after the latest model call. */
  contextTokens?: number;
  /**
   * How many tokens fit, when the provider reports it: the model's context window, or the
   * size at which the provider summarizes the conversation (Flixa).
   */
  contextWindow?: number;
  /** What the context is made of, at the end of the turn, when the provider can tell. */
  contextParts?: ContextPart[];
  /**
   * The parts' sizes are estimated from their text (Flixa, API keys): they show shares of
   * `contextTokens`, not counts of their own. Unset where the agent counted them itself.
   */
  contextPartsEstimated?: boolean;
}

/** One kind of content in a model's context: the system prompt, tool results, … */
export interface ContextPart {
  label: string;
  tokens: number;
  /** Room the agent keeps free (for its own compaction) rather than content. */
  reserved?: boolean;
}

export interface AssistantMessage {
  id: string;
  role: "assistant";
  provider: ProviderId;
  providerLabel: string;
  model: string;
  parts: AssistantPart[];
  status: RunStatus;
  error?: string;
  createdAt: number;
  usage?: MessageUsage;
  /** Snapshots of the project folder around the turn, when the project is a git repository. */
  checkpoint?: TurnCheckpoint;
}

/** Git tree ids of the project folder before and after a turn (see `snapshotTree`). */
export interface TurnCheckpoint {
  before?: string;
  after?: string;
  /**
   * How many items the provider's saved conversation (Flixa items, API messages) held when
   * the turn began; a rewind cuts the list back to here.
   */
  stateMark?: number;
}

export interface GitFileChange {
  /** Path from the repository root, with forward slashes. */
  path: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
}

export interface GitStatus {
  /** False when the project is not a git repository, or git is not installed. */
  isRepo: boolean;
  /** Current branch; null on a detached HEAD. */
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileChange[];
}

/** Which changes the diff panel shows. */
export type DiffSource =
  | { kind: "uncommitted" }
  | { kind: "turn"; threadId: string; messageId: string }
  /** A pull request of the project's GitHub repository. */
  | { kind: "pr"; number: number };

/** A pull request as a list shows it. Read with the user's GitHub CLI (`gh`). */
export interface PullRequestSummary {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  /** The branch it comes from. */
  branch: string;
  author: string;
  /** ISO time. */
  updatedAt: string;
}

/** One CI check or commit status of a pull request's last commit. */
export interface PullRequestCheck {
  name: string;
  state: "passed" | "failed" | "pending" | "skipped";
  /** Its page on GitHub or the CI service (https). */
  url?: string;
}

/** A comment on a pull request, or a submitted review. */
export interface PullRequestComment {
  id: string;
  author: string;
  /** Markdown. */
  body: string;
  /** ISO time. */
  createdAt: string;
  /** Set when this is a review. */
  review?: "approved" | "changes_requested" | "commented";
}

export interface PullRequest extends PullRequestSummary {
  /** Markdown. */
  body: string;
  /** Its page on GitHub; empty when unknown. */
  url: string;
  /** The branch it merges into. */
  baseBranch: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  reviewDecision?: "approved" | "changes_requested" | "review_required";
  /** It cannot be merged as it is. */
  conflicts?: boolean;
  checks: PullRequestCheck[];
  /** Comments and reviews, oldest first. Comments on lines of the diff are not included. */
  comments: PullRequestComment[];
}

/** A pull request to open for the branch a folder is on. */
export interface NewPullRequest {
  title: string;
  /** Markdown; may be empty. */
  body: string;
  draft: boolean;
  /** The branch it merges into; without one, the repository's default branch. */
  base?: string;
}

export const MAX_PULL_REQUEST_TITLE = 256;
export const MAX_PULL_REQUEST_BODY = 60_000;

/** A pull request the app just opened. */
export interface CreatedPullRequest {
  number: number;
  /** Its page on GitHub. */
  url: string;
}

export interface DiffResult {
  /** Unified diff text (`git diff`). */
  diff: string;
  /** The diff was too long and its end was cut. */
  truncated: boolean;
}

export type ChatMessage = UserMessage | AssistantMessage;

/** Conversation state each provider needs to continue a thread. Kept on disk only. */
export interface ProviderState {
  /** Flixa Responses API items. */
  flixaItems?: unknown[];
  /** AI SDK model messages for the API-key providers. */
  apiMessages?: unknown[];
  /** Claude Code session to resume. */
  claudeSessionId?: string;
  /** Codex thread to resume. */
  codexThreadId?: string;
  /** ACP session (an added agent's, Antigravity's) to reopen after a restart, when the agent can. */
  acpSessionId?: string;
  /**
   * The conversation so far as text, for an agent whose session was dropped by a rewind.
   * Sent ahead of the next message, then cleared. Never set for a provider that
   * `carriesConversation` rules out.
   */
  carryOver?: string;
}

export interface ThreadSummary {
  id: string;
  projectId: string;
  title: string;
  provider: ProviderId;
  providerLabel: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  running: boolean;
  /** Kept at the top of its project. */
  pinned: boolean;
  /** Hidden from the project's list; shown under "Archived". */
  archived: boolean;
  /** The thread works in a git worktree of its own (`Thread.worktree`). */
  worktree?: boolean;
}

/**
 * A thread's own working folder: a git worktree of the project's repository on a branch
 * made for the thread, so its agent's changes stay apart from the project folder and from
 * other threads until they are merged.
 */
export interface ThreadWorktree {
  /** The worktree's top folder, in the app data folder. */
  root: string;
  /**
   * Where the thread works: `root`, or the folder in it that matches the project's when
   * the project is a folder inside its repository.
   */
  path: string;
  /** The branch made for it. The thread may have switched to another since. */
  branch: string;
  /** The branch the project was on when the thread began; null when it was on none. */
  baseBranch: string | null;
}

/**
 * The project as a thread works in it: the project itself, or with the thread's worktree
 * as its main folder. The additional folders stay the project's.
 */
export function threadProject(project: Project, thread: Pick<Thread, "worktree">): Project {
  return thread.worktree ? { ...project, path: thread.worktree.path } : project;
}

/** A follow-up typed while the thread was running; sent when the run completes. */
export interface QueuedMessage {
  id: string;
  text: string;
  createdAt: number;
  images?: ImageAttachment[];
  /** Handed to the turn in progress; it leaves the queue when the agent takes it. */
  steering?: boolean;
}

/**
 * Work an agent left running beside the conversation: a shell command started in the
 * background, a subagent. It can outlive the turn that started it.
 */
export interface BackgroundTask {
  id: string;
  kind: "shell" | "agent" | "other";
  /** What it is: the command, or the agent's description of it. */
  title: string;
  /** Its latest progress, when the agent reports any. */
  detail?: string;
  startedAt: number;
}

export interface Thread {
  id: string;
  projectId: string;
  title: string;
  provider: ProviderId;
  providerLabel: string;
  model: string;
  approval: ApprovalLevel;
  effort?: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  archived?: boolean;
  /** The thread's own working folder, when it was started with one. */
  worktree?: ThreadWorktree;
  messages: ChatMessage[];
  /** Follow-ups waiting for the run to finish. Lives in memory only; never saved. */
  queued?: QueuedMessage[];
  /** What the agent has running in the background. Lives in memory only; never saved. */
  backgroundTasks?: BackgroundTask[];
}

/** Events the main process sends while a run streams. */
export type RunEvent =
  /**
   * A turn begins. Without `userMessage` the agent began it itself: a background task of
   * its own ended and it goes on from there.
   */
  | { type: "run_started"; userMessage?: UserMessage; message: AssistantMessage }
  /**
   * Text and reasoning of the reply. With `parentCallId`, of the sub-agent that works for
   * that tool call: it goes into the call's `transcript`.
   */
  | { type: "text_delta"; delta: string; parentCallId?: string }
  | { type: "reasoning_delta"; delta: string; parentCallId?: string }
  /**
   * A tool call appears in the transcript. With `writing`, the model has only begun to
   * write it (a long edit takes a while): the event may repeat with a better title, and one
   * without `writing` follows when the call is complete. With `parentCallId`, a sub-agent
   * made the call: it belongs to that call's `transcript`, and moves there when it was
   * shown before its sub-agent was known. Later events find a call by its `callId` alone.
   */
  | {
      type: "tool_started";
      callId: string;
      name: string;
      title: string;
      writing?: boolean;
      /** `ToolPart.input`. */
      input?: string;
      parentCallId?: string;
    }
  | { type: "tool_output"; callId: string; output: string }
  | {
      type: "approval_requested";
      approvalId: string;
      callId: string;
      note: string;
      /** "Always allow in this thread" is offered for this call. */
      canRemember?: boolean;
    }
  | { type: "approval_resolved"; approvalId: string; callId: string; approved: boolean }
  /** The agent asks the user, in the tool call `callId`; `questions_closed` follows. */
  | { type: "questions_asked"; questionsId: string; callId: string; questions: ToolQuestion[] }
  | { type: "questions_closed"; questionsId: string; callId: string }
  | {
      type: "tool_finished";
      callId: string;
      status: "done" | "failed" | "denied";
      output: string;
      note?: string;
    }
  | ({ type: "usage" } & MessageUsage)
  | { type: "queue_changed"; queued: QueuedMessage[] }
  /**
   * A compaction began, ended, or has more to show. Events with the same `id` are about
   * one compaction; a field left out keeps what an earlier event gave.
   */
  | ({ type: "compaction" } & Omit<CompactionPart, "type">)
  /** The agent took a queued message into the turn in progress. */
  | ({ type: "steered" } & Omit<SteerPart, "type">)
  /** Not part of a message; may arrive between runs. */
  | { type: "background_tasks_changed"; tasks: BackgroundTask[] }
  /** The thread got a generated title. Not part of a message; may arrive after the run. */
  | { type: "title_changed"; title: string }
  | ({ type: "checkpoint" } & TurnCheckpoint)
  | {
      type: "run_finished";
      status: Exclude<RunStatus, "running">;
      error?: string;
      /** What the reply ended with, for a notification (`replySummary`). Not saved. */
      summary?: string;
    };

export interface ThreadEvent {
  threadId: string;
  event: RunEvent;
}

export interface Settings {
  defaultProvider: ProviderId;
  /** The model last picked for each provider, in a new thread or an open one. */
  defaultModels: Partial<Record<ProviderId, string>>;
  /** The effort last picked for each model, keyed by `effortKey`. */
  defaultEfforts: Partial<Record<string, string>>;
  /**
   * Whether a model of an API-key provider takes a reasoning effort, where the user said
   * so, keyed by `effortKey`. Without an entry the app goes by the provider's model list
   * and the model's id.
   */
  reasoningModels: Partial<Record<string, boolean>>;
  /**
   * Providers turned off in Settings: left out of the model menu of a new thread. Threads
   * that already use one keep working.
   */
  hiddenProviders: ProviderId[];
  defaultApproval: ApprovalLevel;
  /** Path to the `claude` executable. Empty means auto-detect (PATH, then the SDK's own). */
  claudeCodePath: string;
  /**
   * Let Claude Code send its own telemetry and non-essential traffic. Off unless the user
   * turns it on; Claude Code lists its older models only with it on.
   */
  claudeCodeTelemetry: boolean;
  /**
   * Whose tools and rules a Claude Code session runs with: Claude Code's own, or Flixa's
   * (Flixa's tools, instructions and approval rules, on Claude Code's sign-in, models and
   * loop). One setting for every Claude Code provider.
   */
  claudeCodeHarness: ClaudeCodeHarness;
  /** Path to the `codex` executable. Empty means auto-detect on PATH. */
  codexPath: string;
  /** Path to the Antigravity CLI (`agy`). Empty means auto-detect on PATH. */
  antigravityPath: string;
  /**
   * Paths to the programs of OpenCode (`opencode`), Grok Build (`grok`) and Pi's ACP
   * adapter (`pi-acp`). One without an entry is looked up on PATH.
   */
  agentPaths: Partial<Record<AcpPresetId, string>>;
  /**
   * Base URL for the OpenAI-compatible provider (Ollama, LM Studio, vLLM, …). Empty until
   * the user adds the provider: it is then not set up, and asks no server for models.
   */
  openaiCompatibleBaseUrl: string;
  acpAgents: AcpAgentConfig[];
  /** Built-in providers added again (never Flixa), at most `MAX_EXTRA_PROVIDERS` of each. */
  extraProviders: ExtraProvider[];
  /** Names the user gave the built-in providers, shown in place of their labels. */
  providerNames: ProviderNames;
  theme: "system" | "light" | "dark";
  /** The language of the interface: English, Japanese, or the system's when the app has it. */
  language: Language;
  /** Show a system notification when a run ends or asks while the window is in the background. */
  notifications: boolean;
  /** Editor id used by "Open in editor" (see `EditorInfo`). Empty means the file manager. */
  preferredEditor: string;
  /** Which key sends a message: Enter, or Ctrl/Cmd+Enter (Enter then starts a new line). */
  sendShortcut: SendShortcut;
  /**
   * Close the message box's model menu when a model is picked. Off: it stays open, so the
   * effort and approval under the list can be set for the new model at once.
   */
  closeModelMenuOnPick: boolean;
  /** The user's own keyboard shortcuts; actions not listed keep their default. */
  keybindings: KeybindingOverrides;
  /**
   * Name a new thread with a title written by the provider's light model, from the first
   * message. Off: the title is the start of that message.
   */
  generateTitles: boolean;
  /** Ask before deleting a thread. */
  confirmDelete: boolean;
  /**
   * The fonts of the interface, by family name, first choice first (`isFontList`). Each
   * draws what the ones before it lack; the app's own fonts come after them. Empty: those alone.
   */
  uiFonts: string[];
  /** The fonts of code, diffs and the terminal, as `uiFonts`. */
  codeFonts: string[];
  /** Text size of replies, the user's messages and the message box, in CSS pixels. */
  chatFontSize: ChatFontSize;
  /** Text size of code: code blocks, tool output, diffs and the terminal, in CSS pixels. */
  codeFontSize: CodeFontSize;
  /** Size of all the interface's text, in percent; spacing and boxes stay as they are. */
  textScale: TextScale;
  /** Zoom of the whole window, in percent. */
  uiScale: UiScale;
  /** Width of the message column and the message box. */
  chatWidth: ChatWidth;
  /** Fold a finished group of tool calls into one line. */
  collapseToolCalls: boolean;
  /** Show the model's reasoning ("Thought") in replies. */
  showReasoning: boolean;
  /** Show token counts and cost under replies. */
  showUsage: boolean;
  /** Snapshot the project around each turn (per-turn changes, restoring files on rewind). */
  turnSnapshots: boolean;
  /** Leave whitespace-only changes out of the diff panel. */
  diffIgnoreWhitespace: boolean;
  /**
   * Flixa summarizes a thread's earlier conversation when it reaches this many tokens (or
   * most of the model's context window, when that is smaller).
   */
  flixaCompactAt: CompactSize;
  /** Remote access from a browser on another device; off unless the user turns it on. */
  remoteAccess: RemoteSettings;
  /**
   * Look for a newer release of the app at startup and once a day. Off unless the user turns
   * it on: the app then asks GitHub by itself. It never installs one without a click.
   */
  autoCheckAppUpdates: boolean;
  /** The same for the installed coding agents, at the places their versions are published. */
  autoCheckAgentUpdates: boolean;
  /** The version of the app's settings these were last saved by (`SETTINGS_VERSION`). */
  settingsVersion: number;
}

/** Raised when saved settings need a change to be read right (`migrateSettings`). */
export const SETTINGS_VERSION = 2;

/** The URL an OpenAI-compatible provider starts with when it is added: Ollama's. */
export const DEFAULT_OPENAI_COMPATIBLE_URL = "http://localhost:11434/v1";

export type CompactSize = 100_000 | 200_000 | 400_000 | 800_000;
export const COMPACT_SIZES: readonly CompactSize[] = [100_000, 200_000, 400_000, 800_000];

/** The share of a model's context window a conversation may fill before Flixa summarizes it. */
const COMPACT_WINDOW_SHARE = 0.8;

/** Where Flixa summarizes: the chosen size, unless the model's window does not hold it. */
export function flixaCompactThreshold(size: number, contextWindow: number | undefined): number {
  return contextWindow && contextWindow > 0
    ? Math.min(size, Math.floor(contextWindow * COMPACT_WINDOW_SHARE))
    : size;
}

export type SendShortcut = "enter" | "mod-enter";
export const SEND_SHORTCUTS: readonly SendShortcut[] = ["enter", "mod-enter"];

export type ClaudeCodeHarness = "claude-code" | "flixa";
export const CLAUDE_CODE_HARNESSES: readonly ClaudeCodeHarness[] = ["claude-code", "flixa"];

/** The longest font family name a setting takes. */
export const MAX_FONT_NAME = 100;
/** How many fonts one font setting lists at most. */
export const MAX_FONTS = 8;

/**
 * Whether a font setting can be put in CSS as it is: empty (the app's own font), or a family
 * name of letters, digits, spaces and `- _ . + & '`. Quotes, backslashes, semicolons and
 * brackets are refused, so the name can never end the quoted string it is written in.
 */
export function isFontName(value: string): boolean {
  return value.length <= MAX_FONT_NAME && /^[\p{L}\p{M}\p{N} ._+&'-]*$/u.test(value);
}

/** Whether a value is a font setting: up to `MAX_FONTS` different family names. */
export function isFontList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_FONTS &&
    new Set(value).size === value.length &&
    value.every((name) => typeof name === "string" && name !== "" && isFontName(name))
  );
}

export type TextScale = 90 | 100 | 110 | 120 | 130;
export const TEXT_SCALES: readonly TextScale[] = [90, 100, 110, 120, 130];

export type UiScale = 90 | 100 | 110 | 125;
export const UI_SCALES: readonly UiScale[] = [90, 100, 110, 125];

export type ChatWidth = "narrow" | "normal" | "wide";
export const CHAT_WIDTHS: readonly ChatWidth[] = ["narrow", "normal", "wide"];

export type ChatFontSize = 12 | 13 | 14 | 15 | 16 | 17 | 18;
export const CHAT_FONT_SIZES: readonly ChatFontSize[] = [12, 13, 14, 15, 16, 17, 18];

export type CodeFontSize = 11 | 12 | 12.5 | 13 | 14 | 15 | 16;
export const CODE_FONT_SIZES: readonly CodeFontSize[] = [11, 12, 12.5, 13, 14, 15, 16];

/** A place a project folder can be opened in: the file manager or an editor found on PATH. */
/** The ids of the two "Open in" targets that are not editors. */
export const FILE_MANAGER_ID = "file-manager";
export const TERMINAL_ID = "terminal";

/** Something a project folder can be opened in. */
export interface EditorInfo {
  id: string;
  label: string;
  kind: "files" | "terminal" | "editor";
}

/** A slash command of a provider's agent (Claude Code's commands and skills). */
export interface AgentCommand {
  /** Without the slash. */
  name: string;
  description: string;
  /** The arguments it takes, as the agent writes them: `<file>`. */
  argumentHint?: string;
}

/** A shell of the terminal panel, running in one of a project's folders. */
export interface TerminalInfo {
  id: string;
  projectId: string;
  folder: string;
  /** The shell's name, such as `PowerShell` or `zsh`. */
  title: string;
}

/**
 * What a terminal's shell wrote (`offset`: where `data` begins in all it has written, to
 * join it to `readTerminal`), or that the shell ended.
 */
export type TerminalEvent =
  | { kind: "data"; id: string; data: string; offset: number }
  | { kind: "exit"; id: string; exitCode: number };

/** How many terminals can be open at once, over all projects. */
export const MAX_TERMINALS = 12;

/** The key of a model's remembered effort in `Settings.defaultEfforts`. */
export function effortKey(provider: ProviderId, model: string): string {
  return `${provider}/${model}`;
}

export const DEFAULT_SETTINGS: Settings = {
  defaultProvider: "flixa",
  defaultModels: {},
  defaultEfforts: {},
  reasoningModels: {},
  hiddenProviders: [],
  defaultApproval: "safe",
  claudeCodePath: "",
  claudeCodeTelemetry: false,
  claudeCodeHarness: "claude-code",
  codexPath: "",
  antigravityPath: "",
  agentPaths: {},
  openaiCompatibleBaseUrl: "",
  acpAgents: [],
  extraProviders: [],
  providerNames: {},
  theme: "system",
  language: "system",
  notifications: true,
  preferredEditor: "",
  sendShortcut: "enter",
  closeModelMenuOnPick: false,
  keybindings: {},
  generateTitles: true,
  confirmDelete: true,
  uiFonts: [],
  codeFonts: [],
  chatFontSize: 14,
  codeFontSize: 12.5,
  textScale: 100,
  uiScale: 100,
  chatWidth: "normal",
  collapseToolCalls: false,
  showReasoning: true,
  showUsage: true,
  turnSnapshots: true,
  diffIgnoreWhitespace: false,
  flixaCompactAt: 200_000,
  remoteAccess: DEFAULT_REMOTE_SETTINGS,
  autoCheckAppUpdates: false,
  autoCheckAgentUpdates: false,
  settingsVersion: SETTINGS_VERSION,
};

/**
 * Saved settings as this version reads them. Settings saved before version 2 hold the
 * OpenAI-compatible server URL every installation used to start with, which made the
 * provider ready without anyone setting it up. It is cleared unless the provider is in use
 * (the default one, or one a model was picked for).
 */
export function migrateSettings(saved: Partial<Settings>): Settings {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...saved,
    // Saved before a part of it existed (the certificate): that part gets its default.
    remoteAccess: { ...DEFAULT_REMOTE_SETTINGS, ...saved.remoteAccess },
    settingsVersion: SETTINGS_VERSION,
  };
  if ((saved.settingsVersion ?? 1) < 2) {
    const inUse =
      settings.defaultProvider === "openai-compatible" ||
      Boolean(settings.defaultModels["openai-compatible"]);
    if (!inUse && settings.openaiCompatibleBaseUrl.trim() === DEFAULT_OPENAI_COMPATIBLE_URL) {
      settings.openaiCompatibleBaseUrl = "";
    }
  }
  return settings;
}

/** The license of the app or of one package shipped with it. */
export interface LicenseEntry {
  name: string;
  version: string;
  /** As the package declares it, usually an SPDX name such as `MIT`. */
  license: string;
  /** An https link to the source, when the package gives one. */
  repository?: string;
  /** The license file's text; empty when the package ships none. */
  text: string;
}

export interface LicenseList {
  app: LicenseEntry | null;
  packages: LicenseEntry[];
  /** False in a development run: the list is written when the app is built. */
  generated: boolean;
  /** Electron's file of notices for Chromium and its other components is present. */
  chromiumNotices: boolean;
}

/** A release of the app that is newer than the installed one. */
export interface AppRelease {
  version: string;
  /** The release's page on GitHub, where its installers are. */
  url: string;
  /** ISO date; empty when GitHub gave none. */
  publishedAt: string;
}

/** Why an update did not happen. */
export type UpdateError =
  /** Threads are running (or have background tasks) that the update would end. */
  | { kind: "busy" }
  /** The update command finished, and the program is still the version it was. */
  | { kind: "unchanged"; output: string }
  | { kind: "failed"; message: string };

/** The app's own update: what the last check found, and how its installation goes. */
export interface AppUpdateState {
  /** The installed version. */
  current: string;
  checking: boolean;
  /** When GitHub last answered (ms since 1970); null when it was not asked since the start. */
  checkedAt: number | null;
  /** The newest release that is newer than the installed one; null when there is none. */
  latest: AppRelease | null;
  /**
   * The app can download and install `latest` itself. Not in a run from the source tree, for
   * a copy it cannot replace, or a release without a checksum: those get the release page.
   */
  installable: boolean;
  installing:
    | { phase: "downloading"; received: number; total: number }
    /** The download is checked and goes in; the app restarts by itself. */
    | { phase: "installing" }
    | null;
  error: UpdateError | null;
}

/** The programs of coding agents whose versions the app can compare and update. */
export type AgentProgramId =
  | Extract<BuiltinProviderId, "codex" | "claude-code" | "antigravity">
  | AcpPresetId
  /** The adapter between the app and Pi, a program of its own. */
  | "pi-acp";

export const AGENT_PROGRAM_IDS: readonly AgentProgramId[] = [
  "codex",
  "claude-code",
  "antigravity",
  "opencode",
  "grok",
  "pi",
  "pi-acp",
];

/** An agent's program found on this computer. */
export interface AgentProgram {
  id: AgentProgramId;
  /** The provider that runs it. */
  provider: BuiltinProviderId;
  label: string;
  /** Null when the program did not say. */
  version: string | null;
  /** The newest version its maker offers; null until a check found it. */
  latest: string | null;
  updateAvailable: boolean;
  /** The command that updates it, as the user would type it; null when the app knows none. */
  command: string | null;
  updating: boolean;
  error: UpdateError | null;
}

export interface AgentUpdatesState {
  checking: boolean;
  /** When the newest versions were last looked up (ms since 1970). */
  checkedAt: number | null;
  /** The installed ones; null before they were looked for. */
  programs: AgentProgram[] | null;
}

export interface UpdatesState {
  app: AppUpdateState;
  agents: AgentUpdatesState;
}

export type ProviderStatus =
  | { state: "ready"; detail?: string }
  | { state: "signed_out"; detail?: string }
  | {
      state: "unavailable";
      detail: string;
      /**
       * The agent is not installed and the app can run its installer (`installAgent`):
       * the command that runs, to show beside the button.
       */
      install?: string;
    };

export type FlixaLoginEvent =
  | { type: "code"; userCode: string; verificationUrl: string }
  | { type: "done"; ok: true }
  | { type: "done"; ok: false; message: string };
