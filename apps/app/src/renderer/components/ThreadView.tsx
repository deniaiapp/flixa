import { useContext, useMemo, useState } from "react";
import {
  baseProviderId,
  carriesConversation,
  isApiProvider,
  NO_PROJECT_ID,
  projectFolders,
  type Project,
  type ProviderInfo,
  type ProviderKind,
  type Thread,
} from "../../shared/types";
import { api } from "../lib/api";
import { useSlashCommands } from "../lib/slash-commands";
import { threadContext } from "../lib/context";
import { useMessages } from "../lib/i18n";
import { IS_REMOTE } from "../lib/platform";
import { SettingsContext, useProviderLabel } from "../lib/settings";
import { useLastValue, usePresence } from "../lib/use-presence";
import { isThreadRunning } from "../lib/thread-state";
import { composerMessages } from "../messages/composer";
import { threadMessages } from "../messages/thread";
import { Composer } from "./Composer";
import { ContextMeter } from "./ContextMeter";
import { useContextMenu } from "./ContextMenu";
import { useModels } from "./Controls";
import {
  ChatIcon,
  ArrowUpIcon,
  BranchIcon,
  ClockIcon,
  FolderIcon,
  SpinnerIcon,
  StopIcon,
  XIcon,
} from "./Icons";
import { MessageList } from "./Messages";
import { GitContext, GitControls } from "./GitControls";
import { RewindDialog } from "./RewindDialog";
import { RunSettings } from "./RunSettings";
import { OpenInMenu } from "./OpenInMenu";
import { TerminalButton } from "./TerminalPanel";
import { ProviderLogo } from "./ProviderLogo";
import { iconButtonClass, TopBar } from "./TopBar";
import { AgentUsageMeter, UsageMeter, useAgentUsage, useFlixaUsage } from "./UsageMeter";

interface ThreadViewProps {
  thread: Thread;
  project: Project | undefined;
  providers: ProviderInfo[];
  /** Changes when a provider's sign-in or list of models may have changed. */
  providersVersion: unknown;
  onThreadChange: (thread: Thread) => void;
  onError: (message: unknown) => void;
  /** Set in the pane beside the main one: closes it. */
  onCloseSplit?: () => void;
}

