import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, rmdir } from "node:fs/promises";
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

/** Run git without a shell. Never prompts, and never takes the repository's optional locks. */
function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
  input?: string,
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
      },
      (error, stdout, stderr) => {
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
