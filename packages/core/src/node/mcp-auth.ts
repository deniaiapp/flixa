import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { createAbortError, errorMessage, isRecord } from "../util";
import type { McpRemoteServerConfig, McpServerEntry } from "./mcp-config";
import { homeFolder, type SearchScope } from "./scope";

/**
 * Signing in to a remote MCP server with the browser (OAuth 2.1 with PKCE, as the MCP
 * specification asks of an HTTP server that wants a user's account).
 *
 * `/mcp login <server>` finds the server's authorization server, registers Flixa with it
 * when it lets clients register themselves (or uses the client of the definition's
 * `oauth` block), opens the browser, and waits on a loopback port for the answer. What
 * comes of it is kept in `~/.flixa/mcp-auth.json`, for the one name and URL it was issued
 * to; a connection made later sends the access token and renews it when the server
 * turns it down. Nothing here runs unless the user asks: a server that wants a sign-in
 * is listed as such, and a browser never opens by itself.
 */

export type McpRemoteServerEntry = McpServerEntry & { config: McpRemoteServerConfig };

export interface McpSignInOptions {
  scope?: SearchScope;
  signal?: AbortSignal;
  /** Opens the sign-in page; the system's browser if unset. */
  openUrl?: (url: string) => void | Promise<void>;
  /** Told what the user has to do while the command is waiting for them. */
  onNotice?: (text: string) => void;
}

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const CALLBACK_PATH = "/callback";
const CLIENT_NAME = "Flixa";

export function isRemoteServer(entry: McpServerEntry): entry is McpRemoteServerEntry {
  return entry.config.type !== "stdio";
}

/**
 * False for a server whose definition sends an `Authorization` header of its own: the
 * token there is the user's choice, and a sign-in would not be used beside it.
 */
export function usesSignIn(entry: McpServerEntry): entry is McpRemoteServerEntry {
  return (
    isRemoteServer(entry) &&
    !Object.keys(entry.config.headers).some((name) => name.toLowerCase() === "authorization")
  );
}

interface StoredSignIn {
  server: string;
  url: string;
  /** The registration Flixa made with the authorization server. */
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
}

function signInFile(scope: SearchScope | undefined): string {
  return join(homeFolder(scope), ".flixa", "mcp-auth.json");
}

/** One name at one URL: a definition that points elsewhere never gets the old tokens. */
function signInKey(entry: McpRemoteServerEntry): string {
  return createHash("sha256")
    .update(JSON.stringify([entry.name, entry.config.url]))
    .digest("hex");
}

function readSignIns(scope: SearchScope | undefined): Record<string, StoredSignIn> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(signInFile(scope), "utf-8"));
    if (!isRecord(parsed)) {
      return {};
    }
    const found: Record<string, StoredSignIn> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isRecord(value)) {
        found[key] = value as unknown as StoredSignIn;
      }
    }
    return found;
  } catch {
    return {};
  }
}

function readSignIn(entry: McpRemoteServerEntry, scope: SearchScope | undefined): StoredSignIn {
  const stored = readSignIns(scope)[signInKey(entry)];
  return stored ?? { server: entry.name, url: entry.config.url };
}

