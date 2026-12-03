import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Pointing other coding tools at Flixa: what `flixa claude-code`, `flixa codex` and
 * `flixa opencode` write, and what the app's "Use Flixa in other tools" does. The edits
 * of each tool's files are here once; a client asks, shows and confirms in its own way.
 */

/** The tools Flixa can set itself up in. */
export type ExternalToolId = "claude-code" | "codex" | "opencode";

export const EXTERNAL_TOOL_IDS: readonly ExternalToolId[] = ["claude-code", "codex", "opencode"];

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ── Claude Code ────────────────────────────────────────────────────────────

/**
 * A provider's base URL as Claude Code takes it. Claude Code appends `/v1/messages` to
 * `ANTHROPIC_BASE_URL`, so the API root (`…/v1`) or Flixa's agent base (`…/v1/agent`), which
 * the provider's other clients use, would make it request `/v1/v1/messages` or
 * `/v1/agent/v1/messages`.
 */
export function toClaudeCodeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1(\/agent)?$/, "");
}

// ── Codex ──────────────────────────────────────────────────────────────────

const CODEX_SECTION_HEADER = "[model_providers.flixa]";
const CODEX_MODEL_PROVIDER_LINE = /^model_provider[ \t]*=[ \t]*(.*?)[ \t]*$/m;

/** The `[model_providers.flixa]` table of Codex's `config.toml`, with the key in a header. */
export function codexFlixaSection(apiKey: string, baseUrl: string): string {
  const quoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `${CODEX_SECTION_HEADER}
name = "flixa"
base_url = "${quoted(baseUrl)}"
wire_api = "responses"
requires_openai_auth = false

[model_providers.flixa.http_headers]
Authorization = "${quoted(`Bearer ${apiKey}`)}"`;
}

