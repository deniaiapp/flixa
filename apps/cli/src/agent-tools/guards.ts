import { cwd } from "node:process";
import {
  loadToolGuards as loadGuards,
  runUserPromptHooks,
  type ToolGuards,
} from "@deniai/flixa-core/node";
import { expandFileMentions } from "../mentions/files.ts";

export {
  evaluateToolPermission,
  getPermissionDenial,
  runPostToolUseHooks,
  runPreToolUseHooks,
  runStopHooks,
  type ToolGuards,
} from "@deniai/flixa-core/node";

/** The user's permission rules and hooks for the folder the CLI runs in. */
export function loadToolGuards(
  workspaceRoot: string = cwd(),
  sessionId?: string,
  /** The session has a conversation behind it: its SessionStart hooks are told `resume`. */
  resumed = false,
): ToolGuards {
  const guards = loadGuards(workspaceRoot, sessionId);
  if (resumed) {
    guards.sessionSource = "resume";
  }
  return guards;
}

export interface PreparedPrompt {
  /** Prompt to send to the model: mentions expanded and hook context appended. */
  prompt: string;
  /** Short informational lines for the user (attached files, warnings). */
  notices: string[];
  /** Set when a UserPromptSubmit hook refused the prompt. */
  blockedReason?: string;
}

/** Expands `@file` mentions and runs UserPromptSubmit hooks for a user prompt. */
export async function prepareUserPrompt(
  prompt: string,
  guards: ToolGuards | undefined,
  signal?: AbortSignal,
): Promise<PreparedPrompt> {
  const notices: string[] = [];
  const mentions = expandFileMentions(prompt, cwd());
  if (mentions.attached.length > 0) {
    notices.push(
      `Attached ${mentions.attached
        .map((file) => (file.truncated ? `${file.path} (truncated)` : file.path))
        .join(", ")}`,
    );
  }
  notices.push(...mentions.warnings);
  // The hooks are told what the user typed, and add to the message with its files attached.
  const hooked = await runUserPromptHooks(mentions.prompt, guards, signal, prompt);
  return { ...hooked, notices };
}
