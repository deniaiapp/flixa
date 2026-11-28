import { useEffect, useState } from "react";
import type { ModelOption, ProviderId } from "../../shared/types";
import { api, describeError } from "./api";

/** Lists already loaded, shown until a fresh one arrives so the pickers do not blink. */
const modelCache = new Map<string, ModelOption[]>();

function modelCacheKey(provider: ProviderId, projectId: string | undefined): string {
  return `${provider}\n${projectId ?? ""}`;
}

/** Models for a provider, loaded from the main process. */
export function useModels(
  provider: ProviderId,
  /** Change to reload, e.g. after signing in. */
  version: unknown = 0,
  /** The project in view: Claude Code's default effort comes from its settings there. */
  projectId?: string,
): {
  models: ModelOption[];
  loading: boolean;
  error: string | null;
} {
  const [state, setState] = useState<{
    provider: ProviderId | null;
    models: ModelOption[];
    error: string | null;
    version: unknown;
  }>({ provider: null, models: [], error: null, version: -1 });

  useEffect(() => {
    let cancelled = false;
    api.listModels(provider, projectId).then(
      (models) => {
        modelCache.set(modelCacheKey(provider, projectId), models);
        if (!cancelled) setState({ provider, models, error: null, version });
      },
      (error: unknown) => {
        if (!cancelled) setState({ provider, models: [], error: describeError(error), version });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [provider, version, projectId]);

  const current = state.provider === provider;
  const cached = modelCache.get(modelCacheKey(provider, projectId));
  return {
    models: current ? state.models : (cached ?? []),
    loading: !current && !cached,
    error: current ? state.error : null,
  };
}
