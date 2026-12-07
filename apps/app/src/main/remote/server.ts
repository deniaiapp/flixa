import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { SETUP_CSP, setupLanguage, setupPage } from "./setup-page";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import {
  AUTHORITY_PATH,
  isRemoteMethod,
  REMOTE_HEADER,
  REMOTE_PATHS,
  type RemoteMethod,
  type RemotePush,
} from "../../shared/remote";
import type { RemoteAuth } from "./auth";

/** The page a device opens, and the worker that shows its notifications. */
const PAGE_FILE = "remote.html";
const WORKER_FILE = "remote-sw.js";

/**
 * A message's images are sent inline: 8 of 10 MB each (`attachments.ts`), a third larger
 * as base64, and the text beside them.
 */
const MAX_MESSAGE_BODY = 112 * 1024 * 1024;
const MAX_BODY = 256 * 1024;
const MAX_PAIR_BODY = 1024;
/** Open event streams, over all devices and for one. */
const MAX_STREAMS = 40;
const MAX_STREAMS_PER_SESSION = 6;
const HEARTBEAT_MS = 20_000;
/** A new device is paired at most this often, whoever asks. */
const PAIR_INTERVAL_MS = 1_000;
const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
};

/** What the page may load and call: itself. The same policy the app's own window has. */
export const REMOTE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; " +
  "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export interface RemoteServerOptions {
  auth: RemoteAuth;
  /** The built renderer (`dist/renderer`). */
  rendererDir: string;
  /** Run one of the methods a device may call; the caller applies the remote rules. */
  invoke: (method: RemoteMethod, args: unknown[]) => Promise<unknown>;
  /** A device paired, connected, or left. */
  onChanged: () => void;
  now?: () => number;
}

export interface RemoteListen {
  address: string;
  /** 0 picks a free port (tests). */
  port: number;
  /** Other names the computer is reached by. */
  hosts: readonly string[];
  /** With it the server speaks HTTPS: a certificate and its private key, as PEM. */
  tls?: { cert: Buffer; key: Buffer };
  /**
   * The app's own authority (DER), for devices to download and install (`AUTHORITY_PATH`).
   * With it, a second server on the same address speaks plain HTTP for the setup page.
   */
  authority?: Buffer;
}

interface Stream {
  response: ServerResponse;
  sessionId: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function isLoopback(address: string): boolean {
  return address.startsWith("127.") || address === "::1";
}

/** The `Host` values the server answers to: the address it listens on, and the names given. */
export function allowedHosts(listen: RemoteListen, port: number): Set<string> {
  const hosts = new Set<string>();
  const add = (name: string) => {
    hosts.add(`${name}:${port}`.toLowerCase());
  };
  add(listen.address.includes(":") ? `[${listen.address}]` : listen.address);
  if (isLoopback(listen.address)) {
    add("localhost");
    add("127.0.0.1");
  }
  for (const name of listen.hosts) {
    add(name);
    // Behind a proxy on the default port the header carries the name alone.
    hosts.add(name.toLowerCase());
  }
  return hosts;
}

function readCookie(request: IncomingMessage, name: string): string | null {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

function readBody(request: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > limit) {
      reject(new HttpError(413, "The request is too large."));
      request.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "The request is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => reject(new HttpError(400, "The request was cut off.")));
  });
}

/**
 * The HTTP server of remote access: the page, pairing, the calls a device may make, and
 * the events it follows. It listens on one address of this computer. Plain HTTP: what
 * encrypts it is the network (Tailscale) or a proxy in front (`tailscale serve`).
 */
export class RemoteServer {
  private server: Server | null = null;
  private hosts = new Set<string>();
  private listen: RemoteListen | null = null;
  /**
   * With the app's own authority: plain HTTP on another port of the same address, for the
   * setup page where a device installs the authority before it pairs over HTTPS.
   */
  private setupServer: Server | null = null;
  private setupHosts = new Set<string>();
  private authorityFingerprint = "";
  private readonly streams = new Set<Stream>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private lastPairAt = 0;
  private readonly now: () => number;

  constructor(private readonly options: RemoteServerOptions) {
    this.now = options.now ?? Date.now;
  }

  get running(): boolean {
    return this.server !== null;
  }

  /** The port it listens on; 0 while it does not. */
  get port(): number {
    const address = this.server?.address() as AddressInfo | null | undefined;
    return address?.port ?? 0;
  }

