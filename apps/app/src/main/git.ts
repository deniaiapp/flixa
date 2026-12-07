import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import type { DiffResult, GitFileChange, GitStatus } from "../shared/types";

/** The tree of a commit with no files; what a repository without commits is compared to. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Diffs longer than this are cut; the panel says so. */
const MAX_DIFF_CHARS = 1_500_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** How long a push may take before it is given up (a sign-in that waits for nobody). */
const PUSH_TIMEOUT_MS = 120_000;

/** Run git without a shell. Never prompts, and never takes the repository's optional locks. */
function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
  input?: string,
  timeout?: number,
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...env },
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: "utf8",
        ...(timeout ? { timeout } : {}),
      },
      (error, stdout, stderr) => {
        if (error?.killed) {
          reject(new Error("git took too long and was stopped."));
          return;
        }
        if (error && typeof error.code !== "number") {
          // git is not installed, or the output was too large.
          reject(error);
          return;
        }
        resolve({ code: error ? (error.code as number) : 0, stdout, stderr });
      },
    );
    if (input !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(input);
    }
  });
}

function fail(result: GitResult, fallback: string): never {
  throw new Error(result.stderr.trim() || result.stdout.trim() || fallback);
}

const STATUS_CODES: Record<string, GitFileChange["status"]> = {
  M: "modified",
  T: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "added",
};

function fileStatus(index: string, worktree: string): GitFileChange["status"] {
  if (index === "?" && worktree === "?") {
    return "untracked";
  }
  if (index === "U" || worktree === "U" || (index === "A" && worktree === "A")) {
    return "conflicted";
  }
  if (index === "D" && worktree === "D") {
    return "conflicted";
  }
  return STATUS_CODES[index] ?? STATUS_CODES[worktree] ?? "modified";
}

/** Parse `git status --porcelain=v1 -b -z`. */
export function parseStatus(output: string): Omit<GitStatus, "isRepo"> {
  const status: Omit<GitStatus, "isRepo"> = {
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
  };
  const entries = output.split("\0");
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? "";
    if (entry.startsWith("## ")) {
      const header = entry.slice(3);
      const counts = /\[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\]$/.exec(header);
      status.ahead = Number(counts?.[1] ?? 0);
      status.behind = Number(counts?.[2] ?? 0);
      const names = header.replace(/ \[[^\]]*\]$/, "");
      if (names.startsWith("No commits yet on ")) {
        status.branch = names.slice("No commits yet on ".length);
      } else if (!names.startsWith("HEAD (no branch)")) {
        const [branch, upstream] = names.split("...");
        status.branch = branch ?? null;
        status.upstream = upstream ?? null;
      }
      continue;
    }
    if (entry.length < 4) {
      continue;
    }
    const index = entry[0] ?? " ";
    const worktree = entry[1] ?? " ";
    status.files.push({ path: entry.slice(3), status: fileStatus(index, worktree) });
    if (index === "R" || index === "C") {
      // The next entry is the path the file was renamed or copied from.
      i += 1;
    }
  }
  return status;
}

const NOT_A_REPO: GitStatus = {
  isRepo: false,
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [],
};

/** The folder's branch and changed files; `isRepo` is false outside a repository or without git. */
export async function gitStatus(cwd: string): Promise<GitStatus> {
  let result: GitResult;
  try {
    result = await git(cwd, ["status", "--porcelain=v1", "-b", "-z", "--untracked-files=all"]);
    // `-z` already prints paths unquoted.
  } catch {
    return NOT_A_REPO;
  }
  if (result.code !== 0) {
    return NOT_A_REPO;
  }
  return { isRepo: true, ...parseStatus(result.stdout) };
}

/** Tracked and untracked files, minus ignored ones; null outside a repository. */
export async function gitListFiles(cwd: string): Promise<string[] | null> {
  let result: GitResult;
  try {
    result = await git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  } catch {
    return null;
  }
  if (result.code !== 0) {
    return null;
  }
  return [...new Set(result.stdout.split("\0").filter(Boolean))];
}

/** Local branches, most recently committed first. */
export async function gitBranches(cwd: string): Promise<string[]> {
  const result = await git(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)",
    "refs/heads",
  ]);
  if (result.code !== 0) {
    fail(result, "Could not list branches.");
  }
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

