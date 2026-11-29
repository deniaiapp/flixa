import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homeFolder, type SearchScope } from "./scope";

export type MemoryScope = "project" | "user";

const MAX_NOTE_LENGTH = 2000;
const PROJECT_FILE_NAMES = ["CLAUDE.md", "AGENTS.md"] as const;

/**
 * Resolves the instructions file that a quick memory (`# ...`) note is written to.
 * Project scope prefers an existing `CLAUDE.md`, then `AGENTS.md`, falling back to `AGENTS.md`.
 */
export function getMemoryFilePath(
  workspaceRoot: string,
  scope: MemoryScope,
  search: SearchScope = {},
): string {
  if (scope === "user") {
    return join(homeFolder(search), ".flixa", "AGENTS.md");
  }

  for (const fileName of PROJECT_FILE_NAMES) {
    const candidate = join(workspaceRoot, fileName);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return join(workspaceRoot, "AGENTS.md");
}

/**
 * Appends a single `- <note>` line to the memory file. Idempotent: an identical
 * note already present is not added again. `created` reports whether the file was made.
 */
export function appendMemory(
  workspaceRoot: string,
  scope: MemoryScope,
  note: string,
  search: SearchScope = {},
): { path: string; created: boolean } {
  const cleaned = note
    .trim()
    .replace(/^#+\s*/, "")
    .trim()
    .replace(/\s+/g, " ");

  if (!cleaned) {
    throw new Error("Memory note is empty.");
  }
  if (cleaned.length > MAX_NOTE_LENGTH) {
    throw new Error(`Memory note is too long (max ${MAX_NOTE_LENGTH} characters).`);
  }

  const filePath = getMemoryFilePath(workspaceRoot, scope, search);
  const exists = existsSync(filePath);
  mkdirSync(dirname(filePath), {
    recursive: true,
    ...(scope === "user" ? { mode: 0o700 } : {}),
  });

  const existing = exists ? readFileSync(filePath, "utf-8") : "";
  const line = `- ${cleaned}`;
  const alreadyPresent = existing.split(/\r?\n/).some((candidate) => candidate.trim() === line);

  if (!alreadyPresent) {
    let content = exists
      ? existing
      : scope === "user"
        ? "# Personal memory\n\n"
        : "# AGENTS.md\n\n";
    if (content.length > 0 && !content.endsWith("\n")) {
      content += "\n";
    }
    writeFileSync(filePath, `${content}${line}\n`, "utf-8");
  }

  return { path: filePath, created: !exists };
}

/** Returns the raw contents of the memory file, or an empty string when it is missing. */
export function readMemoryNotes(
  workspaceRoot: string,
  scope: MemoryScope,
  search: SearchScope = {},
): string {
  const filePath = getMemoryFilePath(workspaceRoot, scope, search);
  try {
    return readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}

/**
 * Recognises the `# note` quick-memory shortcut. Returns the note text, or null for
 * plain input, a lone `#`, or Markdown headings such as `## Section`.
 */
export function parseMemoryShortcut(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("#") || trimmed.startsWith("##") || trimmed === "#") {
    return null;
  }

  return trimmed.slice(1).trim();
}

const MAX_MEMORY_PREVIEW_LINES = 30;

/**
 * `/memory`: with nothing after it, the notes of the project and of the user; with
 * `project <note>` or `user <note>`, a note saved to that file. Resolves to the reply.
 */
export function runMemoryCommand(
  args: string,
  workspaceRoot: string,
  search: SearchScope = {},
): string {
  const trimmed = args.trim();
  if (!trimmed) {
    return (["project", "user"] as const)
      .map((scope) => {
        const path = getMemoryFilePath(workspaceRoot, scope, search);
        const notes = readMemoryNotes(workspaceRoot, scope, search).trim();
        const preview = notes
          ? notes.split(/\r?\n/).slice(0, MAX_MEMORY_PREVIEW_LINES).join("\n")
          : "(empty)";
        return `${scope}: ${path}\n${preview}`;
      })
      .concat("Add a note with `# your note`, or `/memory user <note>` for a personal note.")
      .join("\n\n");
  }

  const [scopeWord = "", ...rest] = trimmed.split(/\s+/);
  const note = rest.join(" ");
  if ((scopeWord === "user" || scopeWord === "project") && note) {
    try {
      const saved = appendMemory(workspaceRoot, scopeWord, note, search);
      return `Saved to ${saved.path}`;
    } catch (error) {
      return `Could not save note: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return "Usage: /memory | /memory project <note> | /memory user <note>";
}

/**
 * The reply to a message that is a quick note (`# use pnpm here`, one line): the note is
 * saved to the project's instruction file and nothing is sent to the model. Null for any
 * other message, a longer text that begins with a Markdown heading among them.
 */
export function saveMemoryShortcut(
  message: string,
  workspaceRoot: string,
  search: SearchScope = {},
): string | null {
  const note = /[\r\n]/.test(message.trim()) ? null : parseMemoryShortcut(message);
  return note === null ? null : runMemoryCommand(`project ${note}`, workspaceRoot, search);
}
