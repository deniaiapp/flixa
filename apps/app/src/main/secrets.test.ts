import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// No keychain in tests: values are kept as plain text, as on a system without one.
vi.mock("electron", () => ({
  safeStorage: { isAsyncEncryptionAvailable: async () => false },
}));

const { Secrets } = await import("./secrets");

function secrets() {
  const root = mkdtempSync(join(tmpdir(), "flixa-secrets-"));
  return { root, store: new Secrets(root) };
}

describe("Secrets", () => {
  it("keeps every change when many are made and read together", async () => {
    const { root, store } = secrets();
    await Promise.all([
      store.set("apiKey:openai", "one"),
      store.set("apiKey:anthropic:2", "two"),
      store.get("apiKey:openai"),
      store.set("env:claude-code:2", '{"A":"1"}'),
      store.get("env:claude-code:2"),
      store.delete("apiKey:google"),
      store.set("env:acp:gemini", "{}"),
    ]);
    expect(await store.get("apiKey:openai")).toBe("one");
    expect(await store.get("apiKey:anthropic:2")).toBe("two");
    expect(await store.get("env:claude-code:2")).toBe('{"A":"1"}');
    expect(await store.get("env:acp:gemini")).toBe("{}");

    await Promise.all([store.delete("apiKey:openai"), store.delete("env:acp:gemini")]);
    const saved = JSON.parse(readFileSync(join(root, "secrets.json"), "utf8")) as {
      values: Record<string, unknown>;
    };
    expect(Object.keys(saved.values).toSorted()).toEqual([
      "apiKey:anthropic:2",
      "env:claude-code:2",
    ]);
  });

  it("goes on after a failed change", async () => {
    const { store } = secrets();
    const broken = new Secrets(join(tmpdir(), "flixa-secrets-missing", "nowhere"));
    await expect(broken.set("flixaApiKey", "x")).rejects.toThrow();
    await expect(broken.get("flixaApiKey")).resolves.toBeNull();
    await store.set("flixaApiKey", "x");
    expect(await store.get("flixaApiKey")).toBe("x");
  });
});
