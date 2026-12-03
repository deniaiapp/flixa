import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../../shared/types";
import type { Secrets } from "../secrets";
import { FlixaProvider } from "./flixa";
import type { RunContext } from "./types";

describe("FlixaProvider with a slash command", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const history = [
    { role: "user", content: "Add a login page." },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] },
    { role: "user", content: "Now add tests." },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Added." }] },
  ];

  function setup(prompt: string, items: unknown[] = history, replies: unknown[][] = []) {
    const requests: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      if (!String(url).includes("/responses")) {
        throw new Error("No network in tests.");
      }
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          id: "resp_1",
          status: "completed",
          // The replies given, in order; then the summary every other test expects.
          output: replies.shift() ?? [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "A login page and its tests exist." }],
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    });
    const events: RunEvent[] = [];
    const project = mkdtempSync(join(tmpdir(), "flixa-turn-"));
    // A home folder of the test's own: the rules, hooks and skills of the person running
    // the tests are not the agent's here.
    vi.stubEnv("HOME", join(project, "home"));
    vi.stubEnv("USERPROFILE", join(project, "home"));
    const context = {
      thread: { id: "t1", model: "test-model", approval: "full" },
      project: { id: "p1", name: "p", path: project, createdAt: 0 },
      prompt,
      images: [],
      imageRefs: { hydrate: async (value: unknown) => value, dehydrate: (value: unknown) => value },
      state: { flixaItems: items },
      signal: new AbortController().signal,
      emit: (event: RunEvent) => events.push(event),
      requestApproval: async () => true,
      steered: () => undefined,
      suggestTitle: () => undefined,
    } as unknown as RunContext;
    const secrets = { get: async () => "test-key" } as unknown as Secrets;
    return { provider: new FlixaProvider(secrets, "0.0.0"), context, events, requests };
  }

  it("answers /context itself: nothing is sent, and the conversation stays as it was", async () => {
    const { provider, context, events, requests } = setup("/context");
    const outcome = await provider.run(context);
    expect(outcome).toEqual({ state: context.state, status: "completed" });
    expect(requests).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]?.type === "text_delta" && events[0].delta).toContain("| Your messages |");
  });

  it("summarizes the whole conversation for /compact, with what the user asks to keep", async () => {
    const { provider, context, events, requests } = setup("/compact keep the test names");
    const outcome = await provider.run(context);
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).toContain("Extra focus from the user: keep the test names");
    expect(
      events.map((event) => (event.type === "compaction" ? event.status : event.type)),
    ).toEqual(["running", "done", "usage"]);
    const kept = JSON.stringify(outcome.state.flixaItems);
    expect(kept).toContain("A login page and its tests exist.");
    expect(kept).not.toContain("Now add tests.");
    expect(outcome.status).toBe("completed");
  });

  it("says so when there is nothing to compact", async () => {
    const { provider, context, events, requests } = setup("/compact", []);
    await provider.run(context);
    expect(requests).toEqual([]);
    expect(events).toEqual([{ type: "text_delta", delta: "There is nothing to compact yet." }]);
  });

  it("puts the project's instruction files into the system prompt", async () => {
    const { provider, context, requests } = setup("hello");
    writeFileSync(join(context.project.path, "AGENTS.md"), "APP-RULE: use pnpm.");
    await provider.run(context);
    const instructions = String(requests.at(-1)?.["instructions"]);
    expect(instructions).toContain("You are Flixa, a coding agent running in Deni AI Flixa App.");
    expect(instructions).toContain("APP-RULE: use pnpm.");
  });

  it("applies the workspace's permission rules and offers its skills", async () => {
    const { provider, context, events, requests } = setup("clean up", history, [
      [
        {
          type: "function_call",
          call_id: "call_rm",
          name: "Bash",
          arguments: JSON.stringify({ command: "rm -rf dist", reason: "cleanup" }),
        },
      ],
      [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Left it." }],
        },
      ],
    ]);
    const root = context.project.path;
    mkdirSync(join(root, ".flixa", "skills", "release"), { recursive: true });
    writeFileSync(
      join(root, ".flixa", "settings.json"),
      JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }),
    );
    writeFileSync(
      join(root, ".flixa", "skills", "release", "SKILL.md"),
      "---\ndescription: Cut a release\n---\nTag it.",
    );
    await provider.run(context);

    // The thread's approval is "full": only the rule stops the command.
    const denied = events.find((event) => event.type === "tool_finished");
    expect(denied).toMatchObject({ status: "denied" });
    expect(JSON.stringify(requests[1]?.["input"])).toContain(
      "Denied by permission rule Bash(rm:*)",
    );
    expect(String(requests[0]?.["instructions"])).toContain("- release: Cut a release");
    const tools = (requests[0]?.["tools"] as Array<{ name: string }>).map((tool) => tool.name);
    expect(tools).toContain("Skill");
    // Sub-agents: the Task tool, and the definitions there are.
    expect(tools).toContain("Task");
    expect(String(requests[0]?.["instructions"])).toContain("- general-purpose:");
  });

  it("saves a quick note and shows the notes, without sending anything", async () => {
    const note = setup("# always use pnpm");
    const saved = await note.provider.run(note.context);
    expect(saved).toEqual({ state: note.context.state, status: "completed" });
    expect(note.requests).toEqual([]);
    const file = join(note.context.project.path, "AGENTS.md");
    expect(readFileSync(file, "utf8")).toContain("- always use pnpm");
    expect(note.events).toEqual([{ type: "text_delta", delta: `Saved to ${file}` }]);

    const shown = setup("/memory");
    writeFileSync(join(shown.context.project.path, "AGENTS.md"), "- keep it short\n");
    await shown.provider.run(shown.context);
    expect(shown.requests).toEqual([]);
    expect(shown.events[0]?.type === "text_delta" && shown.events[0].delta).toContain(
      "- keep it short",
    );
  });

  it("gives the model the prompt a command stands for", async () => {
    const { provider, context, requests } = setup("/review only the tests");
    await provider.run(context);
    const sent = JSON.stringify(requests.at(-1)?.["input"]);
    expect(sent).toContain("Review the uncommitted changes in this workspace.");
    expect(sent).toContain("ARGUMENTS: only the tests");
    expect(sent).not.toContain("/review");
  });

  it("asks the user the agent's questions with the tool call that asks them", async () => {
    const ask = {
      questions: [
        {
          question: "Which database?",
          header: "Database",
          options: [
            { label: "Postgres", description: "What the others use." },
            { label: "SQLite", description: "No server." },
          ],
          multiSelect: false,
        },
      ],
    };
    const reply = () => [
      [
        {
          type: "function_call",
          call_id: "call_ask",
          name: "AskUserQuestion",
          arguments: JSON.stringify(ask),
        },
      ],
      [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "SQLite." }] }],
    ];

    // Nobody to answer: the tool is not offered.
    const alone = setup("set it up", history, reply());
    await alone.provider.run(alone.context);
    const offered = (request: Record<string, unknown> | undefined) =>
      (request?.["tools"] as Array<{ name: string }>).map((tool) => tool.name);
    expect(offered(alone.requests[0])).not.toContain("AskUserQuestion");

    const { provider, context, requests } = setup("set it up", history, reply());
    const asked: unknown[] = [];
    context.askUser = async (callId, questions) => {
      asked.push([callId, questions.map((question) => question.header)]);
      return [["SQLite"]];
    };
    await provider.run(context);
    expect(offered(requests[0])).toContain("AskUserQuestion");
    expect(asked).toEqual([["call_ask", ["Database"]]]);
    expect(JSON.stringify(requests[1]?.["input"])).toContain(
      JSON.stringify(
        JSON.stringify(
          { answered: true, answers: [{ question: "Which database?", answer: "SQLite" }] },
          null,
          2,
        ),
      ).slice(1, -1),
    );
  });
});

