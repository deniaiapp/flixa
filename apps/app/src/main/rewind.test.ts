import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChatMessage, ProviderId, ProviderState } from "../shared/types";
import { restoreSnapshot, snapshotTree } from "./git";
import {
  moveStoredThread,
  renderCarryOver,
  rewindStoredThread,
  stateForNewProvider,
} from "./rewind";
import type { StoredThread } from "./store";

function user(id: string, text: string): ChatMessage {
  return { id, role: "user", text, createdAt: 0 };
}

function reply(id: string, text: string, stateMark?: number, before?: string): ChatMessage {
  return {
    id,
    role: "assistant",
    provider: "flixa",
    providerLabel: "Deni AI Flixa",
    model: "m",
    status: "completed",
    createdAt: 0,
    parts: [
      { type: "reasoning", text: "thinking" },
      { type: "text", text },
    ],
    checkpoint: { stateMark, before },
  };
}

function stored(provider: ProviderId, state: ProviderState, marks: [number, number]): StoredThread {
  return {
    thread: {
      id: "t",
      projectId: "p",
      title: "first",
      provider,
      providerLabel: provider,
      model: "m",
      approval: "safe",
      createdAt: 0,
      updatedAt: 0,
      messages: [
        user("u1", "first"),
        reply("a1", "one", marks[0], "a".repeat(40)),
        user("u2", "second"),
        reply("a2", "two", marks[1], "b".repeat(40)),
      ],
    },
    state,
  };
}

const flixaItems = [
  { role: "user", content: "first" },
  { type: "function_call", name: "Read", arguments: "{}", call_id: "c1" },
  { type: "function_call_output", call_id: "c1", output: "ok" },
  { role: "assistant", content: "one" },
  { role: "user", content: [{ type: "input_text", text: "second" }] },
  { role: "assistant", content: "two" },
];

describe("rewindStoredThread", () => {
  it("cuts the transcript and the provider's items at the turn", () => {
    const thread = stored("flixa", { flixaItems }, [0, 4]);
    const result = rewindStoredThread(thread, "u2");
    expect(result).toMatchObject({ text: "second", before: "b".repeat(40) });
    expect(result.removed.map((message) => message.id)).toEqual(["u2", "a2"]);
    expect(thread.thread.messages.map((message) => message.id)).toEqual(["u1", "a1"]);
    // Tool calls of the kept turn survive.
    expect(thread.state).toEqual({ flixaItems: flixaItems.slice(0, 4) });
  });

  it("rebuilds the items from the kept text when they were compacted since", () => {
    const compacted = [
      { role: "user", content: "Summary of the earlier conversation…" },
      { role: "assistant", content: "Understood." },
      { role: "user", content: "third" },
    ];
    const thread = stored("flixa", { flixaItems: compacted }, [0, 4]);
    rewindStoredThread(thread, "u2");
    expect(thread.state).toEqual({
      flixaItems: [
        { role: "user", content: "first" },
        { role: "assistant", content: "one" },
      ],
    });
  });

  it("clears everything when rewinding to the first message", () => {
    const thread = stored("openai", { apiMessages: [{ role: "user", content: "first" }] }, [0, 2]);
    expect(rewindStoredThread(thread, "u1").text).toBe("first");
    expect(thread.thread.messages).toEqual([]);
    expect(thread.thread.title).toBe("New thread");
    expect(thread.state).toEqual({});
  });

  it("cuts API messages the same way", () => {
    const apiMessages = [
      { role: "user", content: "first" },
      { role: "assistant", content: [{ type: "text", text: "one" }] },
      { role: "user", content: "second" },
      { role: "assistant", content: "two" },
    ];
    const thread = stored("anthropic", { apiMessages }, [0, 2]);
    rewindStoredThread(thread, "u2");
    expect(thread.state).toEqual({ apiMessages: apiMessages.slice(0, 2) });
  });

  it("drops Antigravity's session and carries nothing over", () => {
    const thread = stored("antigravity", { acpSessionId: "session" }, [0, 0]);
    rewindStoredThread(thread, "u2");
    expect(thread.state).toEqual({});
    expect(thread.thread.messages).toHaveLength(2);
  });

  it("drops an agent's session and carries the kept conversation as text", () => {
    const thread = stored("claude-code", { claudeSessionId: "session" }, [0, 0]);
    rewindStoredThread(thread, "u2");
    expect(thread.state.claudeSessionId).toBeUndefined();
    expect(thread.state.carryOver).toContain("User:\nfirst\n\nAssistant:\none");
    expect(thread.state.carryOver).not.toContain("thinking");
    expect(thread.state.carryOver).not.toContain("second");
  });

  it("refuses a message that is not a user message of the thread", () => {
    const thread = stored("flixa", {}, [0, 1]);
    expect(() => rewindStoredThread(thread, "a1")).toThrow(/no longer in the thread/);
    expect(() => rewindStoredThread(thread, "missing")).toThrow(/no longer in the thread/);
    expect(thread.thread.messages).toHaveLength(4);
  });
});

describe("stateForNewProvider", () => {
  const messages = stored("flixa", { flixaItems }, [0, 4]).thread.messages;
  const turns = [
    { role: "user", content: "first" },
    { role: "assistant", content: "one" },
    { role: "user", content: "second" },
    { role: "assistant", content: "two" },
  ];

  it("gives a provider with a history of its own the conversation's text as that history", () => {
    expect(stateForNewProvider("flixa", messages)).toEqual({ flixaItems: turns });
    expect(stateForNewProvider("anthropic", messages)).toEqual({ apiMessages: turns });
  });

  it("gives an agent the conversation as the head of its next message", () => {
    const state = stateForNewProvider("codex", messages);
    expect(Object.keys(state)).toEqual(["carryOver"]);
    expect(state.carryOver).toContain("started with another assistant");
    expect(state.carryOver).toContain("User:\nsecond\n\nAssistant:\ntwo");
    expect(state.carryOver).not.toContain("thinking");
  });

  it("is empty for a thread without messages", () => {
    expect(stateForNewProvider("claude-code", [])).toEqual({});
  });

  it("gives Antigravity nothing: only a person's own messages go into its sessions", () => {
    expect(stateForNewProvider("antigravity", messages)).toEqual({});
    expect(stateForNewProvider("antigravity:2", messages, "moved")).toEqual({});
  });
});

