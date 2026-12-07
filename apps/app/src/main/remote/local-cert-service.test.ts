import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AUTHORITY_PATH, DEFAULT_REMOTE_SETTINGS, type RemoteSettings } from "../../shared/remote";
import { DEFAULT_SETTINGS, type Settings } from "../../shared/types";
import { RemoteAuth, type RemoteSecretStore } from "./auth";
import { certificateAddresses, createAuthority, issueServerCertificate } from "./local-cert";
import { RemoteServer } from "./server";
import { RemoteAccess } from "./service";

const root = mkdtempSync(join(tmpdir(), "flixa-local-cert-test-"));
writeFileSync(join(root, "remote.html"), "<!doctype html><title>Flixa</title>");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function memoryStore(): RemoteSecretStore & { value: () => string | null } {
  let value: string | null = null;
  return {
    get: async () => value,
    set: async (next) => {
      value = next;
    },
    value: () => value,
  };
}

const LAN = "192.168.1.20";
const TAILSCALE = "100.101.102.103";
let runs = 0;

/**
 * Remote access with this computer's addresses as given. It cannot listen on the made-up
 * Wi-Fi address, so a started server fails with `addressGone`: past the certificate.
 */
function create(
  initial: Partial<RemoteSettings>,
  addresses: () => Record<string, Array<{ address: string; family: string; internal: boolean }>>,
) {
  const certificateDir = join(root, `run-${++runs}`);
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
  const authoritySecrets = memoryStore();
  const remote = new RemoteAccess({
    secrets: memoryStore(),
    rendererDir: root,
    getSettings: async () => state.settings,
    invoke: async () => [],
    changed: () => undefined,
    interfaces: addresses as never,
    saveSettings,
    certificateDir,
    authoritySecrets,
  });
  return { remote, state, saveSettings, certificateDir, authoritySecrets };
}

const wifi =
  (address = LAN) =>
  () => ({
    "Wi-Fi": [{ address, family: "IPv4", internal: false }],
    Tailscale: [{ address: TAILSCALE, family: "IPv4", internal: false }],
  });

describe("certificates the app makes", () => {
  it("makes its authority once, signs for the Wi-Fi address, and moves there", async () => {
    const { remote, state, certificateDir, authoritySecrets } = create(
      { enabled: true, address: "127.0.0.1", port: 47998 },
      wifi(),
    );
    const made = await remote.makeCertificate("authority");
    const settings = state.settings.remoteAccess;
    expect(settings).toMatchObject({
      address: LAN,
      certFile: join(certificateDir, "local-server.crt"),
      keyFile: join(certificateDir, "local-server.key"),
    });
    expect(made.certificateKind).toBe("authority");
    expect(made.canMakeCertificate).toBe(true);
    // The certificate was read and the server went on to listen, where the address is not.
    expect(made.error).toEqual({ kind: "addressGone", address: LAN });

    const authority = new X509Certificate(
      readFileSync(join(certificateDir, "local-authority.crt")),
    );
    const server = new X509Certificate(readFileSync(settings.certFile));
    expect(server.checkIssued(authority)).toBe(true);
    expect(certificateAddresses(server.subjectAltName)).toEqual([LAN]);
    expect(made.authority?.fingerprint).toBe(authority.fingerprint256);
    // The key is in the keychain's store, not beside the certificate.
    expect(authoritySecrets.value()).toMatch(/BEGIN PRIVATE KEY/);
    expect(existsSync(join(certificateDir, "local-authority.key"))).toBe(false);

    // Made again, the same authority signs: devices keep the one they installed.
    const again = await remote.makeCertificate("authority");
    expect(again.authority?.fingerprint).toBe(authority.fingerprint256);
    remote.dispose();
  });

  it("follows a new address of this computer with the same authority", async () => {
    let address = LAN;
    const { remote, state } = create({ enabled: true, port: 47997 }, () => wifi(address)());
    await remote.makeCertificate("authority");
    const first = new X509Certificate(readFileSync(state.settings.remoteAccess.certFile));

    address = "192.168.1.77";
    state.settings = {
      ...state.settings,
      remoteAccess: { ...state.settings.remoteAccess, address },
    };
    await remote.apply();
    const next = new X509Certificate(readFileSync(state.settings.remoteAccess.certFile));
    expect(certificateAddresses(next.subjectAltName)).toContain(address);
    expect(next.issuer).toBe(first.issuer);
    remote.dispose();
  });

  it("makes a self-signed one without an authority", async () => {
    const { remote, certificateDir } = create({ enabled: true, port: 47996 }, wifi());
    const made = await remote.makeCertificate("self-signed");
    expect(made.certificateKind).toBe("self-signed");
    expect(made.authority).toBeNull();
    const cert = new X509Certificate(readFileSync(join(certificateDir, "self-signed.crt")));
    expect(cert.verify(cert.publicKey)).toBe(true);
    remote.dispose();
  });

  it("deletes the authority, its key, and the certificate it signed", async () => {
    const { remote, state, certificateDir, authoritySecrets } = create(
      { enabled: true, port: 47995 },
      wifi(),
    );
    await remote.makeCertificate("authority");
    const after = await remote.deleteAuthority();
    expect(after.authority).toBeNull();
    expect(after.certificateKind).toBeNull();
    expect(state.settings.remoteAccess).toMatchObject({ certFile: "", keyFile: "" });
    expect(authoritySecrets.value()).toBe("");
    for (const name of ["local-authority.crt", "local-server.crt", "local-server.key"]) {
      expect(existsSync(join(certificateDir, name))).toBe(false);
    }
    remote.dispose();
  });

  it("makes none where this computer has no private network address", async () => {
    const { remote } = create({}, () => ({
      Tailscale: [{ address: TAILSCALE, family: "IPv4", internal: false }],
    }));
    expect((await remote.state()).canMakeCertificate).toBe(false);
    await expect(remote.makeCertificate("authority")).rejects.toThrow(/private network/);
    remote.dispose();
  });
});

