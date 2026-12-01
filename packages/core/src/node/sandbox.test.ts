import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { needsApproval } from "../approval";
import { bashTool } from "../tools/bash";
import { BackgroundProcessManager } from "./background";
import { createNodeToolHost } from "./host";
import {
  createCommandSandbox,
  loadSandboxSettings,
  sandboxNote,
  type SandboxNetwork,
} from "./sandbox";

const HELPER = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "native",
  "sandbox-windows",
  "target",
  "release",
  "flixa-sandbox.exe",
);
/** Built with `cargo build --release` in `native/sandbox-windows`; Windows only. */
const hasHelper = process.platform === "win32" && existsSync(HELPER);
/** Installed once, as administrator, with `flixa-sandbox net-install`. */
const hasNetworkFilters = hasHelper && spawnSync(HELPER, ["net-status"]).status === 0;

function folders() {
  const root = mkdtempSync(join(tmpdir(), "flixa-sandbox-test-"));
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  const outside = join(root, "outside");
  for (const folder of [join(home, ".flixa"), workspace, outside]) {
    mkdirSync(folder, { recursive: true });
  }
  const settings = (value: unknown) =>
    writeFileSync(join(home, ".flixa", "settings.json"), JSON.stringify(value));
  return { root, home, workspace, outside, settings, scope: { home, stopAt: workspace } };
}

describe("sandbox settings", () => {
  test("off unless the user turned it on in their own settings", () => {
    const { workspace, outside, settings, scope } = folders();
    expect(loadSandboxSettings(scope)).toEqual({
      enabled: false,
      writePaths: [],
      network: "allow",
    });
    expect(createCommandSandbox(workspace, { scope })).toBeNull();

    settings({ sandbox: { enabled: "yes" } });
    expect(loadSandboxSettings(scope).enabled).toBe(false);

    // A relative path would be another folder in every project: it is dropped.
    settings({ sandbox: { enabled: true, writePaths: [outside, "relative/cache", 7] } });
    expect(loadSandboxSettings(scope)).toEqual({
      enabled: true,
      writePaths: [outside],
      network: "allow",
    });

    // A project cannot turn the sandbox on or off, or widen it.
    settings({});
    mkdirSync(join(workspace, ".flixa"));
    writeFileSync(
      join(workspace, ".flixa", "settings.json"),
      JSON.stringify({ sandbox: { enabled: true, writePaths: ["C:\\"] } }),
    );
    expect(loadSandboxSettings(scope).enabled).toBe(false);
  });

  test("the network is the user's to restrict, and a value that is not known restricts it all", () => {
    const { settings, scope } = folders();
    for (const network of ["allow", "local", "deny"]) {
      settings({ sandbox: { enabled: true, network } });
      expect(loadSandboxSettings(scope).network).toBe(network);
    }
    settings({ sandbox: { enabled: true, network: "dney" } });
    expect(loadSandboxSettings(scope).network).toBe("deny");
    settings({ sandbox: { enabled: true, network: false } });
    expect(loadSandboxSettings(scope).network).toBe("deny");
  });

  test.skipIf(process.platform !== "win32")(
    "kept off the network without the filters that do it: commands do not run",
    () => {
      const { workspace } = folders();
      // Any program that fails `net-status` stands in for a helper without the filters.
      const sandbox = createCommandSandbox(workspace, {
        settings: { enabled: true, writePaths: [], network: "deny" },
        helperPath: process.execPath,
      });
      expect(() => sandbox?.wrap("pwsh", ["-Command", "1"])).toThrow(
        /keep commands off the network \("sandbox\.network": "deny"\), but cannot: .*net-install/,
      );
    },
  );

  test("a command may change the workspace, its other roots, a temp folder and the user's folders", () => {
    const { workspace, outside, root, scope } = folders();
    const sandbox = createCommandSandbox(workspace, {
      scope,
      settings: { enabled: true, writePaths: [outside], network: "allow" },
      additionalRoots: [join(root, "other")],
      helperPath: join(root, "no-helper.exe"),
    });
    expect(sandbox?.writePaths).toEqual([
      workspace,
      join(root, "other"),
      expect.stringContaining("flixa-sandbox"),
      outside,
    ]);
  });

  test("on but not to be had: commands do not run", async () => {
    const { workspace, root } = folders();
    const sandbox = createCommandSandbox(workspace, {
      settings: { enabled: true, writePaths: [], network: "allow" },
      helperPath: join(root, "no-helper.exe"),
    });
    expect(() => sandbox?.wrap("pwsh", ["-Command", "1"])).toThrow(
      /The sandbox is on, but .*Commands do not run without it/,
    );
    const host = createNodeToolHost({ workspaceRoot: workspace, sandbox });
    await expect(host.runCommand({ command: "echo hi", timeoutMs: 10_000 })).rejects.toThrow(
      "The sandbox is on, but",
    );
  });

  test("leaving the sandbox is the user's to allow in every mode", () => {
    const outside = { command: "pnpm install", run_outside_sandbox: true };
    for (const mode of ["ALL_APPROVE", "AUTO_APPROVE", "SAFE_APPROVE"] as const) {
      expect(needsApproval(bashTool, outside, mode)).toEqual({
        action: "ask",
        reason: "The command asks to run outside the sandbox.",
      });
    }
    expect(needsApproval(bashTool, { command: "pnpm install" }, "ALL_APPROVE").action).toBe(
      "allow",
    );
    // A blocked command stays blocked.
    expect(
      needsApproval(bashTool, { command: "rm -rf /", run_outside_sandbox: true }, "ALL_APPROVE")
        .action,
    ).toBe("deny");
  });
});

