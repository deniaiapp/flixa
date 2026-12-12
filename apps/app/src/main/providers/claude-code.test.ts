import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { applyRunEvent } from "../../shared/reducer";
import type { AssistantMessage, BackgroundTask, RunEvent } from "../../shared/types";
import type { RunContext } from "./types";
import {
  BackgroundTaskList,
  ClaudeCodeProvider,
  type StartQuery,
  claudeCodeEnv,
  claudeUsageEnv,
  claudeModelOptions,
  describeClaudeTool,
  CLAUDE_NOT_FOUND,
  claudeCommands,
  findClaude,
  handleMessage,
  mergeEffortSettings,
  readEffortSettings,
  resolveConfiguredEffort,
  startingEffort,
} from "./claude-code";

describe("describeClaudeTool", () => {
  it("shows the file for file tools", () => {
    expect(describeClaudeTool("Edit", { file_path: "src/a.ts" })).toBe("Edit src/a.ts");
  });

  it("shows the first line of a shell command, shortened", () => {
    expect(describeClaudeTool("Bash", { command: "pnpm test\necho done" })).toBe("Bash: pnpm test");
    expect(describeClaudeTool("Bash", { command: "x".repeat(100) })).toHaveLength(84);
  });

  it("falls back to the tool name", () => {
    expect(describeClaudeTool("TodoWrite", { todos: [] })).toBe("TodoWrite");
  });
});

describe("claudeCommands", () => {
  it("lists commands and skills once each, without the terminal's own and the internal ones", () => {
    expect(
      claudeCommands([
        {
          name: "compact",
          description: "Summarize",
          argumentHint: "[instructions]",
          builtin: true,
        },
        { name: "model", description: "Pick a model", argumentHint: "", builtin: true },
        { name: "__remote-workflow", description: "Internal", argumentHint: "" },
        { name: "deploy", description: "The project's own", argumentHint: "" },
        { name: "deploy", description: "A second row of that name", argumentHint: "" },
      ]),
    ).toEqual([
      { name: "compact", description: "Summarize", argumentHint: "[instructions]" },
      { name: "deploy", description: "The project's own" },
    ]);
  });
});

describe("findClaude", () => {
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const emptyDir = () => mkdtempSync(join(tmpdir(), "flixa-empty-"));

  it("finds the executable in PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-claude-"));
    writeFileSync(join(dir, name), "");
    expect(findClaude({ PATH: dir }, emptyDir())).toBe(join(dir, name));
  });

  it("finds the one its installer put in ~/.local/bin, which may not be on PATH", () => {
    const home = mkdtempSync(join(tmpdir(), "flixa-home-"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", name), "");
    expect(findClaude({ PATH: emptyDir() }, home)).toBe(join(home, ".local", "bin", name));
  });

  it("follows an npm shim on Windows to the program in its package", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-npm-"));
    const bin = join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(dir, "claude.cmd"), "");
    writeFileSync(join(bin, "claude.exe"), "");
    expect(findClaude({ PATH: dir }, emptyDir(), "win32")).toBe(join(bin, "claude.exe"));
  });

  it("returns null when it is missing", () => {
    expect(findClaude({ PATH: emptyDir() }, emptyDir())).toBeNull();
  });
});