describe("the authority download", () => {
  it("is served before pairing, as a certificate to install, while there is one", async () => {
    const authority = createAuthority();
    // A server certificate for loopback, which only a test may ask for.
    const leaf = issueServerCertificate(["127.0.0.1"], authority, new Date(), true);
    const fetch = (port: number) =>
      new Promise<{ status: number; type: string; body: Buffer }>((resolve, reject) => {
        const request = httpsRequest(
          // The authority's constraints keep it from vouching for loopback (as they should):
          // this checks the download, not the trust.
          { host: "127.0.0.1", port, path: AUTHORITY_PATH, rejectUnauthorized: false },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () =>
              resolve({
                status: response.statusCode ?? 0,
                type: String(response.headers["content-type"]),
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        request.on("error", reject);
        request.end();
      });
    for (const withAuthority of [true, false]) {
      const server = new RemoteServer({
        auth: new RemoteAuth(memoryStore()),
        rendererDir: root,
        invoke: async () => null,
        onChanged: () => undefined,
      });
      await server.start({
        address: "127.0.0.1",
        port: 0,
        hosts: [],
        tls: { cert: Buffer.from(leaf.cert), key: Buffer.from(leaf.key) },
        ...(withAuthority ? { authority: new X509Certificate(authority.cert).raw } : {}),
      });
      try {
        const reply = await fetch(server.port);
        if (withAuthority) {
          expect(reply.status).toBe(200);
          expect(reply.type).toBe("application/x-x509-ca-cert");
          expect(reply.body.equals(new X509Certificate(authority.cert).raw)).toBe(true);
        } else {
          expect(reply.status).toBe(404);
        }
      } finally {
        await server.stop();
      }
    }
  });
});

describe("the setup page over plain HTTP", () => {
  it("serves only the page and the authority, beside the app over HTTPS", async () => {
    const authority = createAuthority();
    const leaf = issueServerCertificate(["127.0.0.1"], authority, new Date(), true);
    const der = new X509Certificate(authority.cert).raw;
    const server = new RemoteServer({
      auth: new RemoteAuth(memoryStore()),
      rendererDir: root,
      invoke: async () => null,
      onChanged: () => undefined,
    });
    await server.start({
      address: "127.0.0.1",
      port: 0,
      hosts: [],
      tls: { cert: Buffer.from(leaf.cert), key: Buffer.from(leaf.key) },
      authority: der,
    });
    const port = server.setupPort;
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(server.port);
    const plain = (path: string, options: { method?: string; host?: string; lang?: string } = {}) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>(
        (resolve, reject) => {
          const request = httpRequest(
            {
              host: "127.0.0.1",
              port,
              path,
              method: options.method ?? "GET",
              headers: {
                host: options.host ?? `127.0.0.1:${port}`,
                ...(options.lang ? { "accept-language": options.lang } : {}),
              },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on("data", (chunk: Buffer) => chunks.push(chunk));
              response.on("end", () =>
                resolve({
                  status: response.statusCode ?? 0,
                  headers: response.headers,
                  body: Buffer.concat(chunks),
                }),
              );
            },
          );
          request.on("error", reject);
          request.end();
        },
      );
    try {
      const page = await plain("/", { lang: "ja,en;q=0.8" });
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toMatch(/text\/html/);
      expect(page.headers["content-security-policy"]).toMatch(/default-src 'none'/);
      expect(page.headers["set-cookie"]).toBeUndefined();
      const html = page.body.toString("utf8");
      expect(html).toContain(new X509Certificate(authority.cert).fingerprint256);
      expect(html).toContain(AUTHORITY_PATH);
      expect(html).toContain(`https://127.0.0.1:${server.port}/`);
      expect(html).toContain('lang="ja"');
      expect(html).not.toMatch(/<script/i);

      const download = await plain(AUTHORITY_PATH);
      expect(download.status).toBe(200);
      expect(download.body.equals(der)).toBe(true);

      // Nothing of the app over plain HTTP: no API, no pairing.
      expect((await plain("/api/session")).status).toBe(302);
      expect((await plain("/api/pair", { method: "POST" })).status).toBe(405);
      // Another site's name pointed here.
      expect((await plain("/", { host: "evil.example:80" })).status).toBe(421);

      // HTTPS on the same port is the app.
      const secure = await new Promise<number>((resolve, reject) => {
        const request = httpsRequest(
          { host: "127.0.0.1", port: server.port, path: "/", rejectUnauthorized: false },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          },
        );
        request.on("error", reject);
        request.end();
      });
      expect(secure).toBe(200);
    } finally {
      await server.stop();
    }
    expect(server.running).toBe(false);
  });
});