describe("FlixaProvider setting other tools up", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function setup(key: string | null) {
    // A home folder of the test's own: the tools' real settings are not touched.
    const home = mkdtempSync(join(tmpdir(), "flixa-tools-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("XDG_CONFIG_HOME", "");
    vi.stubEnv("FLIXA_API_KEY", "");
    vi.stubEnv("FLIXA_BASE_URL", "");
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL) => {
      requests.push(String(url));
      return new Response(
        JSON.stringify([{ id: "openai/gpt-6-luna", label: "GPT-6 Luna", default: true }]),
        { headers: { "content-type": "application/json" } },
      );
    });
    const secrets = { get: async () => key } as unknown as Secrets;
    return { home, requests, provider: new FlixaProvider(secrets, "0.0.0") };
  }

  it("points Codex at Flixa with the sign-in's key and takes it off again", async () => {
    const { home, requests, provider } = setup("deni_app_key");
    expect(provider.externalTools()).toMatchObject([
      { tool: "claude-code", connected: false },
      { tool: "codex", connected: false },
      { tool: "opencode", connected: false },
    ]);

    await provider.connectTool("codex", null);
    const config = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(config).toContain('model_provider = "flixa"');
    expect(config).toContain('Authorization = "Bearer deni_app_key"');
    expect(provider.externalTools().find((entry) => entry.tool === "codex")?.connected).toBe(true);
    // Only OpenCode needs the model list.
    expect(requests).toEqual([]);

    await provider.disconnectTool("codex");
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).not.toContain("deni_");
  });

  it("gives OpenCode Flixa's models, and the key in a file its config only names", async () => {
    const { home, requests, provider } = setup("deni_app_key");
    await provider.connectTool("opencode", "opencode v2.4.2");
    expect(requests).toHaveLength(1);
    const config = readFileSync(join(home, ".config", "opencode", "opencode.json"), "utf8");
    expect(config).toContain('"openai/gpt-6-luna"');
    expect(config).not.toContain("deni_app_key");
    expect(readFileSync(join(home, ".flixa", "opencode-api-key"), "utf8")).toBe("deni_app_key");
  });

  it("sets nothing up while signed out", async () => {
    const { provider } = setup(null);
    await expect(provider.connectTool("claude-code", null)).rejects.toThrow("Sign in");
    expect(provider.externalTools().every((entry) => !entry.connected)).toBe(true);
  });
});
