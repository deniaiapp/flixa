import { useContext, useEffect, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import type {
  PullRequest,
  PullRequestCheck,
  PullRequestComment,
  PullRequestSummary,
} from "../../shared/types";
import { splitMessage } from "../../shared/i18n";
import { api, describeError } from "../lib/api";
import { messagesFor, useMessages, type Translator } from "../lib/i18n";
import { MARKDOWN_PLUGINS } from "../lib/markdown";
import { pullRequestMessages } from "../messages/pull-requests";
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

type Messages = Translator<keyof typeof pullRequestMessages.en>;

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
    <div className="flex items-center gap-2 p-2 text-ui-13 text-faint">
      <SpinnerIcon className="h-3.5 w-3.5" /> {children}
    </div>
  );
}

function Problem({ children }: { children: string }) {
  return (
    <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-ui-13">
      <AlertIcon className="mt-0.5 h-4 w-4 text-amber-500" />
      <span className="min-w-0 whitespace-pre-wrap">{children}</span>
    </div>
  );
}

type StateKey = "stateOpen" | "stateDraft" | "stateMerged" | "stateClosed";

const STATE_STYLE: Record<StateKey, string> = {
  stateOpen: "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  stateDraft: "border-line-strong bg-raised text-dim",
  stateMerged: "border-violet-500/40 bg-violet-500/10 text-violet-600 dark:text-violet-400",
  stateClosed: "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400",
};

function stateKey(pullRequest: PullRequestSummary): StateKey {
  if (pullRequest.state === "merged") return "stateMerged";
  if (pullRequest.state === "closed") return "stateClosed";
  return pullRequest.draft ? "stateDraft" : "stateOpen";
}

