import { isIPv4 } from "node:net";
import {
  capApproval,
  DEFAULT_REMOTE_SETTINGS,
  isHostName,
  isRemotePort,
  MAX_REMOTE_HOSTS,
  settingsForRemote,
  type RemoteAddress,
  type RemoteMethod,
  type RemoteSettings,
} from "../../shared/remote";
import type { Settings } from "../../shared/types";

/** Validate the remote access settings the window sends. */
export function cleanRemoteSettings(value: unknown): RemoteSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("remoteAccess must be the remote access settings.");
  }
  const given = value as Record<string, unknown>;
  const address = given["address"];
  // One address of this computer, never every one of them.
  if (typeof address !== "string" || !isIPv4(address) || address === "0.0.0.0") {
    throw new TypeError("Remote access listens on one IPv4 address of this computer.");
  }
  if (!isRemotePort(given["port"])) {
    throw new TypeError("The port must be a whole number from 1024 to 65535.");
  }
  const hosts = given["hosts"] ?? [];
  if (
    !Array.isArray(hosts) ||
    hosts.length > MAX_REMOTE_HOSTS ||
    !hosts.every((host) => isHostName(host))
  ) {
    throw new TypeError(`Up to ${MAX_REMOTE_HOSTS} host names, without a port or a path.`);
  }
  const certFile = given["certFile"] ?? "";
  const keyFile = given["keyFile"] ?? "";
  if (
    typeof certFile !== "string" ||
    typeof keyFile !== "string" ||
    certFile.length > 1024 ||
    keyFile.length > 1024 ||
    Boolean(certFile.trim()) !== Boolean(keyFile.trim())
  ) {
    throw new TypeError("HTTPS needs both a certificate file and its private key file.");
  }
  return {
    enabled: given["enabled"] === true,
    address,
    port: given["port"],
    hosts: [...new Set((hosts as string[]).map((host) => host.toLowerCase()))],
    allowApprovalChanges: given["allowApprovalChanges"] === true,
    certFile: certFile.trim(),
    keyFile: keyFile.trim(),
  };
}

/** Saved settings may lack the entry (older versions) or parts of it. */
export function readRemoteSettings(settings: Partial<Settings>): RemoteSettings {
  try {
    return cleanRemoteSettings({ ...DEFAULT_REMOTE_SETTINGS, ...settings.remoteAccess });
  } catch {
    return DEFAULT_REMOTE_SETTINGS;
  }
}

function ipv4Number(address: string): number {
  return address.split(".").reduce((value, part) => value * 256 + Number(part), 0);
}

/** Tailscale gives its devices addresses in 100.64.0.0/10. */
export function isTailscaleAddress(address: string): boolean {
  return isIPv4(address) && Math.floor(ipv4Number(address) / 2 ** 22) === (100 * 256 + 64) / 64;
}

type Interfaces = Record<
  string,
  Array<{ address: string; family: string | number; internal: boolean }> | undefined
>;

/** The addresses to pick from: Tailscale's first, then the networks', then loopback. */
export function listAddresses(interfaces: Interfaces): RemoteAddress[] {
  const found: RemoteAddress[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      const ipv4 = entry.family === "IPv4" || entry.family === 4;
      // Link-local addresses (169.254.…) reach nothing a phone is on.
      if (!ipv4 || entry.internal || entry.address.startsWith("169.254.")) {
        continue;
      }
      found.push({
        address: entry.address,
        name,
        kind: isTailscaleAddress(entry.address) ? "tailscale" : "lan",
      });
    }
  }
  const order = { tailscale: 0, lan: 1, loopback: 2 } as const;
  return [...found, { address: "127.0.0.1", name: "This computer only", kind: "loopback" as const }]
    .filter(
      (entry, index, all) => all.findIndex((other) => other.address === entry.address) === index,
    )
    .toSorted((a, b) => order[a.kind] - order[b.kind]);
}

type Invoke = (method: string, args: unknown[]) => Promise<unknown>;

/**
 * One call of a paired device, under the remote rules: it gets settings without this
 * computer's paths, reads no pull requests (that asks GitHub), and, unless the user allowed
 * it, cannot make a thread ask less often than the app's default does.
 */
export async function remoteCall(
  invoke: Invoke,
  settings: Settings,
  method: RemoteMethod,
  args: unknown[],
): Promise<unknown> {
  const allowApproval = settings.remoteAccess.allowApprovalChanges;
  if (method === "getSettings") {
    return settingsForRemote(settings);
  }
  if (method === "createThread" && !allowApproval) {
    const input = (args[0] ?? {}) as Record<string, unknown>;
    return invoke(method, [
      { ...input, approval: capApproval(input["approval"], settings.defaultApproval) },
    ]);
  }
  if (method === "updateThread" && !allowApproval) {
    const input = (args[1] ?? {}) as Record<string, unknown>;
    if (input["approval"] !== undefined) {
      throw new Error(
        "Remote devices cannot change the approval mode. Settings → Remote access on the computer allows it.",
      );
    }
  }
  if (method === "gitDiff" && (args[1] as { kind?: unknown } | undefined)?.kind === "pr") {
    throw new Error("Pull requests are not available from a remote device.");
  }
  return invoke(method, args);
}
