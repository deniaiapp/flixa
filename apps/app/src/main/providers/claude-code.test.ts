import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeClaudeTool, findClaudeOnPath, resolveConfiguredEffort } from "./claude-code";

describe("describeClaudeTool", () => {
  it("shows the file for file tools", () => {
    expect(describeClaudeTool("Edit", { file_path: "src/a.ts" })).toBe("Edit src/a.ts");
  });

  it("shows the first line of a shell command, shortened", () => {
    expect(describeClaudeTool("Bash", { command: "pnpm test\necho done" })).toBe("Bash: pnpm test");
    expect(describeClaudeTool("Bash", { command: "x".repeat(100) })).toHaveLength(84);
  });

  it("falls back to the tool name", () => {
    expect(describeClaudeTool("TodoWrite", { todos: [] })).toBe("TodoWrite");
  });
});

describe("findClaudeOnPath", () => {
  it("finds the executable in PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-claude-"));
    const name = process.platform === "win32" ? "claude.exe" : "claude";
    writeFileSync(join(dir, name), "");
    expect(findClaudeOnPath({ PATH: dir })).toBe(join(dir, name));
  });

  it("returns null when it is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "flixa-empty-"));
    expect(findClaudeOnPath({ PATH: dir })).toBeNull();
  });
});

describe("resolveConfiguredEffort", () => {
  it("is undefined when Claude Code's settings set no effort", () => {
    expect(resolveConfiguredEffort({}, "sonnet", {})).toBeUndefined();
    expect(resolveConfiguredEffort({ effortLevel: "turbo" }, "sonnet", {})).toBeUndefined();
  });

  it("uses the effort level of the settings", () => {
    expect(resolveConfiguredEffort({ effortLevel: "high" }, "sonnet", {})).toBe("high");
  });

  it("prefers the model's own entry, matched from the picker's alias", () => {
    const settings = {
      effortLevel: "low",
      modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } },
    };
    expect(resolveConfiguredEffort(settings, "opus", {})).toBe("xhigh");
    expect(resolveConfiguredEffort(settings, "sonnet", {})).toBe("low");
  });

  it("follows the `model` setting for the default model", () => {
    const settings = {
      model: "opus",
      modelSettings: { "claude-opus-5-5": { effortLevel: "high" } },
    };
    expect(resolveConfiguredEffort(settings, "default", {})).toBe("high");
    expect(resolveConfiguredEffort({ effortLevel: "medium" }, "default", {})).toBe("medium");
  });

  it("lets CLAUDE_CODE_EFFORT_LEVEL override the settings", () => {
    const env = { CLAUDE_CODE_EFFORT_LEVEL: "max" };
    expect(resolveConfiguredEffort({ effortLevel: "low" }, "sonnet", env)).toBe("max");
  });

  it("caps the effort at maxEffortLevel", () => {
    expect(
      resolveConfiguredEffort({ effortLevel: "xhigh", maxEffortLevel: "medium" }, "sonnet", {}),
    ).toBe("medium");
    expect(
      resolveConfiguredEffort({ effortLevel: "low", maxEffortLevel: "high" }, "sonnet", {}),
    ).toBe("low");
  });
});
