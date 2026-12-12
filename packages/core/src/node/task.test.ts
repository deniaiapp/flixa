import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runAgentLoop, type AgentEvent, type AgentLoopOptions } from "../agent-loop";
import { createScriptedFetch, streamedTurn, type ScriptedReply } from "../test-helpers";
import { CORE_TOOLS } from "../tools/index";
import { createNodeToolHost } from "./host";
import { createTaskTool, withSubagents } from "./task";

/** A workspace with a sub-agent of the user's own, and a turn's options against scripted replies. */
function setup(replies: ScriptedReply[]) {
  const root = mkdtempSync(join(tmpdir(), "flixa-task-"));
  const project = join(root, "project");
  mkdirSync(join(project, ".flixa", "agents"), { recursive: true });
  writeFileSync(join(project, "notes.txt"), "the answer is 42\n");
  writeFileSync(
    join(project, ".flixa", "agents", "reader.md"),
    "---\ndescription: Reads files\ntools: Read, Task\n---\nYou only read files.",
  );
  const scripted = createScriptedFetch(replies);
  const events: AgentEvent[] = [];
  const options: AgentLoopOptions = {
    client: { apiKey: "test-key", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
    model: "test-model",
    instructions: "You are the main agent.",
    input: [{ role: "user", content: "What is in notes.txt?" }],
    tools: CORE_TOOLS,
    host: createNodeToolHost({ workspaceRoot: project, ripgrepPath: join(root, "no-rg") }),
    approval: "ALL_APPROVE",
    onEvent: (event) => void events.push(event),
  };
  const scope = { home: join(root, "home"), stopAt: project };
  return { project, scripted, events, options, scope };
}

const task = (args: Record<string, unknown>) =>
  streamedTurn({ calls: [{ id: "call_task", name: "Task", args }] });

describe("sub-agents", () => {
  test("a turn with sub-agents offers Task and names the definitions there are", () => {
    const { project, options, scope } = setup([]);
    const withTask = withSubagents(options, project, scope);
    expect(withTask.tools.map((tool) => tool.name)).toEqual([
      ...CORE_TOOLS.map((tool) => tool.name),
      "Task",
    ]);
    expect(withTask.instructions).toContain("You are the main agent.");
    expect(withTask.instructions).toContain("- reader: Reads files (tools: Read, Task)");
    expect(withTask.instructions).toContain("- general-purpose:");
  });

  test("runs the task in a conversation of its own and gives the agent only the report", async () => {
    const { project, scripted, events, options, scope } = setup([
      task({ description: "read the notes", prompt: "Read notes.txt.", subagent_type: "reader" }),
      // The sub-agent: one tool call, then its report.
      streamedTurn({
        calls: [
          { id: "call_read", name: "Read", args: { file_path: "notes.txt", reason: "asked" } },
        ],
      }),
      streamedTurn({ text: "notes.txt says the answer is 42." }),
      streamedTurn({ text: "It says 42." }),
    ]);
    const result = await runAgentLoop(withSubagents(options, project, scope));
    expect(result.finalText).toBe("It says 42.");

    const [first, sub, , last] = scripted.requests.map((request) => request.body);
    // The sub-agent starts from the task alone, with its definition's prompt ahead of the
    // parent's, the tools it is allowed, and never Task.
    expect(sub?.["input"]).toEqual([{ role: "user", content: "Read notes.txt." }]);
    expect(String(sub?.["instructions"]).startsWith("You only read files.")).toBe(true);
    expect(String(sub?.["instructions"])).toContain("You are the main agent.");
    expect((sub?.["tools"] as Array<{ name: string }>).map((tool) => tool.name)).toEqual(["Read"]);
    expect((first?.["tools"] as Array<{ name: string }>).map((tool) => tool.name)).toContain(
      "Task",
    );

    // The parent's conversation has the report, not the sub-agent's steps.
    const outputs = (last?.["input"] as Array<Record<string, unknown>>).filter(
      (item) => item["type"] === "function_call_output",
    );
    expect(outputs).toHaveLength(1);
    expect(String(outputs[0]?.["output"])).toContain("notes.txt says the answer is 42.");
    expect(JSON.stringify(last?.["input"])).not.toContain("call_read");

    // The client sees the sub-agent's tool calls, and none of its text.
    const started = events.flatMap((event) =>
      event.type === "tool_call_started" ? [event.call.name] : [],
    );
    expect(started).toEqual(["Task", "Read"]);
    const text = events.flatMap((event) => (event.type === "text_delta" ? [event.delta] : []));
    expect(text.join("")).toBe("It says 42.");
  });

  test("a client that asks for it gets the sub-agent's whole turn, by its Task call", async () => {
    const { project, events, options, scope } = setup([
      task({ description: "read the notes", prompt: "Read notes.txt.", subagent_type: "reader" }),
      streamedTurn({
        calls: [
          { id: "call_read", name: "Read", args: { file_path: "notes.txt", reason: "asked" } },
        ],
      }),
      streamedTurn({ text: "notes.txt says the answer is 42." }),
      streamedTurn({ text: "It says 42." }),
    ]);
    const inside: Array<{ event: AgentEvent; taskCallId: string }> = [];
    await runAgentLoop(
      withSubagents(
        {
          ...options,
          onSubagentEvent: (event, taskCallId) => void inside.push({ event, taskCallId }),
        },
        project,
        scope,
      ),
    );

    expect(new Set(inside.map((entry) => entry.taskCallId))).toEqual(new Set(["call_task"]));
    const subText = inside.flatMap(({ event }) =>
      event.type === "text_delta" ? [event.delta] : [],
    );
    expect(subText.join("")).toBe("notes.txt says the answer is 42.");
    expect(
      inside.flatMap(({ event }) => (event.type === "tool_call_started" ? [event.call.name] : [])),
    ).toEqual(["Read"]);
    // The turn's own events hold none of the sub-agent's.
    expect(
      events.flatMap((event) => (event.type === "tool_call_started" ? [event.call.name] : [])),
    ).toEqual(["Task"]);
  });

  test("an unknown kind of sub-agent is an error the agent is told about", async () => {
    const { project, scripted, options, scope } = setup([
      task({ description: "x", prompt: "Do it.", subagent_type: "nobody" }),
      streamedTurn({ text: "No such sub-agent." }),
    ]);
    await runAgentLoop(withSubagents(options, project, scope));
    const sent = JSON.stringify(scripted.requests[1]?.body["input"]);
    expect(sent).toContain("Unknown subagent type");
    expect(sent).toContain("Available: explore, general-purpose, reader");
  });

  test("the tool says so where sub-agents cannot run", async () => {
    await expect(
      createTaskTool().execute({ description: "x", prompt: "y" }, { host: {} as never }),
    ).rejects.toThrow("Task is not available in this context.");
  });
});
