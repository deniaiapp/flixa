import { describe, expect, it } from "vitest";
import type { Project, ThreadSummary } from "../../shared/types";
import { neighborThread, projectThreads, sidebarThreads } from "./thread-order";

function thread(id: string, projectId: string, extra: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id,
    projectId,
    title: id,
    provider: "flixa",
    providerLabel: "Deni AI Flixa",
    model: "m",
    createdAt: 0,
    updatedAt: 0,
    running: false,
    pinned: false,
    archived: false,
    ...extra,
  };
}

const projects: Project[] = [
  { id: "p1", name: "one", path: "/one", createdAt: 0 },
  { id: "p2", name: "two", path: "/two", createdAt: 0 },
];

const threads = [
  thread("a", "p1"),
  thread("b", "p2"),
  thread("c", "p1", { pinned: true }),
  thread("d", "p1", { archived: true }),
];

describe("projectThreads", () => {
  it("puts pinned threads first and leaves archived ones out", () => {
    expect(projectThreads(threads, "p1").map((item) => item.id)).toEqual(["c", "a"]);
  });
});

describe("neighborThread", () => {
  const ordered = sidebarThreads(projects, threads);

  it("follows the sidebar order across projects", () => {
    expect(ordered.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(neighborThread(ordered, "a", 1)?.id).toBe("b");
    expect(neighborThread(ordered, "a", -1)?.id).toBe("c");
  });

  it("wraps around and starts at an end when no thread is open", () => {
    expect(neighborThread(ordered, "b", 1)?.id).toBe("c");
    expect(neighborThread(ordered, null, 1)?.id).toBe("c");
    expect(neighborThread(ordered, null, -1)?.id).toBe("b");
    expect(neighborThread([], null, 1)).toBeUndefined();
  });
});
