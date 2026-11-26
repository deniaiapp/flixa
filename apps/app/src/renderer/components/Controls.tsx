import { useEffect, useState } from "react";
import type {
  AccountPlan,
  ApprovalLevel,
  ModelOption,
  ProviderId,
  ProviderInfo,
} from "../../shared/types";
import { APPROVAL_LEVELS } from "../../shared/types";
import { api, describeError } from "../lib/api";
import { formatTokens, formatUsageTier, PLAN_LABELS, planIncludes } from "../lib/format";
import { ShieldIcon } from "./Icons";
import { Picker, type PickerOption } from "./Picker";

const APPROVAL_OPTIONS: Record<ApprovalLevel, { label: string; description: string }> = {
  manual: { label: "Ask every time", description: "Every tool call waits for you." },
  safe: {
    label: "Ask for commands",
    description: "Reads and edits run; commands and network calls ask.",
  },
  auto: {
    label: "Auto (AI review)",
    description: "Everything runs; commands get a safety review first.",
  },
  full: { label: "Full access", description: "Everything runs without asking." },
};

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
  return {
    models: current ? state.models : [],
    loading: !current,
    error: current ? state.error : null,
  };
}

const KIND_GROUPS: Array<{ kind: ProviderInfo["kind"]; label: string }> = [
  { kind: "flixa", label: "Deni AI" },
  { kind: "agent", label: "Agents on this computer" },
  { kind: "api", label: "API keys" },
];

export function ProviderSelect(props: {
  providers: ProviderInfo[];
  value: ProviderId;
  onChange: (value: ProviderId) => void;
  disabled?: boolean;
}) {
  const options: PickerOption<ProviderId>[] = KIND_GROUPS.flatMap((group) =>
    props.providers
      .filter((provider) => provider.kind === group.kind)
      .map((provider) => ({ value: provider.id, label: provider.label, group: group.label })),
  );
  return (
    <Picker
      label="Provider"
      value={props.value}
      options={options}
      onChange={props.onChange}
      disabled={props.disabled}
    />
  );
}

/** Facts under a model's name: context window, reply limit, and the plan it needs. */
function modelMeta(model: ModelOption, locked: boolean): string | undefined {
  const facts = [
    model.contextWindow ? `${formatTokens(model.contextWindow)} context` : null,
    model.maxOutputTokens ? `${formatTokens(model.maxOutputTokens)} output` : null,
    locked && model.plan && model.plan !== "free"
      ? `Needs the ${PLAN_LABELS[model.plan]} plan`
      : null,
  ].filter((fact) => fact !== null);
  return facts.length > 0 ? facts.join(" · ") : undefined;
}

export function ModelSelect(props: {
  models: ModelOption[];
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  /** The account's plan, when known: models it does not include are shown but locked. */
  plan?: AccountPlan;
}) {
  const selected = props.models.find((model) => model.id === props.value);
  const options: PickerOption<string>[] = props.models.map((model) => {
    const locked = props.plan !== undefined && !planIncludes(props.plan, model.plan);
    return {
      value: model.id,
      label: model.label,
      hint: model.description,
      meta: modelMeta(model, locked),
      badge: formatUsageTier(model) ?? undefined,
      // The model in use stays selectable so the list never traps the selection.
      disabled: locked && model.id !== props.value,
    };
  });
  if (!selected && props.value) {
    options.unshift({ value: props.value, label: props.value });
  }
  const multiplier = selected?.usageMultiplier;
  // The tier next to the model's name; Tier 1 (1x) needs no reminder.
  const chip =
    selected?.usageTier !== undefined
      ? selected.usageTier > 1
        ? `Tier ${selected.usageTier}`
        : null
      : multiplier !== undefined && multiplier !== 1
        ? `${multiplier}x`
        : null;
  return (
    <Picker
      label="Model"
      value={props.value}
      options={options}
      onChange={props.onChange}
      disabled={props.loading || options.length === 0}
      display={props.loading ? "Loading models…" : options.length === 0 ? "No models" : undefined}
      trailing={
        props.loading || chip === null ? null : (
          <span
            className="shrink-0 rounded border border-line-strong px-1 text-[10.5px] leading-[14px] font-medium tabular-nums"
            title={
              multiplier === undefined
                ? undefined
                : `${chip}: each token counts ${multiplier}x toward your usage`
            }
          >
            {chip}
          </span>
        )
      }
    />
  );
}

export function ApprovalSelect(props: {
  value: ApprovalLevel;
  onChange: (value: ApprovalLevel) => void;
}) {
  const options: PickerOption<ApprovalLevel>[] = APPROVAL_LEVELS.map((level) => ({
    value: level,
    ...APPROVAL_OPTIONS[level],
  }));
  return (
    <Picker
      label="Approval mode"
      value={props.value}
      options={options}
      onChange={props.onChange}
      icon={<ShieldIcon className="h-3.5 w-3.5" />}
    />
  );
}
