import { X509Certificate } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  needsCertificate,
  type CertificateKind,
  type MadeCertificateKind,
  REMOTE_PUSH_CHANNELS,
  type RemotePush,
  type RemoteSettings,
  type RemoteError,
  type RemoteState,
} from "../../shared/remote";
import type { Settings } from "../../shared/types";
import { RemoteAuth, type RemoteSecretStore } from "./auth";
import { listAddresses, readRemoteSettings, remoteCall } from "./policy";
import { RemoteServer } from "./server";
import {
  certificateAddresses,
  createAuthority,
  isPrivateAddress,
  issueServerCertificate,
  pairMatches,
  type CertificatePair,
} from "./local-cert";
import { fetchTailscaleCertificate, loadCertificate, type LoadedCertificate } from "./tls";

/** The files of the certificates the app makes, in `certificateDir`. */
const MADE_FILES = {
  authority: "local-authority.crt",
  authorityServer: { cert: "local-server.crt", key: "local-server.key" },
  selfSigned: { cert: "self-signed.crt", key: "self-signed.key" },
} as const;

/** A certificate of the app's own is made again when it has less than this left. */
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;

export interface RemoteAccessOptions {
  secrets: RemoteSecretStore;
  /** The built renderer (`dist/renderer`), which holds the page devices open. */
  rendererDir: string;
  getSettings: () => Promise<Settings>;
  /** Run one of the app's IPC methods, as the window would. */
  invoke: (method: string, args: unknown[]) => Promise<unknown>;
  /** What Settings shows changed: tell the window. */
  changed: () => void;
  /** Save a change of the remote access settings (the certificate Tailscale wrote). */
  saveSettings?: (patch: Partial<RemoteSettings>) => Promise<unknown>;
  /** Where certificates the app asked Tailscale for, or made itself, are kept. */
  certificateDir?: string;
  /** The private key of the app's own authority, kept encrypted like the API keys. */
  authoritySecrets?: RemoteSecretStore;
  /** Asks Tailscale for a certificate; replaced in tests. */
  tailscaleCertificate?: typeof fetchTailscaleCertificate;
  interfaces?: typeof networkInterfaces;
}

function listenError(error: unknown, settings: RemoteSettings): RemoteError {
  const code = (error as { code?: string } | null)?.code;
  if (code === "EADDRINUSE") {
    return { kind: "portInUse", port: settings.port };
  }
  if (code === "EADDRNOTAVAIL") {
    return { kind: "addressGone", address: settings.address };
  }
  if (code === "EACCES") {
    return { kind: "portDenied", port: settings.port };
  }
  if (code === "NEEDS_CERTIFICATE" || code === "NOT_BUILT") {
    return { kind: code === "NOT_BUILT" ? "notBuilt" : "needsCertificate" };
  }
  return { kind: "other", message: error instanceof Error ? error.message : String(error) };
}

/**
 * Remote access as the app runs it: the server follows the settings (on, off, another
 * address or port), and Settings reads its state from here. Off by default; while it is
 * off nothing listens and nothing is created.
 */
