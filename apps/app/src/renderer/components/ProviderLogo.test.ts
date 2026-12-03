import { describe, expect, it } from "vitest";
import { hasProviderLogo, providerTile } from "./ProviderLogo";

describe("providerTile", () => {
  it("is none for a provider with its logo to itself", () => {
    expect(providerTile("claude-code")).toBeNull();
    expect(providerTile("flixa")).toBeNull();
    expect(providerTile("anthropic")).toBeNull();
  });

  it("differs between the providers added again for one logo", () => {
    expect(providerTile("claude-code:2")).not.toBeNull();
    expect(providerTile("claude-code:2")).not.toBe(providerTile("claude-code:3"));
    // The same number has the same color whatever it repeats.
    expect(providerTile("codex:2")).toBe(providerTile("claude-code:2"));
  });

  it("goes by the first letter of an ACP agent's id", () => {
    expect(providerTile("acp:gemini")).toBe(providerTile("acp:goose"));
    expect(providerTile("acp:gemini")).not.toBeNull();
  });
});

describe("hasProviderLogo", () => {
  it("knows Antigravity's mark, also for one added again", () => {
    expect(hasProviderLogo("antigravity")).toBe(true);
    expect(hasProviderLogo("antigravity:2")).toBe(true);
    expect(hasProviderLogo("acp:gemini")).toBe(false);
  });

  it("knows the marks of the agents built in through ACP", () => {
    for (const id of ["opencode", "grok", "pi", "grok:2"]) {
      expect(hasProviderLogo(id)).toBe(true);
    }
  });
});