describe("without a Claude Code installed", () => {
  const provider = (find: () => string | null) =>
    new ClaudeCodeProvider(
      async () => "",
      async () => false,
      async () => {
        throw new Error("No session may start without a Claude Code.");
      },
      { find },
    );

  it("says how to get one instead of starting a copy of its own", async () => {
    expect(await provider(() => null).status()).toMatchObject({
      state: "unavailable",
      detail: CLAUDE_NOT_FOUND,
    });
    expect(CLAUDE_NOT_FOUND).toContain("npm i -g @anthropic-ai/claude-code");
  });

  it("offers Anthropic's installer, and is ready once that has put one in place", async () => {
    let installed: string | null = null;
    const runs: string[] = [];
    const claude = new ClaudeCodeProvider(
      async () => "",
      async () => false,
      undefined,
      {
        find: () => installed,
        runInstaller: async (launch) => {
          runs.push(launch.shown);
          installed = "/home/me/.local/bin/claude";
          return { ok: true, error: null };
        },
      },
    );
    const before = await claude.status();
    expect(before.state === "unavailable" && before.install).toContain(
      "https://claude.ai/install.",
    );
    // Two clicks are one installation.
    expect(await Promise.all([claude.install(), claude.install()])).toEqual([
      { ok: true, error: null },
      { ok: true, error: null },
    ]);
    expect(runs).toHaveLength(1);
    expect((await claude.status()).state).toBe("ready");
  });

  it("says so when the installer ends without a Claude Code to find", async () => {
    const claude = new ClaudeCodeProvider(
      async () => "",
      async () => false,
      undefined,
      { find: () => null, runInstaller: async () => ({ ok: true, error: null }) },
    );
    expect(await claude.install()).toEqual({
      ok: false,
      error: "The installer finished, but Claude Code was not found. Set its path in Settings.",
    });
  });

  it("is ready with the one it finds", async () => {
    const status = await provider(() => "/home/me/.local/bin/claude").status();
    expect(status.state).toBe("ready");
    expect(status.detail).toContain("Using /home/me/.local/bin/claude.");
  });
});

describe("the settings of another configuration folder", () => {
  it("are read from its settings file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-claude-config-"));
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ effortLevel: "low", model: "opus", permissions: { allow: [] } }),
    );
    const settings = await readEffortSettings(join(dir, "settings.json"));
    expect(resolveConfiguredEffort(settings, "default", {})).toBe("low");
  });

  it("are none when the file is missing or is not settings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-claude-config-"));
    expect(await readEffortSettings(join(dir, "settings.json"))).toEqual({});
    writeFileSync(join(dir, "settings.json"), "{ not json");
    expect(await readEffortSettings(join(dir, "settings.json"))).toEqual({});
    writeFileSync(join(dir, "settings.json"), "[1]");
    expect(await readEffortSettings(join(dir, "settings.json"))).toEqual({});
  });

  it("stay under the project's and the managed ones", () => {
    const user = {
      model: "opus",
      effortLevel: "low",
      modelSettings: {
        "claude-opus-5-5": { effortLevel: "high", maxEffortLevel: "xhigh" },
        "claude-sonnet-5-5": { effortLevel: "medium" },
      },
    };
    const merged = mergeEffortSettings(user, {
      effortLevel: "max",
      modelSettings: { "claude-opus-5-5": { effortLevel: "max" } },
    });
    expect(merged.model).toBe("opus");
    // The project's level for the model, capped by the cap the user's settings keep.
    expect(resolveConfiguredEffort(merged, "opus", {})).toBe("xhigh");
    expect(resolveConfiguredEffort(merged, "sonnet", {})).toBe("medium");
    expect(resolveConfiguredEffort(merged, "haiku", {})).toBe("max");
    expect(mergeEffortSettings(user, {})).toMatchObject(user);
  });
});

describe("resolveConfiguredEffort", () => {
  it("is undefined when Claude Code's settings set no effort", () => {
    expect(resolveConfiguredEffort({}, "sonnet", {})).toBeUndefined();
    expect(resolveConfiguredEffort({ effortLevel: "turbo" }, "sonnet", {})).toBeUndefined();
  });

  it("uses the effort level of the settings", () => {
    expect(resolveConfiguredEffort({ effortLevel: "high" }, "sonnet", {})).toBe("high");
  });

  it("prefers the model's own entry, matched from the picker's alias", () => {
    const settings = {
      effortLevel: "low",
      modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } },
    };
    expect(resolveConfiguredEffort(settings, "opus", {})).toBe("xhigh");
    expect(resolveConfiguredEffort(settings, "sonnet", {})).toBe("low");
  });

  it("follows the `model` setting for the default model", () => {
    const settings = {
      model: "opus",
      modelSettings: { "claude-opus-5-5": { effortLevel: "high" } },
    };
    expect(resolveConfiguredEffort(settings, "default", {})).toBe("high");
    expect(resolveConfiguredEffort({ effortLevel: "medium" }, "default", {})).toBe("medium");
  });

  it("lets CLAUDE_CODE_EFFORT_LEVEL override the settings", () => {
    const env = { CLAUDE_CODE_EFFORT_LEVEL: "max" };
    expect(resolveConfiguredEffort({ effortLevel: "low" }, "sonnet", env)).toBe("max");
  });

  it("caps the effort at maxEffortLevel", () => {
    expect(
      resolveConfiguredEffort({ effortLevel: "xhigh", maxEffortLevel: "medium" }, "sonnet", {}),
    ).toBe("medium");
    expect(
      resolveConfiguredEffort({ effortLevel: "low", maxEffortLevel: "high" }, "sonnet", {}),
    ).toBe("low");
  });
});

