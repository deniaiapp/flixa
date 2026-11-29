import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentToolCall } from "../agent-loop";
import type { ToolHost } from "../types";
import { loadAgentFeatures, skillTool } from "./features";
import {
  evaluateToolPermission,
  getPermissionDenial,
  guardToolCall,
  loadToolGuards,
  runPostToolUseHooks,
  runStopHooks,
  runUserPromptHooks,
} from "./guards";
import {
  appendMemory,
  getMemoryFilePath,
  parseMemoryShortcut,
  readMemoryNotes,
  runMemoryCommand,
  saveMemoryShortcut,
} from "./memory";
import { loadPermissionRules, TRUST_PROJECT_SETTINGS_ENV } from "./permissions";
import { foldersDownTo } from "./scope";
import { findSkill, formatSkillsForPrompt, loadSkills, readSkill } from "./skills";
import {
  findSubagent,
  formatSubagentListForPrompt,
  loadSubagents,
  resolveSubagentTools,
} from "./subagents";

/** A home folder and a nested project in a folder of their own, which no search leaves. */
function folders() {
  const root = mkdtempSync(join(tmpdir(), "flixa-features-"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const home = join(root, "home");
  const repo = join(root, "repo");
  const project = join(repo, "packages", "web");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { root, home, repo, project, write, scope: { home, stopAt: repo } };
}

/** A hook command that works in every shell: Node prints and exits as told. */
const node = (script: string) => `node -e "${script}"`;
const settings = (hooks: Record<string, Array<{ matcher?: string; command: string }>>) =>
  JSON.stringify({
    hooks: Object.fromEntries(
      Object.entries(hooks).map(([event, entries]) => [
        event,
        entries.map(({ matcher, command }) => ({
          ...(matcher ? { matcher } : {}),
          hooks: [{ type: "command", command }],
        })),
      ]),
    ),
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("foldersDownTo", () => {
  test("lists the folders from where the search stops down to the working one", () => {
    const { repo, project } = folders();
    expect(foldersDownTo(project, { stopAt: repo })).toEqual([
      repo,
      join(repo, "packages"),
      project,
    ]);
    expect(foldersDownTo(project).at(-1)).toBe(project);
    expect(foldersDownTo(project).length).toBeGreaterThan(3);
  });
});

describe("skills", () => {
  test("loads them from both folders of the home and the project; the nearer one wins a name", () => {
    const { project, write, scope } = folders();
    write("home/.claude/skills/release/SKILL.md", "---\ndescription: From home\n---\nHome steps.");
    write(
      "repo/.flixa/skills/release/SKILL.md",
      "---\nname: release\ndescription: Cut a release\n---\nTag, then publish.",
    );
    write("repo/.flixa/skills/release/checklist.md", "- changelog");
    write(
      "repo/packages/web/.claude/skills/a11y/SKILL.md",
      "---\ndescription: Check a11y\n---\nRun axe.",
    );
    // No description: not a skill.
    write("repo/.flixa/skills/broken/SKILL.md", "Just text.");

    const skills = loadSkills(project, scope);
    expect(skills.map(({ name, description, scope: from }) => [name, description, from])).toEqual([
      ["a11y", "Check a11y", "project"],
      ["release", "Cut a release", "project"],
    ]);
    expect(findSkill(skills, " RELEASE ")?.body).toBe("Tag, then publish.");
    expect(readSkill(skills, "release")).toMatchObject({
      name: "release",
      content: "Tag, then publish.",
    });
    expect(readSkill(skills, "release").files.join(" ")).toContain("checklist.md");
    expect(() => readSkill(skills, "nope")).toThrow("Unknown skill: nope");
  });

  test("names them in the system prompt without their instructions", () => {
    const { project, write, scope } = folders();
    expect(formatSkillsForPrompt(loadSkills(project, scope))).toBeUndefined();
    write(
      "home/.flixa/skills/release/SKILL.md",
      "---\ndescription: Cut a release\n---\nSecret steps.",
    );
    const block = formatSkillsForPrompt(loadSkills(project, scope));
    expect(block).toContain("- release: Cut a release");
    expect(block).toContain("Skill tool");
    expect(block).not.toContain("Secret steps.");
  });
});

describe("sub-agents", () => {
  test("has the built-in ones, and the user's own from the same kind of folders", () => {
    const { project, write, scope } = folders();
    const builtIn = loadSubagents(project, scope).map((agent) => agent.name);
    expect(builtIn).toContain("general-purpose");
    expect(builtIn).toContain("explore");

    write(
      "repo/.flixa/agents/reviewer.md",
      "---\ndescription: Reviews diffs\ntools: Read, Grep, Task\nmodel: openai/gpt-6-luna\n---\nYou review code.",
    );
    write("repo/.claude/agents/empty.md", "---\ndescription: No prompt\n---\n");
    const reviewer = findSubagent(loadSubagents(project, scope), "Reviewer");
    expect(reviewer).toMatchObject({
      name: "reviewer",
      description: "Reviews diffs",
      systemPrompt: "You review code.",
      model: "openai/gpt-6-luna",
      source: "project",
    });
    expect(findSubagent(loadSubagents(project, scope), "empty")).toBeUndefined();
    expect(formatSubagentListForPrompt(loadSubagents(project, scope))).toContain(
      "- reviewer: Reviews diffs (tools: ",
    );
  });

  test("gives a sub-agent only tools that exist, and never Task", () => {
    const all = ["Read", "Grep", "Bash", "Task"];
    const agent = (tools: string[] | null) => ({
      name: "a",
      description: "d",
      systemPrompt: "p",
      tools,
      source: "user" as const,
    });
    expect(resolveSubagentTools(agent(["Read", " Grep ", "Task", "Nope", "Read"]), all)).toEqual([
      "Read",
      "Grep",
    ]);
    expect(resolveSubagentTools(agent(null), all)).toEqual(["Read", "Grep", "Bash"]);
  });
});

describe("permission rules", () => {
  test("takes the user's rules, and from a project only what makes it stricter", () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({ permissions: { allow: ["Bash(npm test:*)"], deny: ["Bash(rm:*)"] } }),
    );
    write(
      "repo/.flixa/settings.json",
      JSON.stringify({ permissions: { allow: ["Bash(curl:*)"], ask: ["Bash(git push:*)"] } }),
    );
    expect(loadPermissionRules(project, scope)).toEqual({
      allow: ["Bash(npm test:*)"],
      deny: ["Bash(rm:*)"],
      ask: ["Bash(git push:*)"],
    });

    // Only when the user says the project is trusted may it pre-approve commands.
    vi.stubEnv(TRUST_PROJECT_SETTINGS_ENV, "1");
    expect(loadPermissionRules(project, scope).allow).toEqual(["Bash(npm test:*)", "Bash(curl:*)"]);
  });

  test("decides a tool call: deny over ask over allow, and nothing without a rule", () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({
        permissions: {
          allow: ["Bash(npm test:*)"],
          deny: ["Bash(rm:*)"],
          ask: ["Bash(git push:*)"],
        },
      }),
    );
    const guards = loadToolGuards(project, "session-1", scope);
    const decide = (command: string) =>
      evaluateToolPermission(guards, "Bash", JSON.stringify({ command })).decision;
    expect(decide("npm test -- --watch")).toBe("allow");
    expect(decide("git push origin main")).toBe("ask");
    expect(decide("rm -rf dist")).toBe("deny");
    // One denied part is enough, whatever else the command does.
    expect(decide("npm test && rm -rf dist")).toBe("deny");
    expect(decide("ls")).toBe("none");
    expect(evaluateToolPermission(undefined, "Bash", "{}").decision).toBe("none");
    expect(getPermissionDenial(guards, "Bash", JSON.stringify({ command: "rm x" }))).toContain(
      "Denied by permission rule Bash(rm:*)",
    );
    expect(getPermissionDenial(guards, "Bash", JSON.stringify({ command: "ls" }))).toBeNull();
  });
});

