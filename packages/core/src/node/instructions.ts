import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { commitWorkflowGuidance } from "../instructions";

/**
 * What every Flixa client tells the agent about the project it works in, after its own
 * system prompt: the instruction files of the folder hierarchy, a snapshot of the git
 * state, and guidance for a turn that is about committing.
 */

/** The user's own notes, loaded before a repository's files so those stay more specific. */
const USER_INSTRUCTIONS = join(".flixa", "AGENTS.md");
/** Read in each folder from the root down to the working one, in this order. */
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md", join(".claude", "CLAUDE.md")] as const;
/** A longer file is cut here: it is loaded into every request. */
const MAX_INSTRUCTION_FILE_CHARS = 40_000;
const MAX_GIT_OUTPUT_CHARS = 2_000;

export interface InstructionFile {
  path: string;
  content: string;
}

export interface InstructionOptions {
  /** The user's home folder; tests give their own. */
  home?: string;
  /** The topmost folder above the working one that is looked at; the file system's root if unset. */
  stopAt?: string;
}

function readInstructionFile(path: string): InstructionFile | null {
  try {
    const content = readFileSync(path, "utf8").trim();
    if (!content) {
      return null;
    }
    return {
      path,
      content:
        content.length > MAX_INSTRUCTION_FILE_CHARS
          ? `${content.slice(0, MAX_INSTRUCTION_FILE_CHARS)}\n…(truncated)`
          : content,
    };
  } catch {
    // Missing or unreadable: a session never fails over an instruction file.
    return null;
  }
}

/**
 * The instruction files for a working folder, least specific first: the user's own
 * (`~/.flixa/AGENTS.md`), then `CLAUDE.md`, `AGENTS.md` and `.claude/CLAUDE.md` of every
 * folder from the root down to the working one.
 */
export function loadInstructionFiles(
  cwd: string,
  options: InstructionOptions = {},
): InstructionFile[] {
  const top = options.stopAt ? resolve(options.stopAt) : null;
  const folders: string[] = [];
  for (let current = resolve(cwd); ; current = dirname(current)) {
    folders.push(current);
    if (current === top || dirname(current) === current) {
      break;
    }
  }
  const paths = [
    resolve(options.home ?? homedir(), USER_INSTRUCTIONS),
    ...folders.reverse().flatMap((folder) => INSTRUCTION_FILES.map((name) => join(folder, name))),
  ];
  const seen = new Set<string>();
  const files: InstructionFile[] = [];
  for (const path of paths) {
    if (seen.has(path)) {
      continue;
    }
    seen.add(path);
    const file = readInstructionFile(path);
    if (file) {
      files.push(file);
    }
  }
  return files;
}

/** The instruction files as one block of a system prompt; undefined when there are none. */
export function formatInstructionFiles(files: readonly InstructionFile[]): string | undefined {
  if (files.length === 0) {
    return undefined;
  }
  return [
    "The following repository instruction files were loaded from the current directory hierarchy. Apply them in order, with later files being more specific.",
    ...files.map((file) => `\n[Instructions: ${file.path}]\n${file.content}`),
  ].join("\n");
}

function git(cwd: string, args: string[]): Promise<string | undefined> {
  return new Promise((done) => {
    execFile(
      "git",
      args,
      { cwd: resolve(cwd), encoding: "utf8", windowsHide: true, timeout: 5_000 },
      (error, stdout) => done(error ? undefined : stdout.trim() || undefined),
    );
  });
}

function clip(value: string): string {
  return value.length <= MAX_GIT_OUTPUT_CHARS
    ? value
    : `${value.slice(0, MAX_GIT_OUTPUT_CHARS).trimEnd()}\n...truncated...`;
}

/**
 * The branch, status and last commits of the repository a folder is in, as a block of a
 * system prompt; undefined outside of a repository (or without git).
 */
export async function gitSnapshot(cwd: string): Promise<string | undefined> {
  const root = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) {
    return undefined;
  }
  const [branch, status, commits] = await Promise.all([
    git(cwd, ["branch", "--show-current"]),
    git(cwd, ["status", "--short"]),
    git(cwd, ["log", "--oneline", "-5"]),
  ]);
  return [
    "The following git snapshot was captured at the start of this turn. It may become stale after tool calls; run fresh git commands before acting on it if you need exact current state.",
    `Repository root: ${root}`,
    `Current branch: ${branch || "(detached HEAD)"}`,
    `Git status (\`git status --short\`):\n${clip(status || "(clean)")}`,
    `Recent commits (\`git log --oneline -5\`):\n${clip(commits || "(no commits yet)")}`,
  ].join("\n\n");
}

export interface ProjectContextOptions extends InstructionOptions {
  /** The message of the turn: one about committing gets the commit guidance. */
  latestUserPrompt?: string;
}

/** The blocks of a project's context, each undefined when it has nothing to say. */
export async function projectContextBlocks(
  cwd: string,
  options: ProjectContextOptions = {},
): Promise<{ instructions?: string; git?: string; commit?: string }> {
  return {
    instructions: formatInstructionFiles(loadInstructionFiles(cwd, options)),
    git: await gitSnapshot(cwd),
    commit: commitWorkflowGuidance(options.latestUserPrompt),
  };
}

/**
 * Everything a client adds to its system prompt about the project, as one text: the
 * instruction files, the git snapshot, and the commit guidance. Undefined when none applies.
 */
export async function buildProjectContext(
  cwd: string,
  options: ProjectContextOptions = {},
): Promise<string | undefined> {
  const { instructions, git: snapshot, commit } = await projectContextBlocks(cwd, options);
  const parts = [instructions, snapshot, commit].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
