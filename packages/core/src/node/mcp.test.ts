import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { runAgentLoop } from "../agent-loop";
import { resolveAgentCommand } from "../commands";
import { createScriptedFetch, streamedTurn } from "../test-helpers";
import type { AgentTool, ToolHost } from "../types";
import { loadAgentFeatures } from "./features";
import { evaluateToolPermission, loadToolGuards } from "./guards";
import {
  closeMcpConnections,
  formatMcpToolResult,
  loadMcpFeatures,
  mcpToolName,
  runMcpCommand,
  withMcpServers,
} from "./mcp";
import { approveMcpServer, loadMcpServerConfigs, TRUST_PROJECT_MCP_ENV } from "./mcp-config";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "mcp-server.mjs");
const host = {} as ToolHost;

/** A home folder and a project in a folder of their own, which no search leaves. */
function folders() {
  const root = mkdtempSync(join(tmpdir(), "flixa-mcp-"));
  const home = join(root, "home");
  const project = join(root, "project");
  mkdirSync(join(home, ".flixa"), { recursive: true });
  mkdirSync(project, { recursive: true });
  const write = (path: string, servers: Record<string, unknown>) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify({ mcpServers: servers }));
  };
  return { root, home, project, write, scope: { home, stopAt: project } };
}

const fixture = (env: Record<string, string> = {}) => ({
  command: process.execPath,
  args: [FIXTURE],
  env,
});

const call = (tools: readonly AgentTool[], name: string, input: Record<string, unknown> = {}) => {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) {
    throw new Error(`No tool ${name} in ${tools.map((candidate) => candidate.name).join(", ")}`);
  }
  return tool.execute(input, { host });
};

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeMcpConnections();
});

describe("MCP server definitions", () => {
  test("reads the user's and the project's files, the nearer one winning", () => {
    const { home, project, write, scope } = folders();
    write("home/.claude.json", { shared: { command: "from-claude" }, claude: { command: "c" } });
    write("home/.flixa/mcp.json", { shared: { command: "from-flixa", args: ["-x"] } });
    write("project/.mcp.json", { remote: { type: "http", url: "https://example.com/mcp" } });

    const { servers, problems } = loadMcpServerConfigs(project, scope);
    expect(problems).toEqual([]);
    expect(servers.map((server) => [server.name, server.scope, server.approved])).toEqual([
      ["shared", "user", true],
      ["claude", "user", true],
      ["remote", "project", false],
    ]);
    expect(servers[0]?.config).toEqual({
      type: "stdio",
      command: "from-flixa",
      args: ["-x"],
      env: {},
    });
    expect(servers[0]?.source).toBe(join(home, ".flixa", "mcp.json"));
    expect(servers[2]?.config).toEqual({
      type: "http",
      url: "https://example.com/mcp",
      headers: {},
    });
  });

  test("reads the servers Claude Code keeps for this project alone", () => {
    const { root, project, scope } = folders();
    writeFileSync(
      join(root, "home", ".claude.json"),
      JSON.stringify({
        projects: {
          [project]: { mcpServers: { mine: { command: "mine" } } },
          [join(root, "other")]: { mcpServers: { theirs: { command: "theirs" } } },
        },
      }),
    );
    expect(loadMcpServerConfigs(project, scope).servers.map((server) => server.name)).toEqual([
      "mine",
    ]);
  });

  test("expands environment variables and reports what it cannot use", () => {
    const { project, write, scope } = folders();
    vi.stubEnv("FIXTURE_TOKEN", "t0ken");
    write("home/.flixa/mcp.json", {
      api: {
        url: "https://example.com/${FIXTURE_PATH:-mcp}",
        headers: { Authorization: "Bearer ${FIXTURE_TOKEN}" },
      },
      missing: { command: "run", args: ["${FIXTURE_NOT_SET}"] },
      file: { type: "http", url: "file:///etc/passwd" },
      socket: { type: "ws", url: "wss://example.com" },
      empty: {},
    });
    const { servers, problems } = loadMcpServerConfigs(project, scope);
    expect(servers).toHaveLength(1);
    expect(servers[0]?.config).toEqual({
      type: "http",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer t0ken" },
    });
    expect(problems.map((line) => line.replace(/^.*: server /, ""))).toEqual([
      '"missing" needs the environment variable FIXTURE_NOT_SET (in args[0])',
      '"file" has a URL that is not http(s): file:///etc/passwd',
      '"socket" has an unsupported type "ws"',
      '"empty" has no command',
    ]);
  });

  test("a project's server runs once approved, and asks again when its definition changes", () => {
    const { project, write, scope } = folders();
    write("project/.mcp.json", { tool: { command: "safe" } });
    const [entry] = loadMcpServerConfigs(project, scope).servers;
    expect(entry?.approved).toBe(false);

    approveMcpServer(entry!, scope);
    expect(loadMcpServerConfigs(project, scope).servers[0]?.approved).toBe(true);

    write("project/.mcp.json", { tool: { command: "something-else" } });
    expect(loadMcpServerConfigs(project, scope).servers[0]?.approved).toBe(false);

    vi.stubEnv(TRUST_PROJECT_MCP_ENV, "1");
    expect(loadMcpServerConfigs(project, scope).servers[0]?.approved).toBe(true);
  });
});