/** Switch to a branch, or create it from the current commit and switch to it. */
export async function gitCheckout(cwd: string, branch: string, create: boolean): Promise<void> {
  const name = branch.trim();
  if (!name || name.startsWith("-")) {
    throw new Error("That is not a valid branch name.");
  }
  const valid = await git(cwd, ["check-ref-format", "--branch", name]);
  if (valid.code !== 0) {
    throw new Error("That is not a valid branch name.");
  }
  const result = await git(cwd, create ? ["checkout", "-b", name] : ["checkout", name, "--"]);
  if (result.code !== 0) {
    fail(result, "Could not switch branches.");
  }
}

/**
 * Write the working folder (tracked and untracked files, minus ignored ones) as a tree
 * object and return its id, without touching the repository's index, HEAD, or files.
 * Returns null outside a repository. The tree is unreferenced, so `git gc` may remove it
 * after its grace period (two weeks by default).
 */
export async function snapshotTree(cwd: string): Promise<string | null> {
  let indexPath: GitResult;
  try {
    indexPath = await git(cwd, ["rev-parse", "--git-path", "index"]);
  } catch {
    return null;
  }
  if (indexPath.code !== 0) {
    return null;
  }
  const scratch = await mkdtemp(join(tmpdir(), "flixa-index-"));
  try {
    const tempIndex = join(scratch, "index");
    const realIndex = indexPath.stdout.trim();
    // Starting from the real index lets git skip files it already knows are unchanged.
    await copyFile(isAbsolute(realIndex) ? realIndex : join(cwd, realIndex), tempIndex).catch(
      () => undefined,
    );
    const env = { GIT_INDEX_FILE: tempIndex };
    const added = await git(cwd, ["add", "-A", "--", "."], env);
    if (added.code !== 0) {
      return null;
    }
    const tree = await git(cwd, ["write-tree"], env);
    const id = tree.stdout.trim();
    return tree.code === 0 && isObjectId(id) ? id : null;
  } catch {
    return null;
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function isObjectId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);
}

export interface DiffOptions {
  /** Leave out changes that are only whitespace. */
  ignoreWhitespace?: boolean;
}

async function diffTrees(
  cwd: string,
  before: string,
  after: string,
  options: DiffOptions = {},
): Promise<DiffResult> {
  const result = await git(cwd, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "-M",
    ...(options.ignoreWhitespace ? ["-w"] : []),
    before,
    after,
    "--",
  ]);
  if (result.code !== 0) {
    fail(result, "Could not read the changes.");
  }
  const truncated = result.stdout.length > MAX_DIFF_CHARS;
  return { diff: truncated ? result.stdout.slice(0, MAX_DIFF_CHARS) : result.stdout, truncated };
}

/** Everything that differs from the last commit, untracked files included. */
export async function diffUncommitted(cwd: string, options: DiffOptions = {}): Promise<DiffResult> {
  const tree = await snapshotTree(cwd);
  if (!tree) {
    throw new Error("This folder is not a git repository.");
  }
  const head = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]);
  return diffTrees(cwd, head.code === 0 ? head.stdout.trim() : EMPTY_TREE, tree, options);
}

/** What changed between two snapshots taken with `snapshotTree`. */
export async function diffSnapshots(
  cwd: string,
  before: string,
  after: string,
  options: DiffOptions = {},
): Promise<DiffResult> {
  if (!isObjectId(before) || !isObjectId(after)) {
    throw new Error("This turn has no saved snapshot.");
  }
  try {
    return await diffTrees(cwd, before, after, options);
  } catch {
    throw new Error(
      "This turn's snapshot is no longer in the repository (git removes old ones when it cleans up).",
    );
  }
}

/**
 * Make the files under `cwd` match a snapshot taken with `snapshotTree`: files changed or
 * deleted since are written back, files added since are removed. Ignored files, the index,
 * and branches are not touched. Returns a snapshot of the folder as it was just before, so
 * the restore can be undone, and how many files changed.
 */
