import { useContext, useEffect, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import type {
  PullRequest,
  PullRequestCheck,
  PullRequestComment,
  PullRequestSummary,
} from "../../shared/types";
import { api, describeError } from "../lib/api";
import { MARKDOWN_PLUGINS } from "../lib/markdown";
import { GitContext } from "./GitControls";
import {
  AlertIcon,
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  OpenIcon,
  PullRequestIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons";

type Loaded<T> = { key: string; value: T } | { key: string; error: string };

/** Read something from GitHub for `key`; the previous answer for the same key stays while it reloads. */
function useGitHub<T>(key: string, version: number, read: () => Promise<T>): Loaded<T> | null {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    let cancelled = false;
    read().then(
      (value) => {
        if (!cancelled) setLoaded({ key, value });
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ key, error: describeError(error) });
      },
    );
    return () => {
      cancelled = true;
    };
    // `read` is made anew on every render; `key` says what it reads.
  }, [key, version]);
  return loaded?.key === key ? loaded : null;
}

function Loading({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-2 p-2 text-[13px] text-faint">
      <SpinnerIcon className="h-3.5 w-3.5" /> {children}
    </div>
  );
}

function Problem({ children }: { children: string }) {
  return (
    <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-[13px]">
      <AlertIcon className="mt-0.5 h-4 w-4 text-amber-500" />
      <span className="min-w-0 whitespace-pre-wrap">{children}</span>
    </div>
  );
}

const STATE_STYLE: Record<string, string> = {
  Open: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  Draft: "border-line-strong bg-raised text-dim",
  Merged: "border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400",
  Closed: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
};

function stateLabel(pullRequest: PullRequestSummary): string {
  if (pullRequest.state === "merged") return "Merged";
  if (pullRequest.state === "closed") return "Closed";
  return pullRequest.draft ? "Draft" : "Open";
}