describe("moveStoredThread", () => {
  it("starts an agent's thread anew in the new folder and drops the old folder's snapshots", () => {
    const thread = stored("claude-code", { claudeSessionId: "session" }, [0, 0]);
    moveStoredThread(thread);
    expect(thread.state.claudeSessionId).toBeUndefined();
    expect(thread.state.carryOver).toContain("now starts in another folder");
    expect(thread.state.carryOver).toContain("User:\nsecond\n\nAssistant:\ntwo");
    for (const message of thread.thread.messages) {
      if (message.role === "assistant") {
        expect(message.checkpoint?.before).toBeUndefined();
        expect(message.checkpoint?.after).toBeUndefined();
      }
    }
  });

  it("keeps the history of a provider that does not depend on the folder", () => {
    const thread = stored("flixa", { flixaItems }, [0, 4]);
    moveStoredThread(thread);
    expect(thread.state).toEqual({ flixaItems });
    const reply = thread.thread.messages.find((message) => message.id === "a2");
    // The mark into that history still holds; only the snapshots are gone.
    expect(reply?.role === "assistant" ? reply.checkpoint : null).toEqual({ stateMark: 4 });
  });
});

describe("renderCarryOver", () => {
  it("is empty for an empty conversation and keeps only the end of a long one", () => {
    expect(renderCarryOver([])).toBeUndefined();
    const long = renderCarryOver([user("u", "x".repeat(30_000)), reply("a", "THE END")]);
    expect(long).toContain("[Earlier messages omitted]");
    expect(long).toContain("THE END");
    expect(long!.length).toBeLessThan(25_000);
  });
});

// Real git repositories: many git processes per test, slow on a busy machine or a CI runner.
describe("restoreSnapshot", { timeout: 30_000 }, () => {
  let repo = "";
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const read = (path: string) => readFileSync(join(repo, path), "utf8");

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "flixa-restore-test-"));
    run("init", "-q", "-b", "main");
    run("config", "user.email", "test@example.invalid");
    run("config", "user.name", "Test");
    run("config", "commit.gpgsign", "false");
    run("config", "core.autocrlf", "false");
    mkdirSync(join(repo, "app", "src"), { recursive: true });
    writeFileSync(join(repo, ".gitignore"), "*.log\n");
    writeFileSync(join(repo, "app", "src", "a.txt"), "one\n");
    writeFileSync(join(repo, "app", "keep.txt"), "keep\n");
    writeFileSync(join(repo, "outside.txt"), "outside\n");
    run("add", "-A");
    run("commit", "-q", "-m", "first");
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("puts changed, deleted, and added files back, and can be undone", async () => {
    // An uncommitted file exists at the snapshot and must survive the restore.
    writeFileSync(join(repo, "app", "draft file.txt"), "draft\n");
    const before = (await snapshotTree(repo))!;

    writeFileSync(join(repo, "app", "src", "a.txt"), "CHANGED\n");
    rmSync(join(repo, "app", "keep.txt"));
    mkdirSync(join(repo, "app", "new dir"), { recursive: true });
    writeFileSync(join(repo, "app", "new dir", "added.txt"), "added\n");
    writeFileSync(join(repo, "debug.log"), "ignored\n");
    const statusBefore = run("status", "--porcelain");

    const { undoTree, changed } = await restoreSnapshot(repo, before);
    expect(changed).toBe(3);
    expect(read("app/src/a.txt")).toBe("one\n");
    expect(read("app/keep.txt")).toBe("keep\n");
    expect(read("app/draft file.txt")).toBe("draft\n");
    expect(existsSync(join(repo, "app", "new dir"))).toBe(false);
    // Ignored files and the real index are left alone.
    expect(read("debug.log")).toBe("ignored\n");
    expect(run("diff", "--cached", "--name-only")).toBe("");
    expect(await snapshotTree(repo)).toBe(before);

    expect((await restoreSnapshot(repo, before)).changed).toBe(0);

    expect((await restoreSnapshot(repo, undoTree)).changed).toBe(3);
    expect(read("app/src/a.txt")).toBe("CHANGED\n");
    expect(existsSync(join(repo, "app", "keep.txt"))).toBe(false);
    expect(read("app/new dir/added.txt")).toBe("added\n");
    expect(run("status", "--porcelain")).toBe(statusBefore);
  });

  it("stays inside the project folder when it is a subfolder of the repository", async () => {
    const project = join(repo, "app");
    const before = (await snapshotTree(project))!;
    writeFileSync(join(repo, "app", "src", "a.txt"), "inside\n");
    writeFileSync(join(repo, "outside.txt"), "edited outside\n");

    expect((await restoreSnapshot(project, before)).changed).toBe(1);
    expect(read("app/src/a.txt")).toBe("CHANGED\n");
    expect(read("outside.txt")).toBe("edited outside\n");
  });

  it("refuses ids that are not snapshots", async () => {
    await expect(restoreSnapshot(repo, "main")).rejects.toThrow(/no saved snapshot/);
    await expect(restoreSnapshot(repo, "0".repeat(40))).rejects.toThrow(
      /no longer in the repository/,
    );
  });
});
