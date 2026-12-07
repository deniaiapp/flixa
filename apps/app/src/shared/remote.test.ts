import { describe, expect, it } from "vitest";
import { INVOKE_METHODS } from "./ipc";
import {
  capApproval,
  isHostName,
  isRemoteMethod,
  isRemotePort,
  LOCAL_ONLY_METHODS,
  REMOTE_METHODS,
  settingsForRemote,
} from "./remote";
import { DEFAULT_SETTINGS, type Settings } from "./types";

describe("what a paired device may call", () => {
  it("classifies every method of the app's API as remote or local, never both", () => {
    const remote = new Set<string>(REMOTE_METHODS);
    const local = new Set<string>(LOCAL_ONLY_METHODS);
    // A new method must be put in one list on purpose: add it to `LOCAL_ONLY_METHODS`
    // unless a phone needs it and it is safe to call from the network.
    const unclassified = INVOKE_METHODS.filter(
      (method) => !remote.has(method) && !local.has(method),
    );
    expect(unclassified).toEqual([]);
    expect(INVOKE_METHODS.filter((method) => remote.has(method) && local.has(method))).toEqual([]);
    expect(remote.size + local.size).toBe(INVOKE_METHODS.length);
  });

  it("keeps keys, sign-ins, settings, files and terminals to the computer", () => {
    for (const method of [
      "updateSettings",
      "setApiKey",
      "clearApiKey",
      "getProviderEnv",
      "setProviderEnv",
      "startFlixaLogin",
      "signOutFlixa",
      "startCodexLogin",
      "startAgentLogin",
      "installAgent",
      "connectExternalTool",
      "openTerminal",
      "writeTerminal",
      "openExternal",
      "openProjectIn",
      "openDataFolder",
      "addProject",
      "removeProject",
      "setProjectFolders",
      "deleteThread",
      "rewindThread",
      "restoreFiles",
      "gitCheckout",
      "gitCommit",
      "checkForUpdate",
      "remoteState",
      "remoteNewPairingLink",
      "remoteRevoke",
    ]) {
      expect(isRemoteMethod(method), method).toBe(false);
    }
    expect(isRemoteMethod("respondApproval")).toBe(true);
    expect(isRemoteMethod("constructor")).toBe(false);
    expect(isRemoteMethod(undefined)).toBe(false);
  });
});

describe("capApproval", () => {
  it("never asks less often than the limit", () => {
    expect(capApproval("full", "safe")).toBe("safe");
    expect(capApproval("auto", "safe")).toBe("safe");
    expect(capApproval("manual", "safe")).toBe("manual");
    expect(capApproval("safe", "safe")).toBe("safe");
    expect(capApproval("full", "full")).toBe("full");
    expect(capApproval("nonsense", "auto")).toBe("auto");
    expect(capApproval(undefined, "manual")).toBe("manual");
  });
});

describe("settingsForRemote", () => {
  it("leaves out this computer's paths, servers and commands", () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      theme: "dark",
      claudeCodePath: "C:\\Users\\me\\claude.exe",
      codexPath: "/usr/local/bin/codex",
      antigravityPath: "/opt/agy",
      agentPaths: { opencode: "/opt/opencode" },
      openaiCompatibleBaseUrl: "http://192.168.1.5:11434/v1",
      preferredEditor: "code",
      acpAgents: [{ id: "gemini", name: "Gemini", command: "/home/me/bin/gemini", args: ["--x"] }],
      extraProviders: [
        { id: "claude-code:2", name: "Work", path: "/home/me/claude", baseUrl: "http://srv" },
      ],
      providerNames: { codex: "My Codex" },
      remoteAccess: {
        enabled: true,
        address: "100.101.102.103",
        port: 50000,
        certFile: "/home/me/pc.crt",
        keyFile: "/home/me/pc.key",
        hosts: ["my-pc.example.ts.net"],
        allowApprovalChanges: true,
      },
    };
    const sent = settingsForRemote(settings);
    const text = JSON.stringify(sent);
    for (const secret of [
      "claude.exe",
      "/usr/local/bin/codex",
      "/opt/agy",
      "/opt/opencode",
      "192.168.1.5",
      "/home/me",
      "http://srv",
      "100.101.102.103",
      "my-pc.example.ts.net",
      "50000",
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // What the window draws with stays.
    expect(sent.theme).toBe("dark");
    expect(sent.providerNames).toEqual({ codex: "My Codex" });
    expect(sent.acpAgents).toEqual([{ id: "gemini", name: "Gemini", command: "", args: [] }]);
    expect(sent.extraProviders[0]?.name).toBe("Work");
    expect(sent.remoteAccess.allowApprovalChanges).toBe(true);
  });
});

describe("remote settings values", () => {
  it("takes host names without a port, a path or a scheme", () => {
    expect(isHostName("my-pc.example.ts.net")).toBe(true);
    expect(isHostName("my-pc")).toBe(true);
    expect(isHostName("my-pc:8080")).toBe(false);
    expect(isHostName("http://my-pc")).toBe(false);
    expect(isHostName("my pc")).toBe(false);
    expect(isHostName("")).toBe(false);
    expect(isHostName("-pc")).toBe(false);
    expect(isHostName(5)).toBe(false);
  });

  it("takes unprivileged ports", () => {
    expect(isRemotePort(47821)).toBe(true);
    expect(isRemotePort(1024)).toBe(true);
    expect(isRemotePort(80)).toBe(false);
    expect(isRemotePort(65536)).toBe(false);
    expect(isRemotePort(5000.5)).toBe(false);
    expect(isRemotePort("5000")).toBe(false);
  });
});