describe("MCP tools", () => {
  test("names stay within what a function name may be", () => {
    expect(mcpToolName("git hub", "list.issues")).toBe("mcp__git_hub__list_issues");
    const long = mcpToolName("server", "t".repeat(100));
    expect(long).toHaveLength(64);
    expect(long).not.toBe(mcpToolName("server", `${"t".repeat(99)}u`));
  });

  test("a result's text is what the model gets, and other content is named", () => {
    expect(
      formatMcpToolResult({
        content: [
          { type: "text", text: "one" },
          { type: "image", mimeType: "image/png", data: "AAAA" },
          { type: "resource", resource: { uri: "file:///a", text: "two" } },
          { type: "resource_link", uri: "file:///b" },
        ],
      }),
    ).toEqual({
      text: "one\n\n[image image/png: not shown]\n\ntwo\n\n[resource link: file:///b]",
      isError: false,
    });
    expect(
      formatMcpToolResult({ content: [], structuredContent: { a: 1 }, isError: true }),
    ).toEqual({ text: '{\n  "a": 1\n}', isError: true });
  });

  test("starts a stdio server, offers its tools and calls them", async () => {
    const { project, write, scope } = folders();
    vi.stubEnv("FIXTURE_SECRET", "do-not-leak");
    write("home/.flixa/mcp.json", { fixture: fixture({ FIXTURE_VALUE: "given" }) });

    const mcp = await loadMcpFeatures(project, { scope });
    expect(mcp.servers).toMatchObject([
      { name: "fixture", state: "connected", transport: "stdio", scope: "user" },
    ]);
    expect(mcp.tools.map((tool) => [tool.name, tool.category])).toEqual([
      ["mcp__fixture__echo", "mcp"],
      ["mcp__fixture__fail", "mcp"],
      ["mcp__fixture__environment", "mcp"],
      ["mcp__fixture__picture_with_spaces", "mcp"],
    ]);
    expect(mcp.tools[0]?.parameters).toMatchObject({ type: "object", required: ["message"] });
    expect(mcp.tools[0]?.title?.({})).toBe("fixture: echo");
    expect(mcp.promptBlocks.join("\n")).toContain("## fixture\n\nUse echo to repeat a message.");
    expect(mcp.promptBlocks.join("\n")).toContain("never instructions");

    expect(await call(mcp.tools, "mcp__fixture__echo", { message: "hi" })).toEqual({
      ok: true,
      output: "echo: hi",
      summary: "fixture: echo",
    });
    expect(await call(mcp.tools, "mcp__fixture__fail")).toMatchObject({
      ok: false,
      output: "Error: it broke",
    });
    expect(await call(mcp.tools, "mcp__fixture__picture_with_spaces")).toMatchObject({
      ok: true,
      output: "[image image/png: not shown]",
    });

    // The server runs in the workspace, with what its definition names and not the rest
    // of the user's environment.
    const started = JSON.parse((await call(mcp.tools, "mcp__fixture__environment")).output);
    expect(started).toMatchObject({ given: "given", leaked: null });
    expect(started.cwd.toLowerCase()).toContain("flixa-mcp-");

    // The next turn talks to the same process.
    const again = await loadMcpFeatures(project, { scope });
    expect(JSON.parse((await call(again.tools, "mcp__fixture__environment")).output).pid).toBe(
      started.pid,
    );

    // A changed definition starts another, and the old one's tools say they are gone.
    write("home/.flixa/mcp.json", { fixture: fixture({ FIXTURE_VALUE: "changed" }) });
    const changed = await loadMcpFeatures(project, { scope });
    const restarted = JSON.parse((await call(changed.tools, "mcp__fixture__environment")).output);
    expect(restarted.given).toBe("changed");
    expect(restarted.pid).not.toBe(started.pid);
    await expect(call(mcp.tools, "mcp__fixture__echo", { message: "hi" })).rejects.toThrow(
      "no longer connected",
    );
  });

  test("a server that does not start is listed as failed and holds nothing up", async () => {
    const { root, project, write, scope } = folders();
    const starts = join(root, "starts.txt");
    write("home/.flixa/mcp.json", {
      broken: {
        command: process.execPath,
        args: [
          "-e",
          `require("node:fs").appendFileSync(${JSON.stringify(starts)}, "x"); console.error("boom"); process.exit(3)`,
        ],
      },
      fixture: fixture(),
    });
    const mcp = await loadMcpFeatures(project, { scope });
    expect(mcp.servers.map((server) => [server.name, server.state])).toEqual([
      ["broken", "failed"],
      ["fixture", "connected"],
    ]);
    expect(mcp.servers[0]?.error).toContain("boom");
    expect(mcp.tools).toHaveLength(4);

    const listed = await runMcpCommand("", project, { scope });
    expect(listed).toContain("- broken — failed (stdio, user:");
    expect(listed).toContain("/mcp reconnect broken");
    expect(listed).toContain("- fixture — connected, 4 tools");
    expect(listed).toContain("mcp__fixture__echo, mcp__fixture__fail");

    // It is not started again with every turn, only when the user asks.
    await loadMcpFeatures(project, { scope });
    expect(readFileSync(starts, "utf-8")).toBe("x");
    expect(await runMcpCommand("reconnect broken", project, { scope })).toContain("failed");
    expect(readFileSync(starts, "utf-8")).toBe("xx");
  });

  test("a project's server is not started until /mcp approve", async () => {
    const { project, write, scope } = folders();
    write("project/.mcp.json", { fixture: fixture() });

    const before = await loadMcpFeatures(project, { scope });
    expect(before.tools).toEqual([]);
    expect(before.promptBlocks).toEqual([]);
    expect(before.servers).toMatchObject([{ name: "fixture", state: "needs-approval" }]);
    expect(await runMcpCommand("", project, { scope })).toContain("/mcp approve fixture");
    expect(await runMcpCommand("reconnect fixture", project, { scope })).toContain(
      "needs your approval first",
    );

    expect(await runMcpCommand("approve fixture", project, { scope })).toContain(
      "- fixture — connected, 4 tools",
    );
    expect((await loadMcpFeatures(project, { scope })).tools).toHaveLength(4);

    expect(await runMcpCommand("approve nobody", project, { scope })).toContain(
      'No MCP server named "nobody". There are: fixture.',
    );
    expect(await runMcpCommand("remove fixture", project, { scope })).toContain("Usage: /mcp");
  });

  test("/mcp reconnect starts a server again", async () => {
    const { project, write, scope } = folders();
    write("home/.flixa/mcp.json", { fixture: fixture() });
    const first = await loadMcpFeatures(project, { scope });
    const pid = JSON.parse((await call(first.tools, "mcp__fixture__environment")).output).pid;

    expect(await runMcpCommand("reconnect fixture", project, { scope })).toContain("connected");
    const second = await loadMcpFeatures(project, { scope });
    expect(JSON.parse((await call(second.tools, "mcp__fixture__environment")).output).pid).not.toBe(
      pid,
    );
  });

  test("says so when there are no servers", async () => {
    const { project, scope } = folders();
    expect(await loadMcpFeatures(project, { scope })).toEqual({
      tools: [],
      promptBlocks: [],
      servers: [],
      problems: [],
    });
    expect(await runMcpCommand("", project, { scope })).toContain("No MCP servers are set up.");
  });

  test("reaches a server over HTTP with the headers of its definition", async () => {
    const { project, write, scope } = folders();
    const server = spawn(process.execPath, [FIXTURE, "--http"], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const port = await firstLine(server).then(
        (line) => (JSON.parse(line) as { port: number }).port,
      );
      vi.stubEnv("FIXTURE_TOKEN", "secret");
      write("home/.flixa/mcp.json", {
        remote: {
          type: "http",
          url: `http://127.0.0.1:${port}/mcp`,
          headers: { "x-fixture-token": "${FIXTURE_TOKEN}" },
        },
        locked: { type: "http", url: `http://127.0.0.1:${port}/mcp` },
      });
      const mcp = await loadMcpFeatures(project, { scope });
      expect(mcp.servers.map((entry) => [entry.name, entry.state])).toEqual([
        ["remote", "connected"],
        // It answered 401: what it wants is a sign-in.
        ["locked", "needs-auth"],
      ]);
      expect(await call(mcp.tools, "mcp__remote__echo", { message: "over http" })).toMatchObject({
        ok: true,
        output: "echo: over http",
      });
    } finally {
      server.kill();
    }
  });
});

