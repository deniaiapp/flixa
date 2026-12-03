import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildOpencodeProvider,
  codexFlixaSection,
  codexModelProvider,
  connectExternalTool,
  disconnectExternalTool,
  externalToolState,
  OPENCODE_KEY_REFERENCE,
  opencodeFormatOf,
  removeCodexFlixaSection,
  removeCodexModelProvider,
  removeOpencodeProvider,
  setCodexModelProvider,
  setOpencodeProvider,
  toClaudeCodeBaseUrl,
  toolSetupPaths,
  ToolSetupFileError,
  upsertCodexFlixaSection,
  type ToolSetupOptions,
} from "./tool-setup";

const BASE_URL = "https://flixa-api.deniai.app/v1/agent";
const KEY = "deni_test_key";
const MODELS = [
  {
    id: "anthropic/claude-sonnet-5.5",
    label: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
  },
  { id: "openai/gpt-6.2-sol", label: "GPT-6.2 Sol" },
];
/** As Flixa's model list gives them: with the efforts each model takes. */
const MODELS_WITH_EFFORTS = [
  { ...MODELS[0]!, efforts: ["low", "high"], images: true },
  { id: "example/no-reasoning", label: "No reasoning", efforts: false as const, images: false },
];

let home: string;
let options: ToolSetupOptions;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "flixa-tool-setup-"));
  options = { home, env: {}, apiKey: KEY, baseUrl: BASE_URL, models: MODELS };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const paths = () => toolSetupPaths({ home, env: {} });
const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

describe("toClaudeCodeBaseUrl", () => {
  it("gives Claude Code the API's origin, which it appends /v1/messages to", () => {
    expect(toClaudeCodeBaseUrl(BASE_URL)).toBe("https://flixa-api.deniai.app");
    expect(toClaudeCodeBaseUrl("https://api.anthropic.com/v1")).toBe("https://api.anthropic.com");
    expect(toClaudeCodeBaseUrl("http://127.0.0.1:8787/v1/agent/")).toBe("http://127.0.0.1:8787");
    expect(toClaudeCodeBaseUrl("https://proxy.example/claude")).toBe(
      "https://proxy.example/claude",
    );
  });
});

describe("Codex config text", () => {
  const section = codexFlixaSection(KEY, BASE_URL);

  it("adds the Flixa table after what is there and sets the provider before any table", () => {
    const before = 'model = "gpt-6.2-sol"\n\n[profiles.work]\nmodel = "o4"\n';
    const after = setCodexModelProvider(upsertCodexFlixaSection(before, section));
    expect(codexModelProvider(after)).toBe("flixa");
    expect(after.indexOf("model_provider")).toBeLessThan(after.indexOf("[profiles.work]"));
    expect(after).toContain('[profiles.work]\nmodel = "o4"');
    expect(after).toContain(`Authorization = "Bearer ${KEY}"`);
  });

  it("replaces a Flixa table with another key and leaves the tables around it", () => {
    const first = upsertCodexFlixaSection("[a]\nx = 1\n", codexFlixaSection("deni_old", BASE_URL));
    const second = upsertCodexFlixaSection(`${first}\n[z]\ny = 2\n`, section);
    expect(second).not.toContain("deni_old");
    expect(second.match(/\[model_providers\.flixa\]/g)).toHaveLength(1);
    expect(second).toContain("[a]\nx = 1");
    expect(second).toContain("[z]\ny = 2");
  });

  it("takes the provider line and the table out again", () => {
    const original = 'model = "x"\n\n[profiles.work]\nmodel = "o4"\n';
    const set = setCodexModelProvider(upsertCodexFlixaSection(original, section));
    const unset = removeCodexFlixaSection(removeCodexModelProvider(set));
    expect(unset).not.toContain("flixa");
    expect(unset).not.toContain(KEY);
    expect(unset).toContain('[profiles.work]\nmodel = "o4"');
    expect(codexModelProvider(unset)).toBeNull();
  });
});

