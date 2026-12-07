import { useContext, useEffect, useState } from "react";
import {
  NO_PROJECT_ID,
  effortKey,
  type ApprovalLevel,
  type Project,
  type ProviderId,
  type ProviderInfo,
  type ProviderStatus,
  type Settings,
} from "../../shared/types";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { IS_REMOTE } from "../lib/platform";
import { useSlashCommands } from "../lib/slash-commands";
import { draftMessages } from "../messages/draft";
import { Composer } from "./Composer";
import { ApprovalSelect, ProviderModelPicker, useModels } from "./Controls";
import { EffortSelect } from "./EffortSelect";
import { ConfirmDialog } from "./ConfirmDialog";
import { useContextMenu } from "./ContextMenu";
import { AlertIcon, BranchIcon, FolderIcon, PlusIcon, XIcon } from "./Icons";
import { GitContext, GitControls } from "./GitControls";
import { InstallAgent } from "./InstallAgent";
import { OpenInMenu } from "./OpenInMenu";
import { Picker } from "./Picker";
import { TerminalButton } from "./TerminalPanel";
import { TopBar } from "./TopBar";
import { AgentUsageMeter, UsageMeter, useAgentUsage, useFlixaUsage } from "./UsageMeter";

interface DraftViewProps {
  project: Project;
  settings: Settings;
  providers: ProviderInfo[];
  /** Bumped when a provider's sign-in or configuration changes. */
  providersVersion: number;
  /** The project's folders were changed here; the caller reloads its projects. */
  onProjectChange: (project: Project) => void;
  onCreated: (threadId: string) => void;
  onOpenSettings: () => void;
  onError: (error: unknown) => void;
}

const WORKTREE_KEY = "flixa.draft.worktree";

type DraftMessageKey = keyof typeof draftMessages.en;

/** Where a new thread can work: the keys of each choice's name and of what it means. */
const WORKSPACE_OPTIONS: ReadonlyArray<{
  value: "project" | "worktree";
  label: DraftMessageKey;
  description: DraftMessageKey;
}> = [
  { value: "project", label: "workspaceProject", description: "workspaceProjectDetail" },
  { value: "worktree", label: "workspaceWorktree", description: "workspaceWorktreeDetail" },
];

/** The projects whose new threads start in a worktree of their own, as last chosen. */
function loadWorktreeChoice(projectId: string): boolean {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(WORKTREE_KEY) ?? "[]");
    return Array.isArray(saved) && saved.includes(projectId);
  } catch {
    return false;
  }
}

function saveWorktreeChoice(projectId: string, on: boolean): void {
  let saved: string[] = [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(WORKTREE_KEY) ?? "[]");
    saved = Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    // Start over from an empty list.
  }
  const next = saved.filter((id) => id !== projectId);
  localStorage.setItem(WORKTREE_KEY, JSON.stringify(on ? [...next, projectId] : next));
}

