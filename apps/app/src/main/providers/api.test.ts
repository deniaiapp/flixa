import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../../shared/types";
import type { Secrets } from "../secrets";
import { ApiProvider } from "./api";
import type { RunContext } from "./types";

type Item = Record<string, unknown>;

/** One streamed reply of an OpenAI-style chat completions endpoint. */
function streamed(delta: Item, finish: string): Response {
  const chunk = (choice: Item) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion.chunk",
      created: 1,
      model: "test-model",
      choices: [{ index: 0, ...choice }],
    })}\n\n`;
  return new Response(
    chunk({ delta: { role: "assistant", ...delta }, finish_reason: null }) +
      chunk({ delta: {}, finish_reason: finish }) +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("an API-key provider with the user's setup for the agent", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function setup(prompt: string, replies: Response[]) {
    const requests: Item[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)) as Item);
      const reply = replies.shift();
      if (!reply) {
        throw new Error("Unexpected request.");
      }
      return reply;
    });
    const project = mkdtempSync(join(tmpdir(), "flixa-api-turn-"));
    // A home folder of the test's own: the rules, hooks and skills of the person running
    // the tests are not the agent's here.
    vi.stubEnv("HOME", join(project, "home"));
    vi.stubEnv("USERPROFILE", join(project, "home"));
    const events: RunEvent[] = [];
    const context = {
      thread: { id: "t1", model: "test-model", approval: "full" },
      project: { id: "p1", name: "p", path: project, createdAt: 0 },
      prompt,
      images: [],
      imageRefs: { hydrate: async (value: unknown) => value, dehydrate: (value: unknown) => value },
      state: {},
      signal: new AbortController().signal,
      emit: (event: RunEvent) => events.push(event),
      requestApproval: async () => true,
      steered: () => undefined,
      suggestTitle: () => undefined,
    } as unknown as RunContext;
    const secrets = { get: async () => "test-key" } as unknown as Secrets;
    const provider = new ApiProvider(
      "openai-compatible",
      secrets,
      async () => "http://127.0.0.1:9/v1",
    );
    return { provider, context, events, requests, project };
  }

  it("stops a call a deny rule covers, and tells the model its skills and instruction files", async () => {
    const { provider, context, events, requests, project } = setup("clean up", [
      streamed(
        {
          tool_calls: [
            {
              index: 0,
              id: "call_rm",
              type: "function",
              function: {
                name: "Bash",
                arguments: JSON.stringify({ command: "rm -rf dist", reason: "cleanup" }),
              },
            },
          ],
        },
        "tool_calls",
      ),
      streamed({ content: "Left it." }, "stop"),
    ]);
    mkdirSync(join(project, ".flixa", "skills", "release"), { recursive: true });
    writeFileSync(join(project, "AGENTS.md"), "API-RULE: use pnpm.");
    writeFileSync(
      join(project, ".flixa", "settings.json"),
      JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }),
    );
    writeFileSync(
      join(project, ".flixa", "skills", "release", "SKILL.md"),
      "---\ndescription: Cut a release\n---\nTag it.",
    );

    const outcome = await provider.run(context);
    expect(outcome.status).toBe("completed");

    // The thread's approval is "full": only the rule stops the command.
    expect(events.find((event) => event.type === "tool_finished")).toMatchObject({
      status: "denied",
    });
    const first = JSON.stringify(requests[0]);
    expect(first).toContain("API-RULE: use pnpm.");
    expect(first).toContain("- release: Cut a release");
    expect(
      (requests[0]?.["tools"] as Item[]).map((tool) => (tool["function"] as Item)["name"]),
    ).toContain("Skill");
    expect(JSON.stringify(requests[1])).toContain("Denied by permission rule Bash(rm:*)");
    expect(events.filter((event) => event.type === "text_delta")).toEqual([
      { type: "text_delta", delta: "Left it." },
    ]);
  });
  it("hands a task to a sub-agent and gives the model only its report", async () => {
    const toolCall = (id: string, name: string, args: Item) =>
      streamed(
        {
          tool_calls: [
            { index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } },
          ],
        },
        "tool_calls",
      );
    const { provider, context, events, requests, project } = setup("what is in notes.txt?", [
      toolCall("call_task", "Task", {
        description: "read the notes",
        prompt: "Read notes.txt.",
        subagent_type: "explore",
      }),
      // The sub-agent: one tool call, then its report.
      toolCall("call_read", "Read", { file_path: "notes.txt", reason: "asked" }),
      streamed({ content: "notes.txt says 42." }, "stop"),
      streamed({ content: "It says 42." }, "stop"),
    ]);
    writeFileSync(join(project, "notes.txt"), "42\n");

    const outcome = await provider.run(context);
    expect(outcome.status).toBe("completed");

    const names = (request: Item | undefined) =>
      (request?.["tools"] as Item[]).map((tool) => (tool["function"] as Item)["name"]);
    expect(names(requests[0])).toContain("Task");
    expect(JSON.stringify(requests[0])).toContain("Available subagent types for the Task tool:");
    // The sub-agent starts from the task alone, without Task or tools that change things.
    const sub = requests[1];
    expect(names(sub)).toContain("Read");
    expect(names(sub)).not.toContain("Task");
    expect(names(sub)).not.toContain("Write");
    const subMessages = sub?.["messages"] as Item[];
    expect(subMessages.filter((message) => message["role"] === "user")).toHaveLength(1);
    expect(JSON.stringify(subMessages)).toContain("Read notes.txt.");
    expect(JSON.stringify(subMessages)).not.toContain("what is in notes.txt?");
    // The model gets the report; the thread shows the sub-agent's conversation inside its
    // Task call, and the answer as the reply's own text.
    expect(JSON.stringify(requests[3])).toContain("notes.txt says 42.");
    const started = events.flatMap((event) =>
      event.type === "tool_started" && !event.writing
        ? [{ name: event.name, input: event.input, parentCallId: event.parentCallId }]
        : [],
    );
    expect(started).toEqual([
      { name: "Task", input: "Read notes.txt.", parentCallId: undefined },
      { name: "Read", input: undefined, parentCallId: "call_task" },
    ]);
    expect(events.filter((event) => event.type === "text_delta")).toEqual([
      { type: "text_delta", delta: "notes.txt says 42.", parentCallId: "call_task" },
      { type: "text_delta", delta: "It says 42." },
    ]);
  });
});
