import { useContext, useEffect, useMemo, useState } from "react";
import type { DiffResult, DiffSource, Thread } from "../../shared/types";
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
    <span className="shrink-0 font-mono text-[11px] tabular-nums">
      <span className="text-emerald-500">+{additions}</span>{" "}
      <span className="text-red-500">−{deletions}</span>
    </span>
  );
}

function lineCount(file: DiffFile): number {
  return file.hunks.reduce((total, hunk) => total + hunk.lines.length, 0);
}

function FileDiff({ file }: { file: DiffFile }) {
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
        <span className={`w-3 shrink-0 text-center font-mono text-[11px] ${mark.className}`}>
          {mark.letter}
        </span>
        {/* Truncated at the start, so the file name stays visible. */}
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] [direction:rtl] text-left">
          <bdi>{file.path}</bdi>
        </span>
        <Counts additions={file.additions} deletions={file.deletions} />
      </button>
      {open ? (
        file.binary ? (
          <p className="border-t border-line px-3 py-2 text-[12px] text-faint">Binary file.</p>
        ) : file.hunks.length === 0 ? (
          <p className="border-t border-line px-3 py-2 text-[12px] text-faint">
            {file.status === "renamed" ? "Renamed without changes." : "No text changes."}
          </p>
        ) : (
          <div className="overflow-x-auto border-t border-line bg-canvas font-mono text-[12px] leading-[1.55]">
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
        <td colSpan={3} className="truncate px-3 py-0.5 text-[11px]">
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
function turnOptions(thread: Thread | null): PickerOption<string>[] {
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
        label: `Turn ${turn}`,
        description: prompt.split("\n")[0]?.slice(0, 80),
        group: "This thread",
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
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newBranch, setNewBranch] = useState<string | null>(null);

  const sourceValue =
    source.kind === "turn"
      ? source.messageId
      : source.kind === "pr"
        ? `pr:${source.number}`
        : UNCOMMITTED;
  const key = `${projectId}:${sourceValue}`;
  const sourceJson = JSON.stringify(source);

  useEffect(() => {
    // The list of pull requests is in view; no diff is.
    if (listed) {
      return;
    }
    let cancelled = false;
    api.gitDiff(projectId, JSON.parse(sourceJson) as DiffSource).then(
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
  }, [projectId, key, sourceJson, props.version, listed]);

  // Keep showing the previous diff of the same source while it reloads.
  const current = loaded?.key === key ? loaded : null;
  const diffText = current && "result" in current ? current.result.diff : "";
  const files = useMemo(() => parseDiff(diffText), [diffText]);
  const totals = diffTotals(files);
  const options: PickerOption<string>[] = [
    { value: UNCOMMITTED, label: "Uncommitted changes", group: "Project" },
    ...turnOptions(thread),
    ...(source.kind === "pr"
      ? [{ value: sourceValue, label: `Pull request #${source.number}`, group: "GitHub" }]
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
      const summary = await api.gitCommit(projectId, message);
      setMessage("");
      return `Committed ${summary}`;
    });

  const createBranch = () =>
    run(async () => {
      const name = (newBranch ?? "").trim();
      if (!name) {
        return;
      }
      await api.gitCheckout(projectId, name, true);
      setNewBranch(null);
      return `Switched to new branch ${name}`;
    });

  return (
    <aside
      aria-label="Changes"
      className="flex h-full w-[42%] max-w-[760px] min-w-[340px] shrink-0 flex-col border-l border-line bg-canvas"
    >
      <header className="drag-region titlebar-inset flex h-11 shrink-0 items-center gap-1.5 border-b border-line pl-2">
        <div className="no-drag flex min-w-0 flex-1 items-center gap-2">
          {listed ? (
            <span className="px-1.5 text-[13px] font-medium">Pull requests</span>
          ) : (
            <Picker
              label="Changes shown"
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
            <span className="flex min-w-0 items-center gap-2 text-[11.5px] text-faint">
              <span className="truncate">
                {files.length} {files.length === 1 ? "file" : "files"}
              </span>
              <Counts additions={totals.additions} deletions={totals.deletions} />
            </span>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={listed ? "Back to the changes" : "Show pull requests"}
          aria-pressed={listed}
          data-tooltip={listed ? "Back to the changes" : "Pull requests"}
          onClick={() => props.onPullRequestsListedChange(!listed)}
          className={`${iconButtonClass} ${listed ? "bg-hover text-fg" : ""}`}
        >
          <PullRequestIcon />
        </button>
        <button
          type="button"
          aria-label="Refresh changes"
          data-tooltip="Refresh"
          onClick={git.refresh}
          className={iconButtonClass}
        >
          <RefreshIcon />
        </button>
        <button
          type="button"
          aria-label="Close changes"
          data-tooltip="Close"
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
          <div className="flex items-center gap-2 p-2 text-[13px] text-faint">
            <SpinnerIcon className="h-3.5 w-3.5" /> Reading changes…
          </div>
        ) : "error" in current ? (
          <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-[13px]">
            <AlertIcon className="mt-0.5 h-4 w-4 text-amber-500" />
            <span className="min-w-0 whitespace-pre-wrap">{current.error}</span>
          </div>
        ) : files.length === 0 ? (
          <p className="p-2 text-[13px] text-faint">
            {source.kind === "turn"
              ? "This turn changed no files."
              : source.kind === "pr"
                ? "This pull request changes no files."
                : "No uncommitted changes."}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {files.map((file) => (
              <FileDiff key={`${key}:${file.path}`} file={file} />
            ))}
            {current.result.truncated ? (
              <p className="px-1 text-[12px] text-faint">
                The diff is too long to show in full; the rest was left out.
              </p>
            ) : null}
          </div>
        )}
      </div>

      {source.kind === "uncommitted" && !listed ? (
        <footer className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
          {notice ? <p className="truncate text-[12px] text-dim">{notice}</p> : null}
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
                placeholder="new-branch-name"
                aria-label="New branch name"
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 font-mono text-[12px] placeholder:text-faint focus:border-line-strong"
              />
              <button
                type="submit"
                disabled={busy || !newBranch.trim()}
                className="h-8 shrink-0 rounded-lg border border-line-strong px-3 text-[12px] hover:bg-hover disabled:opacity-50"
              >
                Create branch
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
              aria-label="New branch"
              aria-pressed={newBranch !== null}
              data-tooltip="Create a branch from here"
              onClick={() => setNewBranch((value) => (value === null ? "" : null))}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line text-dim hover:bg-hover hover:text-fg"
            >
              <PlusIcon className="h-3.5 w-3.5" />
            </button>
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={
                git.status?.branch ? `Commit message (${git.status.branch})` : "Commit message"
              }
              aria-label="Commit message"
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-raised px-2.5 text-[13px] placeholder:text-faint focus:border-line-strong"
            />
            <button
              type="submit"
              disabled={busy || files.length === 0 || !message.trim()}
              data-tooltip="Stage every change and commit"
              className="h-8 shrink-0 rounded-lg bg-accent px-3 text-[12px] font-medium text-white hover:bg-accent-strong disabled:bg-hover disabled:text-faint"
            >
              Commit all
            </button>
          </form>
        </footer>
      ) : null}
    </aside>
  );
}
