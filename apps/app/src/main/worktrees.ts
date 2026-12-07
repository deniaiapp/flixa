import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  NO_PROJECT_ID,
  threadProject,
  type Project,
  type Thread,
  type ThreadWorktree,
} from "../shared/types";
import { gitWorktreeAdd, gitWorktreeRemove, gitWorktreeRestore, worktreeBranchName } from "./git";

/**
 * Worktrees of threads: a thread started with one works in a folder of its own under
 * `<app data>/worktrees`, on a branch made for it, while the project folder stays as the
 * user has it. Everything that runs `git worktree` goes through here.
 */

/** A folder name from a project's name: what every file system takes. */
function folderName(name: string): string {
  const clean = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 32);
  return clean || "project";
}

/**
 * Make a worktree for a new thread of `project`, on a branch named after `hint` (the
 * thread's first message). `dir` is the folder that holds every thread's worktree.
 */
export async function createThreadWorktree(
  dir: string,
  project: Project,
  threadId: string,
  hint: string,
): Promise<ThreadWorktree> {
  if (project.id === NO_PROJECT_ID) {
    throw new Error("A thread without a project has no repository to make a worktree of.");
  }
  await mkdir(dir, { recursive: true });
  const root = join(dir, `${folderName(project.name)}-${threadId.slice(0, 8)}`);
  const added = await gitWorktreeAdd(project.path, root, worktreeBranchName(hint, threadId));
  return {
    root,
    path: added.prefix ? join(root, added.prefix) : root,
    branch: added.branch,
    baseBranch: added.baseBranch,
  };
}

/**
 * The project as a thread's agent gets it: with the thread's worktree as its main folder,
 * made again from its branch when the folder was deleted by hand.
 */
export async function projectForRun(
  project: Project,
  thread: Pick<Thread, "worktree">,
): Promise<Project> {
  if (thread.worktree) {
    await gitWorktreeRestore(project.path, thread.worktree.root, thread.worktree.branch);
  }
  return threadProject(project, thread);
}

/**
 * Delete a thread's worktree folder, with what in it is not committed; its branch stays.
 * `project` is null when the project is gone: the folder is then deleted without git.
 */
export async function removeThreadWorktree(
  project: Project | null,
  worktree: ThreadWorktree,
): Promise<void> {
  await gitWorktreeRemove(project?.path ?? dirname(worktree.root), worktree.root);
}
