import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  builtInCommandNames,
  contextReport,
  expandCommandTemplate,
  findCustomCommand,
  listAgentCommands,
  parseCommandInvocation,
  parseFrontMatter,
  resolveAgentCommand,
} from "./commands";
import { loadCustomCommands } from "./node/commands";

/** A home folder and a project in a folder of their own, which the search does not leave. */
function folders() {
  const root = mkdtempSync(join(tmpdir(), "flixa-commands-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const home = join(root, "home");
  const project = join(root, "repo", "packages", "web");
  const load = (cwd: string | null = project, reserved?: string[]) =>
    loadCustomCommands(cwd ?? undefined, { home, stopAt: join(root, "repo"), reserved });
  return { root, home, project, write, load };
}

describe("parseCommandInvocation", () => {
  test("gives the name in lower case and what follows it", () => {
    expect(parseCommandInvocation("/Review  only the tests ")).toEqual({
      name: "review",
      args: "only the tests",
    });
    expect(parseCommandInvocation("  /compact")).toEqual({ name: "compact", args: "" });
    expect(parseCommandInvocation("/db:migrate up\nnow")).toEqual({
      name: "db:migrate",
      args: "up\nnow",
    });
  });

  test("is null for a message that does not begin with a command", () => {
    expect(parseCommandInvocation("fix /deploy")).toBeNull();
    expect(parseCommandInvocation("/")).toBeNull();
    expect(parseCommandInvocation("")).toBeNull();
  });
});

describe("parseFrontMatter", () => {
  test("reads the lines between the dashes and gives the rest as the body", () => {
    expect(
      parseFrontMatter('---\ndescription: "Ship it"\nargument-hint: <tag>\n---\n\nTag $1.\n'),
    ).toEqual({ meta: { description: "Ship it", "argument-hint": "<tag>" }, body: "Tag $1." });
    expect(parseFrontMatter("Just a prompt.\n")).toEqual({ meta: {}, body: "Just a prompt." });
    expect(parseFrontMatter("﻿---\r\ndescription: Windows\r\n---\r\nBody.\r\n")).toEqual({
      meta: { description: "Windows" },
      body: "Body.",
    });
  });
});

describe("expandCommandTemplate", () => {
  test("fills in all the arguments, or each one, in a single pass", () => {
    expect(expandCommandTemplate("Fix $ARGUMENTS now.", "the login page")).toBe(
      "Fix the login page now.",
    );
    expect(expandCommandTemplate("From $1 to $2 ($3).", 'main "my branch"')).toBe(
      "From main to my branch ().",
    );
    expect(expandCommandTemplate("Say $1.", "$2 twice")).toBe("Say $2.");
  });

  test("adds arguments at the end of a template that names none", () => {
    expect(expandCommandTemplate("Review the diff.\n", "only src")).toBe(
      "Review the diff.\n\nARGUMENTS: only src",
    );
    expect(expandCommandTemplate("Review the diff.", "")).toBe("Review the diff.");
  });
});

describe("loadCustomCommands", () => {
  test("reads both folders of the home and of the project; the nearer place and .flixa win", () => {
    const { home, project, root, write, load } = folders();
    write("home/.claude/commands/deploy.md", "---\ndescription: From home\n---\nDeploy.");
    write("home/.flixa/commands/notes.md", "# Write the release notes\nFor $1.");
    write("repo/.claude/commands/deploy.md", "---\ndescription: From the repository\n---\nShip.");
    write("repo/.flixa/commands/lint.md", "Lint everything.");
    write("repo/packages/web/.claude/commands/db/migrate.md", "Run the migration $ARGUMENTS.");
    write(
      "repo/packages/web/.flixa/commands/db/migrate.md",
      "---\nargument-hint: <name>\n---\nMigrate $1.",
    );
    write("repo/packages/web/.flixa/commands/empty.md", "---\ndescription: Nothing\n---\n");
    write("repo/packages/web/.flixa/commands/readme.txt", "Not a command.");
    write("repo/packages/web/.flixa/commands/bad name.md", "Not a command either.");
    // Above where the search stops.
    write(".flixa/commands/outside.md", "Never read.");

    expect(load()).toEqual([
      {
        name: "db:migrate",
        description: "Migrate $1.",
        argumentHint: "<name>",
        body: "Migrate $1.",
        source: join(project, ".flixa", "commands", "db", "migrate.md"),
        scope: "project",
      },
      {
        name: "deploy",
        description: "From the repository",
        body: "Ship.",
        source: join(root, "repo", ".claude", "commands", "deploy.md"),
        scope: "project",
      },
      {
        name: "lint",
        description: "Lint everything.",
        body: "Lint everything.",
        source: join(root, "repo", ".flixa", "commands", "lint.md"),
        scope: "project",
      },
      {
        name: "notes",
        description: "Write the release notes",
        body: "# Write the release notes\nFor $1.",
        source: join(home, ".flixa", "commands", "notes.md"),
        scope: "user",
      },
    ]);
  });

  test("leaves out reserved names, written with or without the slash", () => {
    const { write, load } = folders();
    write("home/.flixa/commands/help.md", "Mine.");
    write("home/.flixa/commands/Model.md", "Mine too.");
    write("home/.flixa/commands/deploy.md", "Deploy.");
    expect(load(null, ["/help", "model"]).map((command) => command.name)).toEqual(["deploy"]);
  });

  test("finds none where there are no folders, and reads only the home folder without one", () => {
    const { write, load } = folders();
    expect(load()).toEqual([]);
    write("repo/.flixa/commands/lint.md", "Lint.");
    expect(load(null)).toEqual([]);
  });

  test("skips a file that is too large", () => {
    const { write, load } = folders();
    write("home/.flixa/commands/huge.md", "x".repeat(70 * 1024));
    expect(load()).toEqual([]);
  });
});

describe("commands of the agent", () => {
  const custom = [
    {
      name: "deploy",
      description: "Deploy",
      body: "Deploy $ARGUMENTS.",
      source: "",
      scope: "project",
    },
    // Never a file's: the client runs these itself.
    { name: "context", description: "Mine", body: "Mine.", source: "", scope: "project" },
  ] as const;
  const withReview = [
    ...custom,
    {
      name: "Review",
      description: "My review",
      body: "My review of $1.",
      source: "",
      scope: "user",
    },
  ] as const;

  test("lists the built-in ones first, and /compact only for a client that summarizes", () => {
    const names = (compacts: boolean) =>
      listAgentCommands(custom, { compacts }).map((command) => command.name);
    expect(names(true)).toEqual([
      "compact",
      "context",
      "memory",
      "mcp",
      "init",
      "review",
      "deploy",
    ]);
    expect(names(false)).toEqual(["context", "memory", "mcp", "init", "review", "deploy"]);
    expect(builtInCommandNames()).toEqual([
      "compact",
      "context",
      "memory",
      "mcp",
      "init",
      "review",
    ]);
    expect(listAgentCommands(custom, { compacts: false })[4]).toEqual({
      name: "review",
      description: "Review the uncommitted changes",
      argumentHint: "[what to look at]",
    });
  });

  test("lets the user's own template take the place of a built-in prompt, not of /context", () => {
    expect(listAgentCommands(withReview, { compacts: true })).toEqual([
      {
        name: "compact",
        description: "Summarize the conversation to free up context",
        argumentHint: "[what to keep]",
      },
      { name: "context", description: "Show what the conversation's context holds" },
      {
        name: "memory",
        description: "Show or add memory notes",
        argumentHint: "[project|user <note>]",
      },
      {
        name: "mcp",
        description: "Show the MCP servers and their tools",
        argumentHint: "[approve|reconnect|login|logout <server>]",
      },
      { name: "init", description: "Create or improve AGENTS.md for this project" },
      { name: "deploy", description: "Deploy" },
      { name: "Review", description: "My review" },
    ]);
    expect(resolveAgentCommand("/review src", withReview, { compacts: true })).toEqual({
      kind: "prompt",
      prompt: "My review of src.",
    });
    expect(resolveAgentCommand("/context", withReview, { compacts: true })).toEqual({
      kind: "context",
    });
  });

  test("says what a command does, and leaves every other message alone", () => {
    const resolve = (message: string, compacts = true) =>
      resolveAgentCommand(message, custom, { compacts });
    expect(resolve("/compact keep the plan")).toEqual({
      kind: "compact",
      instructions: "keep the plan",
    });
    expect(resolve("/compact", false)).toBeNull();
    expect(resolve("  /context ")).toEqual({ kind: "context" });
    expect(resolve("/memory user I like short replies")).toEqual({
      kind: "memory",
      args: "user I like short replies",
    });
    expect(resolve("/deploy to staging")).toEqual({ kind: "prompt", prompt: "Deploy to staging." });
    const review = resolve("/REVIEW only the tests");
    expect(review?.kind === "prompt" && review.prompt).toContain(
      "Review the uncommitted changes in this workspace.",
    );
    expect(review?.kind === "prompt" && review.prompt).toContain("ARGUMENTS: only the tests");
    const init = resolve("/init");
    expect(init?.kind === "prompt" && init.prompt).toContain("# AGENTS.md");

    expect(resolve("/usr/bin/env is missing")).toBeNull();
    expect(resolve("fix /deploy")).toBeNull();
    expect(resolve("/")).toBeNull();
  });

  test("finds the prompt template a message calls", () => {
    expect(findCustomCommand(custom, "/Deploy  to prod")).toEqual({
      command: custom[0],
      args: "to prod",
    });
    expect(findCustomCommand(custom, "/unknown")).toBeNull();
    expect(findCustomCommand(custom, "deploy")).toBeNull();
  });
});

describe("contextReport", () => {
  test("is a table of the parts, largest first, with the share of each", () => {
    const report = contextReport(
      [
        { label: "System prompt", tokens: 500 },
        { label: "Tool results", tokens: 12_500 },
        { label: "Your messages", tokens: 2_000 },
      ],
      200_000,
    );
    expect(report.split("\n")).toEqual([
      "**Context:** about 15k tokens of 200k (8%). The numbers are estimates.",
      "",
      "| Part | Tokens | Share |",
      "| --- | ---: | ---: |",
      "| Tool results | 13k | 83% |",
      "| Your messages | 2.0k | 13% |",
      "| System prompt | 500 | 3% |",
    ]);
    expect(contextReport([]).split("\n")[0]).toBe(
      "**Context:** about 0 tokens. The numbers are estimates.",
    );
  });
});
