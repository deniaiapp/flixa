import { describe, expect, test } from "vitest";
import { runAgentLoop } from "./agent-loop";
import { needsApproval } from "./approval";
import { createAskUserQuestionTool, parseUserQuestions, type UserQuestion } from "./ask-user";
import { summarizeToolCall } from "./summary";
import { createScriptedFetch, streamedTurn } from "./test-helpers";
import type { ToolHost } from "./types";

const host = {} as ToolHost;
const input = {
  questions: [
    {
      question: "Which database should the service use?",
      header: "Database",
      options: [
        { label: "Postgres (recommended)", description: "What the other services use." },
        { label: "SQLite", description: "No server to run." },
      ],
      multiSelect: false,
    },
    {
      question: "Which checks should run in CI?",
      header: "CI",
      options: [
        { label: "Lint", description: "" },
        { label: "Tests", description: "" },
        { label: "Build", description: "" },
      ],
      multiSelect: true,
    },
  ],
};

describe("AskUserQuestion", () => {
  test("reads the questions of a call, and says what is wrong with one", () => {
    expect(parseUserQuestions(input)).toEqual([
      {
        question: "Which database should the service use?",
        header: "Database",
        options: [
          { label: "Postgres (recommended)", description: "What the other services use." },
          { label: "SQLite", description: "No server to run." },
        ],
        multiSelect: false,
      },
      {
        question: "Which checks should run in CI?",
        header: "CI",
        options: [{ label: "Lint" }, { label: "Tests" }, { label: "Build" }],
        multiSelect: true,
      },
    ]);
    const one = (question: Record<string, unknown>) => () =>
      parseUserQuestions({ questions: [{ ...input.questions[0], ...question }] });
    expect(() => parseUserQuestions({})).toThrow("1 to 4 questions");
    expect(() => parseUserQuestions({ questions: Array(5).fill(input.questions[0]) })).toThrow(
      "1 to 4 questions",
    );
    expect(one({ question: " " })).toThrow("questions[0].question is missing");
    expect(one({ options: [{ label: "Only" }] })).toThrow("2 to 4 options");
    expect(one({ options: [{ label: "A" }, { label: "A" }] })).toThrow('the label "A" twice');
    expect(one({ options: [{ label: "A" }, {}] })).toThrow("options[1].label is missing");
    expect(one({ header: "" })()[0]?.header).toBe("Question 1");
  });

  test("gives the model the user's answers, one or several to a question", async () => {
    const asked: UserQuestion[][] = [];
    const tool = createAskUserQuestionTool(async (questions) => {
      asked.push([...questions]);
      return [["SQLite"], ["Lint", "Tests"]];
    });
    const result = await tool.execute(input, { host });
    expect(asked[0]?.map((question) => question.header)).toEqual(["Database", "CI"]);
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.output)).toEqual({
      answered: true,
      answers: [
        { question: "Which database should the service use?", answer: "SQLite" },
        { question: "Which checks should run in CI?", answer: ["Lint", "Tests"] },
      ],
    });
    expect(result.summary).toBe("SQLite · Lint, Tests");
    expect(tool.title?.(input)).toBe("Ask: Database");
    expect(summarizeToolCall("AskUserQuestion", JSON.stringify(input))).toBe(
      "Which database should the service use?",
    );
  });

  test("says so when the user dismissed the questions", async () => {
    const result = await createAskUserQuestionTool(async () => null).execute(input, { host });
    expect(result.ok).toBe(false);
    expect(JSON.parse(result.output)).toMatchObject({ answered: false });
  });

  test("is asked in every approval mode without an approval of its own", async () => {
    const tool = createAskUserQuestionTool(async () => [["Postgres (recommended)"], ["Build"]]);
    expect(needsApproval(tool, input, "MANUAL_APPROVE").action).toBe("allow");

    const approvals: string[] = [];
    const scripted = createScriptedFetch([
      streamedTurn({ calls: [{ id: "call_ask", name: "AskUserQuestion", args: input }] }),
      streamedTurn({ text: "Postgres it is." }),
    ]);
    const calls: Array<string | undefined> = [];
    const tracked = createAskUserQuestionTool(async (_questions, call) => {
      calls.push(call.callId);
      return [["Postgres (recommended)"], ["Build"]];
    });
    await runAgentLoop({
      client: { apiKey: "k", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
      model: "test-model",
      input: [{ role: "user", content: "Set up the service." }],
      tools: [tracked],
      host,
      approval: "MANUAL_APPROVE",
      requestApproval: async (request) => {
        approvals.push(request.call.name);
        return false;
      },
    });
    expect(approvals).toEqual([]);
    // The client is told which call asks, to show the questions with it.
    expect(calls).toEqual(["call_ask"]);
    expect(JSON.stringify(scripted.requests[1]?.body["input"])).toContain("Postgres (recommended)");
  });
});
