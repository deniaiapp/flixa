import { createContext, useContext, useEffect, useState } from "react";
import type { GitStatus } from "../../shared/types";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { shortcutSuffix, useShortcut } from "../lib/keybindings";
import { diffMessages } from "../messages/diff";
import { gitMessages } from "../messages/git";
import { BranchIcon, DiffIcon, PullRequestIcon } from "./Icons";
import { Picker } from "./Picker";

/** Git state of the project in view, shared by the top bar, the transcript, and the diff panel. */
export interface GitUi {
  projectId: string | undefined;
  /**
   * The thread whose worktree this is about, when the thread in view has one; without it,
   * the project's own folder.
   */
  threadId?: string;
  /** Null until loaded. */
  status: GitStatus | null;
  /** Reload the status and the open diff. */
  refresh: () => void;
  panelOpen: boolean;
  togglePanel: () => void;
  /** Open the diff panel on what one turn changed. */
  showTurn: (messageId: string) => void;
  /**
   * False in the pane beside the main one: the changes panel shows the main pane's project
   * and thread, so a turn there has no "Changes".
   */
  turnChanges?: boolean;
  /** Open the panel on the repository's pull requests (read from GitHub then, not before). */
  showPullRequests: () => void;
  onError: (error: unknown) => void;
}

export const GitContext = createContext<GitUi>({
  projectId: undefined,
  status: null,
  refresh: () => undefined,
  panelOpen: false,
  togglePanel: () => undefined,
  showTurn: () => undefined,
  showPullRequests: () => undefined,
  onError: () => undefined,
});

/** Switches the project's branch. Shows the commit state on a detached HEAD. */
export function BranchPicker() {
  const git = useContext(GitContext);
  const t = useMessages(gitMessages);
  const [branches, setBranches] = useState<string[]>([]);
  const projectId = git.projectId;
  const current = git.status?.branch ?? null;

  useEffect(() => {
    if (!projectId || !git.status?.isRepo) {
      return;
    }
    let cancelled = false;
    api.gitBranches(projectId, git.threadId).then(
      (list) => {
        if (!cancelled) setBranches(list);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, git.threadId, git.status?.isRepo, current]);

  if (!projectId || !git.status?.isRepo) {
    return null;
  }
  const names = current && !branches.includes(current) ? [current, ...branches] : branches;
  return (
    <Picker
      label={t("branch")}
      icon={<BranchIcon className="h-3.5 w-3.5" />}
      value={current ?? ""}
      display={current ?? t("detachedHead")}
      options={names.map((name) => ({ value: name, label: name }))}
      onChange={(branch) => {
        api
          .gitCheckout(projectId, branch, false, git.threadId)
          .then(git.refresh, (error: unknown) => {
            git.onError(error);
            git.refresh();
          });
      }}
    />
  );
}

/** Top-bar git controls: the branch, and the button that opens the diff panel. */
export function GitControls() {
  const git = useContext(GitContext);
  const t = useMessages(gitMessages);
  const tDiff = useMessages(diffMessages);
  const diffKeys = useShortcut("toggleDiff");
  if (!git.status?.isRepo) {
    return null;
  }
  const changed = git.status.files.length;
  const changesLabel = t(git.panelOpen ? "hideChanges" : "showChanges");
  return (
    // In a narrow pane a long branch name (a worktree's) is cut short, so the title keeps room.
    <div className="no-drag flex shrink-0 items-center gap-0.5 @max-[40rem]/topbar:[&_.truncate]:max-w-24 @max-[26rem]/topbar:[&_.truncate]:max-w-12">
      {/* A paired device reads the changes; branches and pull requests stay on the computer. */}
      <span className="remote-hidden contents">
        <BranchPicker />
      </span>
      <button
        type="button"
        aria-label={tDiff("showPullRequests")}
        data-tooltip={tDiff("pullRequests")}
        onClick={git.showPullRequests}
        className="remote-hidden flex h-7 shrink-0 items-center rounded-md px-2 text-dim hover:bg-hover hover:text-fg"
      >
        <PullRequestIcon className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={changesLabel}
        aria-pressed={git.panelOpen}
        data-tooltip={`${changesLabel}${shortcutSuffix(diffKeys)}`}
        onClick={git.togglePanel}
        className={`flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-ui-12 hover:bg-hover hover:text-fg ${
          git.panelOpen ? "bg-hover text-fg" : "text-dim"
        }`}
      >
        <DiffIcon className="h-3.5 w-3.5" />
        {changed > 0 ? <span className="tabular-nums">{changed}</span> : null}
      </button>
    </div>
  );
}
