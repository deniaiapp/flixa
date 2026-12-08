import { useContext, useRef, type KeyboardEvent, type ReactNode } from "react";
import {
  APPROVAL_LEVELS,
  type AccountPlan,
  type ApprovalLevel,
  type ModelOption,
  type ProviderId,
  type ProviderInfo,
} from "../../shared/types";
import { useMessages } from "../lib/i18n";
import { SettingsContext } from "../lib/settings";
import { draftMessages } from "../messages/draft";
import { modelsMessages } from "../messages/models";
import { runSettingsMessages } from "../messages/run-settings";
import { APPROVAL_OPTIONS } from "./Controls";
import { EffortTrack, useEffortLevels } from "./EffortSelect";
import { BranchIcon, ShieldIcon, XIcon } from "./Icons";
import { ProviderModelPicker } from "./ModelPicker";

type RunSettingsKey = keyof typeof runSettingsMessages.en;

const APPROVAL_SHORT: Record<ApprovalLevel, RunSettingsKey> = {
  manual: "approvalManualShort",
  safe: "approvalSafeShort",
  auto: "approvalAutoShort",
  full: "approvalFullShort",
};

/** Where a new thread works. */
export type Workspace = "project" | "worktree";

interface RunSettingsProps {
  providers: ProviderInfo[];
  provider: ProviderId;
  model: string;
  models: ModelOption[];
  loading: boolean;
  plan?: AccountPlan;
  projectId: string;
  version: unknown;
  onPick: (provider: ProviderId, model: string | null) => void;
  /** The model in use, whose levels the effort slider offers. */
  modelOption: ModelOption | undefined;
  effort: string | undefined;
  onEffortChange: (effort: string | undefined) => void;
  /** Left out where the approval mode cannot be changed (a paired device without the right). */
  approval?: { value: ApprovalLevel; onChange: (value: ApprovalLevel) => void };
  /** Only for a new thread in a repository: a thread keeps where it was made. */
  workspace?: { value: Workspace; onChange: (value: Workspace) => void };
}

/**
 * The message box's one menu: the model list (`ProviderModelPicker`) with the reasoning
 * effort, the approval mode and, for a new thread, where it works, under it. The button
 * shows all of them, so what the next turn runs with can be read at a glance.
 */