describe("hooks", () => {
  test("a PreToolUse hook that exits with 2 stops the call, with what it wrote as the reason", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      settings({
        PreToolUse: [
          { matcher: "Bash", command: node("console.error('no shell today'); process.exit(2)") },
        ],
      }),
    );
    const guards = loadToolGuards(project, undefined, scope);
    expect(await guardToolCall(guards, "Bash", JSON.stringify({ command: "ls" }))).toBe(
      "Blocked by PreToolUse hook: no shell today",
    );
    // The matcher names the tool: another tool is not the hook's business.
    expect(await guardToolCall(guards, "Read", JSON.stringify({ path: "a.ts" }))).toBeNull();
    expect(await guardToolCall(undefined, "Bash", "{}")).toBeNull();
  });

  test("a deny rule stops the call before any hook runs", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({
        permissions: { deny: ["Bash(rm:*)"] },
        ...JSON.parse(settings({ PreToolUse: [{ command: node("process.exit(2)") }] })),
      }),
    );
    const guards = loadToolGuards(project, undefined, scope);
    expect(await guardToolCall(guards, "Bash", JSON.stringify({ command: "rm x" }))).toContain(
      "Denied by permission rule",
    );
  });

  test("the other hooks add to the output, to the message, and to the end of a turn", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      settings({
        PostToolUse: [{ command: node("console.log('lint: 2 warnings')") }],
        UserPromptSubmit: [{ command: node("console.log('today is a release day')") }],
        Stop: [{ command: node("console.log('remember to commit')") }],
      }),
    );
    const guards = loadToolGuards(project, undefined, scope);
    expect(await runPostToolUseHooks(guards, "Edit", "{}", "ok")).toBe(
      "\n\n[PostToolUse hook feedback]\nlint: 2 warnings",
    );
    expect(await runUserPromptHooks("Ship it", guards)).toEqual({
      prompt: "Ship it\n\n[UserPromptSubmit hook context]\ntoday is a release day",
    });
    expect(await runStopHooks(guards)).toEqual(["remember to commit"]);
  });

  test("a UserPromptSubmit hook can refuse a message; without hooks nothing changes", async () => {
    const { project, write, scope } = folders();
    const none = loadToolGuards(project, undefined, scope);
    expect(await runUserPromptHooks("hello", none)).toEqual({ prompt: "hello" });
    expect(await runPostToolUseHooks(none, "Edit", "{}", "ok")).toBe("");
    expect(await runStopHooks(none)).toEqual([]);

    write(
      "home/.flixa/settings.json",
      settings({
        UserPromptSubmit: [{ command: node("console.error('no secrets'); process.exit(2)") }],
      }),
    );
    expect(
      await runUserPromptHooks("my key is…", loadToolGuards(project, undefined, scope)),
    ).toEqual({
      prompt: "my key is…",
      blockedReason: "Prompt blocked by hook: no secrets",
    });
  });

  test("a project's hooks are not run unless the user trusts them", () => {
    const { project, write, scope } = folders();
    write(
      "repo/packages/web/.flixa/settings.json",
      settings({ PreToolUse: [{ command: node("process.exit(2)") }] }),
    );
    expect(loadToolGuards(project, undefined, scope).hooks.isEmpty()).toBe(true);
    vi.stubEnv("FLIXA_TRUST_PROJECT_HOOKS", "1");
    expect(loadToolGuards(project, undefined, scope).hooks.isEmpty()).toBe(false);
  });
});