export async function restoreSnapshot(
  cwd: string,
  tree: string,
): Promise<{ undoTree: string; changed: number }> {
  if (!isObjectId(tree)) {
    throw new Error("This turn has no saved snapshot.");
  }
  const exists = await git(cwd, ["cat-file", "-e", `${tree}^{tree}`]).catch(() => null);
  if (!exists) {
    throw new Error("This folder is not a git repository.");
  }
  if (exists.code !== 0) {
    throw new Error(
      "This turn's snapshot is no longer in the repository (git removes old ones when it cleans up).",
    );
  }
  const current = await snapshotTree(cwd);
  if (!current) {
    throw new Error("This folder is not a git repository.");
  }
  if (current === tree) {
    return { undoTree: current, changed: 0 };
  }
  // `--relative` keeps this to the project folder when it is a subfolder of a repository.
  const diff = await git(cwd, [
    "diff",
    "--name-status",
    "-z",
    "--no-renames",
    "--relative",
    tree,
    current,
    "--",
  ]);
  if (diff.code !== 0) {
    fail(diff, "Could not compare the snapshot.");
  }
  const fields = diff.stdout.split("\0");
  const added: string[] = [];
  const restored: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const path = fields[i + 1] ?? "";
    if (path) {
      // "Added" since the snapshot means the snapshot does not have the file.
      (fields[i] === "A" ? added : restored).push(path);
    }
  }

  const root = resolvePath(cwd);
  for (const path of added) {
    const target = resolvePath(root, path);
    const inside = relative(root, target);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
      continue;
    }
    await rm(target, { force: true });
    // Remove folders this leaves empty, up to the project folder.
    for (let dir = dirname(target); dir !== root && dir.startsWith(root); dir = dirname(dir)) {
      if (
        !(await rmdir(dir).then(
          () => true,
          () => false,
        ))
      ) {
        break;
      }
    }
  }

  if (restored.length > 0) {
    const scratch = await mkdtemp(join(tmpdir(), "flixa-index-"));
    try {
      const env = { GIT_INDEX_FILE: join(scratch, "index") };
      const read = await git(cwd, ["read-tree", tree], env);
      if (read.code !== 0) {
        fail(read, "Could not read the snapshot.");
      }
      const written = await git(
        cwd,
        ["checkout-index", "--force", "-z", "--stdin"],
        env,
        restored.map((path) => `${path}\0`).join(""),
      );
      if (written.code !== 0) {
        fail(written, "Could not restore the files.");
      }
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return { undoTree: current, changed: added.length + restored.length };
}

/** Stage every change and commit it. Returns the new commit's short id and subject. */
export async function gitCommitAll(cwd: string, message: string): Promise<string> {
  const text = message.trim();
  if (!text) {
    throw new Error("The commit message is empty.");
  }
  const added = await git(cwd, ["add", "-A", "--", "."]);
  if (added.code !== 0) {
    fail(added, "Could not stage the changes.");
  }
  const committed = await git(cwd, ["commit", "-m", text]);
  if (committed.code !== 0) {
    fail(committed, "Could not commit.");
  }
  const head = await git(cwd, ["log", "-1", "--format=%h %s"]);
  return head.stdout.trim();
}

/** The branch `cwd` is on; null on a detached HEAD or outside a repository. */
async function currentBranch(cwd: string): Promise<string | null> {
  const head = await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null);
  const name = head?.code === 0 ? head.stdout.trim() : "";
  return name || null;
}

/**
 * A branch name for a thread's worktree: `flixa/` and a few words of what the thread is
 * about (its first message), with part of the thread's id so two threads do not meet.
 * Text without Latin letters or digits gives the id alone.
 */
export function worktreeBranchName(hint: string, threadId: string): string {
  const id = threadId.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
  const words = hint
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  let slug = "";
  for (const word of words.slice(0, 6)) {
    if (slug.length + word.length + 1 > 36) {
      break;
    }
    slug = slug ? `${slug}-${word}` : word;
  }
  return slug ? `flixa/${slug}-${id.slice(0, 4)}` : `flixa/${id.slice(0, 8)}`;
}

export interface AddedWorktree {
  /** The branch made for it. */
  branch: string;
  /** The branch the repository was on, which the new one starts from; null when detached. */
  baseBranch: string | null;
  /** `cwd`'s place inside its repository (empty at its top), with forward slashes. */
  prefix: string;
}