function StateBadge({ pullRequest }: { pullRequest: PullRequestSummary }) {
  const t = useMessages(pullRequestMessages);
  const state = stateKey(pullRequest);
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-px text-ui-11 font-medium ${STATE_STYLE[state]}`}
    >
      {t(state)}
    </span>
  );
}

/** `3 hours ago`, `2 days ago`, or the date once it is more than a month back. */
function timeAgo(iso: string, t: Messages): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) {
    return "";
  }
  const minutes = Math.round((Date.now() - then) / 60_000);
  if (minutes < 1) return t("justNow");
  if (minutes < 60) return t.plural("minutesAgo", minutes);
  if (minutes < 60 * 24) return t.plural("hoursAgo", Math.round(minutes / 60));
  if (minutes < 60 * 24 * 30) return t.plural("daysAgo", Math.round(minutes / (60 * 24)));
  return new Date(then).toLocaleDateString(t.locale, {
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
  const t = useMessages(pullRequestMessages);
  const git = useContext(GitContext);
  const threadId = git.threadId;
  const loaded = useGitHub(`${projectId}:${threadId ?? ""}`, version, () =>
    api.listPullRequests(projectId, threadId),
  );
  if (loaded === null) {
    return <Loading>{t("readingList")}</Loading>;
  }
  if ("error" in loaded) {
    return <Problem>{loaded.error}</Problem>;
  }
  if (loaded.value.length === 0) {
    return <p className="p-2 text-ui-13 text-faint">{t("noneOpen")}</p>;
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
              <span className="truncate text-ui-13">{pullRequest.title}</span>
              <span className="truncate text-ui-11.5 text-faint">
                #{pullRequest.number} · {pullRequest.author} ·{" "}
                {pullRequest.branch === branch
                  ? t("thisBranch", { branch: pullRequest.branch })
                  : pullRequest.branch}{" "}
                · {timeAgo(pullRequest.updatedAt, t)}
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
  img: ({ alt }) => (
    <span className="text-faint">[{alt || messagesFor(pullRequestMessages)("image")}]</span>
  ),
};

function Body({ text }: { text: string }) {
  return (
    <div className="markdown text-ui-13">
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
  const t = useMessages(pullRequestMessages);
  const failed = checks.filter((check) => check.state === "failed").length;
  const pending = checks.filter((check) => check.state === "pending").length;
  // Everything passed: one line is enough until it is asked for.
  const [open, setOpen] = useState(failed > 0 || pending > 0);
  const summary =
    failed > 0
      ? t("checksFailed", { failed, total: checks.length })
      : pending > 0
        ? t("checksRunning", { pending, total: checks.length })
        : t.plural("checksPassed", checks.length);
  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex h-8 w-full items-center gap-2 bg-raised px-2.5 text-left text-ui-12 hover:bg-hover"
      >
        <ChevronRightIcon
          className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <CheckMark state={failed > 0 ? "failed" : pending > 0 ? "pending" : "passed"} />
        {summary}
      </button>
      {open ? (
        <ul className="divide-y divide-line border-t border-line text-ui-12">
          {checks.map((check, index) => (
            <li key={`${check.name}:${index}`} className="flex h-8 items-center gap-2 px-2.5">
              <CheckMark state={check.state} />
              <span className="min-w-0 flex-1 truncate" data-tooltip={check.name}>
                {check.name}
              </span>
              {check.url ? (
                <button
                  type="button"
                  aria-label={t("openCheckInBrowser", { name: check.name })}
                  data-tooltip={t("openInBrowser")}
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

/** Who reviewed and how, as one sentence with the author's name in it. */
const REVIEW_MESSAGE = {
  approved: "reviewApproved",
  changes_requested: "reviewChangesRequested",
  commented: "reviewCommented",
} as const satisfies Record<NonNullable<PullRequestComment["review"]>, string>;

function Comment({ comment }: { comment: PullRequestComment }) {
  const t = useMessages(pullRequestMessages);
  const author = (
    <span key="author" className="font-medium">
      {comment.author || t("someone")}
    </span>
  );
  const reviewClass =
    comment.review === "approved"
      ? "text-emerald-600 dark:text-emerald-400"
      : comment.review === "changes_requested"
        ? "text-red-600 dark:text-red-400"
        : "text-dim";
  return (
    <li className="overflow-hidden rounded-lg border border-line">
      <div className="flex h-8 items-center gap-1.5 bg-raised px-3 text-ui-12">
        {comment.review
          ? // The sentence's own words take the review's color; the name keeps its own.
            splitMessage(t(REVIEW_MESSAGE[comment.review]), { author }).map((part, index) =>
              typeof part === "string" ? (
                <span key={index} className={reviewClass}>
                  {part}
                </span>
              ) : (
                part
              ),
            )
          : author}
        <span className="text-faint">· {timeAgo(comment.createdAt, t)}</span>
      </div>
      {comment.body.trim() ? (
        <div className="border-t border-line px-3 py-2">
          <Body text={comment.body} />
        </div>
      ) : null}
    </li>
  );
}

const DECISION_MESSAGE = {
  approved: "decisionApproved",
  changes_requested: "decisionChangesRequested",
  review_required: "decisionReviewRequired",
} as const satisfies Record<NonNullable<PullRequest["reviewDecision"]>, string>;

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
  const t = useMessages(pullRequestMessages);
  const { threadId } = useContext(GitContext);
  const loaded = useGitHub(`${projectId}:${threadId ?? ""}:${number}`, version, () =>
    api.getPullRequest(projectId, number, threadId),
  );
  if (loaded === null) {
    return <Loading>{t("readingOne")}</Loading>;
  }
  if ("error" in loaded) {
    return <Problem>{loaded.error}</Problem>;
  }
  const pullRequest = loaded.value;
  return (
    <div className="flex flex-col gap-3 pr-2.5">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-ui-15 leading-snug font-semibold">
          {pullRequest.title} <span className="font-normal text-faint">#{pullRequest.number}</span>
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-12 text-dim">
          <StateBadge pullRequest={pullRequest} />
          <span>{pullRequest.author}</span>
          <span className="font-mono text-ui-11.5">
            {pullRequest.branch} → {pullRequest.baseBranch}
          </span>
          <span className="text-faint">
            {t("updated", { time: timeAgo(pullRequest.updatedAt, t) })}
          </span>
          {pullRequest.url ? (
            <button
              type="button"
              onClick={() => void api.openExternal(pullRequest.url)}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-dim hover:bg-hover hover:text-fg"
            >
              <OpenIcon className="h-3 w-3" />
              {t("openOnGitHub")}
            </button>
          ) : null}
        </div>
        {pullRequest.reviewDecision || pullRequest.conflicts ? (
          <div className="flex flex-wrap gap-x-3 text-ui-12">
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
                {t(DECISION_MESSAGE[pullRequest.reviewDecision])}
              </span>
            ) : null}
            {pullRequest.conflicts ? (
              <span className="text-amber-600 dark:text-amber-400">
                {t("conflictsWith", { branch: pullRequest.baseBranch })}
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
        <ul aria-label={t("conversation")} className="flex flex-col gap-2">
          {pullRequest.comments.map((comment) => (
            <Comment key={comment.id} comment={comment} />
          ))}
        </ul>
      ) : null}

      <h3 className="pt-1 text-ui-12 font-medium text-dim">
        {t.plural("filesChanged", pullRequest.changedFiles)}
      </h3>
    </div>
  );
}
