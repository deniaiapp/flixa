import { useEffect, useState } from "react";
import type {
  ApprovalLevel,
  Project,
  ProviderId,
  ProviderInfo,
  ProviderStatus,
  Settings,
} from "../../shared/types";
import { api } from "../lib/api";
import { Composer } from "./Composer";
import { ApprovalSelect, ModelSelect, ProviderSelect, useModels } from "./Controls";
import { EffortSelect } from "./EffortSelect";
import { AlertIcon, FolderIcon } from "./Icons";
import { GitControls } from "./GitControls";
import { OpenInMenu } from "./OpenInMenu";
import { TopBar } from "./TopBar";
import { UsageMeter, useFlixaUsage } from "./UsageMeter";

interface DraftViewProps {
  project: Project;
  settings: Settings;
  providers: ProviderInfo[];
  /** Bumped when a provider's sign-in or configuration changes. */
  providersVersion: number;
  onCreated: (threadId: string) => void;
  onOpenSettings: () => void;
  onError: (error: unknown) => void;
}

/** A new thread before its first message: pick the provider, model, and approval mode. */
export function DraftView({
  project,
  settings,
  providers,
  providersVersion,
  onCreated,
  onOpenSettings,
  onError,
}: DraftViewProps) {
  const [picked, setProvider] = useState<ProviderId>(settings.defaultProvider);
  // A default that no longer exists (a removed ACP agent) falls back to Flixa.
  const provider =
    providers.length === 0 || providers.some((candidate) => candidate.id === picked)
      ? picked
      : "flixa";
  const providerLabel = providers.find((candidate) => candidate.id === provider)?.label ?? provider;
  const [pickedModel, setPickedModel] = useState<Partial<Record<ProviderId, string>>>(
    settings.defaultModels,
  );
  const [approval, setApproval] = useState<ApprovalLevel>(settings.defaultApproval);
  const [effort, setEffort] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<{ provider: ProviderId; status: ProviderStatus } | null>(
    null,
  );
  const { models, loading } = useModels(provider, providersVersion, project.id);
  const usage = useFlixaUsage(provider === "flixa", providersVersion);

  const savedModel = pickedModel[provider];
  const model =
    savedModel && (loading || models.some((option) => option.id === savedModel))
      ? savedModel
      : (models[0]?.id ?? savedModel ?? "");
  const modelOption = models.find((option) => option.id === model);

  useEffect(() => {
    let cancelled = false;
    api.providerStatus(provider).then(
      (next) => {
        if (!cancelled) setStatus({ provider, status: next });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [provider, providersVersion]);

  const providerStatus = status?.provider === provider ? status.status : null;
  const blocked = providerStatus !== null && providerStatus.state !== "ready";

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar
        actions={
          <>
            <UsageMeter usage={usage} />
            <GitControls />
            <OpenInMenu projectId={project.id} onError={onError} />
          </>
        }
      >
        <h1 className="text-[13px] font-medium">New thread</h1>
      </TopBar>

      <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto pb-[8vh]">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-3 px-6 pb-6 text-center">
          <h2 className="text-[26px] leading-tight font-semibold tracking-tight text-balance">
            What should we build in {project.name}?
          </h2>
          <span
            className="flex h-6 max-w-full items-center gap-1.5 rounded-md bg-hover px-2 text-[12px] text-dim"
            title={project.path}
          >
            <FolderIcon className="h-3.5 w-3.5" />
            <span className="truncate font-mono text-[11.5px]">{project.path}</span>
          </span>
          {blocked ? (
            <div className="mt-1 flex items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/8 py-2 pr-2 pl-3 text-left text-[13px]">
              <AlertIcon className="h-4 w-4 text-amber-500" />
              <span className="min-w-0 flex-1">
                {providerStatus.detail ?? `${providerLabel} is not ready.`}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="h-7 shrink-0 rounded-md border border-line-strong px-2.5 text-[12px] hover:bg-hover"
              >
                Open settings
              </button>
            </div>
          ) : null}
        </div>

        <Composer
          running={false}
          disabled={blocked || !model}
          autoFocus
          draftKey={`project:${project.id}`}
          placeholder={`Describe a task for ${providerLabel}…`}
          projectId={project.id}
          onSend={async (text, images) => {
            try {
              const thread = await api.createThread({
                projectId: project.id,
                provider,
                model,
                approval,
                effort: effort ?? modelOption?.defaultEffort,
              });
              await api.sendMessage(thread.id, text, images);
              onCreated(thread.id);
            } catch (error) {
              onError(error);
              throw error;
            }
          }}
        >
          <ProviderSelect
            providers={providers}
            value={provider}
            onChange={(next) => {
              setProvider(next);
              setEffort(undefined);
            }}
          />
          <ModelSelect
            models={models}
            loading={loading}
            value={model}
            plan={usage?.plan}
            onChange={(next) => {
              setPickedModel((previous) => ({ ...previous, [provider]: next }));
              setEffort(undefined);
            }}
          />
          <EffortSelect model={modelOption} value={effort} onChange={setEffort} />
          <ApprovalSelect value={approval} onChange={setApproval} />
        </Composer>
        <p className="text-center text-[11.5px] text-faint">
          The provider is fixed once the thread starts. Model and approval can change later.
        </p>
      </div>
    </div>
  );
}