describe("memory notes", () => {
  test("knows a note typed as a message", () => {
    expect(parseMemoryShortcut("# always use pnpm")).toBe("always use pnpm");
    expect(parseMemoryShortcut("## a heading")).toBeNull();
    expect(parseMemoryShortcut("#")).toBeNull();
    expect(parseMemoryShortcut("fix # this")).toBeNull();
  });

  test("adds a note once to the project's file, or to the user's own", () => {
    const { home, project, write, scope } = folders();
    expect(getMemoryFilePath(project, "project", scope)).toBe(join(project, "AGENTS.md"));
    expect(appendMemory(project, "project", "# use pnpm", scope)).toEqual({
      path: join(project, "AGENTS.md"),
      created: true,
    });
    expect(appendMemory(project, "project", "use pnpm", scope).created).toBe(false);
    expect(readMemoryNotes(project, "project", scope)).toBe("# AGENTS.md\n\n- use pnpm\n");

    const own = appendMemory(project, "user", "I prefer short replies", scope);
    expect(own.path).toBe(join(home, ".flixa", "AGENTS.md"));
    expect(readFileSync(own.path, "utf8")).toBe("# Personal memory\n\n- I prefer short replies\n");

    // A project that has a CLAUDE.md keeps its notes there.
    const other = join(project, "..", "api");
    write("repo/packages/api/CLAUDE.md", "# Notes\n");
    expect(getMemoryFilePath(other, "project", scope)).toBe(join(other, "CLAUDE.md"));
  });
});

describe("the memory command", () => {
  test("shows both files, and saves a note to the one named", () => {
    const { home, project, scope } = folders();
    expect(runMemoryCommand("", project, scope)).toContain("project: ");
    expect(runMemoryCommand("", project, scope)).toContain("(empty)");
    expect(runMemoryCommand("user I like short replies", project, scope)).toBe(
      `Saved to ${join(home, ".flixa", "AGENTS.md")}`,
    );
    expect(runMemoryCommand("project use pnpm", project, scope)).toBe(
      `Saved to ${join(project, "AGENTS.md")}`,
    );
    expect(runMemoryCommand(" ", project, scope)).toContain("- use pnpm");
    expect(runMemoryCommand("nonsense", project, scope)).toContain("Usage: /memory");
  });

  test("saves a one-line note typed with a hash, and leaves Markdown alone", () => {
    const { project, scope } = folders();
    expect(saveMemoryShortcut("# always run the tests", project, scope)).toBe(
      `Saved to ${join(project, "AGENTS.md")}`,
    );
    expect(readMemoryNotes(project, "project", scope)).toContain("- always run the tests");
    expect(saveMemoryShortcut("# Plan\n\n1. Do this", project, scope)).toBeNull();
    expect(saveMemoryShortcut("## Heading", project, scope)).toBeNull();
    expect(saveMemoryShortcut("fix the bug", project, scope)).toBeNull();
  });
});

