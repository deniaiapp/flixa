import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expandEnvValue, findOnPath, mergeEnv, readCmdShim, resolveCli } from "./executables";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "flixa-exe-"));
}

describe("mergeEnv", () => {
  it("sets each layer over the one before, the last one winning", () => {
    expect(
      mergeEnv({ A: "1", B: "1" }, [{ B: "2", C: "2" }, undefined, { C: "3" }], "linux"),
    ).toEqual({ A: "1", B: "2", C: "3" });
  });

  it("keeps names that differ only in case apart, except on Windows", () => {
    const base = { Path: "C:\\Windows" };
    expect(mergeEnv(base, [{ PATH: "C:\\tools" }], "linux")).toEqual({
      Path: "C:\\Windows",
      PATH: "C:\\tools",
    });
    expect(mergeEnv(base, [{ PATH: "C:\\tools" }], "win32")).toEqual({ PATH: "C:\\tools" });
    expect(base).toEqual({ Path: "C:\\Windows" });
  });

  it("expands what the user typed against the variables set before it", () => {
    expect(
      mergeEnv(
        { UserProfile: "C:\\Users\\me" },
        [{ CLAUDE_CONFIG_DIR: "%USERPROFILE%\\.claude-max2" }],
        "win32",
      ),
    ).toEqual({ UserProfile: "C:\\Users\\me", CLAUDE_CONFIG_DIR: "C:\\Users\\me\\.claude-max2" });
  });
});

describe("expandEnvValue", () => {
  it("expands %NAME% on Windows only, leaving unknown names as typed", () => {
    const env = { USERPROFILE: "C:\\Users\\me" };
    expect(expandEnvValue("%userprofile%\\x;%NOPE%", env, "win32")).toBe("C:\\Users\\me\\x;%NOPE%");
    expect(expandEnvValue("%USERPROFILE%", env, "linux")).toBe("%USERPROFILE%");
  });

  it("expands a leading ~ to the home folder", () => {
    expect(expandEnvValue("~/.claude", { HOME: "/home/me" }, "linux")).toBe("/home/me/.claude");
    expect(expandEnvValue("~\\.claude", { USERPROFILE: "C:\\Users\\me" }, "win32")).toBe(
      "C:\\Users\\me\\.claude",
    );
    expect(expandEnvValue("a~b", { HOME: "/home/me" }, "linux")).toBe("a~b");
  });

  it("leaves $ alone", () => {
    expect(expandEnvValue("sk-$HOME$1", { HOME: "/home/me" }, "linux")).toBe("sk-$HOME$1");
  });
});

describe("resolveCli", () => {
  it("uses a configured executable as is", () => {
    const dir = tempDir();
    const exe = join(dir, "codex-bin");
    writeFileSync(exe, "");
    expect(resolveCli({ configured: exe, name: "codex" })).toEqual({ command: exe, args: [] });
  });

  it("runs a configured .js entry point with Electron as Node.js", () => {
    const dir = tempDir();
    const script = join(dir, "codex.js");
    writeFileSync(script, "");
    expect(resolveCli({ configured: script, name: "codex" })).toEqual({
      command: process.execPath,
      args: [script],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
  });

  it("returns null for a configured path that does not exist", () => {
    expect(resolveCli({ configured: join(tempDir(), "missing"), name: "codex" })).toBeNull();
  });

  it.runIf(process.platform === "win32")("resolves an npm .cmd shim to its package script", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "codex.cmd"), "");
    const script = join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
    mkdirSync(join(dir, "node_modules", "@openai", "codex", "bin"), { recursive: true });
    writeFileSync(script, "");
    expect(
      resolveCli({
        configured: "",
        name: "codex",
        npmPackage: { name: "@openai/codex", bin: "bin/codex.js" },
        env: { PATH: dir },
      }),
    ).toMatchObject({ args: [script], env: { ELECTRON_RUN_AS_NODE: "1" } });
  });
});

describe("readCmdShim", () => {
  // A `.cmd` shim and the backslash paths in it only exist on Windows.
  it.runIf(process.platform === "win32")(
    "finds the script a pnpm shim runs, relative to the shim, and its NODE_PATH",
    () => {
      const root = tempDir();
      const bin = join(root, "bin");
      const pkg = join(root, "global", "v11", "abc", "node_modules", "@openai", "codex", "bin");
      mkdirSync(bin, { recursive: true });
      mkdirSync(pkg, { recursive: true });
      const script = join(pkg, "codex.js");
      writeFileSync(script, "");
      const shim = join(bin, "codex.cmd");
      writeFileSync(
        shim,
        [
          "@SETLOCAL",
          "@IF NOT DEFINED NODE_PATH (",
          '  @SET "NODE_PATH=C:\\store\\a\\node_modules;C:\\store\\b\\node_modules"',
          ") ELSE (",
          '  @SET "NODE_PATH=C:\\store\\a\\node_modules;C:\\store\\b\\node_modules;%NODE_PATH%"',
          ")",
          '@IF EXIST "%~dp0\\node.exe" (',
          '  "%~dp0\\node.exe"  "%~dp0\\..\\global\\v11\\abc\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
          ") ELSE (",
          '  node  "%~dp0\\..\\global\\v11\\abc\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
          ")",
        ].join("\r\n"),
      );
      expect(readCmdShim(shim)).toEqual({
        script,
        nodePath: "C:\\store\\a\\node_modules;C:\\store\\b\\node_modules",
      });
    },
  );

  it("returns null when the shim names no script that exists", () => {
    const dir = tempDir();
    const shim = join(dir, "tool.cmd");
    writeFileSync(shim, 'node "%~dp0\\missing\\tool.js" %*');
    expect(readCmdShim(shim)).toBeNull();
    expect(readCmdShim(join(dir, "absent.cmd"))).toBeNull();
  });
});

describe("findOnPath", () => {
  it("finds the first match and returns null otherwise", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "tool"), "");
    expect(findOnPath(["tool"], { PATH: dir })).toBe(join(dir, "tool"));
    expect(findOnPath(["other"], { PATH: dir })).toBeNull();
  });
});