export function ThreadView({
  thread,
  project,
  providers: allProviders,
  providersVersion,
  onThreadChange,
  onError,
  onCloseSplit,
}: ThreadViewProps) {
  const t = useMessages(threadMessages);
  const tComposer = useMessages(composerMessages);
  const settings = useContext(SettingsContext);
  const providerLabel = useProviderLabel()(thread.provider, thread.providerLabel);
  const openMenu = useContextMenu();
  // Providers turned off in Settings are left out, except the one this thread uses.
  const providers = allProviders.filter(
    (candidate) =>
      candidate.id === thread.provider || !settings.hiddenProviders.includes(candidate.id),
  );
  /** The provider the thread was just changed to, until the next message is sent. */
  const [switched, setSwitched] = useState<{ threadId: string; label: string } | null>(null);
  const switchNotice = switched?.threadId === thread.id ? switched : null;
  const running = isThreadRunning(thread);
  // Claude Code reports the effort it used in each run, which becomes the default shown,
  // so its list reloads when a run starts or ends.
  const { models, loading } = useModels(
    thread.provider,
    baseProviderId(thread.provider) === "claude-code" ? running : 0,
    thread.projectId,
  );
  // Reloaded when a run starts or ends, so the meter follows what the thread spends.
  const commands = useSlashCommands(thread.provider, thread.projectId, providersVersion);
  const usage = useFlixaUsage(thread.provider === "flixa", `${thread.id}:${running}`);
  const agentUsage = useAgentUsage(thread.provider, `${thread.id}:${running}`);
  const modelOption = models.find((model) => model.id === thread.model);

  const update = (input: Parameters<typeof api.updateThread>[1]) => {
    api.updateThread(thread.id, input).then(onThreadChange, onError);
  };
  const [title, setTitle] = useState<string | null>(null);
  const commitTitle = () => {
    const next = title?.trim();
    if (next && next !== thread.title) {
      update({ title: next });
    }
    setTitle(null);
  };
  const history = useMemo(
    () =>
      thread.messages.flatMap((message) =>
        message.role === "user" && message.text ? [message.text] : [],
      ),
    [thread.messages],
  );
  const queued = thread.queued ?? [];
  const backgroundTasks = thread.backgroundTasks ?? [];
  /** A queued message can go into the turn in progress, not only after it. */
  const steers = providers.find((provider) => provider.id === thread.provider)?.steers ?? false;

  const git = useContext(GitContext);
  /** The user message a rewind was asked for, until the dialog is answered. */
  const [rewindId, setRewindId] = useState<string | null>(null);
  /** Bumped to remount the composer with the rewound message's text as its draft. */
  const [composerVersion, setComposerVersion] = useState(0);
  const [restored, setRestored] = useState<{
    threadId: string;
    count: number;
    undoTree: string | null;
  } | null>(null);
  const rewindIndex = thread.messages.findIndex(
    (message) => message.role === "user" && message.id === rewindId,
  );
  const rewindMessage = thread.messages[rewindIndex];
  const rewindReply = thread.messages[rewindIndex + 1];
  const providerKind: ProviderKind =
    thread.provider === "flixa" ? "flixa" : isApiProvider(thread.provider) ? "api" : "agent";

  // What the dialog shows, kept while it plays its way out: after a rewind the message it is
  // about is gone.
  const rewinding =
    rewindMessage?.role === "user"
      ? {
          preview: rewindMessage.text,
          removedCount: thread.messages.length - rewindIndex,
          canRestoreFiles:
            rewindReply?.role === "assistant" && Boolean(rewindReply.checkpoint?.before),
        }
      : null;
  const rewindDialog = usePresence(rewinding !== null);
  const shownRewind = useLastValue(rewinding);

  const rewind = async (restoreFiles: boolean) => {
    if (!rewindId) {
      return;
    }
    try {
      const outcome = await api.rewindThread(thread.id, rewindId, restoreFiles);
      // The composer reads its draft when it mounts.
      if (outcome.text) {
        localStorage.setItem(`flixa.draft.thread:${thread.id}`, outcome.text);
      }
      setComposerVersion((value) => value + 1);
      setRestored(
        outcome.filesChanged === null
          ? null
          : { threadId: thread.id, count: outcome.filesChanged, undoTree: outcome.undoTree },
      );
      onThreadChange(outcome.thread);
      git.refresh();
    } catch (error) {
      onError(error);
    } finally {
      setRewindId(null);
    }
  };

  const undoRestore = async (tree: string) => {
    try {
      await api.restoreFiles(thread.projectId, tree, thread.id);
      setRestored(null);
    } catch (error) {
      onError(error);
    } finally {
      git.refresh();
    }
  };
  const restoreNotice = restored?.threadId === thread.id ? restored : null;

  return (
    <div className="relative flex h-full min-w-0 flex-1 flex-col">
      {rewindDialog.mounted && shownRewind ? (
        <RewindDialog
          {...shownRewind}
          closing={rewindDialog.closing}
          providerLabel={providerLabel}
          providerKind={providerKind}
          carriesConversation={carriesConversation(thread.provider)}
          onCancel={() => setRewindId(null)}
          onConfirm={rewind}
        />
      ) : null}
      <TopBar
        secondary={onCloseSplit !== undefined}
        actions={
          <>
            <UsageMeter read={usage} />
            <AgentUsageMeter read={agentUsage} provider={thread.provider} label={providerLabel} />
            <GitControls />
            {/* The terminal belongs to the main pane, like the changes panel. */}
            {project && !onCloseSplit && !IS_REMOTE ? <TerminalButton /> : null}
            {project && !IS_REMOTE ? <OpenInMenu project={project} onError={onError} /> : null}
            {onCloseSplit ? (
              <button
                type="button"
                aria-label={t("closePane")}
                data-tooltip={t("closePane")}
                onClick={onCloseSplit}
                className={iconButtonClass}
              >
                <XIcon className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </>
        }
      >
        {title === null ? (
          <h1
            className="no-drag min-w-0 truncate text-ui-13 font-medium"
            data-tooltip={t("renameHint")}
            onDoubleClick={() => setTitle(thread.title)}
            onContextMenu={(event) =>
              openMenu(event, [{ label: t("rename"), onSelect: () => setTitle(thread.title) }])
            }
          >
            {thread.title}
          </h1>
        ) : (
          <input
            autoFocus
            value={title}
            aria-label={t("threadTitle")}
            maxLength={120}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={commitTitle}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return;
              }
              if (event.key === "Enter") {
                commitTitle();
              } else if (event.key === "Escape") {
                setTitle(null);
              }
            }}
            className="h-6 min-w-0 flex-1 rounded border border-line-strong bg-canvas px-1.5 text-ui-13 font-medium"
          />
        )}
        <span
          className="flex h-5 min-w-0 shrink items-center gap-1 rounded-md bg-hover px-1.5 text-ui-11 text-dim @max-[26rem]/topbar:hidden"
          data-tooltip={project && project.path ? projectFolders(project).join("\n") : undefined}
        >
          {project?.id === NO_PROJECT_ID ? (
            <ChatIcon className="h-3 w-3" />
          ) : (
            <FolderIcon className="h-3 w-3" />
          )}
          <span className="truncate">
            {project
              ? project.id === NO_PROJECT_ID
                ? t("noProject")
                : project.name
              : t("projectRemoved")}
          </span>
          {project?.extraPaths?.length ? (
            <span className="shrink-0 text-faint">+{project.extraPaths.length}</span>
          ) : null}
        </span>
        {thread.worktree ? (
          // An icon only: the message box's menu sets where a new thread works, this says
          // where this one does.
          <span
            role="img"
            aria-label={t("worktree")}
            className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-line px-[3px] text-dim"
            data-tooltip={
              thread.worktree.baseBranch
                ? t("worktreeHintFrom", {
                    branch: thread.worktree.branch,
                    base: thread.worktree.baseBranch,
                    path: thread.worktree.path,
                  })
                : t("worktreeHint", {
                    branch: thread.worktree.branch,
                    path: thread.worktree.path,
                  })
            }
          >
            <BranchIcon className="h-3 w-3" />
          </span>
        ) : null}
        <span
          role="img"
          aria-label={providerLabel}
          data-tooltip={providerLabel}
          className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-line px-[3px] text-dim"
        >
          <ProviderLogo id={thread.provider} className="h-3 w-3" />
        </span>
      </TopBar>

      {thread.messages.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-ui-13 text-faint">
          {t("sendToStart")}
        </div>
      ) : (
        <MessageList
          threadId={thread.id}
          messages={thread.messages}
          // Rewinding changes the project's files: on the computer only.
          onRewind={running || IS_REMOTE ? undefined : setRewindId}
        />
      )}

      <Composer
        key={`${thread.id}:${composerVersion}`}
        running={running}
        autoFocus
        draftKey={`thread:${thread.id}`}
        history={history}
        queueWhileRunning
        above={
          <>
            {switchNotice && thread.messages.length > 0 ? (
              <div
                role="status"
                className="mb-2 flex items-center gap-2 rounded-xl border border-line bg-raised py-1.5 pr-1.5 pl-3 text-ui-12 text-dim"
              >
                <span className="min-w-0 flex-1">
                  {carriesConversation(thread.provider)
                    ? t("continuingWithConversation", { provider: switchNotice.label })
                    : t("continuingNewSession", { provider: switchNotice.label })}
                </span>
                <button
                  type="button"
                  aria-label={t("dismiss")}
                  onClick={() => setSwitched(null)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                >
                  <XIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}
            {restoreNotice ? (
              <div
                role="status"
                className="mb-2 flex items-center gap-2 rounded-xl border border-line bg-raised py-1.5 pr-1.5 pl-3 text-ui-13"
              >
                <span className="min-w-0 flex-1 text-dim">
                  {restoreNotice.count === 0
                    ? t("filesAlreadyMatched")
                    : t.plural("filesRestored", restoreNotice.count)}
                </span>
                {restoreNotice.undoTree ? (
                  <button
                    type="button"
                    onClick={() => void undoRestore(restoreNotice.undoTree ?? "")}
                    className="h-7 shrink-0 rounded-md border border-line-strong px-2.5 text-ui-12 hover:bg-hover"
                  >
                    {t("undo")}
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={t("dismiss")}
                  onClick={() => setRestored(null)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                >
                  <XIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : null}
            {backgroundTasks.length > 0 ? (
              <ul
                aria-label={t("backgroundTasks")}
                className="mb-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised text-ui-13"
              >
                {backgroundTasks.map((task) => (
                  <li key={task.id} className="flex h-9 items-center gap-2.5 pr-1.5 pl-3">
                    <SpinnerIcon className="h-3.5 w-3.5 text-faint" />
                    <span
                      className={`min-w-0 flex-1 truncate ${task.kind === "shell" ? "font-mono text-ui-12" : ""}`}
                      data-tooltip={task.title}
                    >
                      {task.title}
                    </span>
                    {task.detail ? (
                      <span
                        className="max-w-[40%] min-w-0 truncate text-ui-11 text-faint"
                        data-tooltip={task.detail}
                      >
                        {task.detail}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-ui-11 text-faint">
                      {task.kind === "shell"
                        ? t("backgroundCommand")
                        : task.kind === "agent"
                          ? t("backgroundAgent")
                          : t("backgroundTask")}
                    </span>
                    <button
                      type="button"
                      aria-label={t("stopBackgroundTask")}
                      data-tooltip={tComposer("stop")}
                      onClick={() => void api.stopBackgroundTask(thread.id, task.id).catch(onError)}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                    >
                      <StopIcon className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {queued.length > 0 ? (
              <ul
                aria-label={t("queuedMessages")}
                className="mb-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised text-ui-13"
              >
                {queued.map((message) => (
                  <li key={message.id} className="flex h-9 items-center gap-2.5 pr-1.5 pl-3">
                    <ClockIcon className="h-3.5 w-3.5 text-faint" />
                    <span className="min-w-0 flex-1 truncate" data-tooltip={message.text}>
                      {message.text || t.plural("images", message.images?.length ?? 0)}
                    </span>
                    {message.text && message.images?.length ? (
                      <span className="shrink-0 text-ui-11 text-faint">
                        {t.plural("moreImages", message.images.length)}
                      </span>
                    ) : null}
                    <span className="shrink-0 text-ui-11 text-faint">
                      {message.steering ? t("sending") : running ? t("queued") : t("waiting")}
                    </span>
                    {message.steering || (running && !steers) ? null : (
                      <button
                        type="button"
                        aria-label={running ? t("sendNowIntoTurn") : t("sendNow")}
                        data-tooltip={running ? t("sendNowHint") : t("sendNow")}
                        onClick={() =>
                          void api.sendQueuedMessage(thread.id, message.id).catch(onError)
                        }
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                      >
                        <ArrowUpIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {message.steering ? null : (
                      <button
                        type="button"
                        aria-label={t("removeFromQueue")}
                        data-tooltip={t("removeFromQueue")}
                        onClick={() =>
                          void api.removeQueuedMessage(thread.id, message.id).catch(onError)
                        }
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                      >
                        <XIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        }
        placeholder={running ? t("queueFollowUp") : t("askFollowUp")}
        projectId={thread.projectId}
        worktreeThreadId={thread.worktree ? thread.id : undefined}
        commands={commands}
        onSend={async (text, images) => {
          try {
            await api.sendMessage(thread.id, text, images);
            setSwitched(null);
          } catch (error) {
            onError(error);
            throw error;
          }
        }}
        onStop={() => void api.stopRun(thread.id).catch(onError)}
      >
        <RunSettings
          providers={providers}
          provider={thread.provider}
          model={thread.model}
          models={models}
          loading={loading}
          plan={usage.usage?.plan}
          projectId={thread.projectId}
          version={providersVersion}
          onPick={(provider, model) => {
            // A provider that lists no models has nothing to continue with.
            if (model === null) {
              return;
            }
            if (provider === thread.provider) {
              update({
                model,
                // The new model starts at its own default effort.
                effort: models.find((option) => option.id === model)?.defaultEffort ?? null,
              });
              return;
            }
            // Another provider takes the thread over; its model starts at its default effort.
            api.updateThread(thread.id, { provider, model, effort: null }).then((updated) => {
              onThreadChange(updated);
              setSwitched({
                threadId: updated.id,
                label: updated.providerLabel ?? updated.provider,
              });
            }, onError);
          }}
          modelOption={modelOption}
          effort={thread.effort}
          onEffortChange={(effort) => update({ effort: effort ?? null })}
          approval={
            IS_REMOTE && !settings.remoteAccess.allowApprovalChanges
              ? undefined
              : { value: thread.approval, onChange: (approval) => update({ approval }) }
          }
        />
        <ContextMeter context={threadContext(thread, modelOption)} providerKind={providerKind} />
      </Composer>
    </div>
  );
}
