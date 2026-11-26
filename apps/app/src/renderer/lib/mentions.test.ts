import { describe, expect, it } from "vitest";
import { applyMention, findMention } from "./mentions";

describe("findMention", () => {
  it("finds the mention the caret is in", () => {
    expect(findMention("@", 1)).toEqual({ start: 0, query: "" });
    expect(findMention("look at @src/ma", 15)).toEqual({ start: 8, query: "src/ma" });
    expect(findMention("line one\n@read", 14)).toEqual({ start: 9, query: "read" });
  });

  it("uses only the text before the caret", () => {
    expect(findMention("@abc def", 3)).toEqual({ start: 0, query: "ab" });
  });

  it("ignores an @ inside a word and a mention that already ended", () => {
    expect(findMention("mail me@example.com", 19)).toBeNull();
    expect(findMention("@src/a.ts and", 13)).toBeNull();
    expect(findMention("no mention", 10)).toBeNull();
  });
});

describe("applyMention", () => {
  it("replaces what was typed with the path and a space", () => {
    const text = "look at @ma please";
    const mention = findMention(text, 11)!;
    expect(applyMention(text, mention, "src/math.ts")).toEqual({
      text: "look at @src/math.ts please",
      caret: 21,
    });
  });

  it("adds the space at the end of the text", () => {
    expect(applyMention("@re", { start: 0, query: "re" }, "README.md")).toEqual({
      text: "@README.md ",
      caret: 11,
    });
  });
});
