import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../util";
import { foldersDownTo, homeFolder, type SearchScope } from "./scope";

/**
 * Where the user's MCP servers are written down, in Claude Code's `mcpServers` format.
 *
 * A stdio server is a command the agent starts, so a freshly cloned repository must not
 * get one started just by being opened: the servers of the user's own files run, and a
 * project's (`.mcp.json`) only once the user approved them (`approveMcpServer`, the
 * `/mcp approve` command) or opted in with `FLIXA_TRUST_PROJECT_MCP=1`. An approval is for
 * one definition: a server whose command or URL changed asks again.
 */

export const TRUST_PROJECT_MCP_ENV = "FLIXA_TRUST_PROJECT_MCP";

export type McpServerConfig =
  | {
      type: "stdio";
      command: string;
      args: string[];
      /** Added to the environment the server inherits. */
      env: Record<string, string>;
    }
  | McpRemoteServerConfig;

export interface McpRemoteServerConfig {
  type: "http" | "sse";
  url: string;
  headers: Record<string, string>;
  /** For the browser sign-in (`/mcp login`), when the server needs more than its URL. */
  oauth?: McpOAuthConfig;
}

export interface McpOAuthConfig {
  /** A client registered with the service beforehand, for one that does not register clients itself. */
  clientId?: string;
  clientSecret?: string;
  /** The loopback port the sign-in comes back to, when the registered redirect URL fixes one. */
  callbackPort?: number;
  /** The scopes to ask for, separated by spaces, in place of the ones the server names. */
  scopes?: string;
}

export interface McpServerEntry {
  name: string;
  config: McpServerConfig;
  /**
   * From a file of the user's, from the project (or a folder above it), or handed over by
   * the client (an editor that keeps its own list of servers).
   */
  scope: "user" | "project" | "client";
  /** The file it was read from, or the client's name. */
  source: string;
  /** False for a project's server the user has not approved: it is listed, not started. */
  approved: boolean;
}

export interface McpServerConfigs {
  servers: McpServerEntry[];
  /** What could not be read, one line each, for `/mcp`. */
  problems: string[];
}

/** `~/.claude.json` holds more than servers and grows large. */
const MAX_CONFIG_FILE_CHARS = 16 * 1024 * 1024;
const PROJECT_FILES = [".mcp.json", join(".flixa", "mcp.json")] as const;

/**
 * The servers of a workspace. A later file wins over an earlier one with a server of the
 * same name: the user's files first (`~/.claude.json`, then `~/.flixa/mcp.json`), then the
 * project files from the topmost folder down to the working one, then the ones the user
 * keeps for this project alone in `~/.claude.json`.
 */
export function loadMcpServerConfigs(
  workspaceRoot: string,
  scope: SearchScope = {},
): McpServerConfigs {
  const home = homeFolder(scope);
  const problems: string[] = [];
  const byName = new Map<string, McpServerEntry>();
  const approvals = readApprovals(scope);
  const trustProject = process.env[TRUST_PROJECT_MCP_ENV] === "1";
  const seen = new Set<string>();

  const add = (source: string, raw: unknown, origin: "user" | "project"): void => {
    if (!isRecord(raw)) {
      return;
    }
    for (const [name, value] of Object.entries(raw)) {
      const parsed = parseServer(value);
      if (typeof parsed === "string") {
        problems.push(`${source}: server "${name}" ${parsed}`);
        continue;
      }
      const entry: McpServerEntry = {
        name,
        config: parsed,
        scope: origin,
        source,
        approved: true,
      };
      entry.approved =
        origin === "user" || trustProject || approvals[approvalKey(entry)] === configHash(entry);
      byName.set(name, entry);
    }
  };

  const readFile = (file: string): Record<string, unknown> | null => {
    const key = resolve(file);
    if (seen.has(key)) {
      return null;
    }
    seen.add(key);
    return readJsonObject(file, problems);
  };

  const claudeJson = readFile(join(home, ".claude.json"));
  add(join(home, ".claude.json"), claudeJson?.["mcpServers"], "user");
  const flixaJson = join(home, ".flixa", "mcp.json");
  add(flixaJson, readFile(flixaJson)?.["mcpServers"], "user");

  for (const folder of foldersDownTo(workspaceRoot, scope)) {
    for (const name of PROJECT_FILES) {
      const file = join(folder, name);
      add(file, readFile(file)?.["mcpServers"], "project");
    }
  }

  const projects = claudeJson?.["projects"];
  if (isRecord(projects)) {
    const wanted = normalizePath(workspaceRoot);
    for (const [path, project] of Object.entries(projects)) {
      if (normalizePath(path) === wanted && isRecord(project)) {
        add(join(home, ".claude.json"), project["mcpServers"], "user");
      }
    }
  }

  return { servers: [...byName.values()], problems };
}

