import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface RpcHandlers {
  onNotification(method: string, params: unknown): void;
  /** Answer a request from the other side. Throw to send an error response. */
  onRequest(method: string, params: unknown): Promise<unknown>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

/**
 * JSON-RPC 2.0 over a child process's stdio, one JSON message per line (the framing
 * `codex app-server` uses; the `jsonrpc` field is omitted).
 */
export class StdioRpc {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  readonly closed: Promise<void>;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly handlers: RpcHandlers,
  ) {
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => this.receive(line));
    this.closed = new Promise((resolve) => {
      child.once("exit", (code, signal) => {
        const error = new Error(`The agent process exited (${signal ?? code ?? "unknown"}).`);
        for (const pending of this.pending.values()) {
          pending.reject(error);
        }
        this.pending.clear();
        resolve();
      });
    });
    // A write after exit would throw EPIPE.
    child.stdin.on("error", () => undefined);
  }

  get alive(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      if (!this.alive) {
        reject(new Error("The agent process is not running."));
        return;
      }
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params });
  }

  dispose(): void {
    if (this.alive) {
      this.child.kill();
    }
  }

  private send(message: Record<string, unknown>): void {
    if (this.alive) {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  }

  private receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const id = message["id"];
    const method = message["method"];
    if (typeof method === "string") {
      if (id === undefined || id === null) {
        this.handlers.onNotification(method, message["params"]);
        return;
      }
      this.handlers.onRequest(method, message["params"]).then(
        (result) => this.send({ id, result: result ?? null }),
        (error: unknown) =>
          this.send({
            id,
            error: {
              code: error instanceof RpcError ? error.code : -32603,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      );
      return;
    }
    if (typeof id !== "number") {
      return;
    }
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.pending.delete(id);
    const error = message["error"] as
      | { code?: number; message?: string; data?: unknown }
      | undefined;
    if (error) {
      pending.reject(
        new RpcError(error.message ?? "Request failed", error.code ?? -32603, error.data),
      );
    } else {
      pending.resolve(message["result"]);
    }
  }
}
