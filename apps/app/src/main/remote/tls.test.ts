import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_REMOTE_SETTINGS, REMOTE_HEADER, type RemoteSettings } from "../../shared/remote";
import { DEFAULT_SETTINGS, type Settings } from "../../shared/types";
import { RemoteAuth, type RemoteSecretStore } from "./auth";
import { cleanRemoteSettings } from "./policy";
import { RemoteServer } from "./server";
import { RemoteAccess } from "./service";
import { certificateNames, loadCertificate, parseTailscaleStatus } from "./tls";

// A certificate made for these tests alone (for `my-pc.example.ts.net`, valid for a
// hundred years) with its key, and the key of another one.
const fixtures = join(import.meta.dirname, "fixtures");
const certFile = join(fixtures, "test-only.crt");
const keyFile = join(fixtures, "test-only.key");
const otherKeyFile = join(fixtures, "test-only-other.key");
const NAME = "my-pc.example.ts.net";

const dir = mkdtempSync(join(tmpdir(), "flixa-remote-tls-test-"));
writeFileSync(join(dir, "remote.html"), "<!doctype html><title>Flixa</title>");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function memoryStore(): RemoteSecretStore {
  let value: string | null = null;
  return {
    get: async () => value,
    set: async (next) => {
      value = next;
    },
  };
}

interface Reply {
  status: number;
  cookie: string;
  text: string;
}

/** One HTTPS request to the server by its certificate's name, trusting that certificate. */
function secureCall(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      {
        host: "127.0.0.1",
        servername: NAME,
        ca: readFileSync(certFile),
        port,
        path,
        method: options.method ?? "GET",
        headers: { host: `${NAME}:${port}`, ...options.headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            cookie: String(response.headers["set-cookie"] ?? ""),
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

/** A port nothing listens on, found by listening on it for a moment. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** Whether a plain HTTP request gets an answer. */
function plainCallFails(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = httpRequest({ host: "127.0.0.1", port, path: "/" }, (response) => {
      response.resume();
      resolve(false);
    });
    request.on("error", () => resolve(true));
    request.end();
  });
}

describe("loadCertificate", () => {
  it("reads a certificate with its key, the names it is for, and when it expires", async () => {
    const loaded = await loadCertificate(certFile, keyFile);
    // A wildcard name is not one a link can use.
    expect(loaded.names).toEqual([NAME]);
    expect(Date.parse(loaded.validTo)).toBeGreaterThan(Date.now());
  });

  it("refuses a key of another certificate, and files that are not what they should be", async () => {
    await expect(loadCertificate(certFile, otherKeyFile)).rejects.toThrow(/does not belong/);
    await expect(loadCertificate(keyFile, keyFile)).rejects.toThrow(/does not hold a certificate/);
    await expect(loadCertificate(certFile, certFile)).rejects.toThrow(/private key/);
    await expect(loadCertificate(join(dir, "none.crt"), keyFile)).rejects.toThrow(
      /certificate file cannot be read/,
    );
  });

  it("refuses a certificate outside of its time", async () => {
    await expect(loadCertificate(certFile, keyFile, new Date("2300-01-01"))).rejects.toThrow(
      /expired on/,
    );
    await expect(loadCertificate(certFile, keyFile, new Date("2000-01-01"))).rejects.toThrow(
      /not valid yet/,
    );
  });

  it("finds the DNS names among a certificate's names", () => {
    expect(certificateNames("DNS:A.example, IP Address:10.0.0.1, DNS:*.b.example")).toEqual([
      "a.example",
    ]);
    expect(certificateNames(undefined)).toEqual([]);
  });
});

describe("parseTailscaleStatus", () => {
  const status = (patch: Record<string, unknown>) =>
    JSON.stringify({
      BackendState: "Running",
      CertDomains: ["my-pc.example.ts.net"],
      Self: { DNSName: "my-pc.example.ts.net.", TailscaleIPs: ["100.101.102.103", "fd7a::1"] },
      ...patch,
    });

  it("gives this computer's name and its IPv4 address in the tailnet", () => {
    expect(parseTailscaleStatus(status({}))).toEqual({
      name: "my-pc.example.ts.net",
      address: "100.101.102.103",
    });
  });

  it("says what to do when the tailnet has no certificates or Tailscale is off", () => {
    expect(() => parseTailscaleStatus(status({ CertDomains: null }))).toThrow(/HTTPS certificates/);
    expect(() => parseTailscaleStatus(status({ BackendState: "Stopped" }))).toThrow(
      /not connected/,
    );
    expect(() => parseTailscaleStatus("nope")).toThrow(/not JSON/);
  });
});

describe("remote access settings", () => {
  it("take a certificate only with its key", () => {
    const base = { ...DEFAULT_REMOTE_SETTINGS };
    expect(cleanRemoteSettings({ ...base, certFile: " a.crt ", keyFile: "a.key" })).toMatchObject({
      certFile: "a.crt",
      keyFile: "a.key",
    });
    expect(() => cleanRemoteSettings({ ...base, certFile: "a.crt" })).toThrow(/both/);
    expect(() => cleanRemoteSettings({ ...base, keyFile: "a.key" })).toThrow(/both/);
    // Settings saved before there were certificates.
    const { certFile: _cert, keyFile: _key, ...older } = base;
    expect(cleanRemoteSettings(older)).toMatchObject({ certFile: "", keyFile: "" });
  });
});

describe("RemoteServer over HTTPS", () => {
  it("answers HTTPS only, keeps its cookie to HTTPS, and takes no request from an http page", async () => {
    const auth = new RemoteAuth(memoryStore());
    const server = new RemoteServer({
      auth,
      rendererDir: dir,
      invoke: async () => null,
      onChanged: () => undefined,
    });
    await server.start({
      address: "127.0.0.1",
      port: 0,
      hosts: [NAME],
      tls: { cert: readFileSync(certFile), key: readFileSync(keyFile) },
    });
    try {
      const port = server.port;
      expect((await secureCall(port, "/")).status).toBe(200);
      expect(await plainCallFails(port)).toBe(true);

      const pair = (origin: string) =>
        secureCall(port, "/api/pair", {
          method: "POST",
          headers: { "content-type": "application/json", [REMOTE_HEADER]: "1", origin },
          body: "{}",
        });
      // The same name over plain HTTP is not this server's page.
      expect((await pair(`http://${NAME}:${port}`)).status).toBe(403);
      const body = JSON.stringify({ secret: await auth.pairingSecret() });
      const paired = await secureCall(port, "/api/pair", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [REMOTE_HEADER]: "1",
          origin: `https://${NAME}:${port}`,
        },
        body,
      });
      expect(paired.status).toBe(200);
      expect(paired.cookie).toMatch(/; Secure/);
    } finally {
      await server.stop();
    }
  });
});

