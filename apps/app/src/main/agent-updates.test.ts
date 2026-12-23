import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type AgentProgramId, type Settings } from "../shared/types";
import { AgentUpdates, antigravityPlatform, isNewer, packageOf, versionIn } from "./agent-updates";
import type { InstallerLaunch } from "./install";

const windows = process.platform === "win32";
const tempDir = () => mkdtempSync(join(tmpdir(), "flixa-agents-"));

function write(path: string, text = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** npm's global folder with a package in it, as npm lays it out on this system. */
function npmGlobal(prefix: string, program: string, name: string, version: string) {
  const root = join(prefix, ...(windows ? [] : ["lib"]), "node_modules", ...name.split("/"));
  write(join(root, "package.json"), JSON.stringify({ name, version }));
  write(join(root, "bin", `${program}.js`));
  const bin = windows ? prefix : join(prefix, "bin");
  if (windows) {
    write(
      join(bin, `${program}.cmd`),
      `@"node" "%~dp0\\node_modules\\${name.replace("/", "\\")}\\bin\\${program}.js" %*`,
    );
    write(join(bin, "npm.cmd"));
  } else {
    // A plain file in place of npm's link; the package is found through the path below.
    write(join(bin, program));
    write(join(bin, "npm"));
  }
  return { root, bin };
}

describe("packageOf", () => {
  it.runIf(windows)("reads npm's and pnpm's Windows launchers", () => {
    const prefix = tempDir();
    const { bin, root } = npmGlobal(prefix, "codex", "@openai/codex", "1.0.0");
    expect(packageOf(join(bin, "codex.cmd"), ["@openai/codex"])).toEqual({
      name: "@openai/codex",
      root,
      manager: "npm",
      prefix,
    });
    const shim = join(tempDir(), "pnpm", "bin", "opencode.cmd");
    write(
      shim,
      '@SET "NODE_PATH=C:\\x\\node_modules\\@opencode\\cli\\node_modules"\r\n@"%~dp0\\..\\global\\v11\\abc\\node_modules\\@opencode\\cli\\bin\\opencode.exe"  %*',
    );
    expect(packageOf(shim, ["@opencode/cli", "opencode-ai"])).toMatchObject({
      name: "@opencode/cli",
      manager: "pnpm",
    });
  });

  it.runIf(!windows)("tells npm's global packages by the launcher beside them", () => {
    const prefix = tempDir();
    const { root } = npmGlobal(prefix, "codex", "@openai/codex", "1.0.0");
    expect(packageOf(join(root, "bin", "codex.js"), ["@openai/codex"])).toMatchObject({
      manager: "npm",
      prefix,
    });
  });

  it("does not take a project's own copy for a global one", () => {
    const file = join(tempDir(), "node_modules", "@openai", "codex", "bin", "codex.js");
    write(file);
    expect(packageOf(file, ["@openai/codex"])).toMatchObject({ manager: null, prefix: null });
  });

  it("is null for a program with an installer of its own", () => {
    const file = join(tempDir(), "bin", "agy");
    write(file);
    expect(packageOf(file, ["@openai/codex"])).toBeNull();
  });
});

describe("versions", () => {
  it("finds the version in what the agents print", () => {
    expect(versionIn("2.1.352 (Claude Code)")).toBe("2.1.352");
    expect(versionIn("codex-cli 0.172.0")).toBe("0.172.0");
    expect(versionIn("opencode v2.4.4")).toBeNull();
    expect(versionIn("grok 1.0.112 (87734434fd21) [stable]")).toBe("1.0.112");
    expect(versionIn("no version")).toBeNull();
  });

  it("offers only a version that is newer", () => {
    expect(isNewer("0.180.0", "0.172.0")).toBe(true);
    expect(isNewer("1.19.6", "2.4.4")).toBe(false);
    expect(isNewer("1.0.0", null)).toBe(false);
    expect(isNewer(null, "1.0.0")).toBe(false);
  });

  it("names the platform as Antigravity's install script does", () => {
    expect(antigravityPlatform("win32", "x64")).toBe("windows_amd64");
    expect(antigravityPlatform("darwin", "arm64")).toBe("darwin_arm64");
    expect(antigravityPlatform("freebsd", "x64")).toBeNull();
  });
});

describe("AgentUpdates", () => {
  /** An `agy` with its own updater, and a Codex from npm, at the paths set in Settings. */
  function setup(options: { busy?: boolean; updateFails?: boolean; stuck?: boolean } = {}) {
    const dir = tempDir();
    const agy = join(dir, windows ? "agy.exe" : "agy");
    write(agy);
    let agyVersion = "1.5.0";
    const { root, bin } = npmGlobal(join(dir, "npm"), "codex", "@openai/codex", "0.172.0");
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      antigravityPath: agy,
      codexPath: join(root, "bin", "codex.js"),
      claudeCodePath: join(dir, "none"),
    };
    const runs: InstallerLaunch[] = [];
    const requests: string[] = [];
    const released: string[] = [];
    const updates = new AgentUpdates({
      settings: async () => settings,
      // Nothing of the computer the tests run on is found.
      env: () => async () => ({ PATH: bin }),
      busy: async () => options.busy === true,
      release: async (provider) => {
        released.push(provider);
      },
      updated: () => undefined,
      changed: () => undefined,
      fetch: (async (url: string | URL | Request) => {
        requests.push(String(url));
        return Response.json(
          String(url).includes("registry.npmjs.org") ? { latest: "0.180.0" } : { version: "1.6.3" },
        );
      }) as typeof fetch,
      run: async (launch) => {
        if (launch.args.includes("--version")) {
          return { ok: true, error: null, output: agyVersion };
        }
        runs.push(launch);
        if (options.updateFails) {
          return { ok: false, error: "EACCES", output: "EACCES" };
        }
        if (!options.stuck) {
          agyVersion = "1.6.3";
          write(join(root, "package.json"), JSON.stringify({ version: "0.180.0" }));
        }
        return { ok: true, error: null, output: "done" };
      },
    });
    const program = (id: AgentProgramId) =>
      updates.state().programs?.find((entry) => entry.id === id);
    return { updates, program, runs, requests, released, prefix: join(dir, "npm") };
  }

  it("reads the installed versions without asking anyone", async () => {
    const { updates, program, requests } = setup();
    await updates.readVersions();
    expect(updates.state().programs?.map(({ id }) => id)).toEqual(["codex", "antigravity"]);
    expect(program("codex")).toMatchObject({
      version: "0.172.0",
      latest: null,
      updateAvailable: false,
      command: "npm install -g @openai/codex@latest",
    });
    expect(program("antigravity")).toMatchObject({ version: "1.5.0", command: "agy update" });
    expect(updates.state().checkedAt).toBeNull();
    expect(requests).toEqual([]);
  });

  it("compares them with the published ones, and installs nothing", async () => {
    const { updates, program, requests, runs } = setup();
    await updates.check();
    expect(program("codex")).toMatchObject({ latest: "0.180.0", updateAvailable: true });
    expect(program("antigravity")).toMatchObject({ latest: "1.6.3", updateAvailable: true });
    expect(requests).toContain("https://registry.npmjs.org/-/package/@openai/codex/dist-tags");
    // The installed version is not sent.
    expect(requests.join()).not.toMatch(/0\.172|1\.5\.0/);
    expect(runs).toEqual([]);
  });

  it("runs the package manager for an agent from npm, over the same installation", async () => {
    const { updates, program, runs, released, prefix } = setup();
    await updates.check();
    await updates.update("codex");
    const line = [runs[0]!.command, ...runs[0]!.args].join(" ");
    expect(line).toContain("install -g @openai/codex@latest --prefix");
    expect(line).toContain(prefix);
    expect(released).toEqual(["codex", "codex"]);
    expect(program("codex")).toMatchObject({
      version: "0.180.0",
      updateAvailable: false,
      updating: false,
      error: null,
    });
  });

  it("runs an agent's own updater otherwise", async () => {
    const { updates, program, runs } = setup();
    await updates.check();
    await updates.update("antigravity");
    expect(runs.map(({ args }) => args)).toEqual([["update"]]);
    expect(program("antigravity")).toMatchObject({ version: "1.6.3", updateAvailable: false });
  });

  it("does not touch an agent at work", async () => {
    const { updates, program, runs, released } = setup({ busy: true });
    await updates.check();
    await updates.update("codex");
    expect(program("codex")?.error).toEqual({ kind: "busy" });
    expect(runs).toEqual([]);
    expect(released).toEqual([]);
  });

  it("says when an update failed, or changed nothing", async () => {
    const failing = setup({ updateFails: true });
    await failing.updates.check();
    await failing.updates.update("codex");
    expect(failing.program("codex")?.error).toEqual({ kind: "failed", message: "EACCES" });
    const stuck = setup({ stuck: true });
    await stuck.updates.check();
    await stuck.updates.update("codex");
    expect(stuck.program("codex")?.error).toEqual({ kind: "unchanged", output: "done" });
  });

  it("holds the provider's agents back until the update ended", async () => {
    const { updates } = setup();
    await updates.readVersions();
    const update = updates.update("codex");
    expect(updates.isUpdating("codex")).toBe(true);
    expect(updates.isUpdating("antigravity")).toBe(false);
    await updates.settled("codex");
    expect(updates.isUpdating("codex")).toBe(false);
    await update;
  });
});