/** A new thread before its first message: pick the provider, model, and approval mode. */
export function DraftView({
  project,
  settings,
  providers: allProviders,
  providersVersion,
  onProjectChange,
  onCreated,
  onOpenSettings,
  onError,
}: DraftViewProps) {
  const t = useMessages(draftMessages);
  const noProject = project.id === NO_PROJECT_ID;
  const openMenu = useContextMenu();
  const extraPaths = project.extraPaths ?? [];
  /** The additional folder asked to become the main one, until the dialog is answered. */
  const [newMain, setNewMain] = useState<string | null>(null);
  /** Save the additional folders in a new order or with one taken out. */
  const setFolders = (extras: string[]) => {
    void api
      .setProjectFolders(project.id, [project.path, ...extras])
      .then(onProjectChange, onError);
  };
  const [picked, setProvider] = useState<ProviderId>(settings.defaultProvider);
  // Providers turned off in Settings are left out, except the one this draft already uses.
  const providers = allProviders.filter(
    (candidate) => candidate.id === picked || !settings.hiddenProviders.includes(candidate.id),
  );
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
  const git = useContext(GitContext);
  /** A worktree needs a repository with a commit to start from. */
  const canWorktree = !noProject && git.status?.isRepo === true;
  const [worktreeChosen, setWorktreeChosen] = useState(() => loadWorktreeChoice(project.id));
  const worktree = canWorktree && worktreeChosen;
  const [status, setStatus] = useState<{ provider: ProviderId; status: ProviderStatus } | null>(
    null,
  );
  const { models, loading } = useModels(provider, providersVersion, project.id);
  const usage = useFlixaUsage(provider === "flixa", providersVersion);
  const agentUsage = useAgentUsage(provider, providersVersion);

  const savedModel = pickedModel[provider];
  const model =
    savedModel && (loading || models.some((option) => option.id === savedModel))
      ? savedModel
      : (models[0]?.id ?? savedModel ?? "");
  const modelOption = models.find((option) => option.id === model);
  // The effort last picked for this model, while the model still offers it.
  const rememberedEffort = settings.defaultEfforts[effortKey(provider, model)];
  const shownEffort =
    effort ??
    (rememberedEffort && modelOption?.efforts?.includes(rememberedEffort)
      ? rememberedEffort
      : undefined);

  /** Picks are saved as they are made, so leaving this view does not lose them. */
  const remember = (patch: Partial<Settings>) => {
    api.updateSettings(patch).catch(onError);
  };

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

  const commands = useSlashCommands(provider, project.id, providersVersion);
  const providerStatus = status?.provider === provider ? status.status : null;
  const blocked = providerStatus !== null && providerStatus.state !== "ready";

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {newMain ? (
        <ConfirmDialog
          title={t("changeMainTitle")}
          confirmLabel={t("changeMainConfirm")}
          onClose={() => setNewMain(null)}
          onConfirm={() =>
            api
              .setProjectFolders(project.id, [
                newMain,
                project.path,
                ...extraPaths.filter((path) => path !== newMain),
              ])
              .then(onProjectChange, onError)
          }
        >
          <span className="block font-mono text-ui-12 break-all">{newMain}</span>
          <span className="mt-2 block">{t("changeMainDetail")}</span>
        </ConfirmDialog>
      ) : null}
      <TopBar
        actions={
          <>
            <UsageMeter usage={usage} />
            <AgentUsageMeter usage={agentUsage} label={providerLabel} />
            <GitControls />
            {IS_REMOTE ? null : <TerminalButton />}
            {IS_REMOTE ? null : <OpenInMenu project={project} onError={onError} />}
          </>
        }
      >
        <h1 className="text-ui-13 font-medium">{t("newThread")}</h1>
      </TopBar>

      <div className="scroll-centered flex min-h-0 flex-1 flex-col justify-center overflow-y-auto pb-[8vh]">
        <div className="mx-auto flex w-full max-w-(--chat-width) flex-col items-center gap-3 px-6 pb-6 text-center">
          <h2 className="text-ui-26 leading-tight font-semibold tracking-tight text-balance">
            {noProject ? t("headingNoProject") : t("headingProject", { project: project.name })}
          </h2>
          {noProject ? (
            <span className="max-w-full text-ui-12 text-dim">{t("noProjectFolder")}</span>
          ) : (
            <ul
              aria-label={t("folders")}
              // A project's folders are changed on the computer, not from a paired device.
              className="remote-hidden flex max-w-full flex-wrap items-center justify-center gap-1.5"
            >
              <li
                className="flex h-6 max-w-full items-center gap-1.5 rounded-md bg-hover px-2 text-ui-12 text-dim"
                data-tooltip={t("mainFolderHint", { path: project.path })}
              >
                <FolderIcon className="h-3.5 w-3.5" />
                <span className="truncate font-mono text-ui-11.5">{project.path}</span>
              </li>
              {extraPaths.map((path, index) => (
                <li
                  key={path}
                  onContextMenu={(event) =>
                    openMenu(event, [
                      { label: t("makeMainFolder"), onSelect: () => setNewMain(path) },
                      {
                        label: t("moveEarlier"),
                        disabled: index === 0,
                        onSelect: () => setFolders(moved(extraPaths, index, -1)),
                      },
                      {
                        label: t("moveLater"),
                        disabled: index === extraPaths.length - 1,
                        onSelect: () => setFolders(moved(extraPaths, index, 1)),
                      },
                      {
                        label: t("removeFromProject"),
                        separated: true,
                        onSelect: () =>
                          setFolders(extraPaths.filter((candidate) => candidate !== path)),
                      },
                    ])
                  }
                  className="flex h-6 max-w-full items-center gap-1 rounded-md bg-hover pr-0.5 pl-2 text-ui-12 text-dim"
                  data-tooltip={t("extraFolderHint", { path })}
                >
                  <FolderIcon className="h-3.5 w-3.5" />
                  <span className="truncate font-mono text-ui-11.5">{path}</span>
                  <button
                    type="button"
                    aria-label={t("removeFolder", { path })}
                    data-tooltip={t("removeFolderHint")}
                    onClick={() => setFolders(extraPaths.filter((candidate) => candidate !== path))}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-line-strong hover:text-fg"
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  data-tooltip={t("addFolderHint")}
                  onClick={() =>
                    void api.addProjectFolders(project.id).then((updated) => {
                      if (updated) onProjectChange(updated);
                    }, onError)
                  }
                  className="flex h-6 items-center gap-1 rounded-md border border-dashed border-line-strong px-2 text-ui-12 text-dim hover:bg-hover hover:text-fg"
                >
                  <PlusIcon className="h-3 w-3" />
                  {t("addFolder")}
                </button>
              </li>
            </ul>
          )}
          {blocked ? (
            <div className="mt-1 flex items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/8 py-2 pr-2 pl-3 text-left text-ui-13">
              <AlertIcon className="h-4 w-4 text-amber-500" />
              <span className="min-w-0 flex-1">
                {providerStatus.detail ?? t("providerNotReady", { provider: providerLabel })}
              </span>
              <span className="remote-hidden contents">
                <InstallAgent
                  compact
                  provider={provider}
                  label={providerLabel}
                  status={providerStatus}
                  onError={onError}
                />
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="h-7 shrink-0 rounded-md border border-line-strong px-2.5 text-ui-12 hover:bg-hover"
                >
                  {t("openSettings")}
                </button>
              </span>
            </div>
          ) : null}
        </div>

        <Composer
          running={false}
          disabled={blocked || !model}
          autoFocus
          draftKey={`project:${project.id}`}
          placeholder={t("describeTask", { provider: providerLabel })}
          projectId={project.id}
          commands={commands}
          onSend={async (text, images) => {
            try {
              const thread = await api.createThread({
                projectId: project.id,
                provider,
                model,
                approval,
                effort: shownEffort ?? modelOption?.defaultEffort,
                ...(worktree ? { worktree: { hint: text } } : {}),
              });
              await api.sendMessage(thread.id, text, images);
              onCreated(thread.id);
            } catch (error) {
              onError(error);
              throw error;
            }
          }}
        >
          <ProviderModelPicker
            providers={providers}
            provider={provider}
            model={model}
            models={models}
            loading={loading}
            plan={usage?.plan}
            projectId={project.id}
            version={providersVersion}
            onPick={(nextProvider, nextModel) => {
              setProvider(nextProvider);
              setEffort(undefined);
              if (nextModel === null) {
                remember({ defaultProvider: nextProvider });
                return;
              }
              setPickedModel((previous) => ({ ...previous, [nextProvider]: nextModel }));
              remember({
                defaultProvider: nextProvider,
                defaultModels: { ...settings.defaultModels, [nextProvider]: nextModel },
              });
            }}
          />
          <EffortSelect
            model={modelOption}
            value={shownEffort}
            onChange={(next) => {
              setEffort(next);
              const defaultEfforts = { ...settings.defaultEfforts };
              if (next) {
                defaultEfforts[effortKey(provider, model)] = next;
              } else {
                delete defaultEfforts[effortKey(provider, model)];
              }
              remember({ defaultEfforts });
            }}
          />
          {IS_REMOTE && !settings.remoteAccess.allowApprovalChanges ? null : (
            <ApprovalSelect
              value={approval}
              onChange={(next) => {
                setApproval(next);
                remember({ defaultApproval: next });
              }}
            />
          )}
          {canWorktree ? (
            <Picker
              label={t("workspace")}
              icon={<BranchIcon className="h-3.5 w-3.5" />}
              value={worktree ? "worktree" : "project"}
              options={WORKSPACE_OPTIONS.map((option) => ({
                value: option.value,
                label: t(option.label),
                description: t(option.description),
              }))}
              onChange={(next) => {
                setWorktreeChosen(next === "worktree");
                saveWorktreeChoice(project.id, next === "worktree");
              }}
            />
          ) : null}
        </Composer>
      </div>
    </div>
  );
}

/** `items` with the one at `index` one place earlier (`-1`) or later (`1`). */
function moved<T>(items: readonly T[], index: number, direction: 1 | -1): T[] {
  const next = [...items];
  const target = index + direction;
  if (target < 0 || target >= next.length) {
    return next;
  }
  [next[index], next[target]] = [next[target] as T, next[index] as T];
  return next;
}