describe("claudeModelOptions", () => {
  it("names models in full and says which model the default stands for", () => {
    const options = claudeModelOptions([
      {
        value: "default",
        displayName: "Default (recommended)",
        description: "Opus 5.5 · Best for everyday, complex tasks",
        supportedEffortLevels: ["low", "medium", "high"],
      },
      { value: "opus", displayName: "Opus 5.5", description: "Best for everyday, complex tasks" },
      { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", description: "" },
    ]);
    expect(options).toEqual([
      {
        id: "default",
        label: "Default (Claude Opus 5.5)",
        description: "Best for everyday, complex tasks",
        efforts: ["low", "medium", "high"],
      },
      { id: "opus", label: "Claude Opus 5.5", description: "Best for everyday, complex tasks" },
      { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", description: undefined },
    ]);
  });

  it("takes the full name from the description when a row is named by family alone", () => {
    expect(
      claudeModelOptions([
        {
          value: "claude-fable-5-2[1m]",
          displayName: "Fable",
          description: "Fable 5.2 · Most capable for your hardest tasks",
        },
      ]),
    ).toEqual([
      {
        id: "claude-fable-5-2[1m]",
        label: "Claude Fable 5.2",
        description: "Most capable for your hardest tasks",
      },
    ]);
  });
});

describe("the plan's usage", () => {
  const answer = {
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 12, resets_at: "2999-01-01T00:00:00Z" },
      seven_day: { utilization: 40, resets_at: "2999-01-02T00:00:00Z" },
    },
  };

  it("is read when it is asked for, by a process of its own that may ask Anthropic", async () => {
    // The tests may run in a terminal of Claude Code's own, which sets the switch.
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "");
    onTestFinished(() => void vi.unstubAllEnvs());
    const claude = fakeClaudeCode();
    claude.usage.answer = answer;
    const provider = new ClaudeCodeProvider(
      async () => process.execPath,
      async () => false,
      async () => claude.query,
    );
    // Nothing was reported yet, and nothing is read unasked.
    expect(await provider.planUsage()).toBeNull();
    expect(claude.usage.reads).toBe(0);

    const usage = await provider.planUsage({ refresh: true });
    expect(usage?.plan).toBe("max");
    expect(usage?.windows.map((window) => window.usedPercent)).toEqual([12, 40]);
    expect(claude.usage.reads).toBe(1);
    // No thread's process was started for it.
    expect(claude.starts()).toBe(0);
    expect(claude.usage.env?.["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]).toBeUndefined();
    expect(claude.usage.env?.["DISABLE_TELEMETRY"]).toBe("1");

    // What was read stays when a later read has no answer.
    claude.usage.answer = null;
    expect((await provider.planUsage({ refresh: true }))?.plan).toBe("max");
    expect(claude.usage.reads).toBe(2);
  });

  it("keeps the telemetry switches, and the user's own switch for every request", () => {
    expect(claudeUsageEnv(false, { PATH: "x" })).toEqual({
      PATH: "x",
      DO_NOT_TRACK: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_BUG_COMMAND: "1",
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "flixa-app",
    });
    expect(
      claudeUsageEnv(false, { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" })[
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"
      ],
    ).toBe("1");
  });
});

describe("claudeCodeEnv", () => {
  it("turns Claude Code's telemetry off unless the user allowed it", () => {
    expect(claudeCodeEnv(false, { PATH: "x" })).toEqual({
      PATH: "x",
      DO_NOT_TRACK: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_BUG_COMMAND: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "flixa-app",
    });
  });

  it("keeps error reporting off when telemetry is allowed", () => {
    expect(claudeCodeEnv(true, {})).toEqual({
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_BUG_COMMAND: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "flixa-app",
    });
  });
});

describe("startingEffort", () => {
  it("is medium where the model accepts it, else the first level, else none", () => {
    expect(startingEffort(["low", "medium", "high"])).toBe("medium");
    expect(startingEffort(["high", "max"])).toBe("high");
    expect(startingEffort(undefined)).toBeUndefined();
  });
});

describe("a tool call Claude is still writing", () => {
  it("shows when it begins and names its file once the path has arrived", () => {
    const events: RunEvent[] = [];
    const context = { emit: (event: RunEvent) => events.push(event) } as unknown as RunContext;
    const seen = {
      streamed: new Set<string>(),
      deniedCalls: new Set<string>(),
      writing: new Map(),
      subagentMessages: new Map<string, string>(),
    };
    const stream = (event: unknown) =>
      handleMessage(
        { type: "stream_event", parent_tool_use_id: null, event } as SDKMessage,
        context,
        seen,
        "msg_1",
      );
    const delta = (partial_json: string) =>
      stream({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json },
      });

    stream({
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id: "toolu_1", name: "Edit", input: {} },
    });
    delta('{"file_path": "src/');
    delta('a.ts", "old_string": "co');
    delta('nst a = 1;", "new_string": "const a = 2;"}');

    expect(events).toEqual([
      { type: "tool_started", callId: "toolu_1", name: "Edit", title: "Edit", writing: true },
      {
        type: "tool_started",
        callId: "toolu_1",
        name: "Edit",
        title: "Edit src/a.ts",
        writing: true,
      },
    ]);
  });
});

