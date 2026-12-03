import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { executeToolCall } from "../src/agent-tools/tools.ts";

// Keep credentials and session fixtures separate from the user's real profile.
if (!process.env.FLIXA_REGRESSION_HOME) {
  const home = mkdtempSync(join(tmpdir(), "flixa-regressions-"));
  const result = spawnSync(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url)],
    {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        FLIXA_REGRESSION_HOME: home,
        FLIXA_API_KEY: "regression-dummy",
        ANTHROPIC_API_KEY: "regression-dummy",
      },
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

const home = process.env.FLIXA_REGRESSION_HOME;
assert.equal(resolve(homedir()), resolve(home));
const root = join(home, "workspace");
const outside = join(home, "outside");
mkdirSync(root);
mkdirSync(outside);
writeFileSync(join(outside, "sample.txt"), "outside fixture");
symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
const context = { workspaceRoot: root, allowShell: false, allowFileEdits: true };
const call = (name: string, args: Record<string, unknown>) =>
  executeToolCall(
    {
      name,
      argumentsText: JSON.stringify({ ...args, reason: "Regression fixture" }),
      callId: name,
    },
    context,
  );

for (const file_path of [
  "linked/sample.txt",
  "../outside/sample.txt",
  join(outside, "sample.txt"),
]) {
  await assert.rejects(call("Read", { file_path }), /Path must stay inside/);
}
await assert.rejects(
  call("Write", { file_path: "linked/new/deep.txt", content: "bad" }),
  /Path must stay inside/,
);
await assert.rejects(
  call("Edit", { file_path: "linked/sample.txt", old_string: "outside", new_string: "bad" }),
  /Path must stay inside/,
);
assert.equal(readFileSync(join(outside, "sample.txt"), "utf8"), "outside fixture");

await call("Write", { file_path: "nested/empty.txt", content: "" });
assert.equal(readFileSync(join(root, "nested/empty.txt"), "utf8"), "");
await call("Write", { file_path: "..valid.txt", content: "OLD" });
await call("Edit", { file_path: "..valid.txt", old_string: "OLD", new_string: "$& $$ $' $`" });
assert.equal(readFileSync(join(root, "..valid.txt"), "utf8"), "$& $$ $' $`");
await call("Edit", { file_path: "..valid.txt", old_string: "$& $$ $' $`", new_string: "" });
assert.equal(readFileSync(join(root, "..valid.txt"), "utf8"), "");
await call("Write", { file_path: "repeat.txt", content: "x x" });
await call("Edit", {
  file_path: "repeat.txt",
  old_string: "x",
  new_string: "$&",
  replace_all: true,
});
assert.equal(readFileSync(join(root, "repeat.txt"), "utf8"), "$& $&");
await assert.rejects(call("Write", { file_path: "missing.txt" }), /Missing required string/);

const { registerChatCommand } = await import("../src/commands/chat.ts");
const { resolveProviderContext } = await import("../src/providers/runtime.ts");
const { saveConfig } = await import("../src/config/store.ts");
saveConfig({
  defaultProvider: "flixa",
  providers: {
    flixa: { defaultModel: "flixa-fixture" },
    anthropic: { defaultModel: "anthropic-fixture" },
  },
});
for (const args of [
  ["chat", "--provider", "anthropic", "hello"],
  ["--provider", "anthropic", "chat", "hello"],
  ["chat", "--provider", "anthropic", "--model", "explicit-model", "hello"],
]) {
  const program = new Command();
  registerChatCommand(program);
  let checked = false;
  program.commands
    .find((command) => command.name() === "chat")!
    .action((_parts, options, command) => {
      const context = resolveProviderContext({ ...command.parent.opts(), ...options });
      assert.equal(context.provider, "anthropic");
      assert.equal(
        context.model,
        args.includes("--model") ? "explicit-model" : "anthropic-fixture",
      );
      checked = true;
    });
  await program.parseAsync(["node", "flixa", ...args]);
  assert.ok(checked);
}

const { createSession, loadLatestSessionForCwd, saveSession } =
  await import("../src/sessions/store.ts");
