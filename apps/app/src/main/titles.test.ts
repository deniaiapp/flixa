import { describe, expect, it } from "vitest";
import { cleanTitle, pickLightModel, titleRequest } from "./titles";

describe("cleanTitle", () => {
  it("takes the first line without quotes, labels, and a final period", () => {
    expect(cleanTitle('"Fix the login redirect."\n\nSome more text')).toBe(
      "Fix the login redirect",
    );
    expect(cleanTitle("Title: Add dark mode")).toBe("Add dark mode");
    expect(cleanTitle("「ログイン画面の修正」")).toBe("ログイン画面の修正");
    expect(cleanTitle("**Refactor the store**")).toBe("Refactor the store");
  });

  it("is null when the reply holds no title", () => {
    expect(cleanTitle("")).toBeNull();
    expect(cleanTitle(' \n "" \n')).toBeNull();
  });

  it("shortens a long reply", () => {
    const title = cleanTitle("word ".repeat(40));
    expect(title).toHaveLength(60);
    expect(title?.endsWith("…")).toBe(true);
  });
});

describe("titleRequest", () => {
  it("wraps the message and cuts a long one", () => {
    expect(titleRequest("  hi  ")).toBe("<message>\nhi\n</message>");
    expect(titleRequest("x".repeat(5000)).length).toBeLessThan(2100);
  });
});

describe("pickLightModel", () => {
  it("picks the newest model of the first name that is listed", () => {
    const openai = [/luna/, /nano/, /mini/];
    expect(
      pickLightModel(openai, ["gpt-6.2-sol", "gpt-5.6-luna", "gpt-6-luna", "gpt-5-mini"]),
    ).toBe("gpt-6-luna");
    expect(pickLightModel(openai, ["gpt-5", "gpt-5-mini", "gpt-4.1-mini"])).toBe("gpt-5-mini");
    expect(
      pickLightModel(
        [/haiku/],
        ["claude-opus-5-5", "claude-haiku-4-5-20251001", "claude-haiku-5-5"],
      ),
    ).toBe("claude-haiku-5-5");
  });

  it("leaves out previews and special-purpose variants", () => {
    expect(
      pickLightModel(
        [/flash-lite/, /flash/],
        [
          "gemini-3-flash-lite-preview",
          "gemini-2.5-flash-image",
          "gemini-2.5-flash",
          "gemini-3-pro",
        ],
      ),
    ).toBe("gemini-2.5-flash");
  });

  it("is null when the list has no light model", () => {
    expect(pickLightModel([/haiku/], ["claude-opus-5-5"])).toBeNull();
    expect(pickLightModel([], ["anything"])).toBeNull();
  });
});
