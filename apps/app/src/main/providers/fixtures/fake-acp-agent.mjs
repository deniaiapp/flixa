// A small Agent Client Protocol agent for `acp.test.ts`: newline-delimited JSON-RPC on
// stdio. It has two models with their own thinking levels, and answers a prompt with what
// its session is set to.
//
// FAKE_ACP_AUTH_FILE: sessions need a sign-in until this file exists; `authenticate`
// writes it.
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const authFile = process.env.FAKE_ACP_AUTH_FILE;
const LEVELS = { pro: ["low", "high", "max"], flash: ["low", "high"] };
const sessions = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function options(session) {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: session.model,
      options: [
        { value: "pro", name: "Gemini Pro", description: "The thorough one." },
        { value: "flash", name: "Gemini Flash" },
      ],
    },
    {
      id: "thinking",
      name: "Thinking level",
      category: "thought_level",
      type: "select",
      currentValue: session.level,
      options: LEVELS[session.model].map((value) => ({
        value,
        name: value === "max" ? "Maximum" : value[0].toUpperCase() + value.slice(1),
      })),
    },
  ];
}

function signedIn() {
  return !authFile || existsSync(authFile);
}

function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: {
          sessionCapabilities: { resume: {}, close: {}, additionalDirectories: {} },
        },
        authMethods: [
          { id: "terminal-login", name: "Terminal", type: "terminal" },
          { id: "api-key", name: "API key" },
          { id: "oauth-personal", name: "Google account" },
        ],
      };
    case "authenticate":
      if (params.methodId !== "oauth-personal") {
        throw { code: -32602, message: `Unexpected method ${params.methodId}` };
      }
      writeFileSync(authFile, "signed in");
      return {};
    case "session/new":
    case "session/resume": {
      if (!signedIn()) {
        throw { code: -32000, message: "Authentication required" };
      }
      const sessionId = params.sessionId ?? `session-${sessions.size + 1}`;
      const session = {
        model: "pro",
        level: "high",
        resumed: method === "session/resume",
        dirs: params.additionalDirectories ?? [],
      };
      sessions.set(sessionId, session);
      return { sessionId, configOptions: options(session) };
    }
    case "session/close":
      sessions.delete(params.sessionId);
      return {};
    case "session/set_config_option": {
      const session = sessions.get(params.sessionId);
      if (params.configId === "model") {
        session.model = params.value;
        // Each model starts at its own level.
        session.level = LEVELS[session.model][0];
      } else {
        session.level = params.value;
      }
      return { configOptions: options(session) };
    }
    case "session/prompt": {
      const session = sessions.get(params.sessionId);
      const text = [
        `model=${session.model}`,
        `level=${session.level}`,
        `resumed=${session.resumed}`,
        `dirs=${session.dirs.length}`,
        `args=${process.argv.slice(2).join(",")}`,
      ].join(" ");
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        },
      });
      return { stopReason: "end_turn" };
    }
    default:
      throw { code: -32601, message: `Method not found: ${method}` };
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) {
    return;
  }
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || method === undefined) {
    return;
  }
  try {
    send({ id, result: handle(method, params ?? {}) });
  } catch (error) {
    send({ id, error: { code: error.code ?? -32603, message: error.message ?? String(error) } });
  }
});
