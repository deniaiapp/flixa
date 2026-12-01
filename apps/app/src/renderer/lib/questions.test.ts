import { describe, expect, test } from "vitest";
import { answerParts, toggleAnswer } from "./questions";

describe("answers to the agent's questions", () => {
  test("one choice takes the place of another; several add up; a second click takes one back", () => {
    expect(toggleAnswer([], "Postgres", false)).toEqual(["Postgres"]);
    expect(toggleAnswer(["Postgres"], "SQLite", false)).toEqual(["SQLite"]);
    expect(toggleAnswer(["Postgres"], "Postgres", false)).toEqual([]);
    expect(toggleAnswer(["Lint"], "Tests", true)).toEqual(["Lint", "Tests"]);
    expect(toggleAnswer(["Lint", "Tests"], "Lint", true)).toEqual(["Tests"]);
  });

  test("what the user wrote goes after what they chose, and blanks are no answer", () => {
    expect(answerParts(["Lint"], " a smoke test ")).toEqual(["Lint", "a smoke test"]);
    expect(answerParts([], "   ")).toEqual([]);
    expect(answerParts([], "MySQL")).toEqual(["MySQL"]);
  });
});