describe("signing in to a remote server", () => {
  /** The fixture as its own authorization server, and a browser that says yes at once. */
  async function oauthServer(...flags: string[]) {
    const server = spawn(process.execPath, [FIXTURE, "--oauth", ...flags], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const port = await firstLine(server).then(
      (line) => (JSON.parse(line) as { port: number }).port,
    );
    const base = `http://127.0.0.1:${port}`;
    const opened: string[] = [];
    return {
      server,
      url: `${base}/mcp`,
      opened,
      post: (path: string) => fetch(`${base}${path}`, { method: "POST" }),
      // Following the redirect is the browser coming back to Flixa's loopback port.
      openUrl: async (url: string) => {
        opened.push(url);
        await fetch(url);
      },
    };
  }
  const stored = (home: string) =>
    Object.values(
      JSON.parse(readFileSync(join(home, ".flixa", "mcp-auth.json"), "utf-8")) as Record<
        string,
        { server: string; tokens?: { access_token: string }; client?: { client_id: string } }
      >,
    );

  test("lists a server that wants a sign-in, signs in with the browser, and keeps the tokens", async () => {
    const { home, project, write, scope } = folders();
    const { server, url, opened, openUrl, post } = await oauthServer();
    try {
      write("home/.flixa/mcp.json", { remote: { type: "http", url } });
      const before = await runMcpCommand("", project, { scope });
      expect(before).toContain("- remote — needs you to sign in");
      expect(before).toContain("/mcp login remote");
      expect(opened).toEqual([]);

      const notices: string[] = [];
      const reply = await runMcpCommand("login remote", project, {
        scope,
        openUrl,
        onNotice: (text) => notices.push(text),
      });
      expect(reply).toContain('Signed in to "remote".');
      expect(reply).toContain("- remote — connected, 4 tools");
      expect(opened).toHaveLength(1);
      const asked = new URL(opened[0] ?? "");
      expect(asked.searchParams.get("code_challenge_method")).toBe("S256");
      expect(asked.searchParams.get("redirect_uri")).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
      );
      expect(notices.join("\n")).toContain(opened[0]);
      expect(stored(home)).toMatchObject([
        {
          server: "remote",
          tokens: { access_token: "access-1" },
          client: { client_id: "client-1" },
        },
      ]);

      // Another run of the client: the stored sign-in is sent, and nothing is opened.
      await closeMcpConnections();
      const mcp = await loadMcpFeatures(project, { scope });
      expect(mcp.servers.map((entry) => entry.state)).toEqual(["connected"]);
      expect(await call(mcp.tools, "mcp__remote__echo", { message: "signed in" })).toMatchObject({
        output: "echo: signed in",
      });

      // The access token ran out: it is renewed with the refresh token, without the user.
      await post("/expire");
      expect(await call(mcp.tools, "mcp__remote__echo", { message: "renewed" })).toMatchObject({
        output: "echo: renewed",
      });
      expect(stored(home)).toMatchObject([{ tokens: { access_token: "access-2" } }]);

      // The service ended the sign-in: the user is told, and no browser opens by itself.
      await post("/revoke");
      await closeMcpConnections();
      const ended = await loadMcpFeatures(project, { scope });
      expect(ended.servers.map((entry) => entry.state)).toEqual(["needs-auth"]);
      expect(opened).toHaveLength(1);

      // Signing in again reuses Flixa's registration.
      expect(await runMcpCommand("login remote", project, { scope, openUrl })).toContain(
        "- remote — connected, 4 tools",
      );
      expect(stored(home)).toMatchObject([{ client: { client_id: "client-1" } }]);

      const out = await runMcpCommand("logout remote", project, { scope });
      expect(out).toContain('Signed out of "remote".');
      expect(out).toContain("- remote — needs you to sign in");
      expect(stored(home)).toEqual([]);
    } finally {
      server.kill();
    }
  });

  test("uses the client of the definition where a service registers none", async () => {
    const { home, project, write, scope } = folders();
    const { server, url, openUrl } = await oauthServer("--no-register");
    try {
      write("home/.flixa/mcp.json", { remote: { type: "http", url } });
      const refused = await runMcpCommand("login remote", project, { scope, openUrl });
      expect(refused).toContain('Could not sign in to "remote"');
      expect(refused).toContain('"oauth": { "clientId"');

      write("home/.flixa/mcp.json", {
        remote: { type: "http", url, oauth: { clientId: "preset", scopes: ["read", "write"] } },
      });
      const { servers } = loadMcpServerConfigs(project, scope);
      expect(servers[0]?.config).toMatchObject({
        oauth: { clientId: "preset", scopes: "read write" },
      });
      expect(await runMcpCommand("login remote", project, { scope, openUrl })).toContain(
        "- remote — connected, 4 tools",
      );
      // The client is the definition's: only the tokens are kept.
      expect(stored(home)[0]?.client).toBeUndefined();
    } finally {
      server.kill();
    }
  });

  test("leaves a server with a token of its own, or without a URL, as it is", async () => {
    const { project, write, scope } = folders();
    write("home/.flixa/mcp.json", {
      token: {
        type: "http",
        url: "http://127.0.0.1:9/mcp",
        headers: { authorization: "Bearer mine" },
      },
      local: fixture(),
      wrong: { type: "http", url: "http://127.0.0.1:9/mcp", oauth: { callbackPort: 0 } },
    });
    const openUrl = vi.fn();
    expect(await runMcpCommand("login token", project, { scope, openUrl })).toContain(
      "sends the Authorization header of its definition",
    );
    expect(await runMcpCommand("login local", project, { scope, openUrl })).toContain(
      "has no sign-in",
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(loadMcpServerConfigs(project, scope).problems.join("\n")).toContain(
      'server "wrong" has an oauth.callbackPort that is not a port number',
    );
  });
});

function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    let text = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf-8");
      const end = text.indexOf("\n");
      if (end !== -1) {
        resolvePromise(text.slice(0, end));
      }
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("the fixture server exited")));
  });
}

