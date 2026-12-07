import { useContext, useEffect, useMemo, useState } from "react";
import {
  MAX_PULL_REQUEST_BODY,
  MAX_PULL_REQUEST_TITLE,
  type DiffResult,
  type DiffSource,
  type Thread,
} from "../../shared/types";
import type { Translator } from "../lib/i18n";
import { useMessages } from "../lib/i18n";
import { diffMessages } from "../messages/diff";
import { api, describeError } from "../lib/api";
import { diffTotals, parseDiff, type DiffFile } from "../lib/diff";
import { GitContext } from "./GitControls";
import {
  AlertIcon,
  ChevronRightIcon,
  PlusIcon,
  PullRequestIcon,
  RefreshIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons";
import { Picker, type PickerOption } from "./Picker";
import { PullRequestList, PullRequestView } from "./PullRequests";
import { iconButtonClass } from "./TopBar";

const UNCOMMITTED = "uncommitted";
/** Files longer than this start collapsed, so a huge change does not stall the panel. */
const AUTO_COLLAPSE_LINES = 400;

const STATUS_MARK: Record<DiffFile["status"], { letter: string; className: string }> = {
  added: { letter: "A", className: "text-emerald-500" },
  deleted: { letter: "D", className: "text-red-500" },
  modified: { letter: "M", className: "text-amber-500" },
  renamed: { letter: "R", className: "text-sky-500" },
};

function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="shrink-0 font-mono text-ui-11 tabular-nums">
      <span className="text-emerald-500">+{additions}</span>{" "}
      <span className="text-red-500">−{deletions}</span>
    </span>
  );
}

function lineCount(file: DiffFile): number {
  return file.hunks.reduce((total, hunk) => total + hunk.lines.length, 0);
}