  /** The setup page's port (`setupServer`); 0 when there is none. */
  get setupPort(): number {
    const address = this.setupServer?.address() as AddressInfo | null | undefined;
    return address?.port ?? 0;
  }

  private get cookieName(): string {
    // Cookies are per host, not per port: two copies of the app must not share one.
    return `flixa_remote_${this.port}`;
  }

  /** Start listening. Rejects when the address or the port cannot be had. */
  async start(listen: RemoteListen): Promise<void> {
    await this.stop();
    const handler = (request: IncomingMessage, response: ServerResponse) => {
      void this.handle(request, response);
    };
    const server: Server = listen.tls
      ? // TLS 1.2 and up, which is Node's default; nothing older is offered.
        (createTlsServer({ cert: listen.tls.cert, key: listen.tls.key }, handler) as Server)
      : createServer(handler);
    // A page's requests are small and quick; the event streams have no request body.
    server.headersTimeout = 15_000;
    server.requestTimeout = 120_000;
    server.maxHeadersCount = 64;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: listen.address, port: listen.port, exclusive: true }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", () => undefined);
    this.server = server;
    this.listen = listen;
    this.hosts = allowedHosts(listen, this.port);
    if (listen.tls && listen.authority) {
      await this.startSetup(listen, listen.authority);
    }
    this.heartbeat = setInterval(() => {
      for (const stream of this.streams) {
        stream.response.write(": ping\n\n");
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) {
      return;
    }
    const setup = this.setupServer;
    this.server = null;
    this.setupServer = null;
    this.listen = null;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const stream of this.streams) {
      stream.response.end();
    }
    this.streams.clear();
    const close = (closing: Server) =>
      new Promise<void>((resolve) => {
        closing.close(() => resolve());
        closing.closeAllConnections();
      });
    await Promise.all([close(server), ...(setup ? [close(setup)] : [])]);
  }

  /**
   * The setup page's server: plain HTTP on a free port of the same address. A port that
   * cannot be had leaves the app itself running; Settings then shows no setup link.
   */
  private async startSetup(listen: RemoteListen, authority: Buffer): Promise<void> {
    const setup = createServer((request, response) => this.setup(request, response));
    setup.headersTimeout = 15_000;
    setup.requestTimeout = 30_000;
    setup.maxHeadersCount = 64;
    try {
      await new Promise<void>((resolve, reject) => {
        setup.once("error", reject);
        setup.listen({ host: listen.address, port: 0, exclusive: true }, () => {
          setup.off("error", reject);
          resolve();
        });
      });
    } catch {
      return;
    }
    setup.on("error", () => undefined);
    this.setupServer = setup;
    this.setupHosts = allowedHosts(listen, this.setupPort);
    this.authorityFingerprint = new X509Certificate(authority).fingerprint256;
  }

  /** The sessions with the page open now. */
  connected(): Set<string> {
    return new Set([...this.streams].map((stream) => stream.sessionId));
  }

  /** Send an event to every device that follows. */
  push(event: RemotePush): void {
    if (this.streams.size === 0) {
      return;
    }
    const data = `event: ${event.channel}\ndata: ${JSON.stringify("payload" in event ? event.payload : null)}\n\n`;
    for (const stream of this.streams) {
      stream.response.write(data);
    }
  }

  /** End the event streams of sessions that were revoked. */
  dropSessions(ids: readonly string[]): void {
    for (const stream of this.streams) {
      if (ids.includes(stream.sessionId)) {
        stream.response.end();
        this.streams.delete(stream);
      }
    }
  }

  private headers(response: ServerResponse): void {
    response.setHeader("Content-Security-Policy", REMOTE_CSP);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }

