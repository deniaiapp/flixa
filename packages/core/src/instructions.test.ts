import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { commitWorkflowGuidance, looksLikeCommitRequest } from "./instructions";
import {
  buildProjectContext,
  formatInstructionFiles,
  gitSnapshot,
  loadInstructionFiles,
  projectContextBlocks,
} from "./node/instructions";

/** A home folder and a nested project in a folder of their own, which the search does not leave. */
function folders() {
  const root = mkdtempSync(join(tmpdir(), "flixa-instructions-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const home = join(root, "home");
  const repo = join(root, "repo");
  const project = join(repo, "packages", "web");
  mkdirSync(project, { recursive: true });
  return { root, home, repo, project, write, options: { home, stopAt: repo } };
}

describe("looksLikeCommitRequest", () => {
  test("knows a request to commit, in English and Japanese", () => {
    expect(looksLikeCommitRequest("commit this")).toBe(true);
    expect(looksLikeCommitRequest("Run git  commit for me")).toBe(true);
    expect(looksLikeCommitRequest("これをコミットして")).toBe(true);
    expect(looksLikeCommitRequest("fix the committee page")).toBe(false);
    expect(looksLikeCommitRequest("  ")).toBe(false);
    expect(looksLikeCommitRequest(undefined)).toBe(false);
  });

  test("gives the guidance only for such a turn", () => {
    expect(commitWorkflowGuidance("add a button")).toBeUndefined();
    expect(commitWorkflowGuidance("commit it")).toContain("git status --short");
  });
});

describe("loadInstructionFiles", () => {
  test("reads the user's own first, then each folder down to the working one", () => {
    const { home, repo, project, write, options } = folders();
    write("home/.flixa/AGENTS.md", "Mine.\n");
    write("repo/CLAUDE.md", "Repo for Claude.");
    write("repo/AGENTS.md", "Repo.");
    write("repo/packages/web/AGENTS.md", "  Web.  ");
    write("repo/packages/web/.claude/CLAUDE.md", "Web for Claude.");
    write("repo/packages/AGENTS.md", "   ");
    // Above where the search stops.
    write("AGENTS.md", "Never read.");

    expect(loadInstructionFiles(project, options)).toEqual([
      { path: join(home, ".flixa", "AGENTS.md"), content: "Mine." },
      { path: join(repo, "CLAUDE.md"), content: "Repo for Claude." },
      { path: join(repo, "AGENTS.md"), content: "Repo." },
      { path: join(project, "AGENTS.md"), content: "Web." },
      { path: join(project, ".claude", "CLAUDE.md"), content: "Web for Claude." },
    ]);
  });

  test("finds none in a folder without them, and cuts a file that is too long", () => {
    const { project, write, options } = folders();
    expect(loadInstructionFiles(project, options)).toEqual([]);
    expect(formatInstructionFiles([])).toBeUndefined();
    write("repo/AGENTS.md", "x".repeat(50_000));
    const [file] = loadInstructionFiles(project, options);
    expect(file?.content).toHaveLength(40_000 + "\n…(truncated)".length);
    expect(file?.content.endsWith("…(truncated)")).toBe(true);
  });

  test("formats them as one block that names each file", () => {
    const block = formatInstructionFiles([
      { path: "/repo/AGENTS.md", content: "Use pnpm." },
      { path: "/repo/web/AGENTS.md", content: "Use vitest." },
    ]);
    expect(block).toContain("later files being more specific");
    expect(block).toContain("\n[Instructions: /repo/AGENTS.md]\nUse pnpm.");
    expect(block?.indexOf("Use pnpm.")).toBeLessThan(block?.indexOf("Use vitest.") ?? -1);
  });
});

describe("the project's context", () => {
  function repository() {
    const { repo, project, write, options } = folders();
    const run = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "ignore"] });
    run("init", "--quiet", "--initial-branch=main");
    run("config", "user.email", "test@example.com");
    run("config", "user.name", "Test");
    run("config", "commit.gpgsign", "false");
    write("repo/AGENTS.md", "Use pnpm.");
    run("add", "AGENTS.md");
    run("commit", "--quiet", "-m", "docs: add the agent guide");
    write("repo/packages/web/new.ts", "export {};\n");
    return { repo, project, options };
  }

  test("has no git snapshot outside of a repository", async () => {
    const { project, options } = folders();
    expect(await gitSnapshot(project)).toBeUndefined();
    expect(await buildProjectContext(project, options)).toBeUndefined();
  });

  test("names the branch, the changes and the last commits of a repository", async () => {
    const { project } = repository();
    const snapshot = await gitSnapshot(project);
    expect(snapshot).toContain("Current branch: main");
    // The new, untracked folder, as git names it from the working one.
    expect(snapshot).toContain("?? ../");
    expect(snapshot).toContain("docs: add the agent guide");
    expect(snapshot).toContain("It may become stale after tool calls");
  });

  test("puts the instruction files first, then git, then the commit guidance when asked for", async () => {
    const { project, options } = repository();
    const plain = await buildProjectContext(project, options);
    expect(plain).toContain("Use pnpm.");
    expect(plain).toContain("Current branch: main");
    expect(plain).not.toContain("Commit workflow guidance");

    const blocks = await projectContextBlocks(project, {
      ...options,
      latestUserPrompt: "commit it",
    });
    expect(Object.keys(blocks)).toEqual(["instructions", "git", "commit"]);
    const text = await buildProjectContext(project, { ...options, latestUserPrompt: "commit it" });
    expect(text).toBe([blocks.instructions, blocks.git, blocks.commit].join("\n\n"));
    expect(text?.indexOf("Use pnpm.")).toBeLessThan(text?.indexOf("Current branch") ?? -1);
    expect(text?.endsWith("confirm the resulting worktree state.")).toBe(true);
  });
});