describe("the context Claude Code reports", () => {
  it("shows one compaction for /compact, whose boundary comes after it is said to have ended", () => {
    const events: RunEvent[] = [];
    const context = { emit: (event: RunEvent) => events.push(event) } as unknown as RunContext;
    const seen = {
      streamed: new Set<string>(),
      deniedCalls: new Set<string>(),
      writing: new Map(),
      subagentMessages: new Map<string, string>(),
    };
    const handle = (message: unknown) =>
      handleMessage(message as SDKMessage, context, seen, "msg_1");
    handle({ type: "system", subtype: "status", status: "compacting" });
    handle({ type: "system", subtype: "status", status: null, compact_result: "success" });
    handle({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "manual", pre_tokens: 23_000, post_tokens: 5_000 },
    });
    // The next one of the turn is another.
    handle({ type: "system", subtype: "status", status: "compacting" });

    expect(events.filter((event) => event.type === "compaction")).toEqual([
      { type: "compaction", id: "compaction-1", status: "running" },
      { type: "compaction", id: "compaction-1", status: "done" },
      {
        type: "compaction",
        id: "compaction-1",
        status: "done",
        tokensBefore: 23_000,
        tokensAfter: 5_000,
      },
      { type: "compaction", id: "compaction-2", status: "running" },
    ]);
  });

  it("follows each model request, a compaction, and the model's window", () => {
    const events: RunEvent[] = [];
    const context = { emit: (event: RunEvent) => events.push(event) } as unknown as RunContext;
    const seen = {
      streamed: new Set<string>(),
      deniedCalls: new Set<string>(),
      writing: new Map(),
      subagentMessages: new Map<string, string>(),
    };
    const handle = (message: unknown) =>
      handleMessage(message as SDKMessage, context, seen, "msg_1");
    const stream = (event: unknown, parent: string | null = null) =>
      handle({ type: "stream_event", parent_tool_use_id: parent, event });

    stream({
      type: "message_start",
      message: {
        id: "msg_1",
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 200,
          cache_read_input_tokens: 40_000,
          output_tokens: 1,
        },
      },
    });
    // A subagent has a context of its own.
    stream(
      {
        type: "message_start",
        message: { id: "msg_s", model: "claude-haiku-5-5", usage: { input_tokens: 9_000 } },
      },
      "toolu_agent",
    );
    stream({ type: "message_delta", delta: {}, usage: { output_tokens: 500 } });
    handle({ type: "system", subtype: "status", status: "compacting" });
    handle({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 180_000, post_tokens: 12_000 },
    });
    handle({ type: "system", subtype: "status", status: null, compact_result: "success" });
    handle({
      type: "result",
      subtype: "success",
      usage: { input_tokens: 10, output_tokens: 500 },
      total_cost_usd: 0.5,
      modelUsage: {
        "claude-haiku-5-5": { contextWindow: 200_000 },
        "claude-opus-5-5[1m]": { contextWindow: 1_000_000 },
      },
    });

    expect(events).toEqual([
      { type: "usage", contextTokens: 40_210 },
      { type: "usage", contextTokens: 40_710 },
      { type: "compaction", id: "compaction-1", status: "running" },
      {
        type: "compaction",
        id: "compaction-1",
        status: "done",
        tokensBefore: 180_000,
        tokensAfter: 12_000,
      },
      { type: "usage", contextTokens: 12_000 },
      {
        type: "usage",
        inputTokens: 10,
        outputTokens: 500,
        costUsd: 0.5,
        contextWindow: 1_000_000,
      },
    ]);
  });
});

