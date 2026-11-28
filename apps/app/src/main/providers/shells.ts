import { getRequiredString, truncate, type AgentTool } from "@deniai/flixa-core";
import { BackgroundProcessManager } from "@deniai/flixa-core/node";
import type { BackgroundTask } from "../../shared/types";

/**
 * The shell commands the Flixa and API-key providers start with `Bash run_in_background`,
 * kept per thread: the thread shows the ones still running and can stop them, its agent
 * reads and stops them with `BashOutput` and `KillShell`, and they end with the thread.
 */
export class ThreadShells {
  private readonly managers = new Map<string, BackgroundProcessManager>();
  /** Told the commands a thread has running, each time one starts or ends. */
  onChange: (threadId: string, tasks: BackgroundTask[]) => void = () => undefined;

  /** The thread's registry, for `createNodeToolHost({ background })`. */
  manager(threadId: string): BackgroundProcessManager {
    let manager = this.managers.get(threadId);
    if (!manager) {
      manager = new BackgroundProcessManager({
        // `dispose` ends them when the app quits.
        killOnExit: false,
        onChange: () => this.onChange(threadId, this.tasks(threadId)),
      });
      this.managers.set(threadId, manager);
    }
    return manager;
  }

  tasks(threadId: string): BackgroundTask[] {
    return (this.managers.get(threadId)?.list() ?? [])
      .filter((entry) => entry.status === "running")
      .map((entry) => ({
        id: entry.id,
        kind: "shell" as const,
        title: entry.command.split(/\r?\n/)[0] ?? entry.command,
        startedAt: Date.parse(entry.startedAt),
      }));
  }

  /** The tools that go with `Bash run_in_background` for this thread. */
  tools(threadId: string): AgentTool[] {
    const manager = this.manager(threadId);
    return [
      {
        name: "BashOutput",
        description:
          "Read new output from a background shell started with Bash run_in_background. Returns only output produced since the previous read.",
        parameters: {
          type: "object",
          properties: {
            bash_id: {
              type: "string",
              description: "Id returned when the background command was started, e.g. bg_1.",
            },
          },
          required: ["bash_id"],
          additionalProperties: false,
        },
        category: "other",
        title: (input) => `BashOutput ${String(input["bash_id"] ?? "")}`.trim(),
        async execute(input) {
          const id = getRequiredString(input, "bash_id");
          const result = manager.read(id);
          return {
            ok: true,
            output: truncate(JSON.stringify(result, null, 2)),
            summary: `BashOutput ${id} is ${result.status}`,
            displayOutput: truncate(result.output),
          };
        },
      },
      {
        name: "KillShell",
        description: "Stop a background shell started with Bash run_in_background.",
        parameters: {
          type: "object",
          properties: {
            shell_id: {
              type: "string",
              description: "Id returned when the background command was started, e.g. bg_1.",
            },
          },
          required: ["shell_id"],
          additionalProperties: false,
        },
        category: "other",
        title: (input) => `KillShell ${String(input["shell_id"] ?? "")}`.trim(),
        async execute(input) {
          const id = getRequiredString(input, "shell_id");
          const killed = manager.kill(id);
          return {
            ok: true,
            output: JSON.stringify({ ok: true, shell_id: id, killed }, null, 2),
            summary: killed ? `KillShell stopped ${id}` : `KillShell ${id} had already exited`,
          };
        },
      },
    ];
  }

  stop(threadId: string, taskId: string): void {
    this.managers.get(threadId)?.kill(taskId);
  }

  /** End the thread's commands and forget them. */
  forget(threadId: string): void {
    const manager = this.managers.get(threadId);
    if (!manager) {
      return;
    }
    this.managers.delete(threadId);
    manager.killAll();
    this.onChange(threadId, []);
  }

  dispose(): void {
    for (const manager of this.managers.values()) {
      manager.killAll();
    }
    this.managers.clear();
  }
}
