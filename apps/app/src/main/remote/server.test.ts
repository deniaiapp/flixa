import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REMOTE_SETTINGS, type RemoteMethod } from "../../shared/remote";
import { DEFAULT_SETTINGS, type Settings } from "../../shared/types";
import { RemoteAuth, type RemoteSecretStore } from "./auth";
import { remoteCall } from "./policy";
import { allowedHosts, RemoteServer } from "./server";
import { RemoteAccess } from "./service";

const dir = mkdtempSync(join(tmpdir(), "flixa-remote-test-"));
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "remote.html"), "<!doctype html><title>Flixa</title>");
writeFileSync(join(dir, "index.html"), "<!doctype html><title>The window's page</title>");
writeFileSync(join(dir, "remote-sw.js"), "// worker");
writeFileSync(join(dir, "assets", "remote-abc123.js"), "console.log(1)");
writeFileSync(join(dir, "secret.json"), "{}");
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
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: () => { ok?: boolean; result?: unknown; error?: string };
}

/** One request with exactly the headers given (`fetch` sets `Host` itself). */
function call(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: { host: `127.0.0.1:${port}`, ...options.headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text,
            json: () => JSON.parse(text) as ReturnType<Reply["json"]>,
          });
        });
      },
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

describe("RemoteServer", () => {
  let auth: RemoteAuth;
  let server: RemoteServer;
  let port: number;
  let now: number;
  let settings: Settings;
  const invoke = vi.fn(async (method: string, args: unknown[]): Promise<unknown> => {
    if (method === "listThreads") return [{ id: "t1", title: "Hello" }];
    if (method === "sendMessage") return undefined;
    if (method === "respondApproval") {
      if (typeof args[0] !== "string") throw new TypeError("approvalId must be a string.");
      return undefined;
    }
    return { method, args };
  });
  const onChanged = vi.fn();

  const origin = () => `http://127.0.0.1:${port}`;
  /** The headers the page's own requests carry. */
  const own = (cookie?: string) => ({
    origin: origin(),
    "x-flixa-remote": "1",
    "content-type": "application/json",
    ...(cookie ? { cookie } : {}),
  });
  const post = (path: string, body: unknown, headers: Record<string, string>) =>
    call(port, path, { method: "POST", headers, body: JSON.stringify(body) });

  /** Pair a device; resolves to its cookie. */
  const pair = async (): Promise<string> => {
    now += 5_000;
    const reply = await post("/api/pair", { secret: await auth.pairingSecret() }, own());
    expect(reply.status).toBe(200);
    const header = reply.headers["set-cookie"];
    const cookie = (Array.isArray(header) ? header[0] : header) ?? "";
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\//);
    return cookie.split(";")[0] ?? "";
  };

  beforeEach(async () => {
    invoke.mockClear();
    onChanged.mockClear();
    now = 1_000_000;
    settings = {
      ...DEFAULT_SETTINGS,
      defaultApproval: "safe",
      codexPath: "/secret/codex",
      remoteAccess: { ...DEFAULT_REMOTE_SETTINGS, enabled: true },
    };
    auth = new RemoteAuth(memoryStore(), () => now);
    server = new RemoteServer({
      auth,
      rendererDir: dir,
      invoke: (method: RemoteMethod, args) => remoteCall(invoke, settings, method, args),
      onChanged,
      now: () => now,
    });
    await server.start({ address: "127.0.0.1", port: 0, hosts: ["my-pc.example.ts.net"] });
    port = server.port;
  });
  afterEach(() => server.stop());

  it("serves the page and its assets with strict headers, and nothing else", async () => {
    const page = await call(port, "/");
    expect(page.status).toBe(200);
    expect(page.text).toContain("<title>Flixa</title>");
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.headers["x-content-type-options"]).toBe("nosniff");
    expect(page.headers["referrer-policy"]).toBe("no-referrer");
    expect(page.headers["x-frame-options"]).toBe("DENY");
    expect(page.headers["access-control-allow-origin"]).toBeUndefined();

    const asset = await call(port, "/assets/remote-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect((await call(port, "/remote-sw.js")).status).toBe(200);

    // Not the window's own page, not a file beside the page, not a path out of the folder.
    for (const path of [
      "/index.html",
      "/secret.json",
      "/assets/../secret.json",
      "/assets/..%2Fsecret.json",
      "/assets/%2e%2e/secret.json",
      "/assets/",
      "/assets/a/b.js",
      "//etc/passwd",
    ]) {
      expect((await call(port, path)).status, path).toBe(404);
    }
    expect((await call(port, "/", { method: "POST" })).status).toBe(405);
  });

  it("answers only to its own names (DNS rebinding)", async () => {
    expect((await call(port, "/", { headers: { host: "evil.example" } })).status).toBe(421);
    expect((await call(port, "/", { headers: { host: `evil.example:${port}` } })).status).toBe(421);
    expect((await call(port, "/", { headers: { host: "127.0.0.1" } })).status).toBe(421);
    expect((await call(port, "/api/session", { headers: { host: "evil.example" } })).status).toBe(
      421,
    );
    // The names it was given, with its port or behind a proxy on the default one.
    expect((await call(port, "/", { headers: { host: `localhost:${port}` } })).status).toBe(200);
    expect(
      (await call(port, "/", { headers: { host: `MY-PC.example.ts.net:${port}` } })).status,
    ).toBe(200);
    expect((await call(port, "/", { headers: { host: "my-pc.example.ts.net" } })).status).toBe(200);
  });

  it("lists the names a server answers to", () => {
    expect([
      ...allowedHosts({ address: "100.101.102.103", port: 5000, hosts: ["PC"] }, 5000),
    ]).toEqual(["100.101.102.103:5000", "pc:5000", "pc"]);
    expect(allowedHosts({ address: "127.0.0.1", port: 5000, hosts: [] }, 5000)).toContain(
      "localhost:5000",
    );
    expect(allowedHosts({ address: "192.168.1.2", port: 5000, hosts: [] }, 5000)).not.toContain(
      "localhost:5000",
    );
  });

  it("pairs with the secret, then runs a call and refuses one without a session", async () => {
    expect((await call(port, "/api/session")).status).toBe(401);
    expect((await post("/api/invoke/listThreads", [], own())).status).toBe(401);
    expect(invoke).not.toHaveBeenCalled();

    const cookie = await pair();
    expect((await call(port, "/api/session", { headers: { cookie } })).status).toBe(200);
    const reply = await post("/api/invoke/listThreads", [], own(cookie));
    expect(reply.status).toBe(200);
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.json()).toEqual({ ok: true, result: [{ id: "t1", title: "Hello" }] });
    // A call that resolves to nothing still answers with JSON.
    expect((await post("/api/invoke/sendMessage", ["t1", "hi"], own(cookie))).json()).toEqual({
      ok: true,
      result: null,
    });
    expect(invoke).toHaveBeenLastCalledWith("sendMessage", ["t1", "hi"]);
  });

  it("refuses a wrong secret, and locks pairing after several", async () => {
    await auth.pairingSecret();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      now += 5_000;
      const reply = await post("/api/pair", { secret: "wrong" }, own());
      expect(reply.status).toBe(403);
      expect(reply.headers["set-cookie"]).toBeUndefined();
    }
    expect(await auth.pairingLocked()).toBe(true);
    now += 5_000;
    expect((await post("/api/pair", { secret: "wrong" }, own())).json().error).toMatch(
      /no longer works/,
    );
  });

  it("slows pairing attempts down", async () => {
    const secret = await auth.pairingSecret();
    now += 5_000;
    expect((await post("/api/pair", { secret: "wrong" }, own())).status).toBe(403);
    // At once after it: not even looked at, so it does not count as a wrong secret either.
    const hurried = await post("/api/pair", { secret }, own());
    expect(hurried.status).toBe(429);
    expect(hurried.headers["retry-after"]).toBe("1");
    now += 5_000;
    expect((await post("/api/pair", { secret }, own())).status).toBe(200);
  });

  it("takes a changing request only from its own page", async () => {
    const cookie = await pair();
    const headers = own(cookie);
    const without = (name: string) =>
      Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
    const attempt = (changed: Record<string, string>) =>
      post("/api/invoke/stopRun", ["t1"], changed);

    expect((await attempt(headers)).status).toBe(200);
    // Another site's page: its origin, no custom header, a form's content type.
    expect((await attempt({ ...headers, origin: "https://evil.example" })).status).toBe(403);
    expect((await attempt({ ...headers, origin: `http://evil.example:${port}` })).status).toBe(403);
    expect((await attempt({ ...headers, origin: "null" })).status).toBe(403);
    expect((await attempt(without("origin"))).status).toBe(403);
    expect((await attempt(without("x-flixa-remote"))).status).toBe(403);
    expect((await attempt({ ...headers, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await attempt({ ...headers, "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await attempt({ ...headers, "content-type": "text/plain" })).status).toBe(415);
    expect((await call(port, "/api/invoke/stopRun", { headers })).status).toBe(405);
    expect(invoke).toHaveBeenCalledTimes(1);
    // The same goes for pairing itself.
    now += 5_000;
    const secret = await auth.pairingSecret();
    expect(
      (await post("/api/pair", { secret }, { ...own(), origin: "https://evil.example" })).status,
    ).toBe(403);
    // A proxy that adds HTTPS serves the page under one of the names given.
    expect((await attempt({ ...headers, origin: "https://my-pc.example.ts.net" })).status).toBe(
      200,
    );
  });

  it("calls only what a device may call", async () => {
    const cookie = await pair();
    for (const method of [
      "updateSettings",
      "setApiKey",
      "getProviderEnv",
      "deleteThread",
      "writeTerminal",
      "openExternal",
      "gitCommit",
      "remoteRevoke",
      "nonsense",
      "constructor",
      "__proto__",
    ]) {
      const reply = await post(`/api/invoke/${method}`, [], own(cookie));
      expect(reply.status, method).toBe(403);
    }
    expect((await post("/api/other", [], own(cookie))).status).toBe(404);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("applies the remote rules to a call", async () => {
    const cookie = await pair();
    const got = await post("/api/invoke/getSettings", [], own(cookie));
    expect((got.json().result as Settings).codexPath).toBe("");
    expect(got.text).not.toContain("/secret/codex");

    const refused = await post(
      "/api/invoke/updateThread",
      ["t1", { approval: "full" }],
      own(cookie),
    );
    expect(refused.status).toBe(400);
    expect(refused.json().error).toMatch(/approval mode/);

    await post(
      "/api/invoke/createThread",
      [{ projectId: "p", provider: "flixa", model: "m", approval: "full" }],
      own(cookie),
    );
    expect(invoke).toHaveBeenLastCalledWith("createThread", [
      { projectId: "p", provider: "flixa", model: "m", approval: "safe" },
    ]);
  });

  it("answers a handler's error, and a body that is not a list of arguments", async () => {
    const cookie = await pair();
    const failed = await post("/api/invoke/respondApproval", [5, true], own(cookie));
    expect(failed.status).toBe(400);
    expect(failed.json()).toEqual({ ok: false, error: "approvalId must be a string." });
    expect((await post("/api/invoke/stopRun", { threadId: "t1" }, own(cookie))).status).toBe(400);
    const broken = await call(port, "/api/invoke/stopRun", {
      method: "POST",
      headers: own(cookie),
      body: "{not json",
    });
    expect(broken.status).toBe(400);
  });

  it("limits the size of a request, before reading it where it says its size", async () => {
    const cookie = await pair();
    const large = JSON.stringify(["t1", "x".repeat(300 * 1024)]);
    const reply = await call(port, "/api/invoke/stopRun", {
      method: "POST",
      headers: { ...own(cookie), "content-length": String(Buffer.byteLength(large)) },
      body: large,
    }).catch(() => ({ status: 413 }));
    expect(reply.status).toBe(413);
    // A message carries images, so it may be larger.
    const message = await post(
      "/api/invoke/sendMessage",
      ["t1", "x".repeat(300 * 1024)],
      own(cookie),
    );
    expect(message.status).toBe(200);
    // Nobody unpaired gets to send a body at all.
    const unpaired = await call(port, "/api/invoke/sendMessage", {
      method: "POST",
      headers: own(),
      body: large,
    }).catch(() => ({ status: 401 }));
    expect(unpaired.status).toBe(401);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("sends the app's events to a paired device, with fetch", async () => {
    const cookie = await pair();
    const base = origin();
    expect((await fetch(`${base}/api/events`)).status).toBe(401);

    const abort = new AbortController();
    const response = await fetch(`${base}/api/events`, {
      headers: { cookie },
      signal: abort.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let received = "";
    const until = async (text: string) => {
      while (!received.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`The stream ended before "${text}": ${received}`);
        received += decoder.decode(value, { stream: true });
      }
    };
    await until("event: ready");
    expect(server.connected().size).toBe(1);
    expect(onChanged).toHaveBeenCalled();

    server.push({
      channel: "threadEvent",
      payload: { threadId: "t1", event: { type: "text_delta", delta: "Hi\nthere" } },
    });
    server.push({ channel: "threadsChanged" });
    await until("event: threadsChanged");
    expect(received).toContain(
      'event: threadEvent\ndata: {"threadId":"t1","event":{"type":"text_delta","delta":"Hi\\nthere"}}\n\n',
    );

    // A call through fetch as well: the page's own way.
    const invoked = await fetch(`${base}/api/invoke/listThreads`, {
      method: "POST",
      headers: own(cookie),
      body: "[]",
    });
    expect(await invoked.json()).toEqual({ ok: true, result: [{ id: "t1", title: "Hello" }] });

    // Removing the device ends its stream and its session.
    const [session] = await auth.sessions(server.connected());
    server.dropSessions(await auth.revoke(session?.id ?? ""));
    await expect(until("never sent")).rejects.toThrow(/ended/);
    expect(server.connected().size).toBe(0);
    expect((await call(port, "/api/session", { headers: { cookie } })).status).toBe(401);
    abort.abort();
  });

  it("signs a device out on its own request", async () => {
    const cookie = await pair();
    const reply = await post("/api/signout", {}, own(cookie));
    expect(reply.status).toBe(200);
    expect(String(reply.headers["set-cookie"])).toMatch(/Max-Age=0/);
    expect((await call(port, "/api/session", { headers: { cookie } })).status).toBe(401);
    expect(await auth.sessions(new Set())).toEqual([]);
  });

  it("marks the cookie Secure behind a proxy that adds HTTPS", async () => {
    now += 5_000;
    const reply = await post(
      "/api/pair",
      { secret: await auth.pairingSecret() },
      { ...own(), origin: "https://my-pc.example.ts.net", "x-forwarded-proto": "https" },
    );
    expect(String(reply.headers["set-cookie"])).toMatch(/; Secure/);
  });
});

describe("RemoteAccess", () => {
  const interfaces = () => ({
    Tailscale: [{ address: "100.101.102.103", family: "IPv4", internal: false }],
  });

  function create(initial: Partial<Settings["remoteAccess"]>) {
    const state = {
      settings: {
        ...DEFAULT_SETTINGS,
        remoteAccess: { ...DEFAULT_REMOTE_SETTINGS, ...initial },
      } as Settings,
    };
    const changed = vi.fn();
    const remote = new RemoteAccess({
      secrets: memoryStore(),
      rendererDir: dir,
      getSettings: async () => state.settings,
      invoke: async () => [],
      changed,
      interfaces: interfaces as never,
    });
    const set = (patch: Partial<Settings["remoteAccess"]>) => {
      state.settings = {
        ...state.settings,
        remoteAccess: { ...state.settings.remoteAccess, ...patch },
      };
      return remote.apply();
    };
    return { remote, set, changed };
  }

  /** A port nothing listens on, found by listening on it for a moment. */
  async function freePort(): Promise<number> {
    const probe = new RemoteServer({
      auth: new RemoteAuth(memoryStore()),
      rendererDir: dir,
      invoke: async () => null,
      onChanged: () => undefined,
    });
    await probe.start({ address: "127.0.0.1", port: 0, hosts: [] });
    const port = probe.port;
    await probe.stop();
    return port;
  }

  it("listens only once it is turned on, and stops when it is turned off", async () => {
    const port = await freePort();
    const { remote, set } = create({ port });
    await remote.apply();
    let state = await remote.state();
    expect(state.running).toBe(false);
    expect(state.pairingUrl).toBeNull();
    await expect(call(port, "/")).rejects.toThrow();

    await set({ enabled: true });
    state = await remote.state();
    expect(state.running).toBe(true);
    expect(state.error).toBeNull();
    expect(state.pairingUrl).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${port}/#[A-Za-z0-9_-]{43}$`),
    );
    expect(state.addresses.map((entry) => entry.kind)).toEqual(["tailscale", "loopback"]);
    expect((await call(port, "/")).status).toBe(200);

    await set({ enabled: false });
    expect((await remote.state()).running).toBe(false);
    await expect(call(port, "/")).rejects.toThrow();
    remote.dispose();
  });

  it("reports a port that is taken instead of failing, and recovers on another", async () => {
    const taken = await freePort();
    const blocker = create({ port: taken, enabled: true });
    await blocker.remote.apply();
    expect((await blocker.remote.state()).running).toBe(true);

    const { remote, set } = create({ port: taken, enabled: true });
    await remote.apply();
    let state = await remote.state();
    expect(state.running).toBe(false);
    expect(state.error).toEqual({ kind: "portInUse", port: taken });
    expect(state.pairingUrl).toBeNull();

    await set({ port: await freePort() });
    state = await remote.state();
    expect(state.running).toBe(true);
    expect(state.error).toBeNull();
    remote.dispose();
    blocker.remote.dispose();
  });

  it("does not listen on an address this computer does not have", async () => {
    const { remote } = create({ enabled: true, address: "10.9.8.7", port: await freePort() });
    await remote.apply();
    const state = await remote.state();
    expect(state.running).toBe(false);
    expect(state.error).toEqual({ kind: "addressGone", address: "10.9.8.7" });
  });

  it("shows the pairing link under the proxy's name when it listens on this computer only", async () => {
    const { remote } = create({
      enabled: true,
      port: await freePort(),
      hosts: ["my-pc.example.ts.net"],
    });
    await remote.apply();
    expect((await remote.state()).pairingUrl).toMatch(/^https:\/\/my-pc\.example\.ts\.net\/#/);
    remote.dispose();
  });

  it("forwards the window's events, but not the local ones", async () => {
    const port = await freePort();
    const { remote } = create({ enabled: true, port });
    await remote.apply();
    const state = await remote.state();
    const secret = (state.pairingUrl ?? "").split("#")[1];
    const paired = await call(port, "/api/pair", {
      method: "POST",
      headers: {
        origin: `http://127.0.0.1:${port}`,
        "x-flixa-remote": "1",
        "content-type": "application/json",
      },
      body: JSON.stringify({ secret }),
    });
    const header = paired.headers["set-cookie"];
    const cookie = ((Array.isArray(header) ? header[0] : header) ?? "").split(";")[0] ?? "";
    // The link was used: Settings shows another one.
    expect((await remote.state()).pairingUrl).not.toBe(state.pairingUrl);

    const abort = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/api/events`, {
      headers: { cookie },
      signal: abort.signal,
    });
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let received = "";
    const until = async (text: string) => {
      while (!received.includes(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error("ended");
        received += decoder.decode(value, { stream: true });
      }
    };
    await until("event: ready");
    expect(remote.connectedCount()).toBe(1);
    expect((await remote.state()).sessions).toMatchObject([{ connected: true }]);

    remote.push("terminalEvent", { kind: "data", id: "1", data: "secret", offset: 0 });
    remote.push("flixaLogin", { type: "code", userCode: "ABCD" });
    remote.push("remoteChanged");
    remote.push("settingsChanged");
    await until("event: settingsChanged");
    expect(received).not.toContain("terminalEvent");
    expect(received).not.toContain("flixaLogin");
    expect(received).not.toContain("remoteChanged");
    expect(received).not.toContain("ABCD");

    await remote.revoke(null);
    await expect(until("never")).rejects.toThrow();
    abort.abort();
    remote.dispose();
  });
});
