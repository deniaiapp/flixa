// A small MCP server for the tests of `mcp.ts`. Over stdio by default; with `--http` it
// listens on a free port, prints `{"port":N}` on its first line, and wants the header
// `x-fixture-token: secret` on every request. With `--oauth` it is its own authorization
// server instead: `/mcp` wants a bearer token that `/authorize` and `/token` hand out
// (PKCE, a refresh token that changes with every use), to a client that registered at
// `/register` or, with `--no-register`, to the client `preset` alone. `POST /expire` ends
// the access token and `POST /revoke` the refresh token too.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

function build() {
  const server = new Server(
    { name: "fixture", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: "Use echo to repeat a message." },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "echo",
        description: "Repeats a message.",
        inputSchema: {
          type: "object",
          properties: { message: { type: "string" } },
          required: ["message"],
        },
      },
      { name: "fail", description: "Always fails.", inputSchema: { type: "object" } },
      {
        name: "environment",
        description: "Says what the server was started with.",
        inputSchema: { type: "object" },
      },
      {
        name: "picture.with spaces",
        description: "Returns an image.",
        inputSchema: { type: "object" },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    switch (request.params.name) {
      case "echo":
        return { content: [{ type: "text", text: `echo: ${request.params.arguments?.message}` }] };
      case "fail":
        return { isError: true, content: [{ type: "text", text: "it broke" }] };
      case "environment":
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                pid: process.pid,
                cwd: process.cwd(),
                given: process.env.FIXTURE_VALUE ?? null,
                leaked: process.env.FIXTURE_SECRET ?? null,
              }),
            },
          ],
        };
      default:
        return { content: [{ type: "image", mimeType: "image/png", data: "AAAA" }] };
    }
  });
  return server;
}

async function serveMcp(request, response) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf-8");
  // Stateless: a server and a transport for each request.
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  response.on("close", () => void transport.close());
  await build().connect(transport);
  await transport.handleRequest(request, response, text ? JSON.parse(text) : undefined);
}

if (process.argv.includes("--oauth")) {
  const registers = !process.argv.includes("--no-register");
  const clients = new Map(registers ? [] : [["preset", null]]);
  const codes = new Map();
  let issued = 0;
  let access = null;
  let refresh = null;
  const json = (response, status, body) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const form = async (request) => {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf-8");
  };
  const issue = (response) => {
    issued += 1;
    access = `access-${issued}`;
    refresh = `refresh-${issued}`;
    json(response, 200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: refresh,
    });
  };
  const http = createServer(async (request, response) => {
    const base = `http://127.0.0.1:${http.address().port}`;
    const url = new URL(request.url, base);
    switch (url.pathname) {
      case "/.well-known/oauth-protected-resource/mcp":
        return json(response, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
      case "/.well-known/oauth-authorization-server":
        return json(response, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          ...(registers ? { registration_endpoint: `${base}/register` } : {}),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      case "/register": {
        const metadata = JSON.parse(await form(request));
        const id = `client-${clients.size + 1}`;
        clients.set(id, metadata.redirect_uris);
        return json(response, 201, { ...metadata, client_id: id });
      }
      case "/authorize": {
        const query = url.searchParams;
        const id = query.get("client_id");
        const redirect = query.get("redirect_uri");
        const allowed = clients.get(id);
        if (!clients.has(id) || (allowed && !allowed.includes(redirect))) {
          return json(response, 400, { error: "invalid_client" });
        }
        const code = `code-${codes.size + 1}`;
        codes.set(code, { id, redirect, challenge: query.get("code_challenge") });
        const back = new URL(redirect);
        back.searchParams.set("code", code);
        back.searchParams.set("state", query.get("state") ?? "");
        return response.writeHead(302, { location: back.href }).end();
      }
      case "/token": {
        const body = new URLSearchParams(await form(request));
        if (body.get("grant_type") === "refresh_token") {
          return refresh && body.get("refresh_token") === refresh
            ? issue(response)
            : json(response, 400, { error: "invalid_grant" });
        }
        const code = codes.get(body.get("code"));
        codes.delete(body.get("code"));
        const challenge = createHash("sha256")
          .update(body.get("code_verifier") ?? "")
          .digest("base64url");
        return code &&
          code.id === body.get("client_id") &&
          code.redirect === body.get("redirect_uri") &&
          code.challenge === challenge
          ? issue(response)
          : json(response, 400, { error: "invalid_grant" });
      }
      case "/expire":
        access = null;
        return json(response, 200, {});
      case "/revoke":
        access = null;
        refresh = null;
        return json(response, 200, {});
      default:
        if (!access || request.headers.authorization !== `Bearer ${access}`) {
          return response
            .writeHead(401, {
              "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
            })
            .end();
        }
        return serveMcp(request, response);
    }
  });
  http.listen(0, "127.0.0.1", () => {
    console.log(JSON.stringify({ port: http.address().port }));
  });
} else if (process.argv.includes("--http")) {
  const http = createServer(async (request, response) => {
    if (request.headers["x-fixture-token"] !== "secret") {
      response.writeHead(401).end("missing token");
      return;
    }
    await serveMcp(request, response);
  });
  http.listen(0, "127.0.0.1", () => {
    console.log(JSON.stringify({ port: http.address().port }));
  });
} else {
  await build().connect(new StdioServerTransport());
}
