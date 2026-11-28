import { describe, expect, it } from "vitest";
import {
  baseProviderId,
  isAgentProvider,
  isApiProvider,
  isExtraProviderId,
  isProviderId,
  nextExtraProviderId,
} from "../shared/types";
import { cleanEnv, cleanExtraProviders } from "./provider-settings";

describe("provider ids", () => {
  it("takes a built-in provider added again, but never Flixa", () => {
    expect(isExtraProviderId("claude-code:2")).toBe(true);
    expect(isExtraProviderId("openai-compatible:3")).toBe(true);
    expect(isExtraProviderId("flixa:2")).toBe(false);
    expect(isExtraProviderId("claude-code")).toBe(false);
    expect(isExtraProviderId("claude-code:")).toBe(false);
    expect(isExtraProviderId("acp:gemini")).toBe(false);
    expect(isProviderId("flixa:2")).toBe(false);
    expect(isProviderId("acp:gemini")).toBe(true);
  });

  it("knows which built-in provider an id repeats", () => {
    expect(baseProviderId("claude-code:2")).toBe("claude-code");
    expect(baseProviderId("openai-compatible:2")).toBe("openai-compatible");
    expect(baseProviderId("openai")).toBe("openai");
    expect(baseProviderId("acp:gemini")).toBeNull();
  });

  it("tells API-key providers and agents apart", () => {
    expect(isApiProvider("anthropic:2")).toBe(true);
    expect(isApiProvider("claude-code:2")).toBe(false);
    expect(isAgentProvider("codex:2")).toBe(true);
    expect(isAgentProvider("acp:gemini")).toBe(true);
    expect(isAgentProvider("openai:2")).toBe(false);
    expect(isAgentProvider("flixa")).toBe(false);
  });

  it("gives an added provider the first free number", () => {
    const extra = { name: "Codex", path: "", baseUrl: "" };
    expect(nextExtraProviderId("codex", [])).toBe("codex:2");
    expect(nextExtraProviderId("codex", [{ ...extra, id: "codex:2" }])).toBe("codex:3");
    expect(nextExtraProviderId("codex", [{ ...extra, id: "codex:3" }])).toBe("codex:2");
  });
});

describe("cleanEnv", () => {
  it("keeps names and values as written", () => {
    expect(cleanEnv({ CLAUDE_CONFIG_DIR: "C:\\Users\\me\\.claude work", _A1: "" })).toEqual({
      CLAUDE_CONFIG_DIR: "C:\\Users\\me\\.claude work",
      _A1: "",
    });
  });

  it("refuses what is not a variable", () => {
    expect(() => cleanEnv(["A=1"])).toThrow();
    expect(() => cleanEnv(null)).toThrow();
    expect(() => cleanEnv({ "1A": "x" })).toThrow();
    expect(() => cleanEnv({ "A B": "x" })).toThrow();
    expect(() => cleanEnv({ "A=B": "x" })).toThrow();
    expect(() => cleanEnv({ A: 1 })).toThrow();
    expect(() => cleanEnv({ A: "x\0y" })).toThrow();
    expect(() =>
      cleanEnv(Object.fromEntries(Array.from({ length: 65 }, (_, n) => [`A${n}`, ""]))),
    ).toThrow();
  });
});

describe("cleanExtraProviders", () => {
  const extra = (id: string, name = "Second") => ({ id, name, path: "", baseUrl: "" });

  it("trims what the user typed", () => {
    expect(
      cleanExtraProviders([
        { id: "claude-code:2", name: " Work ", path: " /bin/claude ", baseUrl: "" },
        { id: "openai-compatible:2", name: "LM Studio", path: "", baseUrl: " http://x/v1 " },
      ]),
    ).toEqual([
      { id: "claude-code:2", name: "Work", path: "/bin/claude", baseUrl: "" },
      { id: "openai-compatible:2", name: "LM Studio", path: "", baseUrl: "http://x/v1" },
    ]);
  });

  it("never adds Flixa again", () => {
    expect(() => cleanExtraProviders([extra("flixa:2")])).toThrow();
    expect(() => cleanExtraProviders([extra("flixa")])).toThrow();
  });

  it("adds each provider twice at most", () => {
    expect(
      cleanExtraProviders([extra("codex:2"), extra("codex:3"), extra("openai:2")]),
    ).toHaveLength(3);
    expect(() =>
      cleanExtraProviders([extra("codex:2"), extra("codex:3"), extra("codex:4")]),
    ).toThrow();
  });

  it("refuses a repeated id, a missing name, and a URL that is not http", () => {
    expect(() => cleanExtraProviders([extra("codex:2"), extra("codex:2")])).toThrow();
    expect(() => cleanExtraProviders([extra("codex:2", "  ")])).toThrow();
    expect(() =>
      cleanExtraProviders([{ ...extra("openai-compatible:2"), baseUrl: "file:///etc" }]),
    ).toThrow();
    expect(() => cleanExtraProviders("codex:2")).toThrow();
  });
});