describe("a subagent at work", () => {
  it("shows its conversation inside its Agent call: its text and its tool calls", () => {
    const events: RunEvent[] = [];
    const context = { emit: (event: RunEvent) => events.push(event) } as unknown as RunContext;
    const seen = {
      streamed: new Set<string>(),
      deniedCalls: new Set<string>(),
      writing: new Map(),
      subagentMessages: new Map<string, string>(),
    };
    const handle = (message: unknown) =>
      handleMessage(message as SDKMessage, context, seen, "msg_1");
    const command = `pnpm test -- ${"x".repeat(120)}\necho done`;

    handle({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: "msg_1",
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "find it", prompt: "Find where runs start.\nReport the file." },
          },
        ],
      },
    });
    // Text that came piece by piece is not repeated by the whole message.
    const stream = (event: unknown) =>
      handle({ type: "stream_event", parent_tool_use_id: "toolu_agent", event });
    stream({ type: "message_start", message: { id: "msg_s1", model: "m", usage: {} } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Look" } });
    stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ing." } });
    handle({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_s1",
        content: [
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "toolu_a", name: "Bash", input: { command } },
        ],
      },
    });
    handle({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: { content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "ok" }] },
    });
    // A message that was not streamed gives its text whole.
    handle({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { id: "msg_s2", content: [{ type: "text", text: "It is in runs.ts." }] },
    });
    handle({
      type: "user",
      parent_tool_use_id: null,
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "Found it." }],
      },
    });

    expect(events).toEqual([
      {
        type: "tool_started",
        callId: "toolu_agent",
        name: "Agent",
        title: "Agent find it",
        input: "Find where runs start.\nReport the file.",
      },
      { type: "text_delta", delta: "Look", parentCallId: "toolu_agent" },
      { type: "text_delta", delta: "ing.", parentCallId: "toolu_agent" },
      {
        type: "tool_started",
        callId: "toolu_a",
        name: "Bash",
        title: `Bash: ${command.slice(0, 77)}…`,
        // The whole command, which the title shortens to a line.
        input: command,
        parentCallId: "toolu_agent",
      },
      { type: "tool_finished", callId: "toolu_a", status: "done", output: "ok" },
      { type: "text_delta", delta: "It is in runs.ts.", parentCallId: "toolu_agent" },
      { type: "tool_finished", callId: "toolu_agent", status: "done", output: "Found it." },
    ]);

    const reply = events.reduce(applyRunEvent, {
      id: "m1",
      role: "assistant",
      provider: "claude-code",
      providerLabel: "Claude Code",
      model: "m",
      parts: [],
      status: "running",
      createdAt: 0,
    } as AssistantMessage);
    expect(reply.parts).toEqual([
      {
        type: "tool",
        callId: "toolu_agent",
        name: "Agent",
        title: "Agent find it",
        status: "done",
        input: "Find where runs start.\nReport the file.",
        output: "Found it.",
        questions: undefined,
        note: undefined,
        transcript: [
          { type: "text", text: "Looking." },
          {
            type: "tool",
            callId: "toolu_a",
            name: "Bash",
            title: `Bash: ${command.slice(0, 77)}…`,
            status: "done",
            input: command,
            output: "ok",
            questions: undefined,
            note: undefined,
          },
          { type: "text", text: "It is in runs.ts." },
        ],
      },
    ]);
  });
});

