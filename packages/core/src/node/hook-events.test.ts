import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { runAgentLoop, type AgentToolCall } from "../agent-loop";
import { createScriptedFetch, streamedTurn } from "../test-helpers";
import type { ToolHost } from "../types";
import { loadAgentFeatures } from "./features";
import {
  endAgentSessions,
  loadToolGuards,
  runPreCompactHooks,
  runSubagentStopHooks,
  runUserPromptHooks,
} from "./guards";
import { HOOK_EVENTS } from "./hooks";
import { withSubagents } from "./task";

/**
 * A home folder whose settings run one script for the given events. The script writes
 * down what it was told, and answers as a hook of that event might.
 */
function setup(events: Array<{ event: string; matcher?: string }>) {
  const root = mkdtempSync(join(tmpdir(), "flixa-hook-events-"));
  const home = join(root, "home");
  const project = join(root, "project");
  mkdirSync(join(home, ".flixa"), { recursive: true });
  mkdirSync(project, { recursive: true });
  const log = join(root, "log.jsonl");
  const script = join(root, "hook.mjs");
  writeFileSync(
    script,
    [
      'import { appendFileSync, readFileSync } from "node:fs";',
      'const payload = JSON.parse(readFileSync(0, "utf-8"));',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(payload) + "\\n");`,
      'if (payload.hook_event_name === "SessionStart") console.log(`branch: main (${payload.source})`);',
      'if (payload.hook_event_name === "PreCompact") console.log("saved the transcript");',
      'if (payload.hook_event_name === "SubagentStop" && payload.subagent_type === "explore") {',
      '  console.error("name the files you read");',
      "  process.exit(2);",
      "}",
    ].join("\n"),
  );
  const hooks: Record<string, unknown[]> = {};
  for (const { event, matcher } of events) {
    (hooks[event] ??= []).push({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "command", command: `node "${script}"` }],
    });
  }
  writeFileSync(join(home, ".flixa", "settings.json"), JSON.stringify({ hooks }));
  const scope = { home, stopAt: project };
  const logged = (): Array<Record<string, unknown>> =>
    existsSync(log)
      ? readFileSync(log, "utf-8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  return { project, scope, logged };
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !done(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// Each hook is a process of its own (a shell, then Node): slow on a busy machine.
describe("hook events of a session", { timeout: 30_000 }, () => {
  test("every event of the settings is read", () => {
    const { project, scope } = setup(HOOK_EVENTS.map((event) => ({ event })));
    const { hooks } = loadToolGuards(project, undefined, scope);
    expect(HOOK_EVENTS.map((event) => hooks.hooks[event].length)).toEqual(HOOK_EVENTS.map(() => 1));
  });

  test("SessionStart runs with a session's first message and gives the model context", async () => {
    const { project, scope, logged } = setup([{ event: "SessionStart" }, { event: "SessionEnd" }]);
    const sessionId = randomUUID();
    const guards = () => loadToolGuards(project, sessionId, scope);

    expect(await runUserPromptHooks("Fix the bug", guards())).toEqual({
      prompt: "Fix the bug\n\n[SessionStart hook context]\nbranch: main (startup)",
    });
    expect(await runUserPromptHooks("And the tests", guards())).toEqual({
      prompt: "And the tests",
    });
    expect(logged()).toEqual([
      { hook_event_name: "SessionStart", cwd: project, session_id: sessionId, source: "startup" },
    ]);

    // A session that ended starts again with its next message.
    await endAgentSessions("exit", { sessionId });
    expect(logged()[1]).toEqual({
      hook_event_name: "SessionEnd",
      cwd: project,
      session_id: sessionId,
      reason: "exit",
    });
    await endAgentSessions("exit", { sessionId });
    expect(logged()).toHaveLength(2);
    expect((await runUserPromptHooks("Again", guards())).prompt).toContain("branch: main");

    // Without a session id there is no session to start.
    expect(await runUserPromptHooks("hi", loadToolGuards(project, undefined, scope))).toEqual({
      prompt: "hi",
    });
    await endAgentSessions("exit", { sessionId });
  });

  test("a resumed conversation says so, and a matcher picks the source", async () => {
    const { project, scope, logged } = setup([{ event: "SessionStart", matcher: "resume" }]);
    const fresh = loadAgentFeatures(project, { sessionId: randomUUID(), scope });
    expect(await fresh.preparePrompt("hello")).toEqual({ prompt: "hello" });

    const resumed = loadAgentFeatures(project, { sessionId: randomUUID(), scope, resumed: true });
    expect(await resumed.preparePrompt("hello again")).toEqual({
      prompt: "hello again\n\n[SessionStart hook context]\nbranch: main (resume)",
    });
    expect(logged().map((entry) => entry["source"])).toEqual(["resume"]);
    await endAgentSessions("exit");
  });

  test("PreCompact runs before a compaction, the agent's own or the user's", async () => {
    const { project, scope, logged } = setup([{ event: "PreCompact" }]);
    const sessionId = randomUUID();
    expect(
      await runPreCompactHooks(
        loadToolGuards(project, sessionId, scope),
        "manual",
        "keep the plan",
      ),
    ).toEqual(["saved the transcript"]);

    // The agent's own: the conversation is over the threshold before the first step.
    const features = loadAgentFeatures(project, { sessionId, scope });
    const scripted = createScriptedFetch([streamedTurn({ text: "Done." })]);
    await runAgentLoop({
      client: { apiKey: "k", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
      model: "test-model",
      input: [
        { role: "user", content: "first ".repeat(200) },
        { role: "assistant", content: "answer ".repeat(200) },
        { role: "user", content: "next" },
      ],
      tools: [],
      host: {} as ToolHost,
      approval: "ALL_APPROVE",
      compaction: { thresholdTokens: 50, generate: async () => "summary" },
      beforeCompact: features.beforeCompact,
    });
    expect(
      logged().map((entry) => [
        entry["trigger"],
        entry["custom_instructions"],
        entry["session_id"],
      ]),
    ).toEqual([
      ["manual", "keep the plan", sessionId],
      ["auto", "", sessionId],
    ]);
  });

  test("SubagentStop runs when a sub-agent has finished, and may add to its report", async () => {
    const { project, scope, logged } = setup([{ event: "SubagentStop" }]);
    const guards = loadToolGuards(project, "s1", scope);
    expect(await runSubagentStopHooks(guards, "general-purpose", "All good.")).toBe("All good.");
    expect(await runSubagentStopHooks(guards, "explore", "Found it.")).toBe(
      "Found it.\n\n[SubagentStop hook feedback]\nname the files you read",
    );
    expect(logged().map((entry) => entry["subagent_type"])).toEqual(["general-purpose", "explore"]);

    // Through the Task tool of a turn.
    const scripted = createScriptedFetch([
      streamedTurn({
        calls: [
          {
            id: "call_task",
            name: "Task",
            args: { description: "look", prompt: "Look around.", subagent_type: "explore" },
          },
        ],
      }),
      streamedTurn({ text: "Nothing odd." }),
      streamedTurn({ text: "Done." }),
    ]);
    await runAgentLoop(
      withSubagents(
        {
          client: { apiKey: "k", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
          model: "test-model",
          input: [{ role: "user", content: "Check." }],
          tools: [],
          host: {} as ToolHost,
          approval: "ALL_APPROVE",
        },
        project,
        scope,
        guards,
      ),
    );
    expect(JSON.stringify(scripted.requests[2]?.body["input"])).toContain(
      "Nothing odd.\\\\n\\\\n[SubagentStop hook feedback]\\\\nname the files you read",
    );
  });

  test("Notification tells the user's hooks that a tool call waits for them", async () => {
    const { project, scope, logged } = setup([{ event: "Notification" }, { event: "PreToolUse" }]);
    const features = loadAgentFeatures(project, {
      sessionId: "s2",
      scope,
      requestApproval: async () => true,
    });
    const call = {
      callId: "c1",
      name: "mcp__github__create_issue",
      argumentsText: "{}",
      input: {},
      category: "mcp",
      summary: "",
      title: "github: create_issue",
    } satisfies AgentToolCall;
    expect(await features.requestApproval({ call, reason: "needs approval" })).toBe(true);
    await until(() => logged().length > 0);
    expect(logged()).toEqual([
      {
        hook_event_name: "Notification",
        cwd: project,
        session_id: "s2",
        message: "Flixa needs your approval: github: create_issue",
      },
    ]);
  });
});