describe("opencode provider", () => {
  it("is written in the shape the installed opencode reads", () => {
    expect(opencodeFormatOf("opencode v2.4.2")).toBe("v2");
    expect(opencodeFormatOf("1.14.39")).toBe("v1");
    // Not installed, or an answer that is no version: the shape both versions read.
    expect(opencodeFormatOf(null)).toBe("v1");
    expect(opencodeFormatOf("command not found")).toBe("v1");

    expect(buildOpencodeProvider("v2", { baseUrl: BASE_URL, models: MODELS })).toEqual({
      name: "Flixa",
      // The Responses API: Chat Completions would refuse the Claude model below.
      package: "@opencode/ai/providers/openai",
      settings: { baseURL: BASE_URL, apiKey: OPENCODE_KEY_REFERENCE },
      models: {
        "anthropic/claude-sonnet-5.5": {
          name: "Claude Sonnet 5.5",
          limit: { context: 1_000_000, output: 128_000 },
          // Nothing is said about reasoning when Flixa said nothing.
          capabilities: { tools: true },
        },
        // A model without both limits gets none: opencode refuses half of the pair.
        "openai/gpt-6.2-sol": { name: "GPT-6.2 Sol", capabilities: { tools: true } },
      },
    });
    const v1 = buildOpencodeProvider("v1", { baseUrl: BASE_URL, models: MODELS });
    expect(v1["npm"]).toBe("@ai-sdk/openai");
    expect(v1["options"]).toEqual({ baseURL: BASE_URL, apiKey: OPENCODE_KEY_REFERENCE });
  });

  it("tells opencode the efforts each model takes, in each shape's own words", () => {
    const options = { baseUrl: BASE_URL, models: MODELS_WITH_EFFORTS };
    const v2 = buildOpencodeProvider("v2", options)["models"] as Record<string, unknown>;
    expect(v2["anthropic/claude-sonnet-5.5"]).toMatchObject({
      capabilities: {
        tools: true,
        input: ["text", "image"],
        output: ["text"],
        reasoning: { supported: true, effort: ["low", "high"] },
      },
    });
    expect(v2["example/no-reasoning"]).toEqual({
      name: "No reasoning",
      capabilities: {
        tools: true,
        input: ["text"],
        output: ["text"],
        reasoning: { supported: false },
      },
    });

    const v1 = buildOpencodeProvider("v1", options)["models"] as Record<string, unknown>;
    expect(v1["anthropic/claude-sonnet-5.5"]).toMatchObject({
      tool_call: true,
      attachment: true,
      modalities: { input: ["text", "image"], output: ["text"] },
      reasoning: true,
      variants: {
        low: { reasoningEffort: "low", reasoningSummary: "auto" },
        high: { reasoningEffort: "high", reasoningSummary: "auto" },
      },
    });
    expect(v1["example/no-reasoning"]).toEqual({
      name: "No reasoning",
      tool_call: true,
      attachment: false,
      modalities: { input: ["text"], output: ["text"] },
      reasoning: false,
    });
  });

  it("keeps the user's other providers and drops its own entry of the other shape", () => {
    const v1 = buildOpencodeProvider("v1", { baseUrl: BASE_URL, models: MODELS });
    const v2 = buildOpencodeProvider("v2", { baseUrl: BASE_URL, models: MODELS });
    const config: Record<string, unknown> = {
      model: "anthropic/claude-sonnet-5-5",
      provider: { flixa: v1, ollama: { name: "Ollama" } },
    };
    setOpencodeProvider(config, "v2", v2);
    expect(config).toEqual({
      model: "anthropic/claude-sonnet-5-5",
      provider: { ollama: { name: "Ollama" } },
      providers: { flixa: v2 },
      $schema: "https://opencode.ai/config.json",
    });
    expect(removeOpencodeProvider(config)).toBe(true);
    expect(config).toEqual({
      model: "anthropic/claude-sonnet-5-5",
      provider: { ollama: { name: "Ollama" } },
      $schema: "https://opencode.ai/config.json",
    });
  });

  it("does not remove a flixa provider with the user's own key", () => {
    const own = { provider: { flixa: { options: { apiKey: "{env:FLIXA_API_KEY}" } } } };
    expect(removeOpencodeProvider(own)).toBe(false);
    expect(own.provider.flixa).toBeDefined();
  });
});

describe("Claude Code", () => {
  it("is pointed at Flixa, keeping what else its files hold and a copy of each", () => {
    write(paths().claudeJson, JSON.stringify({ numStartups: 3, primaryApiKey: "sk-ant-own" }));
    write(
      paths().claudeSettings,
      JSON.stringify({ model: "opus", env: { DISABLE_TELEMETRY: "1" } }),
    );
    expect(externalToolState("claude-code", options).connected).toBe(false);

    const result = connectExternalTool("claude-code", options);
    expect(result.changed).toEqual([paths().claudeJson, paths().claudeSettings]);
    expect(result.backups).toEqual([`${paths().claudeJson}.bak`, `${paths().claudeSettings}.bak`]);
    expect(json(`${paths().claudeJson}.bak`)["primaryApiKey"]).toBe("sk-ant-own");
    expect(json(paths().claudeJson)).toEqual({
      numStartups: 3,
      primaryApiKey: KEY,
      hasCompletedOnboarding: true,
    });
    expect(json(paths().claudeSettings)).toEqual({
      model: "opus",
      env: {
        DISABLE_TELEMETRY: "1",
        ANTHROPIC_BASE_URL: "https://flixa-api.deniai.app",
        ANTHROPIC_API_KEY: KEY,
      },
    });
    expect(externalToolState("claude-code", options).connected).toBe(true);
    // Nothing is written a second time.
    expect(connectExternalTool("claude-code", options).changed).toEqual([]);
  });

  it("is taken off Flixa again, also when the key that was written is no longer known", () => {
    connectExternalTool("claude-code", options);
    const result = disconnectExternalTool("claude-code", { home, env: {}, baseUrl: BASE_URL });
    expect(result.changed).toEqual([paths().claudeJson, paths().claudeSettings]);
    expect(json(paths().claudeJson)).toEqual({ hasCompletedOnboarding: true });
    expect(json(paths().claudeSettings)).toEqual({});
    expect(externalToolState("claude-code", options).connected).toBe(false);
  });

  it("leaves a key and a base URL of the user's own", () => {
    write(paths().claudeJson, JSON.stringify({ primaryApiKey: "sk-ant-own" }));
    write(
      paths().claudeSettings,
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: "https://proxy.example", ANTHROPIC_API_KEY: "sk-ant-own" },
      }),
    );
    const result = disconnectExternalTool("claude-code", { ...options });
    expect(result.changed).toEqual([]);
    expect(json(paths().claudeJson)["primaryApiKey"]).toBe("sk-ant-own");
  });

  it("writes nothing when one of its files is not valid JSON", () => {
    write(paths().claudeJson, JSON.stringify({ numStartups: 1 }));
    write(paths().claudeSettings, "{ not json");
    expect(() => connectExternalTool("claude-code", options)).toThrow(ToolSetupFileError);
    expect(json(paths().claudeJson)).toEqual({ numStartups: 1 });
    expect(externalToolState("claude-code", options).connected).toBe(false);
  });
});

