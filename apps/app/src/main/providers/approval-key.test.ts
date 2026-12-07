import { describe, expect, it } from "vitest";
import { approvalKey, shellApprovalKey } from "./approval-key";

describe("approvalKey", () => {
  it("is the exact command for a shell command", () => {
    expect(approvalKey("Bash", { command: "  pnpm test " })).toBe("shell:pnpm test");
    expect(approvalKey("Bash", { command: "pnpm test --watch" })).not.toBe(
      approvalKey("Bash", { command: "pnpm test" }),
    );
    expect(shellApprovalKey("git status")).toBe("shell:git status");
  });

  it("tells a command that leaves the sandbox from the same one inside it", () => {
    expect(approvalKey("Bash", { command: "curl x", run_outside_sandbox: true })).toBe(
      "unsandboxed:curl x",
    );
  });

  it("is the tool for anything else", () => {
    expect(approvalKey("Edit", { file_path: "a.ts" })).toBe("tool:Edit");
    expect(approvalKey("mcp__db__query", {})).toBe("tool:mcp__db__query");
  });

  it("is null for what cannot be remembered", () => {
    expect(approvalKey("Bash", {})).toBeNull();
    expect(approvalKey("Bash", { command: "x".repeat(2001) })).toBeNull();
    expect(approvalKey("", {})).toBeNull();
  });
});