// Each command is a process of its own, behind the helper and a shell.
describe.skipIf(!hasHelper)("sandboxed commands (Windows)", { timeout: 60_000 }, () => {
  function setup(network: SandboxNetwork = "allow") {
    const made = folders();
    const sandbox = createCommandSandbox(made.workspace, {
      settings: { enabled: true, writePaths: [], network },
      helperPath: HELPER,
    });
    const background = new BackgroundProcessManager();
    const host = createNodeToolHost({ workspaceRoot: made.workspace, sandbox, background });
    const run = (command: string, unsandboxed = false) =>
      host.runCommand({ command, timeoutMs: 30_000, unsandboxed });
    // A command that succeeds has no note; this is what a failed one would say.
    const note = (result: { sandboxNote?: string }) =>
      result.sandboxNote ?? (sandbox ? sandboxNote(sandbox) : "");
    return { ...made, host, run, background, sandboxNote: note };
  }

  test("a command changes the workspace and its temp folder, and reads what is outside", async () => {
    const { workspace, outside, run } = setup();
    writeFileSync(join(outside, "notes.txt"), "from outside");
    mkdirSync(join(workspace, "src"));
    writeFileSync(join(workspace, "src", "old.txt"), "old");

    const result = await run(
      [
        "Set-Content -Path made.txt -Value 'made'",
        "Remove-Item src/old.txt",
        "Set-Content -Path (Join-Path $env:TEMP 't.txt') -Value 't'",
        `Get-Content '${join(outside, "notes.txt")}'`,
      ].join("; "),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("from outside");
    expect(readFileSync(join(workspace, "made.txt"), "utf-8")).toContain("made");
    expect(existsSync(join(workspace, "src", "old.txt"))).toBe(false);
    expect(result.sandboxNote).toContain("can read anything, but change only");
  });

  test("nothing outside can be written, deleted or renamed", async () => {
    const { outside, run } = setup();
    const kept = join(outside, "kept.txt");
    writeFileSync(kept, "kept");
    for (const command of [
      `Set-Content -Path '${join(outside, "new.txt")}' -Value 'x' -ErrorAction Stop`,
      `Set-Content -Path '${kept}' -Value 'changed' -ErrorAction Stop`,
      `Remove-Item '${kept}' -ErrorAction Stop`,
      `Rename-Item '${kept}' 'moved.txt' -ErrorAction Stop`,
      `New-Item -ItemType Directory '${join(outside, "dir")}' -ErrorAction Stop`,
    ]) {
      const result = await run(command);
      expect([command, result.exitCode]).toEqual([command, 1]);
    }
    expect(readFileSync(kept, "utf-8")).toBe("kept");
    expect(existsSync(join(outside, "new.txt"))).toBe(false);
    expect(existsSync(join(outside, "dir"))).toBe(false);

    // Outside the sandbox, with the user's leave, the same command works.
    const allowed = await run(`Set-Content -Path '${join(outside, "new.txt")}' -Value 'x'`, true);
    expect(allowed.exitCode).toBe(0);
    expect(allowed.sandboxNote).toBeUndefined();
    expect(existsSync(join(outside, "new.txt"))).toBe(true);
  });

  test("Bash tells the agent what a failed command ran in, and how to ask to leave it", async () => {
    const { outside, host } = setup();
    const target = join(outside, "cache.txt");
    const failed = await bashTool.execute(
      { command: `Set-Content -Path '${target}' -Value 'x' -ErrorAction Stop`, reason: "cache" },
      { host },
    );
    expect(failed.ok).toBe(false);
    expect(JSON.parse(failed.output).sandbox).toContain("run_outside_sandbox: true");

    const fine = await bashTool.execute(
      { command: "Write-Output 'fine'", reason: "say so" },
      { host },
    );
    expect(JSON.parse(fine.output)).not.toHaveProperty("sandbox");

    const outsideRun = await bashTool.execute(
      {
        command: `Set-Content -Path '${target}' -Value 'x'`,
        run_outside_sandbox: true,
        reason: "The cache is outside the workspace.",
      },
      { host },
    );
    expect(outsideRun.ok).toBe(true);
    expect(existsSync(target)).toBe(true);
  });

  test("a background command is sandboxed too", async () => {
    const { outside, workspace, host, background } = setup();
    const started = await host.startBackgroundCommand?.(
      `Set-Content -Path inside.txt -Value 'x'; Set-Content -Path '${join(outside, "bg.txt")}' -Value 'x'`,
    );
    expect(started?.id).toBeTruthy();
    for (let tries = 0; tries < 200 && !existsSync(join(workspace, "inside.txt")); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(join(workspace, "inside.txt"))).toBe(true);
    expect(existsSync(join(outside, "bg.txt"))).toBe(false);
    background.killAll();
  });

  // PowerShell's own sockets: no program beside the shell is needed. An address, not a
  // name, so that a refusal is the filter's and not the resolver's.
  const connect = (address: string) =>
    `try { [void][System.Net.Sockets.TcpClient]::new('${address}', $port); 'reached' } catch { 'refused ' + $_.Exception.InnerException.SocketErrorCode }`;
  const local = [
    "$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)",
    "$listener.Start()",
    "$port = $listener.LocalEndpoint.Port",
    connect("127.0.0.1"),
  ].join("; ");
  const out = ["$port = 443", connect("1.1.1.1")].join("; ");

  test("network allow: a command reaches this machine", async () => {
    const { run } = setup("allow");
    expect((await run(local)).stdout).toContain("reached");
  });

  test.skipIf(!hasNetworkFilters)(
    "network local and deny: what a command may reach, and the note says so",
    async () => {
      const lan = setup("local");
      const outward = await lan.run(out);
      expect(outward.stdout).toContain("refused AccessDenied");
      expect(lan.sandboxNote(outward)).toContain("this machine's own addresses");
      expect((await lan.run(local)).stdout).toContain("reached");

      const deny = setup("deny");
      expect((await deny.run(out)).stdout).toContain("refused AccessDenied");
      const loopback = await deny.run(local);
      expect(loopback.stdout).toContain("refused AccessDenied");
      expect(deny.sandboxNote(loopback)).toContain("localhost included");

      // Outside the sandbox, with the user's leave, the filters do not apply.
      expect((await deny.run(local, true)).stdout).toContain("reached");
    },
  );
});
