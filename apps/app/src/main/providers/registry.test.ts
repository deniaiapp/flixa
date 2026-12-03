import { describe, expect, it } from "vitest";
import {
  BUILTIN_PROVIDER_IDS,
  DEFAULT_SETTINGS,
  type BuiltinProviderId,
  type ExtraProvider,
  type ProviderId,
  type Settings,
} from "../../shared/types";
import { ProviderRegistry } from "./registry";
import { NO_ENV, type Provider, type ProviderHost } from "./types";

class FakeProvider implements Provider {
  readonly kind = "agent" as const;
  disposed = false;
  host: ProviderHost | null = null;

  constructor(
    readonly id: ProviderId,
    public label: string,
  ) {}

  status = async () => ({ state: "ready" as const });
  listModels = async () => [];
  run = async () => {
    throw new Error("not used");
  };

  connect(host: ProviderHost): void {
    this.host = host;
  }

  dispose(): void {
    this.disposed = true;
  }
}

function setup(extraProviders: ExtraProvider[]) {
  const settings: Settings = { ...DEFAULT_SETTINGS, extraProviders };
  const created: FakeProvider[] = [];
  const builtins = Object.fromEntries(
    BUILTIN_PROVIDER_IDS.map((id) => [id, new FakeProvider(id, id)]),
  ) as unknown as Record<BuiltinProviderId, Provider>;
  const registry = new ProviderRegistry(
    builtins,
    async () => settings,
    (extra) => {
      const provider = new FakeProvider(extra.id, extra.name);
      created.push(provider);
      return provider;
    },
    () => NO_ENV,
  );
  return { registry, settings, created };
}

const extra = (id: ExtraProvider["id"], name: string): ExtraProvider => ({
  id,
  name,
  path: "",
  baseUrl: "",
});

describe("providers added again", () => {
  it("are listed after the provider they repeat", async () => {
    const { registry } = setup([extra("openai:2", "OpenAI work"), extra("claude-code:2", "Work")]);
    const ids = (await registry.list()).map((provider) => provider.id);
    expect(ids).toEqual([
      "flixa",
      "codex",
      "claude-code",
      "claude-code:2",
      "antigravity",
      "opencode",
      "grok",
      "pi",
      "anthropic",
      "openai",
      "openai:2",
      "google",
      "openrouter",
      "openai-compatible",
    ]);
    expect((await registry.get("claude-code:2")).label).toBe("Work");
  });

  it("are made once, and again only when their settings change", async () => {
    const { registry, settings, created } = setup([extra("codex:2", "Codex 2")]);
    const first = await registry.get("codex:2");
    expect(await registry.get("codex:2")).toBe(first);
    expect(created).toHaveLength(1);

    settings.extraProviders = [{ ...extra("codex:2", "Codex 2"), path: "/opt/codex" }];
    expect(await registry.get("codex:2")).not.toBe(first);
    expect(created[0]?.disposed).toBe(true);
  });

  it("are renamed as they are: a new name alone ends nothing", async () => {
    const { registry, settings, created } = setup([extra("codex:2", "Codex 2")]);
    const first = await registry.get("codex:2");

    settings.extraProviders = [extra("codex:2", "Work")];
    expect(await registry.get("codex:2")).toBe(first);
    expect(first.label).toBe("Work");
    expect(created[0]?.disposed).toBe(false);
  });

  it("are told where to report, like the built-in ones", async () => {
    const { registry, created } = setup([extra("claude-code:2", "Work")]);
    const host: ProviderHost = { backgroundTasksChanged: () => undefined, wake: () => undefined };
    registry.connect(host);
    await registry.list();
    expect(created[0]?.host).toBe(host);
  });

  it("are ended and gone once removed in Settings", async () => {
    const { registry, settings, created } = setup([extra("codex:2", "Codex 2")]);
    await registry.get("codex:2");
    settings.extraProviders = [];
    await expect(registry.get("codex:2")).rejects.toThrow("removed in Settings");
    expect(created[0]?.disposed).toBe(true);
  });
});

describe("built-in providers", () => {
  it("go by the name the user gave them, and by their own again without one", async () => {
    const { registry, settings } = setup([]);
    settings.providerNames = { codex: "Codex (work)" };
    expect((await registry.get("codex")).label).toBe("Codex (work)");
    expect((await registry.list()).find((provider) => provider.id === "flixa")?.label).toBe(
      "Deni AI Flixa",
    );

    settings.providerNames = {};
    expect((await registry.get("codex")).label).toBe("Codex");
  });
});
