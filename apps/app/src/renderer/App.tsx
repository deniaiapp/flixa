import { useCallback, useEffect, useEffectEvent, useMemo, useState } from "react";
import {
  actionForBinding,
  formatBinding,
  pressBinding,
  resolveKeybindings,
  type KeyActionId,
} from "../shared/keybindings";
import {
  DEFAULT_SETTINGS,
  NO_PROJECT,
  providerLabelOf,
  threadProject,
  type DiffSource,
  type GitStatus,
  type Project,
  type ProviderInfo,
  type Settings,
  type Thread,
  type ThreadSummary,
} from "../shared/types";
import { CommandPalette, type PaletteItem } from "./components/CommandPalette";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ContextMenuProvider } from "./components/ContextMenu";
import { DiffPanel } from "./components/DiffPanel";
import { DraftView } from "./components/DraftView";
import { RemoteDevicePage } from "./components/RemoteDevicePage";
import { GitContext, type GitUi } from "./components/GitControls";
import { AlertIcon, FolderIcon, XIcon } from "./components/Icons";
import { openFolderOf, openProjectInPreferred, openProjectTerminal } from "./components/OpenInMenu";
import { TerminalPanel } from "./components/TerminalPanel";
import { ActionContext } from "./lib/slash-commands";
import { hasTerminal, openTerminal } from "./lib/terminals";
import { SettingsView } from "./components/SettingsView";
import { Sidebar, type Selection } from "./components/Sidebar";
import { clampSplitShare, DEFAULT_SPLIT_SHARE, SplitHandle } from "./components/SplitHandle";
import { ThreadView } from "./components/ThreadView";
import { LayoutContext, TopBar } from "./components/TopBar";
import { api, describeError } from "./lib/api";
import { useFonts, useTextSizes } from "./lib/fonts";
import { useAppLocale, useMessages } from "./lib/i18n";
import { appMessages } from "./messages/app";
import { chromeMessages } from "./messages/chrome";
import { gitMessages } from "./messages/git";
import { keyActionMessages } from "./messages/keyboard";
import { sidebarMessages } from "./messages/sidebar";
import { terminalMessages } from "./messages/terminal";
import { IS_MAC, IS_REMOTE, isNarrowScreen } from "./lib/platform";
import { CHAT_WIDTH_VALUES, SettingsContext } from "./lib/settings";
import { neighborThread, sidebarProjects, sidebarThreads } from "./lib/thread-order";
import { useLastValue, usePresence } from "./lib/use-presence";
import { applyThreadEvent } from "./lib/thread-state";

const SIDEBAR_KEY = "flixa.sidebar.open";
const DIFF_KEY = "flixa.diff.open";
const SPLIT_SHARE_KEY = "flixa.split.share";
const UNCOMMITTED: DiffSource = { kind: "uncommitted" };
/** What a paired device (remote access) has no use for: these act on the computer itself. */
const LOCAL_ACTIONS: readonly KeyActionId[] = ["openProject", "toggleTerminal", "openTerminal"];
const LOCAL_PALETTE_ITEMS = new Set([
  "add",
  "add-folder",
  "open",
  "terminal-panel",
  "terminal-new",
  "terminal",
  "rename-project",
]);

