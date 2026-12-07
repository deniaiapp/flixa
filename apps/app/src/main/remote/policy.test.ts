import { describe, expect, it, vi } from "vitest";
import { DEFAULT_REMOTE_SETTINGS } from "../../shared/remote";
import { DEFAULT_SETTINGS, type Settings } from "../../shared/types";
import {
  cleanRemoteSettings,
  isTailscaleAddress,
  listAddresses,
  readRemoteSettings,
  remoteCall,
} from "./policy";

describe("cleanRemoteSettings", () => {
  const valid = { ...DEFAULT_REMOTE_SETTINGS, enabled: true, address: "100.101.102.103" };

  it("keeps valid settings, with host names in lower case and once", () => {
    expect(
      cleanRemoteSettings({ ...valid, hosts: ["My-PC.example.ts.net", "my-pc.example.ts.net"] }),
    ).toEqual({
      ...valid,
      hosts: ["my-pc.example.ts.net"],
    });
  });

  it("never listens on every address", () => {
    expect(() => cleanRemoteSettings({ ...valid, address: "0.0.0.0" })).toThrow(/one IPv4 address/);
    expect(() => cleanRemoteSettings({ ...valid, address: "::" })).toThrow();
    expect(() => cleanRemoteSettings({ ...valid, address: "" })).toThrow();
    expect(() => cleanRemoteSettings({ ...valid, address: "example.com" })).toThrow();
  });

  it("refuses privileged ports, and host names with more than a name", () => {
    expect(() => cleanRemoteSettings({ ...valid, port: 80 })).toThrow(/port/);
    expect(() => cleanRemoteSettings({ ...valid, port: "47821" })).toThrow(/port/);
    expect(() => cleanRemoteSettings({ ...valid, hosts: ["a:80"] })).toThrow(/host names/);
    expect(() => cleanRemoteSettings({ ...valid, hosts: "a" })).toThrow(/host names/);
    expect(() => cleanRemoteSettings(null)).toThrow();
    expect(() => cleanRemoteSettings([])).toThrow();
  });

  it("turns anything but true into off", () => {
    const cleaned = cleanRemoteSettings({ ...valid, enabled: "yes", allowApprovalChanges: 1 });
    expect(cleaned.enabled).toBe(false);
    expect(cleaned.allowApprovalChanges).toBe(false);
  });

  it("reads saved settings without the entry, or with a broken one, as off", () => {
    expect(readRemoteSettings({})).toEqual(DEFAULT_REMOTE_SETTINGS);
    expect(
      readRemoteSettings({ remoteAccess: { ...valid, address: "0.0.0.0" } } as Partial<Settings>),
    ).toEqual(DEFAULT_REMOTE_SETTINGS);
  });
});

describe("listAddresses", () => {
  it("offers Tailscale first, then the networks, then loopback; never IPv6 or link-local", () => {
    const addresses = listAddresses({
      "Wi-Fi": [
        { address: "192.168.1.20", family: "IPv4", internal: false },
        { address: "fe80::1", family: "IPv6", internal: false },
      ],
      Loopback: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      Tailscale: [{ address: "100.101.102.103", family: "IPv4", internal: false }],
      Ethernet: [{ address: "169.254.10.10", family: "IPv4", internal: false }],
    });
    expect(addresses).toEqual([
      { address: "100.101.102.103", name: "Tailscale", kind: "tailscale" },
      { address: "192.168.1.20", name: "Wi-Fi", kind: "lan" },
      { address: "127.0.0.1", name: "This computer only", kind: "loopback" },
    ]);
  });

  it("tells Tailscale's range (100.64.0.0/10) from its neighbors", () => {
    expect(isTailscaleAddress("100.64.0.1")).toBe(true);
    expect(isTailscaleAddress("100.127.255.254")).toBe(true);
    expect(isTailscaleAddress("100.63.255.255")).toBe(false);
    expect(isTailscaleAddress("100.128.0.1")).toBe(false);
    expect(isTailscaleAddress("192.168.1.1")).toBe(false);
  });
});

describe("remoteCall", () => {
  const settings = (allowApprovalChanges: boolean): Settings => ({
    ...DEFAULT_SETTINGS,
    defaultApproval: "safe",
    codexPath: "/secret/codex",
    remoteAccess: { ...DEFAULT_REMOTE_SETTINGS, enabled: true, allowApprovalChanges },
  });

  it("answers getSettings itself, without this computer's paths", async () => {
    const invoke = vi.fn();
    const result = (await remoteCall(invoke, settings(false), "getSettings", [])) as Settings;
    expect(result.codexPath).toBe("");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("caps the approval mode of a new thread at the app's default", async () => {
    const invoke = vi.fn(async () => "thread");
    await remoteCall(invoke, settings(false), "createThread", [
      { projectId: "p", provider: "flixa", model: "m", approval: "full" },
    ]);
    expect(invoke).toHaveBeenLastCalledWith("createThread", [
      { projectId: "p", provider: "flixa", model: "m", approval: "safe" },
    ]);
    await remoteCall(invoke, settings(false), "createThread", [
      { projectId: "p", provider: "flixa", model: "m", approval: "manual" },
    ]);
    expect(invoke).toHaveBeenLastCalledWith("createThread", [
      { projectId: "p", provider: "flixa", model: "m", approval: "manual" },
    ]);
  });

  it("refuses to change a thread's approval mode, but not its title or model", async () => {
    const invoke = vi.fn(async () => "thread");
    await expect(
      remoteCall(invoke, settings(false), "updateThread", ["t", { approval: "full" }]),
    ).rejects.toThrow(/approval mode/);
    await expect(
      remoteCall(invoke, settings(false), "updateThread", ["t", { approval: "manual" }]),
    ).rejects.toThrow(/approval mode/);
    expect(invoke).not.toHaveBeenCalled();
    await remoteCall(invoke, settings(false), "updateThread", ["t", { title: "x", model: "m" }]);
    expect(invoke).toHaveBeenCalledWith("updateThread", ["t", { title: "x", model: "m" }]);
  });

  it("lets the approval mode through where the user allowed it", async () => {
    const invoke = vi.fn(async () => "thread");
    await remoteCall(invoke, settings(true), "updateThread", ["t", { approval: "full" }]);
    expect(invoke).toHaveBeenLastCalledWith("updateThread", ["t", { approval: "full" }]);
    await remoteCall(invoke, settings(true), "createThread", [{ approval: "full" }]);
    expect(invoke).toHaveBeenLastCalledWith("createThread", [{ approval: "full" }]);
  });

  it("reads no pull request (that asks GitHub)", async () => {
    const invoke = vi.fn(async () => ({ diff: "", truncated: false }));
    await expect(
      remoteCall(invoke, settings(true), "gitDiff", ["p", { kind: "pr", number: 1 }]),
    ).rejects.toThrow(/Pull requests/);
    await remoteCall(invoke, settings(true), "gitDiff", ["p", { kind: "uncommitted" }]);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
