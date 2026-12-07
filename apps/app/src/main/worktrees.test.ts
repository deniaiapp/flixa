import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_PROJECT, threadProject, type Project } from "../shared/types";
import { gitCommitAll, gitPushBranch, gitStatus, worktreeBranchName } from "./git";
import { createThreadWorktree, projectForRun, removeThreadWorktree } from "./worktrees";

describe("worktreeBranchName", () => {
  it("names the branch after the first words of the message", () => {
    expect(worktreeBranchName("Fix the login redirect, please!", "1a2b3c4d-0000")).toBe(
      "flixa/fix-the-login-redirect-please-1a2b",
    );
  });

  it("keeps the name short", () => {
    const name = worktreeBranchName(
      "internationalization of everything everywhere in the application",
      "abcdef12-3456",
    );
    expect(name).toBe("flixa/internationalization-of-everything-abcd");
  });

  it("falls back to the thread's id for text without Latin letters", () => {
    expect(worktreeBranchName("ログインを直して", "1A2B3C4D-0000")).toBe("flixa/1a2b3c4d");
    expect(worktreeBranchName("", "1a2b3c4d-0000")).toBe("flixa/1a2b3c4d");
  });
});

describe("a thread's worktree", () => {
  let base = "";
  let repo = "";
  let worktrees = "";
  let project: Project;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "flixa-worktree-test-"));
    repo = join(base, "repo");
    worktrees = join(base, "worktrees");
    mkdirSync(join(repo, "packages", "app"), { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "test@example.invalid");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    // A checkout gives the files back as they were committed, on Windows too.
    git(repo, "config", "core.autocrlf", "false");
    writeFileSync(join(repo, "a.txt"), "one\n");
    writeFileSync(join(repo, "packages", "app", "b.txt"), "two\n");
    writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(repo, "ignored.txt"), "secret\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    project = { id: "p1", name: "My Repo!", path: repo, createdAt: 0 };
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  });

  it("is a folder of its own on a new branch, and leaves the project as it is", async () => {
    writeFileSync(join(repo, "a.txt"), "one\nnot committed\n");
    const worktree = await createThreadWorktree(worktrees, project, "11112222-aaaa", "Add tests");

    expect(worktree.branch).toBe("flixa/add-tests-1111");
    expect(worktree.baseBranch).toBe("main");
    expect(worktree.root).toBe(join(worktrees, "My-Repo-11112222"));
    expect(worktree.path).toBe(worktree.root);
    // The commit's files are there; what was not committed and what git ignores are not.
    expect(readFileSync(join(worktree.path, "a.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(worktree.path, "ignored.txt"))).toBe(false);
    expect((await gitStatus(worktree.path)).branch).toBe("flixa/add-tests-1111");

    // Work in the worktree does not show in the project folder, nor the other way round.
    writeFileSync(join(worktree.path, "new.txt"), "from the thread\n");
    await gitCommitAll(worktree.path, "from the thread");
    expect(existsSync(join(repo, "new.txt"))).toBe(false);
    const status = await gitStatus(repo);
    expect(status.branch).toBe("main");
    expect(status.files).toEqual([{ path: "a.txt", status: "modified" }]);
    expect(threadProject(project, { worktree }).path).toBe(worktree.path);
    expect(threadProject(project, {}).path).toBe(repo);

    // Deleted with what is not committed in it; the branch and its commit stay.
    writeFileSync(join(worktree.path, "scratch.txt"), "not committed\n");
    await removeThreadWorktree(project, worktree);
    expect(existsSync(worktree.root)).toBe(false);
    expect(git(repo, "log", "-1", "--format=%s", "flixa/add-tests-1111").trim()).toBe(
      "from the thread",
    );
    expect(git(repo, "worktree", "list").trim().split("\n")).toHaveLength(1);
    git(repo, "checkout", "-q", "--", "a.txt");
  });

  it("works in the project's own folder of a larger repository", async () => {
    const inner: Project = { ...project, id: "p2", path: join(repo, "packages", "app") };
    const worktree = await createThreadWorktree(worktrees, inner, "33334444-bbbb", "");
    expect(worktree.branch).toBe("flixa/33334444");
    expect(worktree.path).toBe(join(worktree.root, "packages", "app"));
    expect(readFileSync(join(worktree.path, "b.txt"), "utf8")).toBe("two\n");
    await removeThreadWorktree(inner, worktree);
  });

  it("takes another name when the branch exists, and comes back when its folder is deleted", async () => {
    git(repo, "branch", "flixa/again-5555");
    const worktree = await createThreadWorktree(worktrees, project, "55556666-cccc", "again");
    expect(worktree.branch).toBe("flixa/again-5555-2");

    writeFileSync(join(worktree.path, "kept.txt"), "committed\n");
    await gitCommitAll(worktree.path, "kept");
    rmSync(worktree.root, { recursive: true, force: true });
    const forRun = await projectForRun(project, { worktree });
    expect(forRun.path).toBe(worktree.path);
    expect(readFileSync(join(worktree.path, "kept.txt"), "utf8")).toBe("committed\n");

    // Without the project (it was removed), the folder is still deleted.
    await removeThreadWorktree(null, worktree);
    expect(existsSync(worktree.root)).toBe(false);
  });

  it("needs a repository with a commit", async () => {
    const empty = join(base, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q", "-b", "main");
    await expect(
      createThreadWorktree(worktrees, { ...project, path: empty }, "77778888-dddd", "x"),
    ).rejects.toThrow(/has none yet/);
    await expect(
      createThreadWorktree(worktrees, { ...NO_PROJECT, path: empty }, "77778888-dddd", "x"),
    ).rejects.toThrow(/without a project/);
  });

  it("pushes the branch to the repository's remote and follows it", async () => {
    const remote = join(base, "remote.git");
    git(base, "init", "-q", "--bare", remote);
    git(repo, "remote", "add", "origin", remote);
    const worktree = await createThreadWorktree(worktrees, project, "9999aaaa-eeee", "push me");
    writeFileSync(join(worktree.path, "pushed.txt"), "pushed\n");
    await gitCommitAll(worktree.path, "pushed");

    expect(await gitPushBranch(worktree.path)).toBe("flixa/push-me-9999");
    expect(git(remote, "log", "-1", "--format=%s", "flixa/push-me-9999").trim()).toBe("pushed");
    expect((await gitStatus(worktree.path)).upstream).toBe("origin/flixa/push-me-9999");

    git(worktree.path, "checkout", "-q", "--detach");
    await expect(gitPushBranch(worktree.path)).rejects.toThrow(/detached HEAD/);
    await removeThreadWorktree(project, worktree);
  });
});
