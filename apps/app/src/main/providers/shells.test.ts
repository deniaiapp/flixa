import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundTask } from "../../shared/types";
import { ThreadShells } from "./shells";

const shells = new ThreadShells();
afterEach(() => shells.dispose());

/** Wait until the thread's running commands are as many as `count`. */
async function waitForTasks(threadId: string, count: number): Promise<BackgroundTask[]> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const tasks = shells.tasks(threadId);
    if (tasks.length === count) {
      return tasks;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`The thread never had ${count} running commands.`);
}

describe("ThreadShells", () => {
  it("lists a thread's running commands, reports changes, and stops one", async () => {
    const reports: Array<{ threadId: string; ids: string[] }> = [];
    shells.onChange = (threadId, tasks) =>
      reports.push({ threadId, ids: tasks.map((task) => task.id) });

    const command = `node -e "setTimeout(() => {}, 60000)"`;
    const started = shells.manager("t1").start(command, process.cwd());
    expect(shells.tasks("t1")).toMatchObject([{ id: started.id, kind: "shell", title: command }]);
    // Another thread does not see it.
    expect(shells.tasks("t2")).toEqual([]);
    expect(reports).toEqual([{ threadId: "t1", ids: [started.id] }]);

    shells.stop("t1", started.id);
    await waitForTasks("t1", 0);
    expect(reports.at(-1)).toEqual({ threadId: "t1", ids: [] });
  });

  it("gives the agent tools that read and stop the thread's own commands", async () => {
    const started = shells
      .manager("t1")
      .start(`node -e "setTimeout(() => {}, 60000)"`, process.cwd());
    const [read, kill] = shells.tools("t1");
    const context = { host: {} as never };

    const output = await read!.execute({ bash_id: started.id }, context);
    expect(JSON.parse(output.output)).toMatchObject({ id: started.id, status: "running" });
    // Ids are per thread: another thread's tools do not reach this command.
    await expect(shells.tools("t2")[1]!.execute({ shell_id: started.id }, context)).rejects.toThrow(
      "Unknown background process",
    );

    const killed = await kill!.execute({ shell_id: started.id }, context);
    expect(JSON.parse(killed.output)).toMatchObject({ killed: true });
    await waitForTasks("t1", 0);
  });

  it("ends a thread's commands when the thread is forgotten", async () => {
    const manager = shells.manager("t1");
    manager.start(`node -e "setTimeout(() => {}, 60000)"`, process.cwd());
    shells.forget("t1");
    expect(shells.tasks("t1")).toEqual([]);
    for (let attempt = 0; attempt < 200 && manager.list()[0]?.status === "running"; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(manager.list()[0]?.status).toBe("exited");
  });
});
