import { describe, expect, it } from "vitest";
import { applySlash, findSlash, matchCommands, mergeCommands, slashName } from "./slash";

const commands = [
  { name: "new", description: "New thread", run: () => undefined },
  { name: "terminal", description: "Show or hide the terminal", run: () => undefined },
  { name: "compact", description: "Summarize the conversation" },
  { name: "code-review", description: "Review the diff" },
  { name: "security-review", description: "Review for security" },
];

describe("findSlash", () => {
  it("finds a command typed as the first word, while the caret is in it", () => {
    expect(findSlash("/", 1)).toEqual({ query: "" });
    expect(findSlash("/comp", 5)).toEqual({ query: "comp" });
    expect(findSlash("/compact later", 3)).toEqual({ query: "co" });
  });

  it("finds none past the name, or in a message that does not begin with a slash", () => {
    expect(findSlash("/compact ", 9)).toBeNull();
    expect(findSlash("/compact now", 12)).toBeNull();
    expect(findSlash("see /compact", 12)).toBeNull();
    expect(findSlash(" /compact", 9)).toBeNull();
    expect(findSlash("/compact", 0)).toBeNull();
  });
});

describe("slashName", () => {
  it("is the first word after the slash", () => {
    expect(slashName("/compact now")).toBe("compact");
    expect(slashName("/")).toBeNull();
    expect(slashName("fix /compact")).toBeNull();
  });
});

describe("matchCommands", () => {
  it("lists every command for a bare slash", () => {
    expect(matchCommands(commands, "")).toEqual(commands);
  });

  it("puts names that begin with what was typed before those that hold it", () => {
    expect(matchCommands(commands, "re").map((command) => command.name)).toEqual([
      "code-review",
      "security-review",
    ]);
    expect(matchCommands(commands, "co").map((command) => command.name)).toEqual([
      "compact",
      "code-review",
    ]);
    expect(matchCommands(commands, "TERM").map((command) => command.name)).toEqual(["terminal"]);
    expect(matchCommands(commands, "zzz")).toEqual([]);
  });
});

describe("applySlash", () => {
  it("writes the name out and keeps what followed it", () => {
    expect(applySlash("/comp", "compact")).toEqual({ text: "/compact ", caret: 9 });
    expect(applySlash("/co keep the plan", "compact")).toEqual({
      text: "/compact keep the plan",
      caret: 9,
    });
  });
});

describe("mergeCommands", () => {
  it("puts the app's commands first, and its own wins a shared name", () => {
    const app = [{ name: "terminal", description: "The app's", run: () => undefined }];
    const agent = [
      { name: "terminal", description: "The agent's" },
      { name: "compact", description: "Summarize" },
    ];
    expect(mergeCommands(app, agent).map((command) => command.description)).toEqual([
      "The app's",
      "Summarize",
    ]);
  });
});
