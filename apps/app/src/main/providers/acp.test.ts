import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type * as acp from "@agentclientprotocol/sdk";
import type { Project, ProviderState, RunEvent, Thread } from "../../shared/types";
import {
  acpCommand,
  AcpProvider,
  configuredAgent,
  findSelect,
  modelsFromConfig,
  rememberLevels,
  type AcpAgentSpec,
  type ThinkingLevels,
} from "./acp";
import { ACP_PRESETS, createAcpPresetProvider } from "./acp-agents";
import { ANTIGRAVITY_ARGS } from "./antigravity";
import type { RunContext } from "./types";

const FAKE_AGENT = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));

const select = (
  id: string,
  category: string | undefined,
  currentValue: string,
  values: string[],
): acp.SessionConfigOption => ({
  id,
  name: id,
  type: "select",
  ...(category ? { category } : {}),
  currentValue,
  options: values.map((value) => ({ value, name: value.toUpperCase() })),
});

describe("findSelect", () => {
  it("goes by the category, and by the id of a selector without one", () => {
    const options = [
      select("mode", "mode", "ask", ["ask", "code"]),
      select("m", "model", "a", ["a", "b"]),
      select("reasoning_effort", undefined, "low", ["low", "high"]),
    ];
    expect(findSelect(options, "model")?.id).toBe("m");
    expect(findSelect(options, "thought_level")?.id).toBe("reasoning_effort");
    expect(findSelect([select("mode", "mode", "ask", ["ask"])], "model")).toBeUndefined();
  });

  it("reads the values of grouped options", () => {
    const grouped: acp.SessionConfigOption = {
      id: "model",
      name: "Model",
      type: "select",
      category: "model",
      currentValue: "a",
      options: [
        { group: "g1", name: "One", options: [{ value: "a", name: "A" }] },
        { group: "g2", name: "Two", options: [{ value: "b", name: "B" }] },
      ],
    };
    const known = new Map<string, ThinkingLevels>();
    expect(modelsFromConfig([grouped], known).map((model) => model.id)).toEqual(["a", "b"]);
  });
});

describe("modelsFromConfig", () => {
  it("is empty for an agent with no models and no levels", () => {
    expect(modelsFromConfig([select("mode", "mode", "ask", ["ask"])], new Map())).toEqual([]);
  });

  it("gives an agent with levels but no models one entry that takes them", () => {
    const options = [select("thinking", "thought_level", "low", ["low", "high"])];
    const known = new Map<string, ThinkingLevels>();
    rememberLevels(known, options, true);
    expect(modelsFromConfig(options, known)).toEqual([
      {
        id: "default",
        label: "Agent default",
        efforts: ["low", "high"],
        effortLabels: { low: "LOW", high: "HIGH" },
        defaultEffort: "low",
      },
    ]);
  });

  it("keeps each model's own levels once it was seen selected", () => {
    const known = new Map<string, ThinkingLevels>();
    const onA = [
      select("model", "model", "a", ["a", "b"]),
      select("thinking", "thought_level", "high", ["low", "high", "max"]),
    ];
    rememberLevels(known, onA, true);
    // `b` was never selected: it is shown with a's levels, and no level of its own.
    expect(modelsFromConfig(onA, known)).toMatchObject([
      { id: "a", efforts: ["low", "high", "max"], defaultEffort: "high" },
      { id: "b", efforts: ["low", "high", "max"] },
    ]);
    expect(modelsFromConfig(onA, known)[1]).not.toHaveProperty("defaultEffort");

    const onB = [
      select("model", "model", "b", ["a", "b"]),
      select("thinking", "thought_level", "low", ["low", "high"]),
    ];
    // A level the thread set is not the one the model starts with.
    rememberLevels(known, onB, false);
    const models = modelsFromConfig(onB, known);
    expect(models).toMatchObject([
      { id: "a", efforts: ["low", "high", "max"], defaultEffort: "high" },
      { id: "b", efforts: ["low", "high"] },
    ]);
    expect(models[1]).not.toHaveProperty("defaultEffort");
  });
});

describe("Antigravity", () => {
  it("starts the ACP server with telemetry off", () => {
    expect(ANTIGRAVITY_ARGS).toEqual(["acp", "--disable-telemetry"]);
  });
});

