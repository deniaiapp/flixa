import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  diffSnapshots,
  diffUncommitted,
  gitBranches,
  gitCheckout,
  gitCommitAll,
  gitStatus,
  isObjectId,
  parseStatus,
  snapshotTree,
} from "./git";

describe("parseStatus", () => {
  it("reads the branch, its upstream, and how far apart they are", () => {
    const status = parseStatus("## main...origin/main [ahead 2, behind 1]\0");
    expect(status).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1 });
  });

  it("handles a new repository and a detached HEAD", () => {
    expect(parseStatus("## No commits yet on trunk\0").branch).toBe("trunk");
    expect(parseStatus("## HEAD (no branch)\0").branch).toBeNull();
  });

  it("lists changed files, skipping the old name of a rename", () => {
    const output = [
      "## main",
      " M src/a.ts",
      "A  new.ts",
      "R  after.md",
      "before.md",
      " D gone.ts",
      "?? notes with space.txt",
      "UU both.ts",
      "",
    ].join("\0");
    expect(parseStatus(output).files).toEqual([
      { path: "src/a.ts", status: "modified" },
      { path: "new.ts", status: "added" },
      { path: "after.md", status: "renamed" },
      { path: "gone.ts", status: "deleted" },
      { path: "notes with space.txt", status: "untracked" },
      { path: "both.ts", status: "conflicted" },
    ]);
  });
});

describe("git in a repository", () => {
  let repo = "";
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "flixa-git-test-"));
    run("init", "-q", "-b", "main");
    run("config", "user.email", "test@example.invalid");
    run("config", "user.name", "Test");
    run("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
    writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
    run("add", "-A");
    run("commit", "-q", "-m", "first");
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it("reports a folder outside any repository as not a repository", async () => {
    const outside = mkdtempSync(join(tmpdir(), "flixa-git-none-"));
    try {
      // A parent of the temp folder could itself be a repository; skip the check then.
      const status = await gitStatus(outside);
      if (!status.isRepo) {
        expect(await snapshotTree(outside)).toBeNull();
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("snapshots untracked files without touching the index", async () => {
    const before = await snapshotTree(repo);
    expect(isObjectId(before)).toBe(true);

    writeFileSync(join(repo, "a.txt"), "one\nTWO\n");
    writeFileSync(join(repo, "new file.txt"), "hello\n");
    writeFileSync(join(repo, "ignored.txt"), "secret\n");
    const after = await snapshotTree(repo);
    expect(after).not.toBe(before);

    // The real index still sees the new file as untracked and nothing as staged.
    expect(run("status", "--porcelain").split("\n").filter(Boolean).sort()).toEqual([
      " M a.txt",
      '?? "new file.txt"',
    ]);

    const turn = await diffSnapshots(repo, before!, after!);
    expect(turn.diff).toContain("+TWO");
    expect(turn.diff).toContain("b/new file.txt");
    expect(turn.diff).not.toContain("ignored.txt");

    const uncommitted = await diffUncommitted(repo);
    expect(uncommitted.diff).toBe(turn.diff);
    expect(uncommitted.truncated).toBe(false);
  });

  it("lists the status, creates a branch, and commits everything", async () => {
    const status = await gitStatus(repo);
    expect(status.isRepo).toBe(true);
    expect(status.branch).toBe("main");
    expect(status.files.map((file) => `${file.status} ${file.path}`).sort()).toEqual([
      "modified a.txt",
      "untracked new file.txt",
    ]);

    await gitCheckout(repo, "feature/x", true);
    expect((await gitStatus(repo)).branch).toBe("feature/x");
    expect((await gitBranches(repo)).sort()).toEqual(["feature/x", "main"]);

    expect(await gitCommitAll(repo, "second")).toMatch(/^[0-9a-f]+ second$/);
    expect((await gitStatus(repo)).files).toEqual([]);
    expect((await diffUncommitted(repo)).diff).toBe("");

    await gitCheckout(repo, "main", false);
    expect((await gitStatus(repo)).branch).toBe("main");
  });

  it("can leave whitespace-only changes out of a diff", async () => {
    const original = readFileSync(join(repo, "a.txt"), "utf8");
    writeFileSync(join(repo, "a.txt"), original.replace("two", "    two"));
    expect((await diffUncommitted(repo)).diff).toContain("+    two");
    expect((await diffUncommitted(repo, { ignoreWhitespace: true })).diff).toBe("");
    writeFileSync(join(repo, "a.txt"), original);
  });

  it("refuses bad branch names and missing snapshots", async () => {
    await expect(gitCheckout(repo, "--orphan", true)).rejects.toThrow(/valid branch name/);
    await expect(gitCheckout(repo, "a..b", true)).rejects.toThrow(/valid branch name/);
    await expect(gitCheckout(repo, "no-such-branch", false)).rejects.toThrow();
    await expect(diffSnapshots(repo, "", "")).rejects.toThrow(/no saved snapshot/);
    await expect(diffSnapshots(repo, "0".repeat(40), "1".repeat(40))).rejects.toThrow(
      /no longer in the repository/,
    );
    await expect(gitCommitAll(repo, "  ")).rejects.toThrow(/empty/);
  });
});