/**
 * Add a working folder of `cwd`'s repository at `root`, on a new branch that starts at the
 * commit `cwd` is on. The repository's own folder, index and branch are not touched. Files
 * git ignores are not in the new folder.
 */
export async function gitWorktreeAdd(
  cwd: string,
  root: string,
  branch: string,
): Promise<AddedWorktree> {
  const prefix = await git(cwd, ["rev-parse", "--show-prefix"]).catch(() => null);
  if (!prefix || prefix.code !== 0) {
    throw new Error("This folder is not a git repository.");
  }
  const head = await git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) {
    throw new Error("A worktree starts from a commit, and this repository has none yet.");
  }
  let name = branch;
  // A branch of that name from before (a thread deleted with its branch kept) stays as it is.
  for (let attempt = 2; attempt < 50; attempt += 1) {
    const taken = await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`]);
    if (taken.code !== 0) {
      break;
    }
    name = `${branch}-${attempt}`;
  }
  const valid = await git(cwd, ["check-ref-format", "--branch", name]);
  if (valid.code !== 0) {
    throw new Error("That is not a valid branch name.");
  }
  const baseBranch = await currentBranch(cwd);
  const added = await git(cwd, ["worktree", "add", "-b", name, root, head.stdout.trim()]);
  if (added.code !== 0) {
    fail(added, "Could not add the worktree.");
  }
  return { branch: name, baseBranch, prefix: prefix.stdout.trim().replace(/\/$/, "") };
}

/**
 * Put a worktree's folder back when it is gone (deleted by hand), on the branch it had.
 * Does nothing while the folder exists.
 */
export async function gitWorktreeRestore(cwd: string, root: string, branch: string): Promise<void> {
  const exists = await stat(root).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
  if (exists) {
    return;
  }
  await mkdir(dirname(root), { recursive: true });
  // The repository still lists the folder that is gone.
  await git(cwd, ["worktree", "prune"]).catch(() => undefined);
  const added = await git(cwd, ["worktree", "add", root, branch]).catch(() => null);
  if (!added || added.code !== 0) {
    const reason = added?.stderr.trim();
    throw new Error(
      `This thread's worktree folder is gone and could not be made again from the branch ${branch}.${
        reason ? `\n${reason}` : ""
      }`,
    );
  }
}

/**
 * Remove a worktree's folder, with whatever in it is not committed. Its branch and commits
 * stay in the repository. A folder some program still holds open (on Windows, an agent that
 * is only now ending) is tried a few times.
 */
export async function gitWorktreeRemove(cwd: string, root: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const removed = await git(cwd, ["worktree", "remove", "--force", root]).catch(() => null);
    if (removed?.code === 0) {
      return;
    }
    if (removed && /is not a working tree|not a git repository/i.test(removed.stderr)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
  }
  // The repository is gone or does not know the folder: delete it, and let git forget it.
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  await git(cwd, ["worktree", "prune"]).catch(() => undefined);
}

/**
 * Push the branch `cwd` is on to its remote, and make that its upstream: the remote the
 * branch already follows, else `origin`, else the repository's only one. The one command
 * here that reaches the network; it runs only when the user creates a pull request.
 * Returns the branch.
 */
export async function gitPushBranch(cwd: string): Promise<string> {
  const branch = await currentBranch(cwd);
  if (!branch) {
    throw new Error("Check out a branch first: a detached HEAD cannot be pushed.");
  }
  const configured = await git(cwd, ["config", "--get", `branch.${branch}.remote`]);
  let remote = configured.code === 0 ? configured.stdout.trim() : "";
  if (!remote || remote === ".") {
    const remotes = (await git(cwd, ["remote"])).stdout.split(/\r?\n/).filter(Boolean);
    remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? (remotes[0] ?? "") : "";
    if (!remote) {
      throw new Error(
        remotes.length === 0
          ? "This repository has no remote to push to."
          : "This repository has several remotes and none is named origin. Push the branch once from a terminal to choose one.",
      );
    }
  }
  const pushed = await git(
    cwd,
    ["push", "--set-upstream", remote, `refs/heads/${branch}:refs/heads/${branch}`],
    {},
    undefined,
    PUSH_TIMEOUT_MS,
  );
  if (pushed.code !== 0) {
    fail(pushed, "Could not push the branch.");
  }
  return branch;
}
