import { describe, expect, it } from "vitest";
import { claudeInstaller, runInstaller } from "./install";

describe("claudeInstaller", () => {
  it("runs Anthropic's PowerShell installer on Windows, without a profile or a prompt", () => {
    const launch = claudeInstaller("win32", () => "C:\\ps\\powershell.exe");
    expect(launch.command).toBe("C:\\ps\\powershell.exe");
    expect(launch.shown).toBe("irm https://claude.ai/install.ps1 | iex");
    expect(launch.args).toEqual([
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      launch.shown,
    ]);
  });

  it("runs the shell installer elsewhere", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(claudeInstaller(platform)).toEqual({
        command: "/bin/bash",
        args: ["-c", "curl -fsSL https://claude.ai/install.sh | bash"],
        shown: "curl -fsSL https://claude.ai/install.sh | bash",
      });
    }
  });
});

describe("runInstaller", () => {
  const node = (script: string) => ({
    command: process.execPath,
    args: ["-e", script],
    shown: "test",
  });

  it("succeeds when the installer ends with code 0", async () => {
    expect(await runInstaller(node("console.log('done')"))).toEqual({ ok: true, error: null });
  });

  it("gives what the installer printed last when it fails", async () => {
    const result = await runInstaller(node("console.error('no network'); process.exit(3)"));
    expect(result).toEqual({ ok: false, error: "no network" });
  });

  it("says so when the installer cannot be started or does not end", async () => {
    const missing = await runInstaller({ command: "no-such-program-xyz", args: [], shown: "" });
    expect(missing.ok).toBe(false);
    const stuck = await runInstaller(node("setTimeout(() => {}, 60000)"), 300);
    expect(stuck).toEqual({ ok: false, error: "The installer did not finish in time." });
  });
});