/** A Claude Code that sends what the test tells it to, and records what it is sent. */
function fakeClaudeCode() {
  const sent: SDKUserMessage[] = [];
  const stopped: string[] = [];
  const waiting: unknown[] = [];
  let notify: (() => void) | null = null;
  let ended = false;
  const end = () => {
    ended = true;
    notify?.();
  };
  async function* output(): AsyncGenerator<SDKMessage> {
    for (;;) {
      if (waiting.length > 0) {
        yield waiting.shift() as SDKMessage;
        continue;
      }
      if (ended) {
        return;
      }
      await new Promise<void>((resolve) => {
        notify = resolve;
      });
      notify = null;
    }
  }
  let starts = 0;
  const usage = { reads: 0, env: null as NodeJS.ProcessEnv | null, answer: null as unknown };
  const query = ((params: {
    prompt: AsyncIterable<SDKUserMessage>;
    options?: { env?: NodeJS.ProcessEnv };
  }) => {
    // The process that only reads the plan's usage: it gets no prompt and is closed again.
    if (params.options?.env?.["DISABLE_AUTOUPDATER"] === "1") {
      usage.env = params.options.env;
      return {
        close: () => undefined,
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
          usage.reads += 1;
          return usage.answer;
        },
      };
    }
    starts += 1;
    // Like the real one, it exits when its input ends.
    void (async () => {
      for await (const message of params.prompt) {
        sent.push(message);
      }
      end();
    })();
    return Object.assign(output(), {
      close: end,
      stopTask: async (taskId: string) => void stopped.push(taskId),
    });
  }) as unknown as StartQuery;
  return {
    query,
    sent,
    stopped,
    /** What Claude Code answers when asked for the plan's usage, and how it was asked. */
    usage,
    starts: () => starts,
    /** Claude Code sends a message. */
    send: (message: Record<string, unknown>) => {
      waiting.push({ session_id: "session-1", ...message });
      notify?.();
    },
  };
}

function claudeRun(overrides: Partial<RunContext> = {}) {
  const events: RunEvent[] = [];
  const steered: string[] = [];
  const controller = new AbortController();
  const context = {
    thread: { id: "t", model: "default", approval: "safe" },
    project: { path: "/p" },
    prompt: "first",
    images: [],
    state: {},
    signal: controller.signal,
    emit: (event: RunEvent) => events.push(event),
    steered: (id: string) => steered.push(id),
    requestApproval: async () => true,
    ...overrides,
  } as unknown as RunContext;
  return { context, events, steered, controller };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const result = { type: "result", subtype: "success", usage: {}, total_cost_usd: 0 };
const backgroundTasks = (ids: string[]) => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks: ids.map((id) => ({ task_id: id, task_type: "local_bash", description: `run ${id}` })),
});

function claudeProvider() {
  const claude = fakeClaudeCode();
  const reported: BackgroundTask[][] = [];
  const woken: string[] = [];
  const provider = new ClaudeCodeProvider(
    // A path of the user's own: the tests' machine may have no Claude Code.
    async () => "/test/claude",
    async () => false,
    async () => claude.query,
  );
  provider.connect({
    backgroundTasksChanged: (_threadId, tasks) => reported.push(tasks),
    wake: (threadId) => woken.push(threadId),
  });
  return { claude, provider, reported, woken };
}