/** Read again before every change: another Flixa process may have renewed its tokens. */
function updateSignIn(
  entry: McpRemoteServerEntry,
  scope: SearchScope | undefined,
  change: (stored: StoredSignIn) => void,
): void {
  const file = signInFile(scope);
  const all = readSignIns(scope);
  const key = signInKey(entry);
  const stored = all[key] ?? { server: entry.name, url: entry.config.url };
  change(stored);
  if (stored.client || stored.tokens) {
    all[key] = stored;
  } else {
    delete all[key];
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Written beside it and moved over it, so that a reader never sees half a file.
  const draft = `${file}.${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify(all, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
  renameSync(draft, file);
}

/** Whether the user signed in to this server (the tokens may still have run out). */
export function hasMcpSignIn(entry: McpServerEntry, scope?: SearchScope): boolean {
  return usesSignIn(entry) && Boolean(readSignIn(entry, scope).tokens?.access_token);
}

/** Forget the tokens and Flixa's registration. False if there was nothing to forget. */
export function signOutOfMcpServer(entry: McpServerEntry, scope?: SearchScope): boolean {
  if (!isRemoteServer(entry)) {
    return false;
  }
  const stored = readSignIn(entry, scope);
  if (!stored.tokens && !stored.client) {
    return false;
  }
  updateSignIn(entry, scope, (current) => {
    delete current.tokens;
    delete current.client;
  });
  return true;
}

function redirectUrlFor(port: number): string {
  // The loopback address, not `localhost`, as RFC 8252 asks of a native app.
  return `http://127.0.0.1:${port}${CALLBACK_PATH}`;
}

function registeredRedirect(client: OAuthClientInformationMixed | undefined): string | undefined {
  const uris = client && "redirect_uris" in client ? client.redirect_uris : undefined;
  return Array.isArray(uris) && typeof uris[0] === "string" ? uris[0] : undefined;
}

export interface McpAuthProvider extends OAuthClientProvider {
  /** True once the server wanted the user in front of a browser. */
  askedToSignIn: boolean;
}

interface Interaction {
  redirectUrl: string;
  state: string;
  redirect: (url: URL) => Promise<void>;
}

/**
 * What the SDK asks about a server's sign-in. Without an `interaction` it only uses and
 * renews what is stored: it registers nothing and opens nothing, and notes in
 * `askedToSignIn` that the server wants the user again.
 */
function createProvider(
  entry: McpRemoteServerEntry,
  scope: SearchScope | undefined,
  interaction?: Interaction,
): McpAuthProvider {
  const oauth = entry.config.oauth ?? {};
  const configured: OAuthClientInformationMixed | undefined = oauth.clientId
    ? {
        client_id: oauth.clientId,
        ...(oauth.clientSecret ? { client_secret: oauth.clientSecret } : {}),
      }
    : undefined;
  let verifier = "";
  let discovery: OAuthDiscoveryState | undefined;

  const redirectUrl = (): string =>
    interaction?.redirectUrl ??
    registeredRedirect(readSignIn(entry, scope).client) ??
    redirectUrlFor(oauth.callbackPort ?? 80);

  const provider: McpAuthProvider = {
    askedToSignIn: false,
    get redirectUrl() {
      return redirectUrl();
    },
    get clientMetadata() {
      return {
        client_name: CLIENT_NAME,
        redirect_uris: [redirectUrl()],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        // A program on the user's machine cannot keep a secret.
        token_endpoint_auth_method: "none",
        ...(oauth.scopes ? { scope: oauth.scopes } : {}),
      };
    },
    clientInformation: () => configured ?? readSignIn(entry, scope).client,
    tokens: () => readSignIn(entry, scope).tokens,
    saveTokens(tokens) {
      updateSignIn(entry, scope, (stored) => {
        // A renewal that names no new refresh token leaves the old one in use.
        const kept = stored.tokens?.refresh_token;
        stored.tokens = {
          ...tokens,
          ...(tokens.refresh_token || !kept ? {} : { refresh_token: kept }),
        };
      });
    },
    redirectToAuthorization: async (url) => {
      provider.askedToSignIn = true;
      await interaction?.redirect(url);
    },
    saveCodeVerifier(codeVerifier) {
      verifier = codeVerifier;
    },
    codeVerifier: () => verifier,
    saveDiscoveryState(state) {
      discovery = state;
    },
    discoveryState: () => discovery,
    invalidateCredentials(what) {
      if (what === "verifier" || what === "all") {
        verifier = "";
      }
      if (what === "discovery" || what === "all") {
        discovery = undefined;
      }
      if (what === "tokens" || what === "client" || what === "all") {
        updateSignIn(entry, scope, (stored) => {
          if (what !== "client") {
            delete stored.tokens;
          }
          if (what !== "tokens") {
            delete stored.client;
          }
        });
      }
    },
  };
  if (interaction) {
    provider.state = () => interaction.state;
    // Only a sign-in the user started registers Flixa with an authorization server.
    provider.saveClientInformation = (client) => {
      if (!configured) {
        updateSignIn(entry, scope, (stored) => {
          stored.client = client;
        });
      }
    };
  }
  return provider;
}

/**
 * For a connection: the stored sign-in of a server, or nothing for a server the user
 * never signed in to (it is reached as its definition says, and answers for itself).
 */
export function savedMcpSignIn(
  entry: McpServerEntry,
  scope?: SearchScope,
): McpAuthProvider | undefined {
  return usesSignIn(entry) && hasMcpSignIn(entry, scope) ? createProvider(entry, scope) : undefined;
}

function openInBrowser(url: string): void {
  // No shell: the address comes from a server, and is passed as one argument.
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}

function listenOn(port: number): Promise<Server | null> {
  return new Promise((resolvePromise) => {
    const server = createServer();
    server.once("error", () => resolvePromise(null));
    server.listen(port, "127.0.0.1", () => resolvePromise(server));
  });
}

function portOf(server: Server): number {
  const address = server.address();
  return address && typeof address === "object" ? address.port : 0;
}

function sameText(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function page(title: string, text: string): string {
  const escape = (value: string) =>
    value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><body style="font-family:system-ui,sans-serif;margin:15vh auto;max-width:28rem;padding:0 1.5rem;line-height:1.6"><h1 style="font-size:1.25rem">${escape(title)}</h1><p>${escape(text)}</p></body>`;
}

/** The code the authorization server sends the browser back with. */
function waitForCode(
  server: Server,
  state: string,
  name: string,
  signal: AbortSignal | undefined,
): { code: Promise<string>; stop: () => void } {
  let stop = (): void => undefined;
  const code = new Promise<string>((resolvePromise, reject) => {
    const timer = setTimeout(
      () => reject(new Error("no answer came back from the browser in five minutes")),
      SIGN_IN_TIMEOUT_MS,
    );
    const onAbort = () => reject(createAbortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const send = (status: number, title: string, text: string) => {
        response
          .writeHead(status, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            connection: "close",
          })
          .end(page(title, text));
      };
      if (request.method !== "GET" || url.pathname !== CALLBACK_PATH) {
        send(404, "Not found", "This address only finishes a sign-in Flixa started.");
        return;
      }
      // Another page of the browser must not be able to end, or to answer, this sign-in.
      if (!sameText(url.searchParams.get("state") ?? "", state)) {
        send(400, "Sign-in not finished", "This is not the sign-in Flixa is waiting for.");
        return;
      }
      const error = url.searchParams.get("error");
      const given = url.searchParams.get("code");
      if (error || !given) {
        const detail = url.searchParams.get("error_description") || error || "no code came back";
        send(400, "Sign-in not finished", `${name}: ${detail}. You can close this tab.`);
        reject(new Error(detail));
        return;
      }
      send(200, "Signed in", `Flixa is now connected to ${name}. You can close this tab.`);
      resolvePromise(given);
    });
  });
  // Rejected while nothing waits for it yet (the browser came back with an error early).
  code.catch(() => undefined);
  return { code, stop: () => stop() };
}

/** What the server says about its sign-in when it is asked without one. */
async function challengeOf(
  entry: McpRemoteServerEntry,
  fetchFn: typeof fetch,
): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  try {
    const { extractWWWAuthenticateParams } =
      await import("@modelcontextprotocol/sdk/client/auth.js");
    const response = await fetchFn(entry.config.url, {
      method: "GET",
      headers: { ...entry.config.headers, accept: "text/event-stream" },
    });
    const found = response.status === 401 ? extractWWWAuthenticateParams(response) : {};
    await response.body?.cancel().catch(() => undefined);
    return found;
  } catch {
    // The well-known addresses are tried instead.
    return {};
  }
}

/**
 * Sign in to a server with the browser and keep the tokens. Resolves once they are
 * stored; rejects with what went wrong, in words for the user.
 */
export async function signInToMcpServer(
  entry: McpRemoteServerEntry,
  options: McpSignInOptions = {},
): Promise<void> {
  const { scope, signal } = options;
  const oauth = entry.config.oauth ?? {};
  const fetchFn: typeof fetch = (input, init) =>
    fetch(input, {
      ...init,
      signal: AbortSignal.any([
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        ...(init?.signal ? [init.signal] : []),
        ...(signal ? [signal] : []),
      ]),
    });

  // The port is part of the redirect URL a registration names: the one of the last
  // sign-in is taken again if it is free, and Flixa registers anew if it is not.
  const registered = registeredRedirect(readSignIn(entry, scope).client);
  const registeredPort = registered ? Number(new URL(registered).port) : 0;
  let server: Server | null;
  if (oauth.callbackPort) {
    server = await listenOn(oauth.callbackPort);
    if (!server) {
      throw new Error(
        `port ${oauth.callbackPort} (oauth.callbackPort) is in use; close what holds it and try again`,
      );
    }
  } else {
    server = (registeredPort ? await listenOn(registeredPort) : null) ?? (await listenOn(0));
    if (!server) {
      throw new Error("could not open a local port for the browser to come back to");
    }
  }
  const redirectUrl = redirectUrlFor(portOf(server));
  if (registered && registered !== redirectUrl) {
    updateSignIn(entry, scope, (stored) => {
      delete stored.client;
    });
  }

  const state = randomBytes(32).toString("hex");
  const waiting = waitForCode(server, state, entry.name, signal);
  try {
    const provider = createProvider(entry, scope, {
      redirectUrl,
      state,
      redirect: async (url) => {
        // A server's metadata names this address: only a web page is opened.
        if (url.protocol !== "https:" && url.protocol !== "http:") {
          throw new Error(`the server's sign-in address is not a web page: ${url.protocol}`);
        }
        options.onNotice?.(
          `Sign in to "${entry.name}" in your browser. If no page opened, open this address:\n${url.href}`,
        );
        try {
          await (options.openUrl ?? openInBrowser)(url.href);
        } catch {
          // The address is on the screen.
        }
      },
    });
    const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
    const challenge = await challengeOf(entry, fetchFn);
    const request = {
      serverUrl: entry.config.url,
      fetchFn,
      ...(challenge.resourceMetadataUrl
        ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
        : {}),
      ...((oauth.scopes ?? challenge.scope) ? { scope: oauth.scopes ?? challenge.scope } : {}),
    };
    if ((await auth(provider, request)) === "AUTHORIZED") {
      // The stored sign-in could be renewed: the user is not needed.
      return;
    }
    const authorizationCode = await waiting.code;
    await auth(provider, { ...request, authorizationCode });
  } catch (error) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const message = errorMessage(error);
    throw new Error(
      /dynamic client registration/i.test(message) && !oauth.clientId
        ? `${message}\nThis service does not let Flixa register itself. Register an OAuth app with it (redirect URL http://127.0.0.1:<port>${CALLBACK_PATH}) and add "oauth": { "clientId": "…", "callbackPort": <port> } to the server's definition, or pass a token in "headers".`
        : message,
    );
  } finally {
    waiting.stop();
    server.close();
    server.closeAllConnections();
  }
}