assert.equal(loadLatestSessionForCwd(root), null);
const sessionDir = join(home, ".flixa", "sessions");
const oldSession = createSession(root, "fixture");
writeFileSync(
  join(sessionDir, "old.json"),
  JSON.stringify({ ...oldSession, updatedAt: "2000-01-01T00:00:00.000Z" }),
);
for (let i = 0; i < 105; i++) {
  writeFileSync(
    join(sessionDir, `other-${i}.json`),
    JSON.stringify({ ...createSession(outside, "fixture"), updatedAt: "2020-01-01T00:00:00.000Z" }),
  );
}
assert.equal(loadLatestSessionForCwd(root)?.id, oldSession.id);
const newSession = createSession(root, "fixture");
saveSession(newSession);
assert.equal(loadLatestSessionForCwd(root)?.id, newSession.id);

// A message typed while the agent works joins its turn, and is in the history it saves.
{
  const { runAgentTurn } = await import("../src/agent-tools/runner.ts");
  const bodies: Array<Record<string, unknown>> = [];
  const answers = ["Hello.", "Goodbye."];
  const steers = ["Also say goodbye."];
  const result = await runAgentTurn({
    apiKey: "regression-dummy",
    model: "openai/gpt-6-luna",
    history: [],
    prompt: "Say hello.",
    yoloMode: true,
    pendingInput: () => steers.splice(0),
    fetch: (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          id: `resp_${bodies.length}`,
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: answers.shift() ?? "" }],
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });
  assert.equal(bodies.length, 2);
  assert.ok(JSON.stringify(bodies[1]?.["input"]).includes("Also say goodbye."));
  assert.equal(result.finalText, "Goodbye.");
  assert.deepEqual(result.history, [
    { role: "user", content: "Say hello." },
    { role: "user", content: "Also say goodbye." },
    { role: "assistant", content: "Goodbye." },
  ]);
}

// A tool of an MCP server asks in every mode but yolo, unless an allow rule names it.
{
  const { getToolApprovalRequest, getCliApprovalPolicy } =
    await import("../src/agent-tools/runner.ts");
  const { loadToolGuards } = await import("../src/agent-tools/guards.ts");
  const call = ["mcp__github__create_issue", JSON.stringify({ title: "Bug" })] as const;
  for (const mode of [{}, { autoMode: true }, { acceptEdits: true }, { planMode: true }]) {
    const request = getToolApprovalRequest(...call, mode);
    assert.equal(request?.title, "Approve MCP tool call?", JSON.stringify(mode));
    assert.deepEqual(request?.details, ['arguments: {"title":"Bug"}']);
    assert.equal(getCliApprovalPolicy(mode).mcp, "ask");
  }
  assert.equal(getToolApprovalRequest(...call, { yoloMode: true }), null);
  assert.equal(getCliApprovalPolicy({ yoloMode: true }).mcp, "allow");

  mkdirSync(join(home, ".flixa"), { recursive: true });
  writeFileSync(
    join(home, ".flixa", "settings.json"),
    JSON.stringify({ permissions: { allow: ["mcp__github"] } }),
  );
  const guards = loadToolGuards(root);
  assert.equal(getToolApprovalRequest(...call, { guards }), null);
  assert.ok(getToolApprovalRequest("mcp__slack__post", "{}", { guards }));

  // A web search asks like a web fetch: in the default and plan modes, reviewed in auto.
  const search = ["WebSearch", JSON.stringify({ query: "hono streaming" })] as const;
  for (const mode of [{}, { acceptEdits: true }, { planMode: true }]) {
    const request = getToolApprovalRequest(...search, mode);
    assert.equal(request?.title, "Approve web search?", JSON.stringify(mode));
    assert.ok(request?.details.includes("query: hono streaming"));
  }
  assert.equal(getToolApprovalRequest(...search, { autoMode: true }), null);
  assert.equal(getToolApprovalRequest(...search, { yoloMode: true }), null);
  // A command that wants out of the sandbox is asked about in every mode, yolo too.
  const escape = [
    "Bash",
    JSON.stringify({ command: "pnpm install", run_outside_sandbox: true, reason: "the store" }),
  ] as const;
  for (const mode of [{}, { autoMode: true }, { yoloMode: true }, { guards }]) {
    const request = getToolApprovalRequest(...escape, mode);
    assert.equal(request?.title, "Run outside the sandbox?", JSON.stringify(Object.keys(mode)));
    assert.equal(request?.escapesSandbox, true);
  }
  assert.equal(
    getToolApprovalRequest("Bash", JSON.stringify({ command: "pnpm test" }), { yoloMode: true }),
    null,
  );
  const { getToolSafetyReviewRequest } = await import("../src/agent-tools/runner.ts");
  assert.equal(
    getToolSafetyReviewRequest(...search, { autoMode: true })?.title,
    "Review web search safety",
  );
}

