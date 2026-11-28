import type {
  ModelOption,
  Project,
  ProviderId,
  ProviderKind,
  ProviderState,
  ProviderStatus,
  RunEvent,
  Thread,
} from "../../shared/types";
import type { ImageRefs, RunImage } from "../attachments";

export interface RunContext {
  thread: Thread;
  project: Project;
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
  /** Ask the user about a tool call shown in the transcript. Resolves false when aborted. */
  requestApproval(callId: string, note: string): Promise<boolean>;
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
  readonly label: string;
  readonly kind: ProviderKind;
  status(): Promise<ProviderStatus>;
  /** projectPath: the project the list is shown for, for providers with per-project settings. */
  listModels(context?: { projectPath?: string }): Promise<ModelOption[]>;
  /** Run one turn. Throws on failure; the run manager reports the error. */
  run(context: RunContext): Promise<RunOutcome>;
  /**
   * A short title for a thread that starts with `prompt`, written by the provider's light
   * model. Null or a throw keeps the title made from the message itself.
   */
  generateTitle?(request: TitleRequest): Promise<string | null>;
  /** Drop live state kept for a thread (agent processes), e.g. when it is deleted. */
  forgetThread?(threadId: string): void;
  /** Stop every live process (app quit). */
  dispose?(): void;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}
