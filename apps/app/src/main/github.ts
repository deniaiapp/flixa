import { execFile } from "node:child_process";
import type {
  CreatedPullRequest,
  DiffResult,
  NewPullRequest,
  PullRequest,
  PullRequestCheck,
  PullRequestComment,
  PullRequestSummary,
} from "../shared/types";

/**
 * Pull requests of the project's GitHub repository, read through the user's own GitHub CLI
 * (`gh`). The app has no GitHub token: `gh` signs in by itself (`gh auth login`). All of
 * it reads, except `createPullRequest`. Nothing here runs unless the user opens the pull
 * requests or creates one.
 */

/** Diffs longer than this are cut; the panel says so. */
const MAX_DIFF_CHARS = 1_500_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const LIST_LIMIT = 50;

const SUMMARY_FIELDS = "number,title,state,isDraft,headRefName,author,updatedAt";
const DETAIL_FIELDS = `${SUMMARY_FIELDS},body,url,baseRefName,additions,deletions,changedFiles,mergeable,reviewDecision,statusCheckRollup,comments,reviews`;

/** Run `gh` without a shell. It never prompts, and does not look for a newer version of itself. */
function gh(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      {
        cwd,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
          NO_COLOR: "1",
        },
        maxBuffer: MAX_OUTPUT_BYTES,
        timeout: TIMEOUT_MS,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          reject(
            new Error(
              "Pull requests are read with the GitHub CLI. Install it from https://cli.github.com and sign in with `gh auth login`.",
            ),
          );
          return;
        }
        reject(new Error(stderr.trim() || stdout.trim() || "GitHub CLI failed."));
      },
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function login(value: unknown): string {
  // Apps come as `app/name`.
  return isRecord(value) ? text(value["login"]).replace(/^app\//, "") : "";
}

function summary(raw: Record<string, unknown>): PullRequestSummary {
  const state = text(raw["state"]).toLowerCase();
  return {
    number: count(raw["number"]),
    title: text(raw["title"]),
    state: state === "merged" ? "merged" : state === "closed" ? "closed" : "open",
    draft: raw["isDraft"] === true,
    branch: text(raw["headRefName"]),
    author: login(raw["author"]),
    updatedAt: text(raw["updatedAt"]),
  };
}

/** One entry of `statusCheckRollup`: a check run (Actions) or a commit status. */
function check(raw: Record<string, unknown>): PullRequestCheck | null {
  const url = text(raw["detailsUrl"]) || text(raw["targetUrl"]);
  const link = url.startsWith("https://") ? { url } : {};
  if (raw["__typename"] === "StatusContext" || typeof raw["context"] === "string") {
    const state = text(raw["state"]);
    const name = text(raw["context"]);
    return name
      ? {
          name,
          state:
            state === "SUCCESS"
              ? "passed"
              : state === "PENDING" || state === "EXPECTED"
                ? "pending"
                : "failed",
          ...link,
        }
      : null;
  }
  const name = text(raw["name"]);
  if (!name) {
    return null;
  }
  const workflow = text(raw["workflowName"]);
  const conclusion = text(raw["conclusion"]);
  return {
    name: workflow && workflow !== name ? `${workflow} / ${name}` : name,
    state:
      text(raw["status"]) !== "COMPLETED"
        ? "pending"
        : conclusion === "SUCCESS" || conclusion === "NEUTRAL"
          ? "passed"
          : conclusion === "SKIPPED"
            ? "skipped"
            : "failed",
    ...link,
  };
}

const REVIEW_STATES: Record<string, PullRequestComment["review"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
  DISMISSED: "commented",
};

/** Comments and submitted reviews as one conversation, oldest first. */
function conversation(comments: unknown, reviews: unknown): PullRequestComment[] {
  const entries: PullRequestComment[] = [];
  for (const raw of Array.isArray(comments) ? comments : []) {
    if (isRecord(raw) && raw["isMinimized"] !== true) {
      entries.push({
        id: text(raw["id"]),
        author: login(raw["author"]),
        body: text(raw["body"]),
        createdAt: text(raw["createdAt"]),
      });
    }
  }
  for (const raw of Array.isArray(reviews) ? reviews : []) {
    if (!isRecord(raw)) {
      continue;
    }
    const review = REVIEW_STATES[text(raw["state"])];
    const body = text(raw["body"]);
    // A review that only carries comments on lines has no text of its own.
    if (!review || (review === "commented" && !body.trim())) {
      continue;
    }
    entries.push({
      id: text(raw["id"]),
      author: login(raw["author"]),
      body,
      createdAt: text(raw["submittedAt"]),
      review,
    });
  }
  return entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function parseJson(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error("GitHub CLI answered with something that is not JSON.");
  }
}

/** Parse `gh pr list --json`. */
export function parsePullRequestList(output: string): PullRequestSummary[] {
  const list = parseJson(output);
  return (Array.isArray(list) ? list : []).filter(isRecord).map(summary);
}

/** Parse `gh pr view --json`. */
export function parsePullRequest(output: string): PullRequest {
  const raw = parseJson(output);
  if (!isRecord(raw)) {
    throw new Error("GitHub CLI did not return the pull request.");
  }
  const url = text(raw["url"]);
  const decision = text(raw["reviewDecision"]);
  const mergeable = text(raw["mergeable"]);
  const rollup = raw["statusCheckRollup"];
  return {
    ...summary(raw),
    body: text(raw["body"]),
    url: url.startsWith("https://") ? url : "",
    baseBranch: text(raw["baseRefName"]),
    additions: count(raw["additions"]),
    deletions: count(raw["deletions"]),
    changedFiles: count(raw["changedFiles"]),
    ...(decision === "APPROVED"
      ? { reviewDecision: "approved" as const }
      : decision === "CHANGES_REQUESTED"
        ? { reviewDecision: "changes_requested" as const }
        : decision === "REVIEW_REQUIRED"
          ? { reviewDecision: "review_required" as const }
          : {}),
    ...(mergeable === "CONFLICTING" ? { conflicts: true } : {}),
    checks: (Array.isArray(rollup) ? rollup : [])
      .filter(isRecord)
      .flatMap((entry) => check(entry) ?? []),
    comments: conversation(raw["comments"], raw["reviews"]),
  };
}

/** The repository's open pull requests, most recently updated first. */
export async function listPullRequests(cwd: string): Promise<PullRequestSummary[]> {
  const output = await gh(cwd, [
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    String(LIST_LIMIT),
    "--json",
    SUMMARY_FIELDS,
  ]);
  return parsePullRequestList(output).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getPullRequest(cwd: string, number: number): Promise<PullRequest> {
  return parsePullRequest(await gh(cwd, ["pr", "view", String(number), "--json", DETAIL_FIELDS]));
}

/** The pull request's address in what `gh pr create` printed: its last line. */
export function parseCreatedPullRequest(output: string): CreatedPullRequest {
  const match = /https:\/\/\S+\/pull\/(\d+)/.exec(output.trim().split(/\r?\n/).at(-1) ?? "");
  if (!match) {
    throw new Error("The pull request was created, but GitHub CLI did not say where it is.");
  }
  return { number: Number(match[1]), url: match[0] };
}

/**
 * Open a pull request for `branch`, which must be on GitHub already (`gitPushBranch`).
 * Values go to `gh` as `--name=value`, so none of them can be read as another option.
 */
export async function createPullRequest(
  cwd: string,
  branch: string,
  input: NewPullRequest,
): Promise<CreatedPullRequest> {
  const output = await gh(cwd, [
    "pr",
    "create",
    `--head=${branch}`,
    `--title=${input.title}`,
    `--body=${input.body}`,
    ...(input.base ? [`--base=${input.base}`] : []),
    ...(input.draft ? ["--draft"] : []),
  ]);
  return parseCreatedPullRequest(output);
}

/** What the pull request changes, as a unified diff. */
export async function pullRequestDiff(cwd: string, number: number): Promise<DiffResult> {
  const diff = await gh(cwd, ["pr", "diff", String(number), "--color", "never"]);
  const truncated = diff.length > MAX_DIFF_CHARS;
  return { diff: truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff, truncated };
}
