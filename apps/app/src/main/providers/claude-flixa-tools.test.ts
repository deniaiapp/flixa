import type { AgentTool, ToolHost } from "@deniai/flixa-core";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "../../shared/types";
import {
  callFlixaTool,
  createFlixaToolServer,
  flixaToolName,
  type FlixaToolDeps,
} from "./claude-flixa-tools";

const host = {} as ToolHost;

function tool(name: string, category: AgentTool["category"], ran: string[]): AgentTool {
  return {
    name,
    description: `${name} for tests`,
    parameters: { type: "object", properties: {}, additionalProperties: true },
    category,
    title: (input) => `${name} ${String(input["path"] ?? input["command"] ?? "")}`.trim(),
    execute: async (input, context) => {
      ran.push(name);
      context.onOutput?.("partial");
      return { ok: true, summary: name, output: `ran ${name} ${JSON.stringify(input)}` };
    },
  };
}

function setup(mode: FlixaToolDeps["mode"], approve = true) {
  const ran: string[] = [];
  const events: RunEvent[] = [];
  const asked: string[] = [];
  const denied: string[] = [];
  const deps: FlixaToolDeps = {
    tools: [tool("Read", "read", ran), tool("Edit", "edit", ran), tool("Bash", "execute", ran)],
    host,
    mode,
    turn: async () => ({
      signal: new AbortController().signal,
      emit: (event) => events.push(event),
      requestApproval: async (_callId, note) => {
        asked.push(note);
        return approve;
      },
      denied: (callId) => denied.push(callId),
    }),
  };
  return { deps, ran, events, asked, denied };
}

describe("flixaToolName", () => {
  it("gives a tool of Flixa's server its own name and leaves others alone", () => {
    expect(flixaToolName("mcp__flixa__Read")).toBe("Read");
    expect(flixaToolName("mcp__github__Read")).toBe("mcp__github__Read");
    expect(flixaToolName("Bash")).toBe("Bash");
  });
});

describe("callFlixaTool", () => {
  it("runs what the mode allows, on the row of Claude Code's tool call", async () => {
    const { deps, ran, events, asked } = setup("ALL_APPROVE");
    const result = await callFlixaTool("Read", { path: "a.ts" }, "toolu_1", deps);
    expect(result).toEqual({ text: 'ran Read {"path":"a.ts"}', isError: false });
    expect(ran).toEqual(["Read"]);
    expect(asked).toEqual([]);
    expect(events).toEqual([
      { type: "tool_started", callId: "toolu_1", name: "Read", title: "Read a.ts" },
      { type: "tool_output", callId: "toolu_1", output: "partial" },
    ]);
  });

  it("asks the user where the mode does, with the model's own reason", async () => {
    const { deps, ran, asked } = setup("MANUAL_APPROVE");
    await callFlixaTool("Edit", { path: "a.ts", reason: "Fix the typo" }, "toolu_2", deps);
    expect(asked).toEqual(["Fix the typo"]);
    expect(ran).toEqual(["Edit"]);
  });

  it("does not run a call the user denies, and marks it denied", async () => {
    const { deps, ran, denied } = setup("MANUAL_APPROVE", false);
    const result = await callFlixaTool("Bash", { command: "npm test" }, "toolu_3", deps);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("The user denied this tool call.");
    expect(ran).toEqual([]);
    expect(denied).toEqual(["toolu_3"]);
  });

  it("never runs a blocked command, whatever the mode", async () => {
    const { deps, ran, asked, denied } = setup("ALL_APPROVE");
    const result = await callFlixaTool("Bash", { command: "rm -rf /" }, "toolu_4", deps);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Command blocked");
    expect(ran).toEqual([]);
    expect(asked).toEqual([]);
    expect(denied).toEqual(["toolu_4"]);
  });

  it("refuses a tool it does not have, and any call of a closed session", async () => {
    const { deps, ran } = setup("ALL_APPROVE");
    expect((await callFlixaTool("Task", {}, "toolu_5", deps)).text).toContain("Unknown tool Task");
    const closed = await callFlixaTool("Read", {}, "toolu_6", { ...deps, turn: async () => null });
    expect(closed).toMatchObject({ isError: true });
    expect(closed.text).toContain("The session was closed.");
    expect(ran).toEqual([]);
  });
});

describe("createFlixaToolServer", () => {
  it("is an in-process server under Flixa's name", () => {
    const server = createFlixaToolServer(setup("ALL_APPROVE").deps);
    expect(server.type).toBe("sdk");
    expect(server.name).toBe("flixa");
    expect(typeof server.instance.connect).toBe("function");
  });
});