function useTheme(theme: Settings["theme"] | undefined): void {
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || ((theme ?? "system") === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  /** The saved projects and, ahead of them, the one of threads without a project. */
  const allProjects = useMemo(() => sidebarProjects(projects), [projects]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  /** The project whose name is being typed in the sidebar. */
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [providersVersion, setProvidersVersion] = useState(0);
  const [selection, setSelection] = useState<Selection>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  /** The thread shown beside the main pane, and its messages once loaded. */
  const [splitId, setSplitId] = useState<string | null>(null);
  const [splitThread, setSplitThread] = useState<Thread | null>(null);
  /** The side pane's share of the two panes' width, in percent. */
  const [splitShare, setSplitShare] = useState(() =>
    clampSplitShare(Number(localStorage.getItem(SPLIT_SHARE_KEY) ?? DEFAULT_SPLIT_SHARE)),
  );
  const changeSplitShare = useCallback((share: number) => {
    setSplitShare(share);
    localStorage.setItem(SPLIT_SHARE_KEY, String(share));
  }, []);
  const [error, setError] = useState<string | null>(null);
  const errorNotice = usePresence(error !== null);
  const shownError = useLastValue(error);
  const [sidebarOpen, setSidebarOpen] = useState(
    // On a phone the sidebar is a drawer over the view: it starts closed.
    () => localStorage.getItem(SIDEBAR_KEY) !== "0" && !isNarrowScreen(),
  );
  /** Bumped when a remote device's connection came back: the open threads are read again. */
  const [resync, setResync] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** The terminal panel is shown. Not kept: a start of the app starts no shell. */
  const [terminalOpen, setTerminalOpen] = useState(false);
  const palette = usePresence(paletteOpen);
  /** What the confirm dialog is asking about. */
  const [confirming, setConfirming] = useState<
    { kind: "thread"; summary: ThreadSummary } | { kind: "project"; project: Project } | null
  >(null);
  const [diffOpen, setDiffOpen] = useState(() => localStorage.getItem(DIFF_KEY) === "1");
  const [diffSource, setDiffSource] = useState<DiffSource>(UNCOMMITTED);
  /** The panel lists the repository's pull requests instead of showing a diff. */
  const [pullRequestsListed, setPullRequestsListed] = useState(false);
  const [gitStatus, setGitStatus] = useState<{ key: string; status: GitStatus } | null>(null);
  const [gitVersion, setGitVersion] = useState(0);

  useTheme(settings?.theme);
  useAppLocale(settings?.language);
  useFonts(settings?.uiFonts, settings?.codeFonts);
  useTextSizes(settings?.chatFontSize, settings?.codeFontSize, settings?.textScale);
  const t = useMessages(appMessages);
  const tSidebar = useMessages(sidebarMessages);
  const tKeys = useMessages(keyActionMessages);
  const tTerminal = useMessages(terminalMessages);
  const tChrome = useMessages(chromeMessages);
  const tGit = useMessages(gitMessages);

  const showError = useCallback((value: unknown) => setError(describeError(value)), []);
  const reloadThreads = useCallback(
    () => api.listThreads().then(setThreads, showError),
    [showError],
  );

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      localStorage.setItem(SIDEBAR_KEY, open ? "0" : "1");
      return !open;
    });
  }, []);
  useEffect(() => {
    // A browser on a Mac has no traffic lights to leave room for.
    document.documentElement.classList.add(`platform-${IS_MAC && !IS_REMOTE ? "darwin" : "other"}`);
    const offResync = api.onResync?.(() => setResync((value) => value + 1));
    api.getSettings().then(setSettings, showError);
    api
      .listProjects()
      .then((loaded) => {
        setProjects(loaded);
        // Open on a new thread, ready to type: in the most recent project, or in none.
        const latest = loaded.at(-1) ?? NO_PROJECT;
        setSelection((current) => current ?? { kind: "draft", projectId: latest.id });
      }, showError)
      .finally(() => setProjectsLoaded(true));
    void reloadThreads();
    // Runs starting and ending, and coming back to the window, are when files change.
    const refreshGit = () => setGitVersion((value) => value + 1);
    window.addEventListener("focus", refreshGit);
    const offThreads = api.onThreadsChanged(() => {
      void reloadThreads();
      refreshGit();
    });
    const offProviders = api.onProvidersChanged(() => setProvidersVersion((value) => value + 1));
    // The main process also saves settings on its own (the model and editor last used).
    const offSettings = api.onSettingsChanged(() => {
      api.getSettings().then(setSettings, showError);
    });
    const offEvents = api.onThreadEvent(({ threadId, event }) => {
      const apply = (current: Thread | null) =>
        current && current.id === threadId ? applyThreadEvent(current, event) : current;
      setThread(apply);
      setSplitThread(apply);
    });
    return () => {
      window.removeEventListener("focus", refreshGit);
      offThreads();
      offProviders();
      offSettings();
      offEvents();
      offResync?.();
    };
  }, [reloadThreads, showError]);

  useEffect(() => {
    api.listProviders().then(setProviders, showError);
  }, [
    providersVersion,
    settings?.acpAgents,
    settings?.extraProviders,
    settings?.providerNames,
    showError,
  ]);

  const selectedThreadId = selection?.kind === "thread" ? selection.threadId : null;
  useEffect(() => {
    if (!selectedThreadId) {
      setThread(null);
      return;
    }
    let cancelled = false;
    api.getThread(selectedThreadId).then(
      (loaded) => {
        if (!cancelled) setThread(loaded);
      },
      (caught) => {
        showError(caught);
        // A thread that cannot be loaded leaves the pane empty, so fall back to the start screen.
        setSelection((current) =>
          current?.kind === "thread" && current.threadId === selectedThreadId ? null : current,
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selectedThreadId, showError, resync]);

  useEffect(() => {
    if (!splitId) {
      setSplitThread(null);
      return;
    }
    let cancelled = false;
    api.getThread(splitId).then(
      (loaded) => {
        if (!cancelled) setSplitThread(loaded);
      },
      (caught) => {
        showError(caught);
        setSplitId((current) => (current === splitId ? null : current));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [splitId, showError, resync]);

  // A thread is in one pane at a time: opened in the main one, it leaves the other. One
  // that was deleted (or whose project was removed) leaves it too.
  if (splitId && (splitId === selectedThreadId || !threads.some(({ id }) => id === splitId))) {
    setSplitId(null);
  }

  // What the main pane shows. A thread takes a moment to load, and until it has, the pane
  // keeps the view it had, so nothing flashes in between.
  const ready = selection?.kind !== "thread" || thread?.id === selection.threadId;
  const [shown, setShown] = useState<Selection>(null);
  if (ready && shown !== selection) {
    setShown(selection);
  }
  const view = ready ? selection : shown;

  const addProject = async () => {
    try {
      const project = await api.addProject();
      if (project) {
        setProjects(await api.listProjects());
        setSelection({ kind: "draft", projectId: project.id });
      }
    } catch (caught) {
      showError(caught);
    }
  };

  /** New thread in the project in view, or the most recent one, or without a project. */
  const newThread = () => {
    const projectId =
      selection?.kind === "draft"
        ? selection.projectId
        : selection?.kind === "thread"
          ? thread?.projectId
          : undefined;
    const project =
      allProjects.find((candidate) => candidate.id === projectId) ?? projects.at(-1) ?? NO_PROJECT;
    setSelection({ kind: "draft", projectId: project.id });
  };

  /** The project of the thread or draft in view. */
  const currentProjectId =
    view?.kind === "draft"
      ? view.projectId
      : view?.kind === "thread"
        ? thread?.projectId
        : undefined;

  /**
   * The thread in view, when it works in a worktree of its own: git, the changes panel and
   * the terminal then follow that folder, not the project's.
   */
  const worktreeThread = view?.kind === "thread" && thread?.worktree ? thread : null;
  const gitThreadId = worktreeThread?.id;
  const gitKey = `${currentProjectId ?? ""}:${gitThreadId ?? ""}`;

  useEffect(() => {
    if (!currentProjectId) {
      return;
    }
    let cancelled = false;
    api.gitStatus(currentProjectId, gitThreadId).then(
      (status) => {
        if (!cancelled) setGitStatus({ key: gitKey, status });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [currentProjectId, gitThreadId, gitKey, gitVersion]);

  // A turn's changes belong to its thread; another thread starts on the project's changes.
  useEffect(() => {
    setDiffSource(UNCOMMITTED);
    setPullRequestsListed(false);
  }, [selectedThreadId, currentProjectId]);

  const toggleDiff = useCallback(() => {
    setDiffOpen((open) => {
      localStorage.setItem(DIFF_KEY, open ? "0" : "1");
      return !open;
    });
  }, []);
  const currentGitStatus = gitStatus && gitStatus.key === gitKey ? gitStatus.status : null;
  const showDiff = diffOpen && Boolean(currentProjectId) && currentGitStatus?.isRepo === true;
  const gitUi = useMemo(
    (): GitUi => ({
      projectId: currentProjectId,
      threadId: gitThreadId,
      status: currentGitStatus,
      refresh: () => setGitVersion((value) => value + 1),
      panelOpen: showDiff,
      togglePanel: toggleDiff,
      showTurn: (messageId) => {
        if (selectedThreadId) {
          setDiffSource({ kind: "turn", threadId: selectedThreadId, messageId });
          setPullRequestsListed(false);
          setDiffOpen(true);
          localStorage.setItem(DIFF_KEY, "1");
        }
      },
      showPullRequests: () => {
        setPullRequestsListed(true);
        setDiffOpen(true);
        localStorage.setItem(DIFF_KEY, "1");
      },
      onError: showError,
    }),
    [
      currentProjectId,
      gitThreadId,
      currentGitStatus,
      showDiff,
      toggleDiff,
      selectedThreadId,
      showError,
    ],
  );

  /**
   * The project of the thread or draft in view, with its folders: the main one is the
   * thread's worktree when it has one.
   */
  const savedProject = allProjects.find((project) => project.id === currentProjectId);
  const worktreePath = worktreeThread?.worktree?.path;
  const currentProject = useMemo(
    () => (savedProject && worktreePath ? { ...savedProject, path: worktreePath } : savedProject),
    [savedProject, worktreePath],
  );

  const openCurrentProject = () => {
    if (currentProject) {
      void openProjectInPreferred(currentProject).catch(showError);
    }
  };

  const openCurrentTerminal = () => {
    if (currentProject) {
      void openProjectTerminal(currentProject).catch(showError);
    }
  };

  /** A new terminal in the project in view, in the folder "Open in" opens. */
  const newTerminal = useCallback(() => {
    if (currentProject) {
      setTerminalOpen(true);
      openTerminal(currentProject.id, openFolderOf(currentProject)).catch(showError);
    }
  }, [currentProject, showError]);
  /** Show the terminal panel, with a terminal in it, or hide it; its shells keep running. */
  const toggleTerminal = useCallback(() => {
    if (terminalOpen || !currentProject || hasTerminal(currentProject.id)) {
      setTerminalOpen(!terminalOpen);
    } else {
      newTerminal();
    }
  }, [terminalOpen, currentProject, newTerminal]);
  const layout = useMemo(
    () => ({ sidebarOpen, toggleSidebar, terminalOpen, toggleTerminal }),
    [sidebarOpen, toggleSidebar, terminalOpen, toggleTerminal],
  );

  const renameProject = (project: Project, name: string) => {
    void api
      .renameProject(project.id, name)
      .then(() => api.listProjects())
      .then(setProjects, showError);
  };

  /** Move to the previous or next thread in sidebar order. */
  const stepThread = (step: 1 | -1) => {
    const next = neighborThread(sidebarThreads(projects, threads), selectedThreadId, step);
    if (next) {
      setSelection({ kind: "thread", threadId: next.id });
    }
  };

  const bindings = useMemo(
    () => resolveKeybindings(settings?.keybindings ?? {}),
    [settings?.keybindings],
  );
  /** An action's shortcut for hints; undefined when it is turned off. */
  const shortcut = (action: KeyActionId) => {
    const binding = bindings[action];
    return binding ? formatBinding(binding, IS_MAC) : undefined;
  };

  const runAction = (action: KeyActionId): boolean => {
    if (IS_REMOTE && LOCAL_ACTIONS.includes(action)) {
      return false;
    }
    switch (action) {
      case "newThread":
        newThread();
        return true;
      case "commandPalette":
        setPaletteOpen((open) => !open);
        return true;
      case "toggleSidebar":
        toggleSidebar();
        return true;
      case "toggleDiff":
        // Without a repository there is no panel; the keys stay with the page.
        if (!currentGitStatus?.isRepo) {
          return false;
        }
        toggleDiff();
        return true;
      case "openProject":
        openCurrentProject();
        return true;
      case "toggleTerminal":
        // Without a project in view the keys stay with the page.
        if (!currentProject) {
          return false;
        }
        toggleTerminal();
        return true;
      case "openTerminal":
        // Without a project in view the keys stay with the page.
        if (!currentProject) {
          return false;
        }
        openCurrentTerminal();
        return true;
      case "openSettings":
        setSelection({ kind: "settings" });
        return true;
      case "previousThread":
        stepThread(-1);
        return true;
      case "nextThread":
        stepThread(1);
        return true;
    }
  };

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    const binding = pressBinding(event, IS_MAC);
    const action = binding ? actionForBinding(bindings, binding) : null;
    if (action && runAction(action)) {
      event.preventDefault();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const removeProject = async (project: Project) => {
    try {
      await api.removeProject(project.id);
      setProjects(await api.listProjects());
      setSelection(null);
    } catch (caught) {
      showError(caught);
    }
  };

  const updateThread = (
    summary: ThreadSummary,
    patch: { title?: string; pinned?: boolean; archived?: boolean },
  ) => {
    api.updateThread(summary.id, patch).then((updated) => {
      const apply = (current: Thread | null) => (current?.id === updated.id ? updated : current);
      setThread(apply);
      setSplitThread(apply);
    }, showError);
  };

  /**
   * Delete now, or ask first where the setting says so. A thread with a worktree always
   * asks: its folder goes with it.
   */
  const requestDeleteThread = (summary: ThreadSummary) => {
    if (settings?.confirmDelete === false && !summary.worktree) {
      void deleteThread(summary);
    } else {
      setConfirming({ kind: "thread", summary });
    }
  };

  const deleteThread = async (summary: ThreadSummary) => {
    try {
      await api.deleteThread(summary.id);
      if (selectedThreadId === summary.id) {
        setSelection({ kind: "draft", projectId: summary.projectId });
      }
    } catch (caught) {
      showError(caught);
    }
  };

  const draftProject =
    view?.kind === "draft"
      ? allProjects.find((project) => project.id === view.projectId)
      : undefined;

  const paletteItems = useMemo((): PaletteItem[] => {
    // Also while the palette plays its way out, so its list does not empty under it.
    if (!palette.mounted) {
      return [];
    }
    const projectNames = new Map(
      allProjects.map((project) => [
        project.id,
        project.id === NO_PROJECT.id ? tSidebar("noProject") : project.name,
      ]),
    );
    const select = (next: Selection) => () => setSelection(next);
    // The headings are shown; nothing is decided by comparing them.
    const actions = t("groupActions");
    const items: PaletteItem[] = [
      {
        id: "new",
        group: actions,
        label: tKeys("newThread"),
        hint: shortcut("newThread"),
        run: newThread,
      },
      {
        id: `new:${NO_PROJECT.id}`,
        group: actions,
        label: tSidebar("newThreadWithoutProject"),
        keywords: t("keywordsNoProject"),
        run: select({ kind: "draft", projectId: NO_PROJECT.id }),
      },
      ...projects.map((project) => ({
        id: `new:${project.id}`,
        group: actions,
        label: tSidebar("newThreadIn", { name: project.name }),
        keywords: project.path,
        run: select({ kind: "draft", projectId: project.id }),
      })),
      {
        id: "add",
        group: actions,
        label: t("addProjectFolder"),
        run: () => void addProject(),
      },
      ...(currentProject && currentProject.id !== NO_PROJECT.id
        ? [
            {
              id: "add-folder",
              group: actions,
              label: t("addFoldersTo", { name: currentProject.name }),
              keywords: t("keywordsAddFolders"),
              run: () =>
                void api
                  .addProjectFolders(currentProject.id)
                  .then(() => api.listProjects())
                  .then(setProjects, showError),
            },
          ]
        : []),
      ...(currentProject
        ? [
            {
              id: "open",
              group: actions,
              label: t("openProjectInEditor"),
              hint: shortcut("openProject"),
              keywords: t("keywordsOpenProject"),
              run: openCurrentProject,
            },
            {
              id: "terminal-panel",
              group: actions,
              label: tTerminal(terminalOpen ? "hideTerminal" : "showTerminal"),
              hint: shortcut("toggleTerminal"),
              keywords: t("keywordsTerminalPanel"),
              run: toggleTerminal,
            },
            {
              id: "terminal-new",
              group: actions,
              label: tTerminal("newTerminal"),
              keywords: t("keywordsNewTerminal"),
              run: newTerminal,
            },
            {
              id: "terminal",
              group: actions,
              label: tKeys("openTerminal"),
              hint: shortcut("openTerminal"),
              keywords: t("keywordsSystemTerminal"),
              run: openCurrentTerminal,
            },
          ]
        : []),
      ...(currentProject && currentProject.id !== NO_PROJECT.id
        ? [
            {
              id: "rename-project",
              group: actions,
              label: t("renameProject", { name: currentProject.name }),
              keywords: t("keywordsRenameProject"),
              run: () => {
                // The name is typed in the project's row.
                setSidebarOpen(true);
                setRenamingProjectId(currentProject.id);
              },
            },
          ]
        : []),
      ...(currentGitStatus?.isRepo
        ? [
            {
              id: "diff",
              group: actions,
              label: tGit(showDiff ? "hideChanges" : "showChanges"),
              hint: shortcut("toggleDiff"),
              keywords: t("keywordsChanges"),
              run: toggleDiff,
            },
          ]
        : []),
      {
        id: "sidebar",
        group: actions,
        label: tChrome(sidebarOpen ? "hideSidebar" : "showSidebar"),
        hint: shortcut("toggleSidebar"),
        run: toggleSidebar,
      },
      {
        id: "settings",
        group: actions,
        label: tSidebar("settings"),
        hint: shortcut("openSettings"),
        keywords: t("keywordsSettings"),
        run: select({ kind: "settings" }),
      },
      ...threads
        .filter((summary) => projectNames.has(summary.projectId))
        // Archived threads after the others, each kind in the order it came.
        .toSorted((a, b) => Number(a.archived === true) - Number(b.archived === true))
        .map((summary) => ({
          id: `thread:${summary.id}`,
          group: t(summary.archived ? "groupArchivedThreads" : "groupThreads"),
          label: summary.title,
          hint: projectNames.get(summary.projectId),
          keywords: `${(settings && providerLabelOf(settings, summary.provider)) ?? summary.providerLabel} ${summary.model}`,
          run: select({ kind: "thread", threadId: summary.id }),
        })),
      ...(splitId
        ? [
            {
              id: "close-split",
              group: actions,
              label: t("closeSplit"),
              run: () => setSplitId(null),
            },
          ]
        : []),
    ];
    return IS_REMOTE ? items.filter((item) => !LOCAL_PALETTE_ITEMS.has(item.id)) : items;
    // Built when the palette opens; the handlers it calls read current state when run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    palette.mounted,
    projects,
    threads,
    sidebarOpen,
    currentProjectId,
    showDiff,
    terminalOpen,
    bindings,
    t,
  ]);

  /** A thread's project, with the thread's worktree as its main folder when it has one. */
  const projectOf = (of: Thread) => {
    const project = allProjects.find((candidate) => candidate.id === of.projectId);
    return project && threadProject(project, of);
  };

  let content;
  if (view?.kind === "settings" && settings && IS_REMOTE) {
    // The app's settings stay on the computer.
    content = <RemoteDevicePage />;
  } else if (view?.kind === "settings" && settings) {
    content = (
      <SettingsView
        settings={settings}
        providersVersion={providersVersion}
        onSettingsChange={setSettings}
        onError={showError}
      />
    );
  } else if (draftProject && settings) {
    content = (
      <DraftView
        key={draftProject.id}
        project={draftProject}
        settings={settings}
        providers={providers}
        providersVersion={providersVersion}
        onProjectChange={() => void api.listProjects().then(setProjects, showError)}
        onCreated={(threadId) => setSelection({ kind: "thread", threadId })}
        onOpenSettings={() => setSelection({ kind: "settings" })}
        onError={showError}
      />
    );
  } else if (thread) {
    content = (
      <ThreadView
        thread={thread}
        project={projectOf(thread)}
        providers={providers}
        providersVersion={providersVersion}
        onThreadChange={setThread}
        onError={showError}
      />
    );
  } else if (!settings || !projectsLoaded || selection?.kind === "thread") {
    // Still loading: an empty pane, so the start screen does not flash before the thread shows.
    content = (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <TopBar />
      </div>
    );
  } else {
    content = (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <TopBar />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-[8vh] text-center">
          <span className="mb-1 flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/12 text-accent">
            <FolderIcon className="h-5 w-5" />
          </span>
          <h1 className="text-ui-26 leading-tight font-semibold tracking-tight">
            {t(projects.length === 0 ? "welcome" : "pickUp")}
          </h1>
          <p className="max-w-sm text-ui-13 leading-relaxed text-dim">{t("tagline")}</p>
          <div className="mt-3 flex gap-2">
            {projects.length > 0 ? (
              <button
                type="button"
                onClick={newThread}
                className="h-9 rounded-lg bg-accent px-4 text-ui-13 font-medium text-white hover:bg-accent-strong"
              >
                {tKeys("newThread")}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void addProject()}
              className={
                IS_REMOTE
                  ? "hidden"
                  : projects.length === 0
                    ? "h-9 rounded-lg bg-accent px-4 text-ui-13 font-medium text-white hover:bg-accent-strong"
                    : "h-9 rounded-lg border border-line-strong px-4 text-ui-13 hover:bg-hover"
              }
            >
              {t(projects.length === 0 ? "addProjectFolder" : "addAnotherProject")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Beside a thread or a new one; Settings takes the whole window.
  const split =
    splitThread && splitThread.id === splitId && view?.kind !== "settings" ? splitThread : null;

  return (
    <ContextMenuProvider>
      <LayoutContext value={layout}>
        <GitContext value={gitUi}>
          <SettingsContext value={settings ?? DEFAULT_SETTINGS}>
            <ActionContext value={runAction}>
              <div
                className={`relative flex h-full ${showDiff ? "diff-open" : ""} ${split ? "split-open" : ""}`}
                style={
                  {
                    "--chat-width": CHAT_WIDTH_VALUES[settings?.chatWidth ?? "normal"],
                  } as React.CSSProperties
                }
              >
                {sidebarOpen ? (
                  // Behind the sidebar where it is a drawer (a phone); not shown otherwise.
                  <div className="sidebar-backdrop" aria-hidden="true" onClick={toggleSidebar} />
                ) : null}
                {sidebarOpen ? (
                  <Sidebar
                    projects={projects}
                    threads={threads}
                    selection={selection}
                    onSelect={(next) => {
                      setSelection(next);
                      // A drawer closes on the view that was picked.
                      if (next && isNarrowScreen()) {
                        toggleSidebar();
                      }
                    }}
                    onNewThread={newThread}
                    onAddProject={() => void addProject()}
                    onRemoveProject={(project) => setConfirming({ kind: "project", project })}
                    onAddProjectFolders={(project) =>
                      void api
                        .addProjectFolders(project.id)
                        .then(() => api.listProjects())
                        .then(setProjects, showError)
                    }
                    renamingProjectId={renamingProjectId}
                    onRenamingProject={setRenamingProjectId}
                    onRenameProject={renameProject}
                    onOpenProject={(project) =>
                      void openProjectInPreferred(project).catch(showError)
                    }
                    onOpenTerminal={(project) => void openProjectTerminal(project).catch(showError)}
                    splitThreadId={splitId}
                    onOpenSplit={(summary) => setSplitId(summary.id)}
                    onDeleteThread={requestDeleteThread}
                    onUpdateThread={updateThread}
                    onOpenPalette={() => setPaletteOpen(true)}
                  />
                ) : null}
                <main className="relative flex min-w-0 flex-1 flex-col">
                  <div className="flex min-h-0 min-w-0 flex-1">
                    <div
                      className="pane-primary flex min-w-0 basis-0"
                      style={{ flexGrow: split ? 100 - splitShare : 1 }}
                    >
                      {content}
                    </div>
                    {split ? <SplitHandle share={splitShare} onChange={changeSplitShare} /> : null}
                    {split ? (
                      <section
                        aria-label={t("threadToTheSide", { title: split.title })}
                        className="flex min-w-0 basis-0"
                        style={{ flexGrow: splitShare }}
                      >
                        {/* The changes panel and the git controls follow the main pane. */}
                        <GitContext
                          value={{
                            ...gitUi,
                            projectId: split.projectId,
                            threadId: split.worktree ? split.id : undefined,
                            status: null,
                            turnChanges: false,
                          }}
                        >
                          <ThreadView
                            key={split.id}
                            thread={split}
                            project={projectOf(split)}
                            providers={providers}
                            providersVersion={providersVersion}
                            onThreadChange={setSplitThread}
                            onError={showError}
                            onCloseSplit={() => setSplitId(null)}
                          />
                        </GitContext>
                      </section>
                    ) : null}
                  </div>
                  {terminalOpen && currentProject ? (
                    <TerminalPanel
                      project={currentProject}
                      onClose={() => setTerminalOpen(false)}
                      onError={showError}
                    />
                  ) : null}
                  {errorNotice.mounted ? (
                    <div
                      role="alert"
                      inert={errorNotice.closing}
                      className={`${errorNotice.closing ? "pop-out" : "pop-in"} shadow-pop absolute top-14 right-4 left-4 z-40 mx-auto flex max-w-xl items-start gap-2.5 rounded-xl border border-red-500/30 bg-canvas py-2.5 pr-2 pl-3.5 text-ui-13`}
                    >
                      <AlertIcon className="mt-0.5 h-4 w-4 text-red-500" />
                      <span className="min-w-0 flex-1 whitespace-pre-wrap text-red-600 dark:text-red-400">
                        {shownError}
                      </span>
                      <button
                        type="button"
                        aria-label={t("dismiss")}
                        onClick={() => setError(null)}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
                      >
                        <XIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : null}
                </main>
                {showDiff && currentProjectId ? (
                  <DiffPanel
                    projectId={currentProjectId}
                    thread={view?.kind === "thread" ? thread : null}
                    source={diffSource}
                    onSourceChange={setDiffSource}
                    pullRequestsListed={pullRequestsListed}
                    onPullRequestsListedChange={setPullRequestsListed}
                    version={gitVersion}
                    onClose={toggleDiff}
                  />
                ) : null}
                {palette.mounted ? (
                  <CommandPalette
                    items={paletteItems}
                    closing={palette.closing}
                    onClose={() => setPaletteOpen(false)}
                  />
                ) : null}
                {confirming?.kind === "thread" ? (
                  <ConfirmDialog
                    title={t("deleteThreadTitle", { title: confirming.summary.title })}
                    confirmLabel={tSidebar("deleteThread")}
                    dontAskAgainLabel={confirming.summary.worktree ? undefined : t("dontAskAgain")}
                    onClose={() => setConfirming(null)}
                    onConfirm={async (dontAskAgain) => {
                      if (dontAskAgain) {
                        await api
                          .updateSettings({ confirmDelete: false })
                          .then(setSettings, showError);
                      }
                      await deleteThread(confirming.summary);
                    }}
                  >
                    {t(
                      confirming.summary.worktree
                        ? confirming.summary.running
                          ? "deleteRunningWorktreeThreadBody"
                          : "deleteWorktreeThreadBody"
                        : confirming.summary.running
                          ? "deleteRunningThreadBody"
                          : "deleteThreadBody",
                    )}
                  </ConfirmDialog>
                ) : null}
                {confirming?.kind === "project" ? (
                  <ConfirmDialog
                    title={t("removeProjectTitle", { name: confirming.project.name })}
                    confirmLabel={tSidebar("removeProject")}
                    onClose={() => setConfirming(null)}
                    onConfirm={() => removeProject(confirming.project)}
                  >
                    {t("removeProjectBody")}
                  </ConfirmDialog>
                ) : null}
              </div>
            </ActionContext>
          </SettingsContext>
        </GitContext>
      </LayoutContext>
    </ContextMenuProvider>
  );
}
