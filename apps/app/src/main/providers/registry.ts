import {
  BUILTIN_PROVIDER_IDS,
  isAcpProviderId,
  isBuiltinProviderId,
  type BuiltinProviderId,
  type ProviderId,
  type ProviderInfo,
  type Settings,
} from "../../shared/types";
import { AcpProvider } from "./acp";
import type { Provider, ProviderHost } from "./types";

/** Built-in providers plus the ACP agents configured in Settings. */
export class ProviderRegistry {
  /** ACP providers by agent id, rebuilt when the agent's settings change. */
  private readonly acp = new Map<string, { key: string; provider: AcpProvider }>();

  constructor(
    private readonly builtins: Readonly<Record<BuiltinProviderId, Provider>>,
    private readonly settings: () => Promise<Settings>,
  ) {}

  private async acpProviders(): Promise<AcpProvider[]> {
    const agents = (await this.settings()).acpAgents;
    const seen = new Set<string>();
    const providers = agents.map((agent) => {
      seen.add(agent.id);
      const key = JSON.stringify(agent);
      const cached = this.acp.get(agent.id);
      if (cached && cached.key === key) {
        return cached.provider;
      }
      cached?.provider.dispose();
      const provider = new AcpProvider(agent);
      this.acp.set(agent.id, { key, provider });
      return provider;
    });
    for (const [id, entry] of this.acp) {
      if (!seen.has(id)) {
        entry.provider.dispose();
        this.acp.delete(id);
      }
    }
    return providers;
  }

  async list(): Promise<ProviderInfo[]> {
    const builtins = BUILTIN_PROVIDER_IDS.map((id) => this.builtins[id]);
    const providers: Provider[] = [...builtins, ...(await this.acpProviders())];
    return providers.map((provider) => ({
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
    if (isAcpProviderId(id)) {
      const provider = (await this.acpProviders()).find((candidate) => candidate.id === id);
      if (provider) {
        return provider;
      }
      throw new Error("This ACP agent was removed in Settings.");
    }
    throw new Error("Unknown provider.");
  }

  /** Where providers report what happens outside of a run. ACP agents have nothing to. */
  connect(host: ProviderHost): void {
    for (const provider of Object.values(this.builtins)) {
      provider.connect?.(host);
    }
  }

  async forgetThread(threadId: string): Promise<void> {
    for (const provider of [...Object.values(this.builtins), ...(await this.acpProviders())]) {
      provider.forgetThread?.(threadId);
    }
  }

  dispose(): void {
    for (const provider of Object.values(this.builtins)) {
      provider.dispose?.();
    }
    for (const entry of this.acp.values()) {
      entry.provider.dispose();
    }
  }
}
