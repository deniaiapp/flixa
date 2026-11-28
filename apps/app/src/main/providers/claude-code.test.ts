import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "../../shared/types";
import type { RunContext } from "./types";
import {
  claudeCodeEnv,
  claudeModelOptions,
  describeClaudeTool,
  findClaudeOnPath,
  handleMessage,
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

describe("findClaudeOnPath", () => {
  it("finds the executable in PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-claude-"));
    const name = process.platform === "win32" ? "claude.exe" : "claude";
    writeFileSync(join(dir, name), "");
    expect(findClaudeOnPath({ PATH: dir })).toBe(join(dir, name));
  });

  it("returns null when it is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-empty-"));
    expect(findClaudeOnPath({ PATH: dir })).toBeNull();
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

describe("claudeCodeEnv", () => {
  it("turns Claude Code's telemetry off unless the user allowed it", () => {
    expect(claudeCodeEnv(false, { PATH: "x" })).toEqual({
      PATH: "x",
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