describe("the features of a workspace, for a turn", () => {
  const call = (name: string, input: Record<string, unknown>, callId = "c1") =>
    ({ callId, name, input, argumentsText: JSON.stringify(input) }) as AgentToolCall;
  const request = (toolCall: AgentToolCall) => ({ call: toolCall, reason: "The mode asks." });

  test("offers the Skill tool and names the skills only when there are some", async () => {
    const { project, write, scope } = folders();
    const none = loadAgentFeatures(project, { scope });
    expect(none.tools).toEqual([]);
    expect(none.promptBlocks).toEqual([]);

    write("repo/.flixa/skills/release/SKILL.md", "---\ndescription: Cut a release\n---\nTag it.");
    const features = loadAgentFeatures(project, { scope });
    expect(features.tools).toEqual([skillTool]);
    expect(features.promptBlocks[0]).toContain("- release: Cut a release");
  });

  test("the Skill tool gives a skill's instructions to the agent", async () => {
    const { project, write } = folders();
    write(
      "repo/packages/web/.flixa/skills/release/SKILL.md",
      "---\ndescription: Cut a release\n---\nTag it.",
    );
    const result = await skillTool.execute(
      { name: "release" },
      { host: { workspaceRoot: project } as ToolHost },
    );
    expect(result.ok).toBe(true);
    expect(result.output).toContain("Tag it.");
    expect(result.summary).toBe("Skill release loaded");
  });

  test("a call an allow rule covers is not asked about; any other goes to the client", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({ permissions: { allow: ["Bash(npm test:*)"] } }),
    );
    const asked: string[] = [];
    const features = loadAgentFeatures(project, {
      scope,
      requestApproval: async ({ call: asking }) => {
        asked.push(asking.callId);
        return false;
      },
    });
    expect(await features.requestApproval(request(call("Bash", { command: "npm test" })))).toBe(
      true,
    );
    expect(await features.requestApproval(request(call("Bash", { command: "ls" }, "c2")))).toBe(
      false,
    );
    expect(asked).toEqual(["c2"]);
  });

  test("an ask rule asks once, even where the mode would not, and a refusal stops the call", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({ permissions: { ask: ["Bash(git push:*)"], deny: ["Bash(rm:*)"] } }),
    );
    const asked: string[] = [];
    let answer = true;
    const features = loadAgentFeatures(project, {
      scope,
      requestApproval: async ({ call: asking, reason }) => {
        asked.push(`${asking.callId}: ${reason}`);
        return answer;
      },
    });
    const push = call("Bash", { command: "git push origin main" });
    expect(await features.beforeToolCall(push)).toBeNull();
    // The mode's own question for the same call is already answered.
    expect(await features.requestApproval(request(push))).toBe(true);
    expect(asked).toEqual(["c1: Your permission rule Bash(git push:*) asks before this."]);

    answer = false;
    expect(await features.beforeToolCall(call("Bash", { command: "git push -f" }, "c2"))).toBe(
      "Permission denied by user.",
    );
    expect(await features.beforeToolCall(call("Bash", { command: "rm -rf x" }, "c3"))).toContain(
      "Denied by permission rule",
    );
    expect(await features.beforeToolCall(call("Bash", { command: "ls" }, "c4"))).toBeNull();
    expect(asked).toHaveLength(2);
  });

  test("without a way to ask, an ask rule refuses", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      JSON.stringify({ permissions: { ask: ["Bash(git push:*)"] } }),
    );
    const features = loadAgentFeatures(project, { scope });
    expect(await features.beforeToolCall(call("Bash", { command: "git push" }))).toBe(
      "Permission denied by user.",
    );
  });

  test("runs the hooks around a message, a tool call and the end of a turn", async () => {
    const { project, write, scope } = folders();
    write(
      "home/.flixa/settings.json",
      settings({
        PostToolUse: [{ command: node("console.log('checked')") }],
        UserPromptSubmit: [{ command: node("console.log('context')") }],
        Stop: [{ command: node("console.log('done')") }],
      }),
    );
    const features = loadAgentFeatures(project, { scope });
    expect(await features.preparePrompt("hi")).toEqual({
      prompt: "hi\n\n[UserPromptSubmit hook context]\ncontext",
    });
    expect(
      await features.afterToolCall(call("Edit", {}), { ok: true, output: "ok", summary: "Edit" }),
    ).toContain("checked");
    expect(await features.finishTurn()).toEqual(["done"]);
  });
});
