import {
  BUILTIN_PROVIDER_IDS,
  isAcpProviderId,
  isBuiltinProviderId,
  isExtraProviderId,
  type AcpAgentConfig,
  type BuiltinProviderId,
  type ExtraProvider,
  type ProviderId,
  type ProviderInfo,
  type Settings,
} from "../../shared/types";
import { AcpProvider } from "./acp";
import type { EnvSource, Provider, ProviderHost } from "./types";

/** Providers made from Settings, rebuilt when the entry they were made from changes. */
class ConfiguredProviders<Config extends { id: string }, Made extends Provider> {
  private readonly made = new Map<string, { key: string; provider: Made }>();

  constructor(
    private readonly create: (config: Config) => Made,
    /** Called with each new provider. */
    private readonly onCreated: (provider: Made) => void,
  ) {}

  /** The providers of `configs`, in their order; those of entries no longer there are ended. */
  sync(configs: readonly Config[]): Made[] {
    const seen = new Set<string>();
    const providers = configs.map((config) => {
      seen.add(config.id);
      const key = JSON.stringify(config);
      const cached = this.made.get(config.id);
      if (cached && cached.key === key) {
        return cached.provider;
      }
      cached?.provider.dispose?.();
      const provider = this.create(config);
      this.made.set(config.id, { key, provider });
      this.onCreated(provider);
      return provider;
    });
    for (const [id, entry] of this.made) {
      if (!seen.has(id)) {
        entry.provider.dispose?.();
        this.made.delete(id);
      }
    }
    return providers;
  }

  dispose(): void {
    for (const entry of this.made.values()) {
      entry.provider.dispose?.();
    }
  }
}

/**
 * Built-in providers, the built-in ones added again in Settings (`extraProviders`), and
 * the ACP agents configured there.
 */
export class ProviderRegistry {
  private host: ProviderHost | null = null;
  private readonly acp: ConfiguredProviders<AcpAgentConfig, AcpProvider>;
  private readonly extras: ConfiguredProviders<ExtraProvider, Provider>;

  constructor(
    private readonly builtins: Readonly<Record<BuiltinProviderId, Provider>>,
    private readonly settings: () => Promise<Settings>,
    /** Makes the provider of an entry of `extraProviders`. */
    createExtra: (config: ExtraProvider) => Provider,
    /** The environment variables the user set for a provider. */
    env: (id: ProviderId) => EnvSource,
  ) {
    const connect = (provider: Provider) => {
      if (this.host) {
        provider.connect?.(this.host);
      }
    };
    this.acp = new ConfiguredProviders(
      (agent) => new AcpProvider(agent, env(`acp:${agent.id}`)),
      connect,
    );
    this.extras = new ConfiguredProviders(createExtra, connect);
  }

  /** Each built-in provider followed by the ones added again for it, then the ACP agents. */
  private async all(): Promise<Provider[]> {
    const settings = await this.settings();
    const extras = this.extras.sync(settings.extraProviders);
    const acp = this.acp.sync(settings.acpAgents);
    return [
      ...BUILTIN_PROVIDER_IDS.flatMap((id) => [
        this.builtins[id],
        ...extras.filter((provider) => provider.id.startsWith(`${id}:`)),
      ]),
      ...acp,
    ];
  }

  async list(): Promise<ProviderInfo[]> {
    return (await this.all()).map((provider) => ({
      id: provider.id,
      label: provider.label,
      kind: provider.kind,
      steers: provider.steer !== undefined,
    }));
  }

  async get(id: ProviderId): Promise<Provider> {
    if (isBuiltinProviderId(id)) {
      return this.builtins[id];
    }
    const provider = (await this.all()).find((candidate) => candidate.id === id);
    if (provider) {
      return provider;
    }
    if (isAcpProviderId(id)) {
      throw new Error("This ACP agent was removed in Settings.");
    }
    if (isExtraProviderId(id)) {
      throw new Error("This provider was removed in Settings.");
    }
    throw new Error("Unknown provider.");
  }

  /** Where providers report what happens outside of a run. */
  connect(host: ProviderHost): void {
    this.host = host;
    for (const provider of Object.values(this.builtins)) {
      provider.connect?.(host);
    }
  }

  async forgetThread(threadId: string): Promise<void> {
    for (const provider of await this.all()) {
      provider.forgetThread?.(threadId);
    }
  }

  dispose(): void {
    for (const provider of Object.values(this.builtins)) {
      provider.dispose?.();
    }
    this.extras.dispose();
    this.acp.dispose();
  }
}