// The agent's questions: what each key does in the chat's question list.
{
  const { startQuestionPrompt, stepQuestionPrompt, submitTypedAnswer, questionRows } =
    await import("../src/ui/questions.ts");
  const { getAgentToolDefinitions } = await import("../src/agent-tools/tools.ts");
  const { withAskUser } = await import("../src/agent-tools/runner.ts");
  type State = ReturnType<typeof startQuestionPrompt>;
  const press = (state: State, ...keys: Array<Parameters<typeof stepQuestionPrompt>[1]>) => {
    let step: ReturnType<typeof stepQuestionPrompt> = { kind: "asking", state };
    for (const key of keys) {
      assert.equal(step.kind, "asking");
      step = stepQuestionPrompt((step as { state: State }).state, key);
    }
    return step;
  };
  const start = startQuestionPrompt([
    {
      question: "Which database?",
      header: "Database",
      options: [{ label: "Postgres" }, { label: "SQLite" }],
      multiSelect: false,
    },
    {
      question: "Which checks?",
      header: "CI",
      options: [{ label: "Lint" }, { label: "Tests" }, { label: "Build" }],
      multiSelect: true,
    },
  ]);
  assert.deepEqual(questionRows(start), ["Postgres", "SQLite", "Other (type your answer)"]);
  // One choice, then several: ticked rows, and the highlighted one when none is ticked.
  const second = press(start, "down", "enter");
  assert.equal(second.kind, "asking");
  const secondState = (second as { state: State }).state;
  assert.deepEqual([secondState.index, secondState.answers], [1, [["SQLite"]]]);
  assert.deepEqual(press(secondState, "space", "down", "down", "space", "enter"), {
    kind: "answered",
    answers: [["SQLite"], ["Lint", "Build"]],
  });
  assert.deepEqual(press(secondState, "down", "enter"), {
    kind: "answered",
    answers: [["SQLite"], ["Tests"]],
  });
  // The cursor wraps; "Other" opens the text field, and Escape leaves it before the questions.
  const typing = press(start, "up", "enter");
  assert.equal((typing as { state: State }).state.typing, true);
  const typingState = (typing as { state: State }).state;
  assert.deepEqual(stepQuestionPrompt(typingState, "escape").kind, "asking");
  assert.deepEqual(submitTypedAnswer(typingState, "  ").kind, "asking");
  const typed = submitTypedAnswer(typingState, " MySQL ");
  assert.deepEqual((typed as { state: State }).state.answers, [["MySQL"]]);
  // A typed answer goes with the other rows that were ticked.
  const mixed = press(secondState, "space", "up", "space", "enter");
  assert.deepEqual(submitTypedAnswer((mixed as { state: State }).state, "a smoke test"), {
    kind: "answered",
    answers: [["SQLite"], ["Lint", "a smoke test"]],
  });
  assert.deepEqual(press(start, "escape"), { kind: "dismissed" });

  // The tool is offered only where a user can answer, and never to a sub-agent.
  const names = (askUser?: Parameters<typeof withAskUser>[1]) =>
    getAgentToolDefinitions({ extraTools: withAskUser([], askUser) }).map((tool) => tool.name);
  assert.ok(names(async () => null).includes("AskUserQuestion"));
  assert.ok(!names().includes("AskUserQuestion"));
}