function FileDiff({ file }: { file: DiffFile }) {
  const t = useMessages(diffMessages);
  const [open, setOpen] = useState(() => lineCount(file) <= AUTO_COLLAPSE_LINES);
  const mark = STATUS_MARK[file.status];
  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        data-tooltip={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        className="flex h-8 w-full items-center gap-2 bg-raised px-2.5 text-left hover:bg-hover"
      >
        <ChevronRightIcon
          className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className={`w-3 shrink-0 text-center font-mono text-ui-11 ${mark.className}`}>
          {mark.letter}
        </span>
        {/* Truncated at the start, so the file name stays visible. */}
        <span className="min-w-0 flex-1 truncate font-mono text-ui-12 [direction:rtl] text-left">
          <bdi>{file.path}</bdi>
        </span>
        <Counts additions={file.additions} deletions={file.deletions} />
      </button>
      {open ? (
        file.binary ? (
          <p className="border-t border-line px-3 py-2 text-ui-12 text-faint">{t("binaryFile")}</p>
        ) : file.hunks.length === 0 ? (
          <p className="border-t border-line px-3 py-2 text-ui-12 text-faint">
            {file.status === "renamed" ? t("renamedUnchanged") : t("noTextChanges")}
          </p>
        ) : (
          <div className="code-text overflow-x-auto border-t border-line bg-canvas font-mono leading-[1.55]">
            <table className="w-max min-w-full border-collapse">
              <tbody>
                {file.hunks.map((_hunk, hunkIndex) => (
                  <HunkRows key={hunkIndex} file={file} hunkIndex={hunkIndex} />
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </section>
  );
}

function HunkRows({ file, hunkIndex }: { file: DiffFile; hunkIndex: number }) {
  const hunk = file.hunks[hunkIndex];
  if (!hunk) {
    return null;
  }
  return (
    <>
      <tr className="bg-raised text-faint">
        <td colSpan={3} className="truncate px-3 py-0.5 text-ui-11">
          {hunk.header}
        </td>
      </tr>
      {hunk.lines.map((line, index) => (
        <tr
          key={index}
          className={
            line.kind === "add"
              ? "bg-emerald-500/12"
              : line.kind === "del"
                ? "bg-red-500/12"
                : undefined
          }
        >
          <td className="w-10 min-w-10 pr-1.5 text-right text-faint tabular-nums select-none">
            {line.oldNumber ?? ""}
          </td>
          <td className="w-10 min-w-10 pr-2 text-right text-faint tabular-nums select-none">
            {line.newNumber ?? ""}
          </td>
          <td className="pr-4 whitespace-pre">
            <span className="inline-block w-4 text-faint select-none">
              {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
            </span>
            {line.text}
          </td>
        </tr>
      ))}
    </>
  );
}

/** Turns of the thread that changed files, newest first, as picker options. */
function turnOptions(
  thread: Thread | null,
  t: Translator<keyof typeof diffMessages.en>,
): PickerOption<string>[] {
  if (!thread) {
    return [];
  }
  const options: PickerOption<string>[] = [];
  let turn = 0;
  let prompt = "";
  for (const message of thread.messages) {
    if (message.role === "user") {
      turn += 1;
      prompt = message.text;
      continue;
    }
    const { before, after } = message.checkpoint ?? {};
    if (before && after && before !== after) {
      options.push({
        value: message.id,
        label: t("turn", { number: turn }),
        description: prompt.split("\n")[0]?.slice(0, 80),
        group: t("groupThread"),
      });
    }
  }
  return options.toReversed();
}

interface DiffPanelProps {
  projectId: string;
  /** The open thread, for its per-turn changes. */
  thread: Thread | null;
  source: DiffSource;
  onSourceChange: (source: DiffSource) => void;
  /** Show the repository's pull requests to pick one, instead of a diff. */
  pullRequestsListed: boolean;
  onPullRequestsListedChange: (listed: boolean) => void;
  /** Bumped whenever the diff should be read again. */
  version: number;
  onClose: () => void;
}

type Loaded = { key: string; result: DiffResult } | { key: string; error: string };

/**
 * Side panel: what changed in the project folder, in one turn, or in a pull request, with
 * a commit box for the folder's own changes.
 */
export function DiffPanel(props: DiffPanelProps) {
  const { projectId, thread, source } = props;
  const listed = props.pullRequestsListed;
  const git = useContext(GitContext);
  const t = useMessages(diffMessages);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newBranch, setNewBranch] = useState<string | null>(null);
  /** The pull request being written, until it is created or the form is closed. */
  const [pullRequest, setPullRequest] = useState<{
    title: string;
    body: string;
    base: string;
    draft: boolean;
  } | null>(null);
  const threadId = git.threadId;

  const sourceValue =
    source.kind === "turn"
      ? source.messageId
      : source.kind === "pr"
        ? `pr:${source.number}`
        : UNCOMMITTED;
  const key = `${projectId}:${threadId ?? ""}:${sourceValue}`;
  const sourceJson = JSON.stringify(source);

  useEffect(() => {
    // The list of pull requests is in view; no diff is.
    if (listed) {
      return;
    }
    let cancelled = false;
    api.gitDiff(projectId, JSON.parse(sourceJson) as DiffSource, threadId).then(
      (result) => {
        if (!cancelled) setLoaded({ key, result });
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ key, error: describeError(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, threadId, key, sourceJson, props.version, listed]);

  // Keep showing the previous diff of the same source while it reloads.
  const current = loaded?.key === key ? loaded : null;
  const diffText = current && "result" in current ? current.result.diff : "";
  const files = useMemo(() => parseDiff(diffText), [diffText]);
  const totals = diffTotals(files);
  const options: PickerOption<string>[] = [
    { value: UNCOMMITTED, label: t("uncommitted"), group: t("groupProject") },
    ...turnOptions(thread, t),
    ...(source.kind === "pr"
      ? [
          {
            value: sourceValue,
            label: t("pullRequestNumber", { number: source.number }),
            group: t("groupGitHub"),
          },
        ]
      : []),
  ];

  const run = async (task: () => Promise<string | void>) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await task();
      if (result) setNotice(result);
    } catch (error) {
      git.onError(error);
    } finally {
      setBusy(false);
      git.refresh();
    }
  };

  const commit = () =>
    run(async () => {
      const summary = await api.gitCommit(projectId, message, threadId);
      setMessage("");
      return t("committed", { summary });
    });

  const createBranch = () =>
    run(async () => {
      const name = (newBranch ?? "").trim();
      if (!name) {
        return;
      }
      await api.gitCheckout(projectId, name, true, threadId);
      setNewBranch(null);
      return t("switchedToNewBranch", { name });
    });

  const branch = git.status?.branch ?? null;
  const uncommitted = git.status?.files.length ?? 0;
  const openPullRequestForm = () =>
    setPullRequest((open) =>
      open
        ? null
        : {
            title: thread?.title ?? "",
            body: "",
            // A thread's worktree began on the branch the project was on: merge back there.
            base: thread?.worktree?.baseBranch ?? "",
            draft: false,
          },
    );
  const createPullRequest = () =>
    run(async () => {
      if (!pullRequest) {
        return;
      }
      const base = pullRequest.base.trim();
      const created = await api.createPullRequest(
        projectId,
        {
          title: pullRequest.title,
          body: pullRequest.body,
          draft: pullRequest.draft,
          ...(base ? { base } : {}),
        },
        threadId,
      );
      setPullRequest(null);
      // Show it: its checks and its conversation are read from GitHub from here on.
      props.onSourceChange({ kind: "pr", number: created.number });
    });

  return (
    <aside
      aria-label={t("panel")}
      className="diff-panel flex h-full w-[42%] max-w-[760px] min-w-[340px] shrink-0 flex-col border-l border-line bg-canvas"
    >
      <header className="drag-region titlebar-inset flex h-11 shrink-0 items-center gap-1.5 border-b border-line pl-2">
        <div className="no-drag flex min-w-0 flex-1 items-center gap-2">
          {listed ? (
            <span className="px-1.5 text-ui-13 font-medium">{t("pullRequests")}</span>
          ) : (
            <Picker
              label={t("changesShown")}
              value={sourceValue}
              options={options}
              onChange={(value) => {
                if (value === sourceValue) {
                  return;
                }
                props.onSourceChange(
                  value === UNCOMMITTED || !thread
                    ? { kind: "uncommitted" }
                    : { kind: "turn", threadId: thread.id, messageId: value },
                );
              }}
            />
          )}
          {!listed && files.length > 0 ? (
            <span className="flex min-w-0 items-center gap-2 text-ui-11.5 text-faint">
              <span className="truncate">{t.plural("files", files.length)}</span>
              <Counts additions={totals.additions} deletions={totals.deletions} />
            </span>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={listed ? t("backToChanges") : t("showPullRequests")}
          aria-pressed={listed}
          data-tooltip={listed ? t("backToChanges") : t("pullRequests")}
          onClick={() => props.onPullRequestsListedChange(!listed)}
          className={`${iconButtonClass} remote-hidden ${listed ? "bg-hover text-fg" : ""}`}
        >
          <PullRequestIcon />
        </button>
        <button
          type="button"
          aria-label={t("refreshChanges")}
          data-tooltip={t("refresh")}
          onClick={git.refresh}
          className={iconButtonClass}
        >
          <RefreshIcon />
        </button>
        <button
          type="button"
          aria-label={t("closeChanges")}
          data-tooltip={t("close")}
          onClick={props.onClose}
          className={iconButtonClass}
        >
          <XIcon />
        </button>
      </header>

      <div className="scroll-stable flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3 pr-0.5 pl-3">
        {listed ? (
          <div className="pr-2.5">
            <PullRequestList
              projectId={projectId}
              version={props.version}
              onPick={(number) => {
                props.onSourceChange({ kind: "pr", number });
                props.onPullRequestsListedChange(false);
              }}
            />
          </div>
        ) : null}
        {!listed && source.kind === "pr" ? (
          <PullRequestView projectId={projectId} number={source.number} version={props.version} />
        ) : null}
        {listed ? null : current === null ? (
          <div className="flex items-center gap-2 p-2 text-ui-13 text-faint">
            <SpinnerIcon className="h-3.5 w-3.5" /> {t("reading")}
          </div>
        ) : "error" in current ? (
          <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-ui-13">
            <AlertIcon className="mt-0.5 h-4 w-4 text-amber-500" />
            <span className="min-w-0 whitespace-pre-wrap">{current.error}</span>
          </div>
        ) : files.length === 0 ? (
          <p className="p-2 text-ui-13 text-faint">
            {source.kind === "turn"
              ? t("turnNoFiles")
              : source.kind === "pr"
                ? t("pullRequestNoFiles")
                : t("noUncommitted")}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {files.map((file) => (
              <FileDiff key={`${key}:${file.path}`} file={file} />
            ))}
            {current.result.truncated ? (
              <p className="px-1 text-ui-12 text-faint">{t("truncated")}</p>
            ) : null}
          </div>
        )}
      </div>

      {source.kind === "uncommitted" && !listed ? (
        <footer className="remote-hidden flex shrink-0 flex-col gap-2 border-t border-line p-3">
          {notice ? <p className="truncate text-ui-12 text-dim">{notice}</p> : null}
          {pullRequest === null ? null : (
            <form
              aria-label={t("newPullRequest")}
              className="flex flex-col gap-2 rounded-xl border border-line bg-raised p-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                void createPullRequest();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setPullRequest(null);
              }}
            >
              <p className="text-ui-12 leading-relaxed text-dim">
                {t.rich("pushes", {
                  branch: <span className="font-mono text-fg">{branch ?? t("theBranch")}</span>,
                })}
                {uncommitted > 0 ? ` ${t.plural("notIncluded", uncommitted)}` : ""}
              </p>
              <input
                autoFocus
                value={pullRequest.title}
                maxLength={MAX_PULL_REQUEST_TITLE}
                onChange={(event) => setPullRequest({ ...pullRequest, title: event.target.value })}
                placeholder={t("title")}
                aria-label={t("pullRequestTitle")}
                className="h-8 min-w-0 rounded-lg border border-line bg-canvas px-2.5 text-ui-13 placeholder:text-faint focus:border-line-strong"
              />
              <textarea
                value={pullRequest.body}
                maxLength={MAX_PULL_REQUEST_BODY}
                onChange={(event) => setPullRequest({ ...pullRequest, body: event.target.value })}
                placeholder={t("description")}
                aria-label={t("pullRequestDescription")}
                rows={4}
                className="min-w-0 resize-y rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-ui-13 leading-relaxed placeholder:text-faint focus:border-line-strong"
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={pullRequest.base}
                  onChange={(event) => setPullRequest({ ...pullRequest, base: event.target.value })}
                  placeholder={t("basePlaceholder")}
                  aria-label={t("baseLabel")}
                  data-tooltip={t("baseHint")}
                  className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 font-mono text-ui-12 placeholder:font-sans placeholder:text-faint focus:border-line-strong"
                />
                <label className="flex shrink-0 items-center gap-1.5 text-ui-12 text-dim">
                  <input
                    type="checkbox"
                    checked={pullRequest.draft}
                    onChange={(event) =>
                      setPullRequest({ ...pullRequest, draft: event.target.checked })
                    }
                    className="h-4 w-4 accent-(--color-accent)"
                  />
                  {t("draft")}
                </label>
                <button
                  type="submit"
                  disabled={busy || !pullRequest.title.trim()}
                  className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 text-ui-12 font-medium text-white hover:bg-accent-strong disabled:bg-hover disabled:text-faint"
                >
                  {busy ? <SpinnerIcon className="h-3.5 w-3.5" /> : null}
                  {t("pushAndCreate")}
                </button>
              </div>
            </form>
          )}
          {newBranch === null ? null : (
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void createBranch();
              }}
            >
              <input
                autoFocus
                value={newBranch}
                onChange={(event) => setNewBranch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setNewBranch(null);
                }}
                placeholder={t("newBranchPlaceholder")}
                aria-label={t("newBranchName")}
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 font-mono text-ui-12 placeholder:text-faint focus:border-line-strong"
              />
              <button
                type="submit"
                disabled={busy || !newBranch.trim()}
                className="h-8 shrink-0 rounded-lg border border-line-strong px-3 text-ui-12 hover:bg-hover disabled:opacity-50"
              >
                {t("createBranch")}
              </button>
            </form>
          )}
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void commit();
            }}
          >
            <button
              type="button"
              aria-label={t("newBranch")}
              aria-pressed={newBranch !== null}
              data-tooltip={t("createBranchFromHere")}
              onClick={() => setNewBranch((value) => (value === null ? "" : null))}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line text-dim hover:bg-hover hover:text-fg"
            >
              <PlusIcon className="h-3.5 w-3.5" />
            </button>
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={
                git.status?.branch
                  ? t("commitMessageOn", { branch: git.status.branch })
                  : t("commitMessage")
              }
              aria-label={t("commitMessage")}
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 text-ui-13 placeholder:text-faint focus:border-line-strong"
            />
            <button
              type="submit"
              disabled={busy || files.length === 0 || !message.trim()}
              data-tooltip={t("commitAllHint")}
              className="h-8 shrink-0 rounded-lg bg-accent px-3 text-ui-12 font-medium text-white hover:bg-accent-strong disabled:bg-hover disabled:text-faint"
            >
              {t("commitAll")}
            </button>
            <button
              type="button"
              aria-label={t("createPullRequest")}
              aria-pressed={pullRequest !== null}
              disabled={!branch}
              data-tooltip={branch ? t("createPullRequestHint") : t("createPullRequestNoBranch")}
              onClick={openPullRequestForm}
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line hover:bg-hover hover:text-fg disabled:opacity-50 ${
                pullRequest !== null ? "bg-hover text-fg" : "text-dim"
              }`}
            >
              <PullRequestIcon className="h-3.5 w-3.5" />
            </button>
          </form>
        </footer>
      ) : null}
    </aside>
  );
}