/** Remember that the user lets this project's server run, as it is defined now. */
export function approveMcpServer(entry: McpServerEntry, scope: SearchScope = {}): void {
  const file = approvalsFile(scope);
  const approvals = readApprovals(scope);
  approvals[approvalKey(entry)] = configHash(entry);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(approvals, null, 2)}\n`, {
    encoding: "utf-8",
    mode: 0o600,
  });
}

/** What tells one definition of a server from another: its name and its config. */
export function configHash(entry: Pick<McpServerEntry, "name" | "config">): string {
  return createHash("sha256")
    .update(JSON.stringify([entry.name, entry.config]))
    .digest("hex");
}

function approvalsFile(scope: SearchScope): string {
  return join(homeFolder(scope), ".flixa", "mcp-approved.json");
}

function approvalKey(entry: McpServerEntry): string {
  return `${normalizePath(entry.source)}#${entry.name}`;
}

function readApprovals(scope: SearchScope): Record<string, string> {
  const parsed = readJsonObject(approvalsFile(scope), []);
  const approvals: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed ?? {})) {
    if (typeof value === "string") {
      approvals[key] = value;
    }
  }
  return approvals;
}

function normalizePath(path: string): string {
  const normalized = resolve(path).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function readJsonObject(file: string, problems: string[]): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch {
    return null;
  }
  if (raw.length > MAX_CONFIG_FILE_CHARS) {
    problems.push(`${file}: too large to read`);
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^﻿/, ""));
    if (isRecord(parsed)) {
      return parsed;
    }
    problems.push(`${file}: not a JSON object`);
  } catch (error) {
    problems.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return null;
}

/** A server's definition, or what is wrong with it. */
function parseServer(value: unknown): McpServerConfig | string {
  if (!isRecord(value)) {
    return "is not an object";
  }
  try {
    const type = typeof value["type"] === "string" ? value["type"].toLowerCase() : undefined;
    if (
      type === "http" ||
      type === "sse" ||
      type === "streamable-http" ||
      (!type && value["url"])
    ) {
      const url = expandString(value["url"], "url");
      const protocol = new URL(url).protocol;
      if (protocol !== "http:" && protocol !== "https:") {
        return `has a URL that is not http(s): ${url}`;
      }
      const oauth = parseOAuth(value["oauth"]);
      return {
        type: type === "sse" ? "sse" : "http",
        url,
        headers: expandStringMap(value["headers"], "headers"),
        ...(oauth ? { oauth } : {}),
      };
    }
    if (type && type !== "stdio") {
      return `has an unsupported type "${type}"`;
    }
    const args = value["args"] ?? [];
    if (!Array.isArray(args)) {
      return "has args that are not a list";
    }
    return {
      type: "stdio",
      command: expandString(value["command"], "command"),
      args: args.map((arg, index) => expandString(arg, `args[${index}]`)),
      env: expandStringMap(value["env"], "env"),
    };
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function parseOAuth(value: unknown): McpOAuthConfig | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error("has oauth that is not an object");
  }
  const oauth: McpOAuthConfig = {};
  if (value["clientId"] !== undefined) {
    oauth.clientId = expandString(value["clientId"], "oauth.clientId");
  }
  if (value["clientSecret"] !== undefined) {
    oauth.clientSecret = expandString(value["clientSecret"], "oauth.clientSecret");
  }
  const port = value["callbackPort"];
  if (port !== undefined) {
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error("has an oauth.callbackPort that is not a port number");
    }
    oauth.callbackPort = port;
  }
  const scopes = value["scopes"];
  if (scopes !== undefined) {
    const list = Array.isArray(scopes) ? scopes : [scopes];
    if (list.length === 0 || list.some((scope) => typeof scope !== "string" || !scope.trim())) {
      throw new Error("has oauth.scopes that are not text");
    }
    oauth.scopes = list.map((scope: string) => scope.trim()).join(" ");
  }
  return Object.keys(oauth).length > 0 ? oauth : undefined;
}

function expandStringMap(value: unknown, what: string): Record<string, string> {
  if (value === undefined || value === null) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error(`has ${what} that is not an object`);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, expandString(entry, `${what}.${key}`)]),
  );
}

/** `${VAR}` and `${VAR:-default}` from the environment, as Claude Code expands them. */
function expandString(value: unknown, what: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error(`has no ${what}`);
  }
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_match, name: string, fallback?: string) => {
      const found = process.env[name] ?? fallback;
      if (found === undefined) {
        throw new Error(`needs the environment variable ${name} (in ${what})`);
      }
      return found;
    },
  );
}