export function RunSettings(props: RunSettingsProps) {
  const t = useMessages(runSettingsMessages);
  const tModels = useMessages(modelsMessages);
  const tDraft = useMessages(draftMessages);
  const { closeModelMenuOnPick } = useContext(SettingsContext);
  const levels = useEffortLevels(props.modelOption, props.effort, props.onEffortChange);
  const { approval, workspace } = props;

  const approvalName = (level: ApprovalLevel) => tModels(APPROVAL_OPTIONS[level].label);
  const workspaceName = (value: Workspace) =>
    tDraft(value === "worktree" ? "workspaceWorktree" : "workspaceProject");

  const details = [
    levels?.current ? t("effortLine", { level: levels.label }) : null,
    approval ? t("approvalLine", { mode: approvalName(approval.value) }) : null,
    workspace ? t("workspaceLine", { place: workspaceName(workspace.value) }) : null,
  ].filter((line) => line !== null);

  // Right after the model's name, ahead of its tier: `GPT-6.1 Terra Medium [Tier]`.
  const effortLabel = levels?.current ? (
    <span className="shrink-0 whitespace-nowrap max-sm:hidden">{levels.label}</span>
  ) : undefined;

  const summary = (
    <span className="flex min-w-0 shrink-0 items-center gap-1.5">
      {approval || workspace?.value === "worktree" ? (
        <span aria-hidden className="mx-0.5 h-3.5 w-px bg-line-strong" />
      ) : null}
      {approval ? (
        <span
          className={`flex items-center gap-1 ${approval.value === "full" ? "text-amber-500" : ""}`}
        >
          <ShieldIcon className="h-3.5 w-3.5" />
          <span className="whitespace-nowrap max-sm:hidden">
            {t(APPROVAL_SHORT[approval.value])}
          </span>
        </span>
      ) : null}
      {workspace?.value === "worktree" ? <BranchIcon className="h-3.5 w-3.5" /> : null}
    </span>
  );

  const footer =
    levels || approval || workspace ? (
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-3.5 py-3">
        {levels ? (
          <>
            <span className="text-ui-12 text-dim" data-tooltip={tModels("effortHint")}>
              {t("effort")}
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="text-ui-11 text-faint max-sm:hidden">{tModels("faster")}</span>
              <EffortTrack levels={levels} className="h-7 min-w-0 flex-1" />
              <span className="text-ui-11 text-faint max-sm:hidden">{tModels("smarter")}</span>
              <span
                className="w-20 shrink-0 truncate text-right text-ui-12 font-medium"
                data-tooltip={
                  levels.defaultEffort === undefined ? tModels("effortMayBeRejected") : undefined
                }
              >
                {levels.label}
              </span>
              {levels.defaultEffort === undefined ? (
                // The provider names no default: the level can be handed back to the model.
                <button
                  type="button"
                  aria-label={t("useModelDefault")}
                  data-tooltip={t("useModelDefault")}
                  disabled={props.effort === undefined}
                  onClick={() => props.onEffortChange(undefined)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-30"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              ) : null}
            </span>
          </>
        ) : null}
        {approval ? (
          <>
            <span className="text-ui-12 text-dim">{t("approval")}</span>
            <Segments
              label={tModels("approvalMode")}
              value={approval.value}
              onChange={approval.onChange}
              options={APPROVAL_LEVELS.map((level) => ({
                value: level,
                label: t(APPROVAL_SHORT[level]),
                hint: `${approvalName(level)}\n${tModels(APPROVAL_OPTIONS[level].description)}`,
                warn: level === "full",
              }))}
            />
          </>
        ) : null}
        {workspace ? (
          <>
            <span className="text-ui-12 text-dim">{t("workspace")}</span>
            <Segments
              label={tDraft("workspace")}
              value={workspace.value}
              onChange={workspace.onChange}
              options={[
                {
                  value: "project",
                  label: t("workspaceProjectShort"),
                  hint: tDraft("workspaceProjectDetail"),
                },
                {
                  value: "worktree",
                  label: t("workspaceWorktreeShort"),
                  hint: tDraft("workspaceWorktreeDetail"),
                  icon: <BranchIcon className="h-3 w-3 shrink-0" />,
                },
              ]}
            />
          </>
        ) : null}
      </div>
    ) : undefined;

  return (
    <ProviderModelPicker
      providers={props.providers}
      provider={props.provider}
      model={props.model}
      models={props.models}
      loading={props.loading}
      plan={props.plan}
      projectId={props.projectId}
      version={props.version}
      onPick={props.onPick}
      label={t("settings")}
      modelSuffix={effortLabel}
      summary={summary}
      footer={footer}
      details={details}
      keepOpenOnPick={!closeModelMenuOnPick}
    />
  );
}

interface SegmentOption<T extends string> {
  value: T;
  label: string;
  /** The tooltip: the full name and what the choice does. */
  hint: string;
  icon?: ReactNode;
  /** Shown in amber while chosen, e.g. full access. */
  warn?: boolean;
}

/** A row of choices, one of them on: a radio group that the arrow keys move along. */
function Segments<T extends string>(props: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const index = props.options.findIndex((option) => option.value === props.value);
    const next = props.options[(index + step + props.options.length) % props.options.length];
    if (next) {
      props.onChange(next.value);
      groupRef.current
        ?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)
        ?.focus();
    }
  };
  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label={props.label}
      onKeyDown={onKeyDown}
      className="flex min-w-0 gap-0.5 rounded-lg bg-hover p-0.5"
    >
      {props.options.map((option) => {
        const on = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-value={option.value}
            data-tooltip={option.hint}
            tabIndex={on ? 0 : -1}
            onClick={() => {
              if (!on) props.onChange(option.value);
            }}
            className={`flex h-6 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-2 text-ui-12 ${
              on
                ? `bg-canvas font-medium shadow-sm ${option.warn ? "text-amber-500" : "text-fg"}`
                : "text-dim hover:text-fg"
            }`}
          >
            {option.icon}
            <span className="truncate">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
