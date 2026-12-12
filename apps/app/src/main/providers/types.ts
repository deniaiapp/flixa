import type {
  AgentCommand,
  AgentUsage,
  BackgroundTask,
  ModelOption,
  Project,
  ProviderId,
  ProviderKind,
  ProviderState,
  ProviderStatus,
  RunEvent,
  Thread,
  ToolQuestion,
} from "../../shared/types";
import type { ImageRefs, RunImage } from "../attachments";

export interface RunContext {
  thread: Thread;
  project: Project;
  /**
   * The agent began this turn itself (see `ProviderHost.wake`): there is no message, and
   * `prompt` and `images` are empty.
   */
  wake?: boolean;
  /** The message text; may be empty when the message is only images. */
  prompt: string;
  /** Images attached to the message. */
  images: readonly RunImage[];
  /** Turns inline images in saved conversation state into references and back. */
  imageRefs: ImageRefs;
  /** The provider's saved conversation state for this thread. */
  state: ProviderState;
  signal: AbortSignal;
  emit(event: RunEvent): void;
  /** A title the agent itself gave the conversation (ACP session titles). */
  suggestTitle(title: string): void;
  /**
   * Ask the user about a tool call shown in the transcript. Resolves false when aborted.
   * `key` (`approvalKey`) names what the call is, so the user can allow such calls for the
   * rest of the thread; one they allowed before resolves true without asking.
   */
  requestApproval(callId: string, note: string, key?: string | null): Promise<boolean>;
  /**
   * Ask the user the agent's questions, shown with the tool call `callId`. Resolves to the
   * answers in the questions' order, or to null when the user dismissed them or the run
   * stopped. Missing where nobody is there to answer.
   */
  askUser?(callId: string, questions: readonly ToolQuestion[]): Promise<string[][] | null>;
  /** The agent has the message given to `Provider.steer`; it shows in the transcript here. */
  steered(id: string): void;
}

/** A message for a turn in progress. */
export interface SteerMessage {
  /** Given back through `RunContext.steered`. */
  id: string;
  text: string;
  images: readonly RunImage[];
}

/** What a provider tells the app outside of a run. */
export interface ProviderHost {
  /** The thread's background tasks are now these (all of them, each time). */
  backgroundTasksChanged(threadId: string, tasks: BackgroundTask[]): void;
  /**
   * The agent of an idle thread began a turn itself. The app answers with a `run` whose
   * context has `wake`; nothing happens when the thread is already running.
   */
  wake(threadId: string): void;
}

export interface RunOutcome {
  /** State to save for the next turn. */
  state: ProviderState;
  status: "completed" | "cancelled";
}

/** What a provider gets to name a new thread. */
export interface TitleRequest {
  /** The thread's first message. */
  prompt: string;
  /** The thread's own model, for providers whose light model is unknown or fails. */
  model: string;
  project: Project;
  signal: AbortSignal;
}

export interface Provider {
  readonly id: ProviderId;
  /** What the provider is called. The registry sets it when the user renames the provider. */
  label: string;
  readonly kind: ProviderKind;
  status(): Promise<ProviderStatus>;
  /** projectPath: the project the list is shown for, for providers with per-project settings. */
  listModels(context?: { projectPath?: string }): Promise<ModelOption[]>;
  /** The agent's own slash commands, for the project in view; sent to it as messages. */
  listCommands?(context?: { projectPath?: string }): Promise<AgentCommand[]>;
  /** Run one turn. Throws on failure; the run manager reports the error. */
  run(context: RunContext): Promise<RunOutcome>;
  /** Given once, before any run. */
  connect?(host: ProviderHost): void;
  /**
   * Add a message to the thread's turn in progress. Resolves once the agent is sure to get
   * it (the provider calls `RunContext.steered` when it has); throws when it cannot, and
   * the message then waits for the run to end.
   */
  steer?(threadId: string, message: SteerMessage): Promise<void>;
  /**
   * How much of the account's plan limits is used, for agents that report it. Null when
   * it is not known (no plan limits, signed out, nothing reported yet). With `refresh`,
   * the agent is asked now, where what it last reported would be given otherwise.
   */
  planUsage?(options?: { refresh?: boolean }): Promise<AgentUsage | null>;
  /** Stop one of the background tasks reported through `ProviderHost`. */
  stopBackgroundTask?(threadId: string, taskId: string): Promise<void>;
  /**
   * A short title for a thread that starts with `prompt`, written by the provider's light
   * model. Null or a throw keeps the title made from the message itself.
   */
  generateTitle?(request: TitleRequest): Promise<string | null>;
  /**
   * What the provider starts its processes with changed (path, environment variables):
   * end them and forget what was read from them, so the next use starts anew.
   */
  restart?(): void;
  /** Drop live state kept for a thread (agent processes), e.g. when it is deleted. */
  forgetThread?(threadId: string): void;
  /** Stop every live process (app quit). */
  dispose?(): void;
}

/** The environment variables the user set for an agent in Settings. */
export type EnvSource = () => Promise<Readonly<Record<string, string>>>;

export const NO_ENV: EnvSource = async () => ({});

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}