export class RemoteAccess {
  private readonly auth: RemoteAuth;
  private readonly server: RemoteServer;
  private error: RemoteError | null = null;
  /** The certificate the server was started with; null over plain HTTP. */
  private certificate: LoadedCertificate | null = null;
  /** What the server was last started with, to tell a change that needs a restart. */
  private applied = "";
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: RemoteAccessOptions) {
    this.auth = new RemoteAuth(options.secrets);
    this.server = new RemoteServer({
      auth: this.auth,
      rendererDir: options.rendererDir,
      invoke: async (method, args) =>
        remoteCall(options.invoke, await options.getSettings(), method, args),
      onChanged: options.changed,
    });
  }

  private async settings(): Promise<RemoteSettings> {
    return readRemoteSettings(await this.options.getSettings());
  }

  /** Make the server match the settings. Called at startup and whenever they are saved. */
  apply(): Promise<void> {
    const run = this.work.then(() => this.sync());
    this.work = run.catch(() => undefined);
    return run;
  }

  private async sync(): Promise<void> {
    const settings = await this.settings();
    const wanted = settings.enabled
      ? JSON.stringify([
          settings.address,
          settings.port,
          settings.hosts,
          settings.certFile,
          settings.keyFile,
        ])
      : "";
    if (wanted === this.applied) {
      return;
    }
    this.applied = wanted;
    this.error = null;
    this.certificate = null;
    await this.server.stop();
    if (settings.enabled) {
      try {
        // A run from the source tree has no built page until `pnpm build`.
        await access(join(this.options.rendererDir, "remote.html")).catch(() => {
          throw Object.assign(new Error("The page for remote devices is not built."), {
            code: "NOT_BUILT",
          });
        });
        const addresses = listAddresses((this.options.interfaces ?? networkInterfaces)());
        const chosen = addresses.find((entry) => entry.address === settings.address);
        if (!chosen) {
          throw Object.assign(new Error(), { code: "EADDRNOTAVAIL" });
        }
        await this.refreshMadeCertificate(settings);
        const certificate = settings.certFile
          ? await loadCertificate(settings.certFile, settings.keyFile)
          : null;
        const authority =
          certificate && this.certificateKind(settings) === "authority"
            ? await this.authorityCertificate()
            : null;
        if (!certificate && needsCertificate(chosen.kind)) {
          // A network that does not encrypt gets HTTPS only.
          throw Object.assign(new Error("This address needs a certificate."), {
            code: "NEEDS_CERTIFICATE",
          });
        }
        await this.server.start({
          address: settings.address,
          port: settings.port,
          // A certificate's own names are names of this computer.
          hosts: [...new Set([...settings.hosts, ...(certificate?.names ?? [])])],
          ...(certificate ? { tls: { cert: certificate.cert, key: certificate.key } } : {}),
          ...(authority ? { authority: authority.raw } : {}),
        });
        this.certificate = certificate;
      } catch (error) {
        this.error = listenError(error, settings);
        // The next save of the settings, or a retry, tries again.
        this.applied = "";
      }
    }
    this.options.changed();
  }

  /** The window's events, for the devices that follow. */
  push(channel: string, payload?: unknown): void {
    if (!this.server.running) {
      return;
    }
    const name = REMOTE_PUSH_CHANNELS.find((candidate) => candidate === channel);
    if (name === "threadEvent") {
      this.server.push({ channel: name, payload });
    } else if (name) {
      this.server.push({ channel: name } as RemotePush);
    }
  }

  /** Development only: the page devices open was built again; they load it anew. */
  devReload(): void {
    if (this.server.running) {
      this.server.push({ channel: "devReload" });
    }
  }

  async state(): Promise<RemoteState> {
    const settings = await this.settings();
    const running = this.server.running;
    const secret = running ? await this.auth.pairingSecret() : null;
    // Behind a proxy the page has the proxy's name, and HTTPS.
    const loopback = settings.address.startsWith("127.");
    const certificate = running ? this.certificate : null;
    // A name the certificate is for, or its address: a browser accepts it for no other.
    const certifiedHost = certificate
      ? (certificate.names[0] ??
        (certificate.addresses.includes(settings.address)
          ? settings.address
          : (settings.hosts[0] ?? settings.address)))
      : null;
    const base = certifiedHost
      ? `https://${certifiedHost}:${this.server.port}`
      : loopback && settings.hosts[0]
        ? `https://${settings.hosts[0]}`
        : `http://${settings.address}:${this.server.port}`;
    const kind = this.certificateKind(settings);
    const authority = await this.authorityCertificate();
    return {
      settings,
      running,
      error: this.error,
      certificate: certificate
        ? {
            names: certificate.names,
            addresses: certificate.addresses,
            validTo: certificate.validTo,
          }
        : null,
      certificateKind: kind,
      authority: authority
        ? {
            fingerprint: authority.fingerprint256,
            // The setup page, over plain HTTP on a port of its own (`RemoteServer.setup`).
            url:
              certificate && kind === "authority" && this.server.setupPort
                ? `http://${settings.address}:${this.server.setupPort}/`
                : null,
          }
        : null,
      canMakeCertificate: this.privateAddresses().length > 0,
      addresses: listAddresses((this.options.interfaces ?? networkInterfaces)()),
      pairingUrl: secret ? `${base}/#${secret}` : null,
      pairingLocked: running && (await this.auth.pairingLocked()),
      sessions: await this.auth.sessions(this.server.connected()),
    };
  }

  async newPairingLink(): Promise<RemoteState> {
    await this.auth.renewPairingSecret();
    this.options.changed();
    return this.state();
  }

  async revoke(sessionId: string | null): Promise<RemoteState> {
    this.server.dropSessions(await this.auth.revoke(sessionId));
    this.options.changed();
    return this.state();
  }

  /**
   * Get a certificate for this computer's Tailscale name and serve with it, on the
   * Tailscale address. Run again, it renews the certificate (Tailscale's last 90 days).
   */
  async tailscaleCertificate(): Promise<RemoteState> {
    const { saveSettings, certificateDir } = this.options;
    if (!saveSettings || !certificateDir) {
      throw new Error("Certificates cannot be saved here.");
    }
    const got = await (this.options.tailscaleCertificate ?? fetchTailscaleCertificate)(
      certificateDir,
    );
    const addresses = listAddresses((this.options.interfaces ?? networkInterfaces)());
    await saveSettings({
      certFile: got.certFile,
      keyFile: got.keyFile,
      ...(got.address && addresses.some((entry) => entry.address === got.address)
        ? { address: got.address }
        : {}),
    });
    // The same paths may hold a new certificate: read them again.
    this.applied = "";
    await this.apply();
    return this.state();
  }

  /**
   * Make a certificate for this computer's private network addresses and serve with it:
   * signed by the app's own authority (made the first time), or self-signed. Where remote
   * access listened on another kind of address, it moves to the first of them.
   */
  async makeCertificate(kind: MadeCertificateKind): Promise<RemoteState> {
    const { saveSettings } = this.options;
    if (!saveSettings || !this.options.certificateDir) {
      throw new Error("Certificates cannot be saved here.");
    }
    const addresses = this.privateAddresses();
    if (addresses.length === 0) {
      throw new Error("This computer has no Wi-Fi or wired address on a private network.");
    }
    const authority = kind === "authority" ? await this.ensureAuthority() : null;
    const files = await this.writeMadeCertificate(
      kind,
      issueServerCertificate(addresses, authority),
    );
    const settings = await this.settings();
    await saveSettings({
      ...files,
      ...(addresses.includes(settings.address) ? {} : { address: addresses[0] }),
    });
    this.applied = "";
    await this.apply();
    return this.state();
  }

  /**
   * Delete the app's own authority: its key, its certificate, and the server certificate it
   * signed. Devices that installed it should remove it too.
   */
  async deleteAuthority(): Promise<RemoteState> {
    const dir = this.options.certificateDir;
    const settings = await this.settings();
    if (dir) {
      for (const name of [
        MADE_FILES.authority,
        MADE_FILES.authorityServer.cert,
        MADE_FILES.authorityServer.key,
      ]) {
        await rm(join(dir, name), { force: true });
      }
    }
    await this.options.authoritySecrets?.set("");
    if (this.certificateKind(settings) === "authority") {
      await this.options.saveSettings?.({ certFile: "", keyFile: "" });
    }
    this.applied = "";
    await this.apply();
    return this.state();
  }

  /** Where the certificate in the settings comes from (by the file it is in). */
  private certificateKind(settings: RemoteSettings): CertificateKind | null {
    if (!settings.certFile) {
      return null;
    }
    const dir = this.options.certificateDir;
    if (!dir || resolve(dirname(settings.certFile)) !== resolve(dir)) {
      return "files";
    }
    const name = basename(settings.certFile);
    return name === MADE_FILES.authorityServer.cert
      ? "authority"
      : name === MADE_FILES.selfSigned.cert
        ? "self-signed"
        : "tailscale";
  }

  /** This computer's Wi-Fi and wired addresses on private networks. */
  private privateAddresses(): string[] {
    return listAddresses((this.options.interfaces ?? networkInterfaces)())
      .filter((entry) => entry.kind === "lan" && isPrivateAddress(entry.address))
      .map((entry) => entry.address);
  }

  /** The app's own authority's certificate, once made. */
  private async authorityCertificate(): Promise<X509Certificate | null> {
    const dir = this.options.certificateDir;
    if (!dir) {
      return null;
    }
    try {
      return new X509Certificate(await readFile(join(dir, MADE_FILES.authority)));
    } catch {
      return null;
    }
  }

  /** The authority with its key; null when either is gone or they do not match. */
  private async loadAuthority(): Promise<CertificatePair | null> {
    const certificate = await this.authorityCertificate();
    const key = await this.options.authoritySecrets?.get();
    if (!certificate || !key) {
      return null;
    }
    const pair = { cert: certificate.toString(), key };
    return pairMatches(pair) ? pair : null;
  }

  /** The authority, made now when there is none yet. */
  private async ensureAuthority(): Promise<CertificatePair> {
    const existing = await this.loadAuthority();
    if (existing) {
      return existing;
    }
    const dir = this.options.certificateDir;
    const secrets = this.options.authoritySecrets;
    if (!dir || !secrets) {
      throw new Error("Certificates cannot be saved here.");
    }
    const authority = createAuthority();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // The key first: a certificate without it could never sign.
    await secrets.set(authority.key);
    await writeFile(join(dir, MADE_FILES.authority), authority.cert);
    return authority;
  }

  /** Write a certificate the app made over the last one of its kind; its paths. */
  private async writeMadeCertificate(
    kind: MadeCertificateKind,
    pair: CertificatePair,
  ): Promise<{ certFile: string; keyFile: string }> {
    const dir = this.options.certificateDir;
    if (!dir) {
      throw new Error("Certificates cannot be saved here.");
    }
    const names = kind === "authority" ? MADE_FILES.authorityServer : MADE_FILES.selfSigned;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const certFile = join(dir, names.cert);
    const keyFile = join(dir, names.key);
    await writeFile(keyFile, pair.key, { mode: 0o600 });
    await writeFile(certFile, pair.cert);
    return { certFile, keyFile };
  }

  /**
   * The app's own certificate follows this computer: made again for the address it listens
   * on when that changed (a new address from the router), or before it runs out.
   */
  private async refreshMadeCertificate(settings: RemoteSettings): Promise<void> {
    const kind = this.certificateKind(settings);
    if ((kind !== "authority" && kind !== "self-signed") || !isPrivateAddress(settings.address)) {
      return;
    }
    try {
      const current = new X509Certificate(await readFile(settings.certFile));
      if (
        certificateAddresses(current.subjectAltName).includes(settings.address) &&
        Date.parse(current.validTo) - Date.now() > RENEW_BEFORE_MS
      ) {
        return;
      }
    } catch {
      // Gone or unreadable: make it again.
    }
    const authority = kind === "authority" ? await this.loadAuthority() : null;
    if (kind === "authority" && !authority) {
      // Without the authority's key nothing can be signed; reading the files says what is wrong.
      return;
    }
    await this.writeMadeCertificate(
      kind,
      issueServerCertificate(
        [...new Set([settings.address, ...this.privateAddresses()])],
        authority,
      ),
    );
  }

  /** How many devices have the page open. */
  connectedCount(): number {
    return this.server.connected().size;
  }

  dispose(): void {
    void this.server.stop();
  }
}