describe("RemoteAccess and certificates", () => {
  const LAN = "192.168.1.20";
  const TAILSCALE = "100.101.102.103";
  const interfaces = () => ({
    "Wi-Fi": [{ address: LAN, family: "IPv4", internal: false }],
    Tailscale: [{ address: TAILSCALE, family: "IPv4", internal: false }],
  });

  function create(initial: Partial<RemoteSettings>, tailscale?: () => Promise<never>) {
    const state = {
      settings: {
        ...DEFAULT_SETTINGS,
        remoteAccess: { ...DEFAULT_REMOTE_SETTINGS, ...initial },
      } as Settings,
    };
    const saveSettings = vi.fn(async (patch: Partial<RemoteSettings>) => {
      state.settings = {
        ...state.settings,
        remoteAccess: { ...state.settings.remoteAccess, ...patch },
      };
    });
    const remote = new RemoteAccess({
      secrets: memoryStore(),
      rendererDir: dir,
      getSettings: async () => state.settings,
      invoke: async () => [],
      changed: () => undefined,
      interfaces: interfaces as never,
      saveSettings,
      certificateDir: dir,
      ...(tailscale ? { tailscaleCertificate: tailscale } : {}),
    });
    return { remote, state, saveSettings };
  }

  it("does not serve a network's own address over plain HTTP", async () => {
    const { remote } = create({ enabled: true, address: LAN, port: 47999 });
    await remote.apply();
    const state = await remote.state();
    expect(state.running).toBe(false);
    expect(state.error).toEqual({ kind: "needsCertificate" });
    expect(state.pairingUrl).toBeNull();
    remote.dispose();
  });

  it("serves HTTPS with a certificate, and pairs by the certificate's name", async () => {
    const { remote } = create({ enabled: true, port: await freePort(), certFile, keyFile });
    await remote.apply();
    const state = await remote.state();
    expect(state.error).toBeNull();
    expect(state.running).toBe(true);
    expect(state.certificate?.names).toEqual([NAME]);
    expect(state.pairingUrl).toMatch(
      new RegExp(`^https://my-pc\\.example\\.ts\\.net:\\d+/#[A-Za-z0-9_-]{43}$`),
    );
    const port = Number(new URL(state.pairingUrl ?? "").port);
    // The certificate's name is one of the server's names without being typed in.
    expect((await secureCall(port, "/")).status).toBe(200);
    remote.dispose();
  });

  it("says why when the certificate cannot be used, and listens on nothing", async () => {
    const { remote } = create({
      enabled: true,
      port: await freePort(),
      certFile,
      keyFile: otherKeyFile,
    });
    await remote.apply();
    const state = await remote.state();
    expect(state.running).toBe(false);
    expect(state.error).toMatchObject({
      kind: "other",
      message: expect.stringMatching(/does not belong/),
    });
    remote.dispose();
  });

  it("takes the certificate Tailscale wrote, on the Tailscale address", async () => {
    const tailscale = vi.fn(async () => ({
      name: NAME,
      address: TAILSCALE,
      certFile,
      keyFile,
    }));
    const { remote, state, saveSettings } = create({}, tailscale as never);
    await remote.tailscaleCertificate();
    expect(tailscale).toHaveBeenCalledWith(dir);
    expect(saveSettings).toHaveBeenCalledWith({ certFile, keyFile, address: TAILSCALE });
    expect(state.settings.remoteAccess).toMatchObject({ certFile, keyFile, address: TAILSCALE });
    // It was off, and getting a certificate does not turn it on.
    expect((await remote.state()).running).toBe(false);
    remote.dispose();
  });
});