describe("a message for a turn in progress", () => {
  it("is shown once Claude Code has taken it", async () => {
    const { claude, provider } = claudeProvider();
    const { context, steered } = claudeRun();
    const run = provider.run(context);
    await tick();
    expect(claude.sent.map((message) => message.message.content)).toEqual(["first"]);

    await provider.steer("t", { id: "q1", text: "Use pnpm.", images: [] });
    await tick();
    expect(claude.sent[1]).toMatchObject({
      priority: "next",
      message: { role: "user", content: "Use pnpm." },
    });
    expect(steered).toEqual([]);

    claude.send({ type: "user", isReplay: true, uuid: claude.sent[1]!.uuid, message: {} });
    await tick();
    expect(steered).toEqual(["q1"]);

    claude.send(result);
    await expect(run).resolves.toEqual({
      state: { claudeSessionId: "session-1" },
      status: "completed",
    });
    await expect(provider.steer("t", { id: "q2", text: "late", images: [] })).rejects.toThrow(
      "no turn in progress",
    );
  });

  it("keeps the run going for the turn Claude Code gives a message that came too late", async () => {
    const { claude, provider } = claudeProvider();
    const { context, steered } = claudeRun();
    let settled = false;
    const run = provider.run(context).finally(() => {
      settled = true;
    });
    await tick();
    await provider.steer("t", { id: "q1", text: "One more thing.", images: [] });
    await tick();

    // The first turn ends without the message.
    claude.send(result);
    await tick();
    expect(settled).toBe(false);

    claude.send({ type: "user", isReplay: true, uuid: claude.sent[1]!.uuid, message: {} });
    claude.send(result);
    await expect(run).resolves.toMatchObject({ status: "completed" });
    expect(steered).toEqual(["q1"]);
  });
});

describe("Claude Code's background tasks", () => {
  it("keeps the process after the turn, and shows the turn Claude Code begins when one ends", async () => {
    const { claude, provider, reported, woken } = claudeProvider();
    const first = claudeRun();
    const run = provider.run(first.context);
    await tick();
    claude.send(backgroundTasks(["b1"]));
    claude.send(result);
    await expect(run).resolves.toMatchObject({ status: "completed" });
    expect(reported).toMatchObject([[{ id: "b1", kind: "shell", title: "run b1" }]]);

    await provider.stopBackgroundTask("t", "b1");
    expect(claude.stopped).toEqual(["b1"]);

    // The task ends, and Claude Code goes on by itself.
    claude.send(backgroundTasks([]));
    claude.send({ type: "system", subtype: "init" });
    claude.send({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: "msg_2", content: [{ type: "text", text: "The server is up." }] },
    });
    claude.send(result);
    await tick();
    expect(reported.at(-1)).toEqual([]);
    expect(woken).toEqual(["t"]);
    expect(first.events.some((event) => event.type === "text_delta")).toBe(false);

    const second = claudeRun({ wake: true, prompt: "" });
    await expect(provider.run(second.context)).resolves.toMatchObject({ status: "completed" });
    expect(second.events).toContainEqual({ type: "text_delta", delta: "The server is up." });
    // The same process served both turns, and no message was sent for the second.
    expect(claude.starts()).toBe(1);
    expect(claude.sent).toHaveLength(1);
  });

  it("ends with the process when the run is stopped", async () => {
    const { claude, provider, reported } = claudeProvider();
    const { context, controller } = claudeRun();
    const run = provider.run(context);
    await tick();
    claude.send(backgroundTasks(["b1"]));
    await tick();
    controller.abort();
    await expect(run).resolves.toMatchObject({ status: "cancelled" });
    expect(reported.at(-1)).toEqual([]);
  });

  it("follows each task's start and end when Claude Code sends no list", () => {
    const list = new BackgroundTaskList(() => 5);
    const system = (message: Record<string, unknown>) =>
      list.apply({ type: "system", ...message } as unknown as SDKMessage);

    // A foreground call is not a background task until it is moved there.
    system({
      subtype: "task_started",
      task_id: "a",
      task_type: "local_agent",
      description: "Explore",
    });
    expect(list.list()).toEqual([]);
    system({ subtype: "task_updated", task_id: "a", patch: { is_backgrounded: true } });
    system({
      subtype: "task_started",
      task_id: "b",
      task_type: "local_bash",
      description: "pnpm dev",
      is_backgrounded: true,
    });
    system({
      subtype: "task_progress",
      task_id: "a",
      description: "Explore",
      last_tool_name: "Grep",
    });
    expect(list.list()).toEqual([
      { id: "a", kind: "agent", title: "Explore", detail: "Grep", startedAt: 5 },
      { id: "b", kind: "shell", title: "pnpm dev", startedAt: 5 },
    ]);

    expect(system({ subtype: "task_notification", task_id: "a", status: "completed" })).toBe(true);
    expect(system({ subtype: "task_updated", task_id: "b", patch: { status: "killed" } })).toBe(
      true,
    );
    expect(list.list()).toEqual([]);
  });
});