  private json(response: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.end(text);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.headers(response);
    try {
      // A name that is not this server's is another site's page pointed here (DNS rebinding).
      const host = (request.headers.host ?? "").toLowerCase();
      if (!this.hosts.has(host)) {
        throw new HttpError(421, "This address is not served here.");
      }
      const path = new URL(request.url ?? "/", "http://remote.invalid").pathname;
      if (path.startsWith("/api/")) {
        await this.api(request, response, path);
      } else if (path === AUTHORITY_PATH) {
        this.authorityFile(request, response);
      } else {
        await this.file(request, response, path);
      }
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 400;
      this.json(response, status, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** A request that changes something comes from the page itself, not from another site's. */
  private assertOwnRequest(request: IncomingMessage): void {
    if (request.method !== "POST") {
      throw new HttpError(405, "Use POST.");
    }
    if (request.headers[REMOTE_HEADER] !== "1") {
      throw new HttpError(403, "This request did not come from the app's page.");
    }
    let origin: URL;
    try {
      origin = new URL(String(request.headers.origin ?? ""));
    } catch {
      throw new HttpError(403, "This request did not come from the app's page.");
    }
    // One of this server's own names, like the request's `Host` (a proxy in front may
    // rewrite that one, so the two are not compared with each other).
    const protocols = this.listen?.tls ? /^https:$/ : /^https?:$/;
    if (!protocols.test(origin.protocol) || !this.hosts.has(origin.host.toLowerCase())) {
      throw new HttpError(403, "This request did not come from the app's page.");
    }
    this.assertSameOrigin(request);
    if (!/^application\/json\b/i.test(String(request.headers["content-type"] ?? ""))) {
      throw new HttpError(415, "The request must be JSON.");
    }
  }

  /** Browsers that say where a request comes from must say: from this page. */
  private assertSameOrigin(request: IncomingMessage): void {
    const site = request.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") {
      throw new HttpError(403, "This request did not come from the app's page.");
    }
  }

  private async session(request: IncomingMessage): Promise<string> {
    this.assertSameOrigin(request);
    const sessionId = await this.options.auth.check(readCookie(request, this.cookieName));
    if (!sessionId) {
      throw new HttpError(401, "This device is not paired.");
    }
    return sessionId;
  }

  private async api(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    if (path === REMOTE_PATHS.pair) {
      this.assertOwnRequest(request);
      await this.pair(request, response);
      return;
    }
    if (path === REMOTE_PATHS.events) {
      if (request.method !== "GET") {
        throw new HttpError(405, "Use GET.");
      }
      this.follow(request, response, await this.session(request));
      return;
    }
    if (path === REMOTE_PATHS.session) {
      if (request.method !== "GET") {
        throw new HttpError(405, "Use GET.");
      }
      await this.session(request);
      this.json(response, 200, { ok: true });
      return;
    }
    this.assertOwnRequest(request);
    // Who asks is settled before any of the body is read.
    const sessionId = await this.session(request);
    if (path === REMOTE_PATHS.signOut) {
      request.resume();
      const removed = await this.options.auth.revoke(sessionId);
      this.dropSessions(removed);
      response.setHeader("Set-Cookie", this.cookie(request, "", 0));
      this.json(response, 200, { ok: true });
      this.options.onChanged();
      return;
    }
    if (!path.startsWith(REMOTE_PATHS.invoke)) {
      throw new HttpError(404, "Not found.");
    }
    const method = path.slice(REMOTE_PATHS.invoke.length);
    if (!isRemoteMethod(method)) {
      throw new HttpError(403, "This is not available from a remote device.");
    }
    const body = await readBody(request, method === "sendMessage" ? MAX_MESSAGE_BODY : MAX_BODY);
    let args: unknown;
    try {
      args = JSON.parse(body || "[]");
    } catch {
      throw new HttpError(400, "The request is not JSON.");
    }
    if (!Array.isArray(args) || args.length > 8) {
      throw new HttpError(400, "The request must be a list of arguments.");
    }
    const result = await this.options.invoke(method, args as unknown[]);
    this.json(response, 200, { ok: true, result: result ?? null });
  }

  private cookie(request: IncomingMessage, value: string, maxAge: number): string {
    // Behind a proxy that adds HTTPS (the server then listens on loopback), the cookie is
    // kept to HTTPS as well.
    const secure =
      this.listen !== null &&
      (this.listen.tls !== undefined ||
        (isLoopback(this.listen.address) && request.headers["x-forwarded-proto"] === "https"));
    return `${this.cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }

  private async pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const now = this.now();
    if (now - this.lastPairAt < PAIR_INTERVAL_MS) {
      response.setHeader("Retry-After", "1");
      throw new HttpError(429, "Too many attempts. Try again in a moment.");
    }
    this.lastPairAt = now;
    let secret: unknown;
    try {
      secret = (JSON.parse(await readBody(request, MAX_PAIR_BODY)) as { secret?: unknown }).secret;
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      throw new HttpError(400, "The request is not JSON.");
    }
    const result = await this.options.auth.pair(secret, request.headers["user-agent"]);
    this.options.onChanged();
    if (!result.ok) {
      throw new HttpError(
        result.reason === "full" ? 409 : 403,
        result.reason === "locked"
          ? "This pairing link no longer works. Make a new one in Flixa App's settings on the computer."
          : result.reason === "full"
            ? "Too many devices are paired. Remove one in Flixa App's settings on the computer."
            : "This pairing link is not valid. Open the current one from Flixa App's settings on the computer.",
      );
    }
    response.setHeader("Set-Cookie", this.cookie(request, result.token, SESSION_MAX_AGE_S));
    this.json(response, 200, { ok: true });
  }

  private follow(request: IncomingMessage, response: ServerResponse, sessionId: string): void {
    const own = [...this.streams].filter((stream) => stream.sessionId === sessionId);
    if (this.streams.size >= MAX_STREAMS || own.length >= MAX_STREAMS_PER_SESSION) {
      throw new HttpError(429, "Too many connections.");
    }
    response.statusCode = 200;
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Accel-Buffering", "no");
    response.write("retry: 2000\n\nevent: ready\ndata: null\n\n");
    const stream: Stream = { response, sessionId };
    this.streams.add(stream);
    request.socket.setKeepAlive(true);
    request.on("close", () => {
      if (this.streams.delete(stream)) {
        this.options.onChanged();
      }
    });
    this.options.onChanged();
  }

  /**
   * The setup page's server: the page and the authority itself, nothing else. No cookie,
   * no API, no pairing; any other path goes to the page.
   */
  private setup(request: IncomingMessage, response: ServerResponse): void {
    response.setHeader("Content-Security-Policy", SETUP_CSP);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Cache-Control", "no-store");
    try {
      // This server's own names only, as for the app (DNS rebinding).
      const host = (request.headers.host ?? "").toLowerCase();
      const listen = this.listen;
      if (!listen || !this.setupHosts.has(host)) {
        throw new HttpError(421, "This address is not served here.");
      }
      const path = new URL(request.url ?? "/", "http://remote.invalid").pathname;
      if (path === AUTHORITY_PATH) {
        this.authorityFile(request, response);
        return;
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        throw new HttpError(405, "Use GET.");
      }
      if (path !== "/") {
        response.statusCode = 302;
        response.setHeader("Location", "/");
        response.end();
        return;
      }
      const page = Buffer.from(
        setupPage({
          // The app over HTTPS: the address the device reached, on the app's own port.
          secureUrl: `https://${host.replace(/:\d+$/, "")}:${this.port}/`,
          fingerprint: this.authorityFingerprint,
          language: setupLanguage(request.headers["accept-language"]),
        }),
      );
      response.statusCode = 200;
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Content-Length", page.length);
      response.end(request.method === "HEAD" ? undefined : page);
    } catch (error) {
      response.statusCode = error instanceof HttpError ? error.status : 400;
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.end(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * The app's own authority, as a file a phone offers to install (iOS: a profile). Before
   * pairing: a device needs it to trust the connection it pairs over. It holds no secret.
   */
  private authorityFile(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new HttpError(405, "Use GET.");
    }
    const authority = this.listen?.authority;
    if (!authority) {
      throw new HttpError(404, "Not found.");
    }
    response.statusCode = 200;
    response.setHeader("Content-Type", "application/x-x509-ca-cert");
    response.setHeader(
      "Content-Disposition",
      'attachment; filename="Flixa-App-local-authority.crt"',
    );
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Length", authority.length);
    response.end(request.method === "HEAD" ? undefined : authority);
  }

  private async file(
    request: IncomingMessage,
    response: ServerResponse,
    path: string,
  ): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new HttpError(405, "Use GET.");
    }
    // Only the page, its worker and the built assets: never a path made from the request.
    let file: string | null = null;
    let cache = "no-cache";
    if (path === "/" || path === `/${PAGE_FILE}`) {
      file = PAGE_FILE;
    } else if (path === `/${WORKER_FILE}`) {
      file = WORKER_FILE;
    } else {
      const asset = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,200})$/.exec(path)?.[1];
      if (asset && !asset.includes("..")) {
        file = join("assets", asset);
        cache = "public, max-age=31536000, immutable";
      }
    }
    const type = file ? MIME[extname(file).toLowerCase()] : undefined;
    if (!file || !type) {
      throw new HttpError(404, "Not found.");
    }
    let content: Buffer;
    try {
      content = await readFile(join(this.options.rendererDir, file));
    } catch {
      throw new HttpError(404, "Not found.");
    }
    response.statusCode = 200;
    response.setHeader("Content-Type", type);
    response.setHeader("Cache-Control", cache);
    response.setHeader("Content-Length", content.length);
    response.end(request.method === "HEAD" ? undefined : content);
  }
}
