import type { Project, ThreadSummary } from "../../shared/types";

/** A project's threads as the sidebar lists them: pinned first, archived left out. */
export function projectThreads(threads: ThreadSummary[], projectId: string): ThreadSummary[] {
  const visible = threads.filter((thread) => thread.projectId === projectId && !thread.archived);
  return [
    ...visible.filter((thread) => thread.pinned),
    ...visible.filter((thread) => !thread.pinned),
  ];
}

/** Every listed thread in sidebar order, for moving to the previous or next one. */
export function sidebarThreads(projects: Project[], threads: ThreadSummary[]): ThreadSummary[] {
  return projects.flatMap((project) => projectThreads(threads, project.id));
}

/** The thread `step` rows away from `currentId`, wrapping around; the first when none is open. */
export function neighborThread(
  ordered: ThreadSummary[],
  currentId: string | null,
  step: 1 | -1,
): ThreadSummary | undefined {
  if (ordered.length === 0) {
    return undefined;
  }
  const index = ordered.findIndex((thread) => thread.id === currentId);
  if (index === -1) {
    return step === 1 ? ordered[0] : ordered.at(-1);
  }
  return ordered[(index + step + ordered.length) % ordered.length];
}