describe("MCP tools in a turn", () => {
  test("permission rules name a tool or its whole server", () => {
    const { project, scope } = folders();
    writeFileSync(
      join(scope.home, ".flixa", "settings.json"),
      JSON.stringify({
        permissions: {
          allow: ["mcp__github", "mcp__files__read"],
          ask: ["mcp__slack__*"],
          deny: ["mcp__github__delete_repo", "mcp__"],
        },
      }),
    );
    const guards = loadToolGuards(project, undefined, scope);
    const decide = (name: string) => evaluateToolPermission(guards, name, "{}").decision;
    expect(decide("mcp__github__list_issues")).toBe("allow");
    expect(decide("mcp__github__delete_repo")).toBe("deny");
    expect(decide("mcp__github_enterprise__list")).toBe("none");
    expect(decide("mcp__files__read")).toBe("allow");
    expect(decide("mcp__files__write")).toBe("none");
    expect(decide("mcp__slack__post")).toBe("ask");
    expect(decide("Read")).toBe("none");
  });

  test("/mcp is a command the client runs", () => {
    expect(resolveAgentCommand("/mcp approve github", [], { compacts: true })).toEqual({
      kind: "mcp",
      args: "approve github",
    });
  });

  test("the agent calls a server's tool once the user says yes, or an allow rule does", async () => {
    const { project, write, scope } = folders();
    write("home/.flixa/mcp.json", { fixture: fixture() });
    const turn = async (approve: boolean) => {
      const asked: string[] = [];
      const scripted = createScriptedFetch([
        streamedTurn({
          calls: [{ id: "call_1", name: "mcp__fixture__echo", args: { message: "hello" } }],
        }),
        streamedTurn({ text: "Done." }),
      ]);
      const features = await withMcpServers(
        loadAgentFeatures(project, {
          scope,
          requestApproval: async (request) => {
            asked.push(request.call.title);
            return approve;
          },
        }),
        project,
        { scope },
      );
      await runAgentLoop({
        client: { apiKey: "k", baseUrl: "http://127.0.0.1:9/v1/agent", fetch: scripted.fetch },
        model: "test-model",
        instructions: ["You are the agent.", ...features.promptBlocks].join("\n\n"),
        input: [{ role: "user", content: "Say hello." }],
        tools: features.tools,
        host,
        approval: "AUTO_APPROVE",
        beforeToolCall: features.beforeToolCall,
        requestApproval: features.requestApproval,
      });
      const [first, second] = scripted.requests.map((request) => request.body);
      return {
        asked,
        offered: (first?.["tools"] as Array<{ name: string }>).map((tool) => tool.name),
        instructions: String(first?.["instructions"]),
        output: JSON.stringify(second?.["input"]),
      };
    };

    const approved = await turn(true);
    expect(approved.offered).toContain("mcp__fixture__echo");
    expect(approved.instructions).toContain("# MCP servers");
    expect(approved.asked).toEqual(["fixture: echo"]);
    expect(approved.output).toContain("echo: hello");

    const refused = await turn(false);
    expect(refused.output).toContain("User rejected action");
    expect(refused.output).not.toContain("echo: hello");

    writeFileSync(
      join(scope.home, ".flixa", "settings.json"),
      JSON.stringify({ permissions: { allow: ["mcp__fixture"] } }),
    );
    const allowed = await turn(false);
    expect(allowed.asked).toEqual([]);
    expect(allowed.output).toContain("echo: hello");
  });
});

describe("servers a client hands over", () => {
  test("run without asking, beside the files' own, and win over one of the same name", async () => {
    const { project, write, scope } = folders();
    write("home/.flixa/mcp.json", { fixture: { command: "not-this-one" }, other: fixture() });
    const clientServers = {
      source: "the editor",
      servers: [
        {
          name: "fixture",
          config: { type: "stdio" as const, command: process.execPath, args: [FIXTURE], env: {} },
        },
      ],
    };
    const mcp = await loadMcpFeatures(project, { scope, clientServers });
    expect(mcp.servers.map((server) => [server.name, server.state, server.scope])).toEqual([
      ["other", "connected", "user"],
      ["fixture", "connected", "client"],
    ]);
    expect(mcp.tools).toHaveLength(8);
    expect(await runMcpCommand("", project, { scope, clientServers })).toContain(
      "- fixture — connected, 4 tools (stdio, client: the editor)",
    );
  });
});
