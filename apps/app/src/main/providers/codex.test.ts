import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { CODEX_PRIVACY_CONFIG, codexPolicy, nativeCodexLaunch } from "./codex";

describe("codexPolicy", () => {
  it("keeps the manual level read-only so every change asks", () => {
    expect(codexPolicy("manual", "/p")).toEqual({
      approvalPolicy: "untrusted",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    });
  });

  it("lets edits run inside the project at the safe and auto levels", () => {
    for (const level of ["safe", "auto"] as const) {
      expect(codexPolicy(level, "/p").sandboxPolicy).toMatchObject({
        type: "workspaceWrite",
        writableRoots: ["/p"],
        networkAccess: false,
      });
    }
    expect(codexPolicy("safe", "/p").approvalPolicy).toBe("untrusted");
    expect(codexPolicy("auto", "/p").approvalPolicy).toBe("on-request");
  });

  it("gives full access without approvals at the full level", () => {
    expect(codexPolicy("full", "/p")).toEqual({
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });

  it("lets Codex write in the project's other folders wherever it may write in the workspace", () => {
    expect(codexPolicy("safe", "/p", ["/q", "/r"]).sandboxPolicy).toMatchObject({
      type: "workspaceWrite",
      writableRoots: ["/p", "/q", "/r"],
    });
    expect(codexPolicy("manual", "/p", ["/q"]).sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
  });
});

describe("CODEX_PRIVACY_CONFIG", () => {
  it("turns off analytics and feedback uploads", () => {
    expect(CODEX_PRIVACY_CONFIG).toEqual(["analytics.enabled=false", "feedback.enabled=false"]);
  });
});

describe("nativeCodexLaunch", () => {
  const nodeLaunch = (script: string, env: Record<string, string> = {}) => ({
    command: process.execPath,
    args: [script],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
  });

  function install(layout: "bin" | "codex") {
    // pnpm's layout: the platform package sits beside the main package.
    // The real path: on macOS the temporary folder is a link, and the launch is resolved.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "flixa-codex-")));
    const scope = join(root, "node_modules", "@openai");
    const script = join(scope, "codex", "bin", "codex.js");
    const binary = join(
      scope,
      "codex-win32-x64",
      "vendor",
      "x86_64-pc-windows-msvc",
      layout,
      "codex.exe",
    );
    mkdirSync(dirname(script), { recursive: true });
    mkdirSync(dirname(binary), { recursive: true });
    writeFileSync(script, "");
    writeFileSync(binary, "");
    return { script, binary };
  }

  it("starts the native binary beside the launcher's package", () => {
    for (const layout of ["bin", "codex"] as const) {
      const { script, binary } = install(layout);
      expect(nativeCodexLaunch(nodeLaunch(script), "x64")).toMatchObject({
        command: binary,
        args: [],
      });
    }
  });

  it("looks in the shim's NODE_PATH too", () => {
    const { binary } = install("bin");
    const elsewhere = join(mkdtempSync(join(tmpdir(), "flixa-codex-")), "codex", "bin", "codex.js");
    mkdirSync(dirname(elsewhere), { recursive: true });
    writeFileSync(elsewhere, "");
    const nodePath = join(binary, "..", "..", "..", "..", "..", "..");
    expect(nativeCodexLaunch(nodeLaunch(elsewhere, { NODE_PATH: nodePath }), "x64")?.command).toBe(
      binary,
    );
  });

  it("keeps the launcher when there is no binary, or the launch is not the launcher", () => {
    const { script } = install("bin");
    expect(nativeCodexLaunch(nodeLaunch(script), "arm64")).toBeNull();
    expect(nativeCodexLaunch({ command: "C:\\tools\\codex.exe", args: [] }, "x64")).toBeNull();
  });
});
