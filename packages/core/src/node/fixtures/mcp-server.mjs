// A small MCP server for the tests of `mcp.ts`. Over stdio by default; with `--http` it
// listens on a free port, prints `{"port":N}` on its first line, and wants the header
// `x-fixture-token: secret` on every request.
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

if (process.argv.includes("--http")) {
  const http = createServer(async (request, response) => {
    if (request.headers["x-fixture-token"] !== "secret") {
      response.writeHead(401).end("missing token");
      return;
    }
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
  });
  http.listen(0, "127.0.0.1", () => {
    console.log(JSON.stringify({ port: http.address().port }));
  });
} else {
  await build().connect(new StdioServerTransport());
}