/** Where the Flixa table and its sub-tables are in the text; null when there is none. */
function codexSectionRange(content: string): { start: number; end: number } | null {
  const start = content.indexOf(CODEX_SECTION_HEADER);
  if (start === -1) {
    return null;
  }
  const afterHeader = start + CODEX_SECTION_HEADER.length;
  const nextSection = content.slice(afterHeader).search(/\n\[(?!model_providers\.flixa\.)/);
  return { start, end: nextSection === -1 ? content.length : afterHeader + nextSection + 1 };
}

export function hasCodexFlixaSection(content: string): boolean {
  return codexSectionRange(content) !== null;
}

/** Insert or replace the `[model_providers.flixa]` table in a TOML text. */
export function upsertCodexFlixaSection(content: string, section: string): string {
  const range = codexSectionRange(content);
  if (!range) {
    const separator = content.length > 0 && !content.endsWith("\n\n") ? "\n\n" : "";
    return `${content}${separator}${section}\n`;
  }
  return `${content.slice(0, range.start)}${section}\n${content.slice(range.end)}`;
}

/** Take the `[model_providers.flixa]` table, which holds the key, out of a TOML text. */
export function removeCodexFlixaSection(content: string): string {
  const range = codexSectionRange(content);
  if (!range) {
    return content;
  }
  const before = content.slice(0, range.start).replace(/\n{2,}$/, "\n");
  const after = content.slice(range.end);
  return after ? `${before}${before ? "\n" : ""}${after}` : before;
}

/** Split TOML into the top-level keys (before the first table) and the rest. */
function splitCodexTopLevel(content: string): { top: string; rest: string } {
  const table = /^\[/m.exec(content);
  return table
    ? { top: content.slice(0, table.index), rest: content.slice(table.index) }
    : { top: content, rest: "" };
}

/** The top-level `model_provider` of a `config.toml`; null when it has none. */
export function codexModelProvider(content: string): string | null {
  const match = CODEX_MODEL_PROVIDER_LINE.exec(splitCodexTopLevel(content).top);
  return match ? match[1]!.replace(/^["']|["']$/g, "") : null;
}

/** Set the top-level `model_provider = "flixa"`, which must come before any `[table]`. */
export function setCodexModelProvider(content: string): string {
  const { top, rest } = splitCodexTopLevel(content);
  const line = 'model_provider = "flixa"';
  if (CODEX_MODEL_PROVIDER_LINE.test(top)) {
    return top.replace(CODEX_MODEL_PROVIDER_LINE, line) + rest;
  }
  const head = top.length > 0 && !top.endsWith("\n") ? `${top}\n` : top;
  return `${head}${line}\n${rest ? "\n" : ""}${rest}`;
}

export function removeCodexModelProvider(content: string): string {
  const { top, rest } = splitCodexTopLevel(content);
  const stripped = top.replace(new RegExp(`${CODEX_MODEL_PROVIDER_LINE.source}\\r?\\n?`, "m"), "");
  return (rest ? stripped.replace(/(\r?\n){2,}$/, "\n\n") : stripped) + rest;
}

// ── opencode ───────────────────────────────────────────────────────────────

/** opencode's id for the provider written here. */
export const OPENCODE_PROVIDER_ID = "flixa";

/**
 * opencode reads the key from a file each time it starts (`{file:…}` in its config), so
 * the key is not written into a config file people keep with their dotfiles.
 */
export const OPENCODE_KEY_REFERENCE = "{file:~/.flixa/opencode-api-key}";

/**
 * The two config shapes of opencode. Version 2 documents `providers` and still reads the
 * `provider` of version 1, which it calls deprecated; version 1 knows only its own.
 */
export type OpencodeConfigFormat = "v1" | "v2";

const OPENCODE_PROVIDER_KEYS: Record<OpencodeConfigFormat, "provider" | "providers"> = {
  v1: "provider",
  v2: "providers",
};

/** The config key the `flixa` provider goes under in a shape. */
export function opencodeProvidersKey(format: OpencodeConfigFormat): "provider" | "providers" {
  return OPENCODE_PROVIDER_KEYS[format];
}

/** `opencode --version` prints `opencode v2.4.2` or a bare `1.14.39`. */
export function opencodeFormatOf(versionOutput: string | null): OpencodeConfigFormat {
  const major = /(\d+)\.\d+\.\d+/.exec(versionOutput ?? "")?.[1];
  // Without a version, write what both versions read.
  return major !== undefined && Number(major) >= 2 ? "v2" : "v1";
}

/** What opencode is told about a Flixa model. */
export interface OpencodeModel {
  id: string;
  label: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  /**
   * The reasoning efforts the model takes, `false` for a model without reasoning control,
   * undefined when Flixa did not say (as in its model list).
   */
  efforts?: readonly string[] | false;
  /** The model takes images in its input; undefined when Flixa did not say. */
  images?: boolean;
}

/**
 * What opencode is told a model can do, in the words of each config shape. Every Flixa
 * model calls tools. With its efforts listed, a model can be started at one
 * (`flixa/<model>#high`), and opencode asks for its short side requests (a session's title)
 * at an effort the model takes instead of `none`, which some refuse.
 */
function opencodeAbilities(model: OpencodeModel, format: OpencodeConfigFormat): JsonObject {
  const efforts = model.efforts === false ? [] : (model.efforts ?? null);
  // What a message to the model may hold. Left unsaid when Flixa did not say.
  const input = model.images === undefined ? null : model.images ? ["text", "image"] : ["text"];
  if (format === "v2") {
    return {
      capabilities: {
        tools: true,
        ...(input ? { input, output: ["text"] } : {}),
        ...(efforts === null
          ? {}
          : {
              reasoning:
                efforts.length > 0
                  ? { supported: true, effort: [...efforts] }
                  : { supported: false },
            }),
      },
    };
  }
  return {
    tool_call: true,
    ...(input
      ? { attachment: model.images === true, modalities: { input, output: ["text"] } }
      : {}),
    ...(efforts === null ? {} : { reasoning: efforts.length > 0 }),
    ...(efforts && efforts.length > 0
      ? {
          variants: Object.fromEntries(
            efforts.map((effort) => [
              effort,
              { reasoningEffort: effort, reasoningSummary: "auto" },
            ]),
          ),
        }
      : {}),
  };
}

function opencodeModels(
  models: readonly OpencodeModel[],
  format: OpencodeConfigFormat,
): JsonObject {
  const entries: JsonObject = {};
  for (const model of models) {
    entries[model.id] = {
      name: model.label,
      // opencode sizes its context meter and compaction from these; it takes both or neither.
      ...(model.contextWindow && model.maxOutputTokens
        ? { limit: { context: model.contextWindow, output: model.maxOutputTokens } }
        : {}),
      ...opencodeAbilities(model, format),
    };
  }
  return entries;
}

/**
 * The `flixa` provider entry: Flixa's agent base URL and the models it serves. The
 * package is opencode's OpenAI one, which speaks the Responses API: `…/v1/agent/responses`
 * serves every Flixa model, as it does for Flixa's own clients and for Codex. The
 * OpenAI-compatible package speaks Chat Completions, which refuses Claude models.
 */
export function buildOpencodeProvider(
  format: OpencodeConfigFormat,
  options: { baseUrl: string; models: readonly OpencodeModel[] },
): JsonObject {
  const connection = { baseURL: options.baseUrl, apiKey: OPENCODE_KEY_REFERENCE };
  const models = opencodeModels(options.models, format);
  return format === "v2"
    ? {
        name: "Flixa",
        package: "@opencode/ai/providers/openai",
        settings: connection,
        models,
      }
    : { name: "Flixa", npm: "@ai-sdk/openai", options: connection, models };
}

/** An entry written here, in either shape; a `flixa` provider of the user's own is not one. */
export function isFlixaOpencodeProvider(entry: unknown): boolean {
  if (!isObject(entry)) {
    return false;
  }
  return [entry["settings"], entry["options"]].some(
    (connection) => isObject(connection) && connection["apiKey"] === OPENCODE_KEY_REFERENCE,
  );
}

/** The `flixa` provider of a config in one shape, whoever wrote it. */
export function opencodeProviderEntry(config: JsonObject, format: OpencodeConfigFormat): unknown {
  const providers = config[OPENCODE_PROVIDER_KEYS[format]];
  return isObject(providers) ? providers[OPENCODE_PROVIDER_ID] : undefined;
}

function deleteOpencodeProvider(config: JsonObject, format: OpencodeConfigFormat): void {
  const key = OPENCODE_PROVIDER_KEYS[format];
  const providers = config[key];
  if (!isObject(providers)) {
    return;
  }
  delete providers[OPENCODE_PROVIDER_ID];
  if (Object.keys(providers).length === 0) {
    delete config[key];
  }
}

/**
 * Put the entry into the config in the given shape. The same provider under the other
 * shape's key is dropped, so one opencode never reads two definitions of it.
 */
export function setOpencodeProvider(
  config: JsonObject,
  format: OpencodeConfigFormat,
  entry: JsonObject,
): void {
  deleteOpencodeProvider(config, format === "v2" ? "v1" : "v2");
  const key = OPENCODE_PROVIDER_KEYS[format];
  if (!isObject(config[key])) {
    config[key] = {};
  }
  (config[key] as JsonObject)[OPENCODE_PROVIDER_ID] = entry;
  config["$schema"] ??= "https://opencode.ai/config.json";
}

/** Remove the entry written here, from both shapes. True when something was removed. */
export function removeOpencodeProvider(config: JsonObject): boolean {
  let removed = false;
  for (const format of ["v1", "v2"] as const) {
    if (isFlixaOpencodeProvider(opencodeProviderEntry(config, format))) {
      deleteOpencodeProvider(config, format);
      removed = true;
    }
  }
  return removed;
}

// ── Files ──────────────────────────────────────────────────────────────────

/** Whose files are read and written. Tests name a home folder of their own. */
export interface ToolSetupScope {
  /** The user's home folder; the real one if unset. */
  home?: string;
  /** Read for `XDG_CONFIG_HOME`; the process's own if unset. */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface ToolSetupPaths {
  claudeJson: string;
  claudeSettings: string;
  codexConfig: string;
  /** opencode's global config: the file there is, else the one to create. */
  opencodeConfig: string;
  opencodeKey: string;
}

export function toolSetupPaths(scope: ToolSetupScope = {}): ToolSetupPaths {
  const home = scope.home ?? homedir();
  const env = scope.env ?? process.env;
  // opencode keeps its config in `~/.config/opencode` on every system, Windows included.
  const opencodeDir = join(env["XDG_CONFIG_HOME"]?.trim() || join(home, ".config"), "opencode");
  const opencodeConfig =
    ["opencode.json", "opencode.jsonc"]
      .map((name) => join(opencodeDir, name))
      .find((path) => existsSync(path)) ?? join(opencodeDir, "opencode.json");
  return {
    claudeJson: join(home, ".claude.json"),
    claudeSettings: join(home, ".claude", "settings.json"),
    codexConfig: join(home, ".codex", "config.toml"),
    opencodeConfig,
    opencodeKey: join(home, ".flixa", "opencode-api-key"),
  };
}

/** A tool's file that cannot be changed without losing something of the user's. */
export class ToolSetupFileError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = "ToolSetupFileError";
  }
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** A JSON file's object; empty when there is no file. Throws when it is not plain JSON. */
function readJsonFile(path: string, hint: string): JsonObject {
  if (!existsSync(path)) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new ToolSetupFileError(path, `${path} could not be read as plain JSON. ${hint}`);
  }
  if (!isObject(parsed)) {
    throw new ToolSetupFileError(path, `${path} does not hold a JSON object. ${hint}`);
  }
  return parsed;
}

/** Writes a file only its owner reads, keeping the one it replaces as `*.bak`. */
function writePrivate(path: string, content: string, result: ToolSetupResult): void {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) {
    copyFileSync(path, `${path}.bak`);
    result.backups.push(`${path}.bak`);
  }
  writeFileSync(path, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best effort where POSIX permissions do not apply.
  }
  result.changed.push(path);
}

function writeJsonFile(path: string, data: JsonObject, result: ToolSetupResult): void {
  writePrivate(path, `${JSON.stringify(data, null, 2)}\n`, result);
}

// ── Setting a tool up without questions (the app) ──────────────────────────

export interface ToolSetupOptions extends ToolSetupScope {
  /** The Flixa key the tool is to send. */
  apiKey: string;
  /** Flixa's agent base URL (`…/v1/agent`). */
  baseUrl: string;
  /** opencode: the models to list. */
  models?: readonly OpencodeModel[];
  /** opencode: what `opencode --version` printed; null when it is not installed. */
  opencodeVersion?: string | null;
}

export interface ToolSetupResult {
  /** The files written or removed. */
  changed: string[];
  /** The copies kept of files that were replaced. */
  backups: string[];
}

export interface ExternalToolState {
  tool: ExternalToolId;
  /** The tool's settings send it to Flixa. */
  connected: boolean;
  /** The files that setting it up writes. */
  files: string[];
}

const JSON_HINT = "Fix the file or restore it from a backup, then try again.";
const OPENCODE_HINT =
  "It may have comments or trailing commas, which would be lost: add the Flixa provider to it yourself (see the setup guide).";

/** Keys this code wrote: the one given, or any Flixa key when none is known. */
function isFlixaKey(value: unknown, apiKey: string | undefined): boolean {
  if (typeof value !== "string") {
    return false;
  }
  return apiKey ? value === apiKey : value.startsWith("deni_");
}

/** Whether a tool's files point it at Flixa now. A file that cannot be read counts as not. */
export function externalToolState(
  tool: ExternalToolId,
  options: ToolSetupScope & { baseUrl: string },
): ExternalToolState {
  const paths = toolSetupPaths(options);
  try {
    if (tool === "claude-code") {
      const env = readJsonFile(paths.claudeSettings, JSON_HINT)["env"];
      return {
        tool,
        connected:
          isObject(env) &&
          env["ANTHROPIC_BASE_URL"] === toClaudeCodeBaseUrl(options.baseUrl) &&
          typeof env["ANTHROPIC_API_KEY"] === "string",
        files: [paths.claudeJson, paths.claudeSettings],
      };
    }
    if (tool === "codex") {
      const content = readText(paths.codexConfig);
      return {
        tool,
        connected: codexModelProvider(content) === "flixa" && hasCodexFlixaSection(content),
        files: [paths.codexConfig],
      };
    }
    const config = readJsonFile(paths.opencodeConfig, OPENCODE_HINT);
    return {
      tool,
      connected:
        existsSync(paths.opencodeKey) &&
        (["v1", "v2"] as const).some((format) =>
          isFlixaOpencodeProvider(opencodeProviderEntry(config, format)),
        ),
      files: [paths.opencodeConfig, paths.opencodeKey],
    };
  } catch {
    const files =
      tool === "claude-code"
        ? [paths.claudeJson, paths.claudeSettings]
        : tool === "codex"
          ? [paths.codexConfig]
          : [paths.opencodeConfig, paths.opencodeKey];
    return { tool, connected: false, files };
  }
}

/**
 * Point a tool at Flixa, replacing what its files say about the provider now. Every file
 * that is replaced is kept beside it as `*.bak`. Throws `ToolSetupFileError`, with nothing
 * written, for a file that would lose something of the user's.
 */
export function connectExternalTool(
  tool: ExternalToolId,
  options: ToolSetupOptions,
): ToolSetupResult {
  const paths = toolSetupPaths(options);
  const result: ToolSetupResult = { changed: [], backups: [] };

  if (tool === "claude-code") {
    // Both files are read before either is written.
    const claudeJson = readJsonFile(paths.claudeJson, JSON_HINT);
    const settings = readJsonFile(paths.claudeSettings, JSON_HINT);
    if (
      claudeJson["hasCompletedOnboarding"] !== true ||
      claudeJson["primaryApiKey"] !== options.apiKey
    ) {
      claudeJson["hasCompletedOnboarding"] = true;
      claudeJson["primaryApiKey"] = options.apiKey;
      writeJsonFile(paths.claudeJson, claudeJson, result);
    }
    const env = isObject(settings["env"]) ? settings["env"] : {};
    const baseUrl = toClaudeCodeBaseUrl(options.baseUrl);
    if (env["ANTHROPIC_BASE_URL"] !== baseUrl || env["ANTHROPIC_API_KEY"] !== options.apiKey) {
      env["ANTHROPIC_BASE_URL"] = baseUrl;
      env["ANTHROPIC_API_KEY"] = options.apiKey;
      settings["env"] = env;
      writeJsonFile(paths.claudeSettings, settings, result);
    }
    return result;
  }

  if (tool === "codex") {
    const current = readText(paths.codexConfig);
    const next = setCodexModelProvider(
      upsertCodexFlixaSection(current, codexFlixaSection(options.apiKey, options.baseUrl)),
    );
    if (next !== current) {
      writePrivate(paths.codexConfig, next, result);
    }
    return result;
  }

  const models = options.models ?? [];
  if (models.length === 0) {
    throw new Error("Flixa's model list is needed to set up opencode.");
  }
  const format = opencodeFormatOf(options.opencodeVersion ?? null);
  const entry = buildOpencodeProvider(format, { baseUrl: options.baseUrl, models });
  const config = readJsonFile(paths.opencodeConfig, OPENCODE_HINT);
  if (JSON.stringify(opencodeProviderEntry(config, format)) !== JSON.stringify(entry)) {
    setOpencodeProvider(config, format, entry);
    writeJsonFile(paths.opencodeConfig, config, result);
  }
  if (readText(paths.opencodeKey) !== options.apiKey) {
    mkdirSync(dirname(paths.opencodeKey), { recursive: true, mode: 0o700 });
    // No trailing newline: opencode sends the file's content as the key. No copy is kept
    // of a key file.
    writeFileSync(paths.opencodeKey, options.apiKey, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(paths.opencodeKey, 0o600);
    } catch {
      // Best effort where POSIX permissions do not apply.
    }
    result.changed.push(paths.opencodeKey);
  }
  return result;
}

/**
 * Take Flixa out of a tool's files again: only what `connectExternalTool` (or the CLI's
 * command) wrote, never a key or a provider of the user's own. `apiKey` is the key that was
 * written, when it is still known.
 */
export function disconnectExternalTool(
  tool: ExternalToolId,
  options: ToolSetupScope & { baseUrl: string; apiKey?: string },
): ToolSetupResult {
  const paths = toolSetupPaths(options);
  const result: ToolSetupResult = { changed: [], backups: [] };

  if (tool === "claude-code") {
    const claudeJson = readJsonFile(paths.claudeJson, JSON_HINT);
    const settings = readJsonFile(paths.claudeSettings, JSON_HINT);
    const env = isObject(settings["env"]) ? settings["env"] : {};
    // The key in the settings is Flixa's when they send Claude Code to Flixa.
    const pointsAtFlixa = env["ANTHROPIC_BASE_URL"] === toClaudeCodeBaseUrl(options.baseUrl);
    const ours = (value: unknown) =>
      isFlixaKey(value, options.apiKey) || (pointsAtFlixa && isFlixaKey(value, undefined));
    if (ours(claudeJson["primaryApiKey"])) {
      delete claudeJson["primaryApiKey"];
      writeJsonFile(paths.claudeJson, claudeJson, result);
    }
    let changed = false;
    if (ours(env["ANTHROPIC_API_KEY"])) {
      delete env["ANTHROPIC_API_KEY"];
      changed = true;
    }
    if (pointsAtFlixa) {
      delete env["ANTHROPIC_BASE_URL"];
      changed = true;
    }
    if (changed) {
      if (Object.keys(env).length === 0) {
        delete settings["env"];
      }
      writeJsonFile(paths.claudeSettings, settings, result);
    }
    return result;
  }

  if (tool === "codex") {
    const current = readText(paths.codexConfig);
    let next = current;
    if (codexModelProvider(next) === "flixa") {
      next = removeCodexModelProvider(next);
    }
    // The table holds the key: it goes too.
    next = removeCodexFlixaSection(next);
    if (next !== current) {
      writePrivate(paths.codexConfig, next, result);
    }
    return result;
  }

  if (existsSync(paths.opencodeConfig)) {
    const config = readJsonFile(paths.opencodeConfig, OPENCODE_HINT);
    if (removeOpencodeProvider(config)) {
      writeJsonFile(paths.opencodeConfig, config, result);
    }
  }
  if (existsSync(paths.opencodeKey)) {
    rmSync(paths.opencodeKey, { force: true });
    result.changed.push(paths.opencodeKey);
  }
  return result;
}
