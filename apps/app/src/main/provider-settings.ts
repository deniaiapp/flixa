import {
  baseProviderId,
  isEnvName,
  isExtraProviderId,
  MAX_ENV_VALUE_LENGTH,
  MAX_ENV_VARIABLES,
  MAX_EXTRA_PROVIDERS,
  type ExtraProvider,
  type ProviderEnv,
  type ProviderId,
} from "../shared/types";
import type { Secrets } from "./secrets";

/** Validate the environment variables of an agent from the renderer. */
export function cleanEnv(value: unknown): ProviderEnv {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Environment variables must map names to values.");
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_ENV_VARIABLES) {
    throw new TypeError(`At most ${MAX_ENV_VARIABLES} environment variables can be set.`);
  }
  const env: ProviderEnv = {};
  for (const [name, text] of entries) {
    if (!isEnvName(name)) {
      throw new TypeError(
        `"${name.slice(0, 40)}" is not a variable name: use letters, digits, and underscores, not starting with a digit.`,
      );
    }
    if (typeof text !== "string" || text.length > MAX_ENV_VALUE_LENGTH || text.includes("\0")) {
      throw new TypeError(`The value of ${name} is not valid.`);
    }
    env[name] = text;
  }
  return env;
}

/**
 * Validate and normalize the list of providers added again from the renderer. Flixa is
 * never one of them: its id is not an `ExtraProviderId`.
 */
export function cleanExtraProviders(value: unknown): ExtraProvider[] {
  if (!Array.isArray(value)) {
    throw new TypeError("extraProviders must be a list.");
  }
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  return value.map((entry: unknown) => {
    const extra = (entry ?? {}) as Record<string, unknown>;
    const { id, name, path, baseUrl } = extra;
    if (!isExtraProviderId(id) || ids.has(id)) {
      throw new TypeError("Each added provider needs its own id of a provider that can be added.");
    }
    ids.add(id);
    const base = baseProviderId(id) ?? "";
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    if (count > MAX_EXTRA_PROVIDERS) {
      throw new TypeError(`A provider can be added ${MAX_EXTRA_PROVIDERS} more times at most.`);
    }
    if (typeof name !== "string" || !name.trim() || name.length > 60) {
      throw new TypeError("Each added provider needs a name of up to 60 characters.");
    }
    if (typeof path !== "string" || typeof baseUrl !== "string") {
      throw new TypeError("An added provider's path and server URL must be text.");
    }
    const url = baseUrl.trim();
    if (url && !/^https?:\/\//.test(url)) {
      throw new TypeError("The server URL must start with http:// or https://.");
    }
    return { id, name: name.trim(), path: path.trim(), baseUrl: url };
  });
}

/** The environment variables saved for a provider; none when the saved text cannot be read. */
export async function readProviderEnv(secrets: Secrets, id: ProviderId): Promise<ProviderEnv> {
  const saved = await secrets.get(`env:${id}`);
  if (!saved) {
    return {};
  }
  try {
    return cleanEnv(JSON.parse(saved));
  } catch {
    return {};
  }
}

export async function writeProviderEnv(
  secrets: Secrets,
  id: ProviderId,
  env: ProviderEnv,
): Promise<void> {
  if (Object.keys(env).length === 0) {
    await secrets.delete(`env:${id}`);
  } else {
    await secrets.set(`env:${id}`, JSON.stringify(env));
  }
}