function StateBadge({ pullRequest }: { pullRequest: PullRequestSummary }) {
  const label = stateLabel(pullRequest);
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-px text-[11px] font-medium ${STATE_STYLE[label] ?? ""}`}
    >
      {label}
    </span>
  );
}

/** `3 hours ago`, `2 days ago`, or the date once it is more than a month back. */
function timeAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "";
  }
  const minutes = Math.round((Date.now() - then) / 60_000);
  const plural = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return plural(minutes, "minute");
  if (minutes < 60 * 24) return plural(Math.round(minutes / 60), "hour");
  if (minutes < 60 * 24 * 30) return plural(Math.round(minutes / (60 * 24)), "day");
  return new Date(then).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** The repository's open pull requests; the one of the branch checked out comes first. */
export function PullRequestList({
  projectId,
  version,
  onPick,
}: {
  projectId: string;
  version: number;
  onPick: (number: number) => void;
}) {
  const git = useContext(GitContext);
  const loaded = useGitHub(projectId, version, () => api.listPullRequests(projectId));
  if (loaded === null) {
    return <Loading>Reading pull requests…</Loading>;
  }
  if ("error" in loaded) {
    return <Problem>{loaded.error}</Problem>;
  }
  if (loaded.value.length === 0) {
    return <p className="p-2 text-[13px] text-faint">No open pull requests.</p>;
  }
  const branch = git.status?.branch;
  const ordered = [
    ...loaded.value.filter((pullRequest) => pullRequest.branch === branch),
    ...loaded.value.filter((pullRequest) => pullRequest.branch !== branch),
  ];
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
      {ordered.map((pullRequest) => (
        <li key={pullRequest.number}>
          <button
            type="button"
            onClick={() => onPick(pullRequest.number)}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-hover"
          >
            <PullRequestIcon className="h-3.5 w-3.5 text-faint" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px]">{pullRequest.title}</span>
              <span className="truncate text-[11.5px] text-faint">
                #{pullRequest.number} · {pullRequest.author} · {pullRequest.branch}
                {pullRequest.branch === branch ? " (this branch)" : ""} ·{" "}
                {timeAgo(pullRequest.updatedAt)}
              </span>
            </span>
            {pullRequest.draft ? <StateBadge pullRequest={pullRequest} /> : null}
            <ChevronRightIcon className="h-3.5 w-3.5 text-faint" />
          </button>
        </li>
      ))}
    </ul>
  );
}

const PR_MARKDOWN: Components = {
  // A wide table scrolls on its own instead of stretching the panel.
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} />
    </div>
  ),
  // Images are on GitHub; the app loads nothing from there on its own.
  img: ({ alt }) => <span className="text-faint">[{alt || "image"}]</span>,
};

function Body({ text }: { text: string }) {
  return (
    <div className="markdown text-[13px]">
      <Markdown remarkPlugins={MARKDOWN_PLUGINS} components={PR_MARKDOWN}>
        {text}
      </Markdown>
    </div>
  );
}

function CheckMark({ state }: { state: PullRequestCheck["state"] }) {
  if (state === "passed") return <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />;
  if (state === "failed") return <XIcon className="h-3.5 w-3.5 text-red-500" />;
  if (state === "skipped") return <BanIcon className="h-3.5 w-3.5 text-faint" />;
  return <SpinnerIcon className="h-3.5 w-3.5 text-amber-500" />;
}

function Checks({ checks }: { checks: PullRequestCheck[] }) {
  const failed = checks.filter((check) => check.state === "failed").length;
  const pending = checks.filter((check) => check.state === "pending").length;
  // Everything passed: one line is enough until it is asked for.
  const [open, setOpen] = useState(failed > 0 || pending > 0);
  const summary =
    failed > 0
      ? `${failed} of ${checks.length} checks failed`
      : pending > 0
        ? `${pending} of ${checks.length} checks running`
        : `${checks.length} ${checks.length === 1 ? "check" : "checks"} passed`;
  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex h-8 w-full items-center gap-2 bg-raised px-2.5 text-left text-[12px] hover:bg-hover"
      >
        <ChevronRightIcon
          className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <CheckMark state={failed > 0 ? "failed" : pending > 0 ? "pending" : "passed"} />
        {summary}
      </button>
      {open ? (
        <ul className="divide-y divide-line border-t border-line text-[12px]">
          {checks.map((check, index) => (
            <li key={`${check.name}:${index}`} className="flex h-8 items-center gap-2 px-2.5">
              <CheckMark state={check.state} />
              <span className="min-w-0 flex-1 truncate" data-tooltip={check.name}>
                {check.name}
              </span>
              {check.url ? (
                <button
                  type="button"
                  aria-label={`Open ${check.name} in the browser`}
                  data-tooltip="Open in the browser"
                  onClick={() => void api.openExternal(check.url ?? "")}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                >
                  <OpenIcon className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const REVIEW_LABEL: Record<NonNullable<PullRequestComment["review"]>, string> = {
  approved: "approved",
  changes_requested: "requested changes",
  commented: "reviewed",
};

function Comment({ comment }: { comment: PullRequestComment }) {
  return (
    <li className="overflow-hidden rounded-lg border border-line">
      <div className="flex h-8 items-center gap-1.5 bg-raised px-3 text-[12px]">
        <span className="font-medium">{comment.author || "Someone"}</span>
        {comment.review ? (
          <span
            className={
              comment.review === "approved"
                ? "text-emerald-600 dark:text-emerald-400"
                : comment.review === "changes_requested"
                  ? "text-red-600 dark:text-red-400"
                  : "text-dim"
            }
          >
            {REVIEW_LABEL[comment.review]}
          </span>
        ) : null}
        <span className="text-faint">· {timeAgo(comment.createdAt)}</span>
      </div>
      {comment.body.trim() ? (
        <div className="border-t border-line px-3 py-2">
          <Body text={comment.body} />
        </div>
      ) : null}
    </li>
  );
}

const DECISION_LABEL: Record<NonNullable<PullRequest["reviewDecision"]>, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  review_required: "Review required",
};

/** One pull request: what it is, its checks, its description, and its conversation. */
export function PullRequestView({
  projectId,
  number,
  version,
}: {
  projectId: string;
  number: number;
  version: number;
}) {
  const loaded = useGitHub(`${projectId}:${number}`, version, () =>
    api.getPullRequest(projectId, number),
  );
  if (loaded === null) {
    return <Loading>Reading the pull request…</Loading>;
  }
  if ("error" in loaded) {
    return <Problem>{loaded.error}</Problem>;
  }
  const pullRequest = loaded.value;
  return (
    <div className="flex flex-col gap-3 pr-2.5">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-[15px] leading-snug font-semibold">
          {pullRequest.title} <span className="font-normal text-faint">#{pullRequest.number}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-dim">
          <StateBadge pullRequest={pullRequest} />
          <span>{pullRequest.author}</span>
          <span className="font-mono text-[11.5px]">
            {pullRequest.branch} → {pullRequest.baseBranch}
          </span>
          <span className="text-faint">updated {timeAgo(pullRequest.updatedAt)}</span>
          {pullRequest.url ? (
            <button
              type="button"
              onClick={() => void api.openExternal(pullRequest.url)}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-dim hover:bg-hover hover:text-fg"
            >
              <OpenIcon className="h-3 w-3" />
              Open on GitHub
            </button>
          ) : null}
        </div>
        {pullRequest.reviewDecision || pullRequest.conflicts ? (
          <div className="flex flex-wrap gap-x-3 text-[12px]">
            {pullRequest.reviewDecision ? (
              <span
                className={
                  pullRequest.reviewDecision === "approved"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : pullRequest.reviewDecision === "changes_requested"
                      ? "text-red-600 dark:text-red-400"
                      : "text-dim"
                }
              >
                {DECISION_LABEL[pullRequest.reviewDecision]}
              </span>
            ) : null}
            {pullRequest.conflicts ? (
              <span className="text-amber-600 dark:text-amber-400">
                Conflicts with {pullRequest.baseBranch}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {pullRequest.checks.length > 0 ? <Checks checks={pullRequest.checks} /> : null}

      {pullRequest.body.trim() ? (
        <section className="rounded-lg border border-line px-3 py-2.5">
          <Body text={pullRequest.body} />
        </section>
      ) : null}

      {pullRequest.comments.length > 0 ? (
        <ul aria-label="Conversation" className="flex flex-col gap-2">
          {pullRequest.comments.map((comment) => (
            <Comment key={comment.id} comment={comment} />
          ))}
        </ul>
      ) : null}

      <h3 className="pt-1 text-[12px] font-medium text-dim">
        {pullRequest.changedFiles} {pullRequest.changedFiles === 1 ? "file" : "files"} changed
      </h3>
    </div>
  );
}