describe("Codex", () => {
  it("is pointed at Flixa and taken off again, key included", () => {
    write(paths().codexConfig, 'model = "gpt-6.2-sol"\n\n[profiles.work]\nmodel = "o4"\n');
    const result = connectExternalTool("codex", options);
    expect(result.changed).toEqual([paths().codexConfig]);
    expect(result.backups).toEqual([`${paths().codexConfig}.bak`]);
    expect(externalToolState("codex", options).connected).toBe(true);
    expect(connectExternalTool("codex", options).changed).toEqual([]);

    disconnectExternalTool("codex", options);
    const text = readFileSync(paths().codexConfig, "utf8");
    expect(text).toBe('model = "gpt-6.2-sol"\n\n[profiles.work]\nmodel = "o4"\n');
    expect(externalToolState("codex", options).connected).toBe(false);
  });

  it("gets a config file when it has none", () => {
    connectExternalTool("codex", options);
    const text = readFileSync(paths().codexConfig, "utf8");
    expect(codexModelProvider(text)).toBe("flixa");
    expect(text).toContain(`base_url = "${BASE_URL}"`);
  });
});

describe("opencode", () => {
  it("gets the provider in its config and the key in a file of its own", () => {
    write(paths().opencodeConfig, JSON.stringify({ model: "ollama/qwen" }));
    const result = connectExternalTool("opencode", { ...options, opencodeVersion: "v2.4.2" });
    expect(result.changed).toEqual([paths().opencodeConfig, paths().opencodeKey]);
    expect(readFileSync(paths().opencodeKey, "utf8")).toBe(KEY);
    const config = json(paths().opencodeConfig);
    expect(config["model"]).toBe("ollama/qwen");
    expect(JSON.stringify(config)).not.toContain(KEY);
    expect(config["providers"]).toEqual({
      flixa: buildOpencodeProvider("v2", { baseUrl: BASE_URL, models: MODELS }),
    });
    expect(externalToolState("opencode", options).connected).toBe(true);
    expect(
      connectExternalTool("opencode", { ...options, opencodeVersion: "v2.4.2" }).changed,
    ).toEqual([]);

    disconnectExternalTool("opencode", options);
    expect(existsSync(paths().opencodeKey)).toBe(false);
    expect(json(paths().opencodeConfig)).toEqual({
      model: "ollama/qwen",
      $schema: "https://opencode.ai/config.json",
    });
    expect(externalToolState("opencode", options).connected).toBe(false);
  });

  it("uses the config file there is, and the folder XDG_CONFIG_HOME names", () => {
    const xdg = join(home, "xdg");
    write(join(xdg, "opencode", "opencode.jsonc"), "{}");
    const scoped = { ...options, env: { XDG_CONFIG_HOME: xdg } };
    expect(toolSetupPaths(scoped).opencodeConfig).toBe(join(xdg, "opencode", "opencode.jsonc"));
    connectExternalTool("opencode", scoped);
    expect(json(join(xdg, "opencode", "opencode.jsonc"))["provider"]).toBeDefined();
  });

  it("leaves a config with comments alone and writes no key", () => {
    write(paths().opencodeConfig, '{\n  // my settings\n  "model": "ollama/qwen"\n}\n');
    expect(() => connectExternalTool("opencode", options)).toThrow(ToolSetupFileError);
    expect(readFileSync(paths().opencodeConfig, "utf8")).toContain("// my settings");
    expect(existsSync(paths().opencodeKey)).toBe(false);
  });

  it("needs the model list", () => {
    expect(() => connectExternalTool("opencode", { ...options, models: [] })).toThrow("model list");
  });
});
