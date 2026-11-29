import { readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseFrontMatter, type CustomCommand } from "../commands";

/** Where prompt templates live, in a home folder or a project; a later one wins a name. */
const COMMAND_FOLDERS = [join(".claude", "commands"), join(".flixa", "commands")] as const;
const MAX_COMMAND_FILE_BYTES = 64 * 1024;
const MAX_COMMAND_DEPTH = 3;
const MAX_COMMANDS = 200;
/** A file or folder name that can be part of a command's name. */
const SEGMENT = /^[A-Za-z0-9][\w.-]*$/;

export interface LoadCustomCommandsOptions {
  /** The user's home folder; tests give their own. */
  home?: string;
  /** Names no file may take (a client's own commands), with or without the slash. */
  reserved?: Iterable<string>;
  /** The topmost folder above the working one that is looked at; the file system's root if unset. */
  stopAt?: string;
}

/**
 * The user's own commands for a working folder: Markdown files in `.claude/commands` and
 * `.flixa/commands` of the home folder, then of every folder from the root down to the
 * working one. A file in a folder is `folder:name`. A later place wins a name, so the
 * project's win over the home folder's, a folder's over its parents', and `.flixa` over
 * `.claude`. Read as the caller needs them: the files are few and small.
 */
export function loadCustomCommands(
  cwd: string | undefined,
  options: LoadCustomCommandsOptions = {},
): CustomCommand[] {
  const reserved = new Set(
    [...(options.reserved ?? [])].map((name) => name.replace(/^\//, "").toLowerCase()),
  );
  const byName = new Map<string, CustomCommand>();
  const seen = new Set<string>();
  const collect = (root: string, scope: CustomCommand["scope"]) => {
    for (const folder of COMMAND_FOLDERS) {
      const path = resolve(root, folder);
      if (seen.has(path)) {
        continue;
      }
      seen.add(path);
      for (const command of readCommandFolder(path, [], scope, 0)) {
        if (!reserved.has(command.name.toLowerCase())) {
          byName.set(command.name.toLowerCase(), command);
        }
      }
    }
  };

  collect(options.home ?? homedir(), "user");
  if (cwd) {
    const top = options.stopAt ? resolve(options.stopAt) : null;
    const folders: string[] = [];
    for (let current = resolve(cwd); ; current = dirname(current)) {
      folders.push(current);
      if (current === top || dirname(current) === current) {
        break;
      }
    }
    for (const folder of folders.reverse()) {
      collect(folder, "project");
    }
  }
  return [...byName.values()]
    .sort((left, right) => left.name.localeCompare(right.name, "en"))
    .slice(0, MAX_COMMANDS);
}

function readCommandFolder(
  folder: string,
  prefix: readonly string[],
  scope: CustomCommand["scope"],
  depth: number,
): CustomCommand[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const commands: CustomCommand[] = [];
  for (const entry of entries) {
    const path = join(folder, entry.name);
    // Links are neither files nor folders here, and so are not followed.
    if (entry.isDirectory()) {
      if (depth + 1 < MAX_COMMAND_DEPTH && SEGMENT.test(entry.name)) {
        commands.push(...readCommandFolder(path, [...prefix, entry.name], scope, depth + 1));
      }
      continue;
    }
    const base = entry.name.replace(/\.md$/i, "");
    if (!entry.isFile() || base === entry.name || !SEGMENT.test(base)) {
      continue;
    }
    const command = readCommandFile(path, [...prefix, base].join(":"), scope);
    if (command) {
      commands.push(command);
    }
  }
  return commands;
}

function readCommandFile(
  path: string,
  name: string,
  scope: CustomCommand["scope"],
): CustomCommand | null {
  try {
    if (statSync(path).size > MAX_COMMAND_FILE_BYTES) {
      return null;
    }
    const { meta, body } = parseFrontMatter(readFileSync(path, "utf8"));
    if (!body) {
      return null;
    }
    const hint = meta["argument-hint"];
    return {
      name,
      description: meta["description"] || firstLine(body),
      ...(hint ? { argumentHint: hint } : {}),
      body,
      source: path,
      scope,
    };
  } catch {
    return null;
  }
}

function firstLine(body: string): string {
  const line = (body.split(/\r?\n/).find((candidate) => candidate.trim()) ?? "")
    .replace(/^#+\s*/, "")
    .trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