// Claude Code appends /v1/messages to its base URL: it gets the API's origin.
{
  const { toClaudeCodeBaseUrl } = await import("@deniai/flixa-core/node");
  const { getProviderDefinition } = await import("../src/providers/registry.ts");
  assert.equal(
    toClaudeCodeBaseUrl(getProviderDefinition("flixa").defaultBaseUrl ?? ""),
    "https://flixa-api.deniai.app",
  );
  assert.equal(
    toClaudeCodeBaseUrl(getProviderDefinition("anthropic").defaultBaseUrl ?? ""),
    "https://api.anthropic.com",
  );
  assert.equal(toClaudeCodeBaseUrl("http://127.0.0.1:8787/v1/agent/"), "http://127.0.0.1:8787");
  assert.equal(toClaudeCodeBaseUrl("https://proxy.example/claude"), "https://proxy.example/claude");
}

// `flixa opencode`: the provider entry in the shape the installed opencode reads, and
// nothing of the user's own touched.
{
  const {
    buildOpencodeProvider,
    opencodeFormatOf,
    removeOpencodeProvider,
    setOpencodeProvider,
    OPENCODE_KEY_REFERENCE,
  } = await import("@deniai/flixa-core/node");
  const { parseFlixaModel } = await import("@deniai/flixa-api-client");

  assert.equal(opencodeFormatOf("opencode v2.4.2"), "v2");
  assert.equal(opencodeFormatOf("1.14.39"), "v1");
  // Not installed, or an answer that is no version: the shape both versions read.
  assert.equal(opencodeFormatOf(null), "v1");
  assert.equal(opencodeFormatOf("command not found"), "v1");

  const models = [
    parseFlixaModel({
      id: "anthropic/claude-sonnet-5.5",
      label: "Claude Sonnet 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
    })!,
    parseFlixaModel({ id: "openai/gpt-6.2-sol", contextWindow: 400_000 })!,
  ];
  const baseUrl = "https://flixa-api.deniai.app/v1/agent";
  const v2 = buildOpencodeProvider("v2", { baseUrl, models });
  assert.deepEqual(v2, {
    name: "Flixa",
    package: "@opencode/ai/providers/openai",
    settings: { baseURL: baseUrl, apiKey: OPENCODE_KEY_REFERENCE },
    models: {
      "anthropic/claude-sonnet-5.5": {
        name: "Claude Sonnet 5.5",
        limit: { context: 1_000_000, output: 128_000 },
        capabilities: { tools: true },
      },
      // A model without both limits gets none: opencode refuses half of the pair.
      "openai/gpt-6.2-sol": { name: "openai/gpt-6.2-sol", capabilities: { tools: true } },
    },
  });
  const v1 = buildOpencodeProvider("v1", { baseUrl, models });
  assert.equal(v1["npm"], "@ai-sdk/openai");
  assert.deepEqual(v1["options"], { baseURL: baseUrl, apiKey: OPENCODE_KEY_REFERENCE });
  // The key itself is never part of the config file.
  assert.ok(!JSON.stringify([v1, v2]).includes("deni_"));

  // The user's other providers and settings stay; the other shape's entry of ours goes.
  const config: Record<string, unknown> = {
    model: "anthropic/claude-sonnet-5-5",
    provider: { flixa: v1, ollama: { name: "Ollama" } },
  };
  setOpencodeProvider(config, "v2", v2);
  assert.deepEqual(config, {
    model: "anthropic/claude-sonnet-5-5",
    provider: { ollama: { name: "Ollama" } },
    providers: { flixa: v2 },
    $schema: "https://opencode.ai/config.json",
  });

  assert.equal(removeOpencodeProvider(config), true);
  assert.deepEqual(config, {
    model: "anthropic/claude-sonnet-5-5",
    provider: { ollama: { name: "Ollama" } },
    $schema: "https://opencode.ai/config.json",
  });
  // A `flixa` provider with the user's own key is not this command's to remove.
  const own = { provider: { flixa: { options: { apiKey: "{env:FLIXA_API_KEY}" } } } };
  assert.equal(removeOpencodeProvider(own), false);
  assert.ok(own.provider.flixa);
}

console.log(
  "CLI regression checks passed (paths, edits, model selection, session continuation, steering, MCP approval, questions, Claude Code base URL, opencode config).",
);