describe("agents built in through ACP", () => {
  it("start each agent's own ACP server", () => {
    expect([ACP_PRESETS.opencode.command, ...ACP_PRESETS.opencode.args]).toEqual([
      "opencode",
      "acp",
    ]);
    expect([ACP_PRESETS.grok.command, ...ACP_PRESETS.grok.args]).toEqual([
      "grok",
      "agent",
      "stdio",
    ]);
    // Pi has none of its own: the adapter is the program.
    expect([ACP_PRESETS.pi.command, ...ACP_PRESETS.pi.args]).toEqual(["pi-acp"]);
  });

  it("turn off what Grok Build and Pi send about their use", () => {
    expect(ACP_PRESETS.grok.env).toEqual({
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      GROK_TELEMETRY_ENABLED: "false",
    });
    expect(ACP_PRESETS.pi.env).toEqual({ PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1" });
  });

  it("are unavailable, with what to install, when the program is not there", async () => {
    const provider = createAcpPresetProvider("pi", {
      path: async () => join(tmpdir(), "no-such-folder", "pi-acp"),
      onChanged: () => undefined,
      id: "pi:2",
      label: "Pi work",
    });
    expect(provider.id).toBe("pi:2");
    expect(provider.label).toBe("Pi work");
    expect(await provider.status()).toEqual({
      state: "unavailable",
      detail: expect.stringContaining("npm install -g @earendil-works/pi-coding-agent pi-acp"),
    });
  });
});

describe("AcpProvider", () => {
  const made: AcpProvider[] = [];
  afterEach(() => {
    for (const provider of made.splice(0)) {
      provider.dispose();
    }
  });

  function agent(overrides: Partial<AcpAgentSpec> = {}, env: Record<string, string> = {}) {
    let changes = 0;
    const provider = new AcpProvider(
      {
        ...configuredAgent({ id: "fake", name: "Fake", command: FAKE_AGENT, args: ["acp"] }),
        onChanged: () => {
          changes += 1;
        },
        ...overrides,
      },
      async () => env,
    );
    made.push(provider);
    return { provider, changes: () => changes };
  }

  const folder = () => realpathSync(mkdtempSync(join(tmpdir(), "flixa-acp-")));

  async function turn(
    provider: AcpProvider,
    choice: { model?: string; effort?: string } = {},
    state: ProviderState = {},
    project: Project = { id: "p", name: "p", path: folder(), createdAt: 0 },
  ) {
    const events: RunEvent[] = [];
    const thread = {
      id: "t",
      model: choice.model ?? "default",
      effort: choice.effort,
      approval: "safe",
    } as Thread;
    const outcome = await provider.run({
      thread,
      project,
      prompt: "hello",
      images: [],
      state,
      signal: new AbortController().signal,
      emit: (event: RunEvent) => events.push(event),
      suggestTitle: () => undefined,
      requestApproval: async () => true,
      steered: () => undefined,
    } as unknown as RunContext);
    const text = events
      .flatMap((event) => (event.type === "text_delta" ? [event.delta] : []))
      .join("");
    return { outcome, text, project };
  }

  it("lists only the agent's default before a session, then the agent's own models", async () => {
    const { provider, changes } = agent();
    expect(await provider.listModels()).toEqual([{ id: "default", label: "Agent default" }]);

    const { text } = await turn(provider);
    // The thread chose nothing: the session keeps what the agent started it with.
    expect(text).toContain("model=pro level=high");
    expect(text).toContain("args=acp");
    expect(changes()).toBe(1);
    expect(await provider.listModels()).toEqual([
      {
        id: "pro",
        label: "Gemini Pro",
        description: "The thorough one.",
        efforts: ["low", "high", "max"],
        effortLabels: { low: "Low", high: "High", max: "Maximum" },
        defaultEffort: "high",
      },
      {
        id: "flash",
        label: "Gemini Flash",
        efforts: ["low", "high", "max"],
        effortLabels: { low: "Low", high: "High", max: "Maximum" },
      },
    ]);
  });

  it("sets the thread's model, then its thinking level, in the session", async () => {
    const { provider } = agent();
    expect((await turn(provider, { model: "flash", effort: "high" })).text).toContain(
      "model=flash level=high",
    );
    // Flash's own levels are known from here on; Pro keeps its own.
    const models = await provider.listModels();
    expect(models.find((model) => model.id === "flash")?.efforts).toEqual(["low", "high"]);
    expect(models.find((model) => model.id === "pro")?.efforts).toEqual(["low", "high", "max"]);
  });

  it("leaves a model or level the agent does not offer as the session has it", async () => {
    const { provider } = agent();
    expect((await turn(provider, { model: "gone", effort: "extreme" })).text).toContain(
      "model=pro level=high",
    );
  });

  it("resumes the saved session in a new process, with the project's other folders", async () => {
    const { provider } = agent();
    const first = await turn(provider);
    expect(first.text).toContain("resumed=false dirs=0");
    provider.dispose();

    const project = { ...first.project, extraPaths: [folder()] };
    const second = await turn(provider, {}, first.outcome.state, project);
    expect(second.outcome.state.acpSessionId).toBe(first.outcome.state.acpSessionId);
    expect(second.text).toContain("resumed=true dirs=1");
  });

  it("asks the agent for its models and sign-in when the provider is one that probes", async () => {
    const authFile = join(folder(), "auth");
    const { provider, changes } = agent(
      { probe: true, authMethod: "oauth-personal", signInHint: "Sign in first." },
      { FAKE_ACP_AUTH_FILE: authFile },
    );
    expect(await provider.status()).toEqual({ state: "signed_out", detail: "Sign in first." });
    expect(await provider.listModels()).toEqual([{ id: "default", label: "Agent default" }]);
    await expect(turn(provider)).rejects.toThrow("Fake is not signed in. Sign in first.");

    // The sign-in the spec names is used, not the first one listed or the terminal's.
    const before = changes();
    await provider.signIn();
    expect(changes()).toBeGreaterThan(before);
    expect((await provider.status()).state).toBe("ready");
    expect((await provider.listModels()).map((model) => model.id)).toEqual(["pro", "flash"]);
    expect((await turn(provider, { model: "flash" })).text).toContain("model=flash level=low");
  });

  it("is unavailable when the program is not there", async () => {
    const { provider } = agent(
      configuredAgent({ id: "none", name: "None", command: join(folder(), "missing"), args: [] }),
    );
    expect((await provider.status()).state).toBe("unavailable");
    expect(await provider.listModels()).toEqual([{ id: "default", label: "Agent default" }]);
  });
});

describe("the command of an ACP tool call", () => {
  it("is read from the raw input of a call that runs one, and from nothing else", () => {
    expect(acpCommand("execute", { command: "pnpm test\necho done" })).toBe("pnpm test\necho done");
    expect(acpCommand("execute", { command: ["git", "status"] })).toBe("git status");
    expect(acpCommand("read", { command: "x" })).toBeUndefined();
    expect(acpCommand("execute", { command: 1 })).toBeUndefined();
    expect(acpCommand("execute", null)).toBeUndefined();
  });
});
