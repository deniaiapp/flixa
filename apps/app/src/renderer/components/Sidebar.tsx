import { useState } from "react";
import { ProviderLogo } from "./ProviderLogo";
import {
  MAX_PROJECT_NAME,
  NO_PROJECT_ID,
  projectFolders,
  type Project,
  type ThreadSummary,
} from "../../shared/types";
import { useMessages } from "../lib/i18n";
import { useShortcut } from "../lib/keybindings";
import { IS_REMOTE, MOD_KEY } from "../lib/platform";
import { showSettingsTab, useProviderLabel } from "../lib/settings";
import { projectThreads, sidebarProjects } from "../lib/thread-order";
import { keyActionMessages } from "../messages/keyboard";
import { remoteMessages } from "../messages/remote";
import { sidebarMessages } from "../messages/sidebar";
import { useContextMenu, type ContextMenuItem } from "./ContextMenu";
import { formatRelativeTime } from "../lib/time";
import { RemoteIndicator } from "./RemoteIndicator";
import { UpdateIndicator } from "./UpdateIndicator";
import {
  ArchiveIcon,
  ChatIcon,
  ChevronRightIcon,
  FolderIcon,
  NewThreadIcon,
  BranchIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SpinnerIcon,
  TrashIcon,
  XIcon,
} from "./Icons";

export type Selection =
  | { kind: "thread"; threadId: string }
  | { kind: "draft"; projectId: string }
  | { kind: "settings" }
  | null;

interface SidebarProps {
  projects: Project[];
  threads: ThreadSummary[];
  selection: Selection;
  onSelect: (selection: Selection) => void;
  /** Start a thread in the project in view (or add a project when there is none). */
  onNewThread: () => void;
  onAddProject: () => void;
  onRemoveProject: (project: Project) => void;
  /** Pick more folders for a project's agents to work in. */
  onAddProjectFolders: (project: Project) => void;
  /** The project whose name is being edited, if any. */
  renamingProjectId: string | null;
  onRenamingProject: (projectId: string | null) => void;
  onRenameProject: (project: Project, name: string) => void;
  /** Open a project in the editor used last. */
  onOpenProject: (project: Project) => void;
  /** Open the system's terminal in a project. */
  onOpenTerminal: (project: Project) => void;
  /** The thread shown beside the main pane, if any. */
  splitThreadId: string | null;
  /** Show a thread beside the one in view. */
  onOpenSplit: (thread: ThreadSummary) => void;
  onDeleteThread: (thread: ThreadSummary) => void;
  onUpdateThread: (
    thread: ThreadSummary,
    patch: { title?: string; pinned?: boolean; archived?: boolean },
  ) => void;
  onOpenPalette: () => void;
}

const COLLAPSED_KEY = "flixa.sidebar.collapsedProjects";

function loadCollapsed(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const rowActionClass =
  "flex h-6 w-6 items-center justify-center rounded-md text-dim hover:bg-line-strong/60 hover:text-fg";

interface ThreadRowProps {
  thread: ThreadSummary;
  active: boolean;
  onSelect: () => void;
  /** It is the thread shown beside the main pane. */
  inSplit: boolean;
  onOpenSplit: () => void;
  onDelete: () => void;
  onUpdate: SidebarProps["onUpdateThread"];
}

/**
 * One thread: click to open, double-click to rename, hover for pin, archive, and delete.
 * A right-click offers the same, by name.
 */
/** The text box a project's row becomes while it is renamed. */
function ProjectNameInput({
  project,
  open,
  onRename,
  onDone,
}: {
  project: Project;
  open: boolean;
  onRename: (name: string) => void;
  onDone: () => void;
}) {
  const t = useMessages(sidebarMessages);
  const [name, setName] = useState(project.name);
  const commit = () => {
    const next = name.trim();
    if (next && next !== project.name) {
      onRename(next);
    }
    onDone();
  };
  return (
    <div className="flex h-8 items-center gap-1.5 rounded-md bg-hover pr-1 pl-1.5">
      <ChevronRightIcon className={`h-3.5 w-3.5 shrink-0 text-faint ${open ? "rotate-90" : ""}`} />
      <FolderIcon className="h-3.5 w-3.5 shrink-0 text-dim" />
      <input
        autoFocus
        value={name}
        aria-label={t("projectName")}
        maxLength={MAX_PROJECT_NAME}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) {
            return;
          }
          if (event.key === "Enter") {
            commit();
          } else if (event.key === "Escape") {
            onDone();
          }
        }}
        className="h-6 min-w-0 flex-1 rounded border border-line-strong bg-canvas px-1.5 text-ui-13 font-medium"
      />
    </div>
  );
}

function ThreadRow({
  thread,
  active,
  inSplit,
  onSelect,
  onOpenSplit,
  onDelete,
  onUpdate,
}: ThreadRowProps) {
  const t = useMessages(sidebarMessages);
  const label = useProviderLabel()(thread.provider, thread.providerLabel);
  const [title, setTitle] = useState<string | null>(null);
  const openMenu = useContextMenu();
  const pinLabel = t(thread.pinned ? "unpin" : "pinToTop");
  const archiveLabel = t(thread.archived ? "restoreFromArchive" : "archive");
  const menu = (): ContextMenuItem[] => [
    { label: t("rename"), onSelect: () => setTitle(thread.title) },
    // The thread in view is already open; one cannot be in both panes.
    ...(IS_REMOTE
      ? []
      : [{ label: t("openToSide"), disabled: active || inSplit, onSelect: onOpenSplit }]),
    ...(thread.archived
      ? []
      : [
          {
            label: pinLabel,
            onSelect: () => onUpdate(thread, { pinned: !thread.pinned }),
          },
        ]),
    {
      label: archiveLabel,
      onSelect: () => onUpdate(thread, { archived: !thread.archived }),
    },
    // Threads are deleted on the computer, not from a paired device.
    ...(IS_REMOTE ? [] : [deleteItem]),
  ];
  const deleteItem: ContextMenuItem = {
    label: t("delete"),
    danger: true,
    separated: true,
    // A running thread is stopped first, as with the row's own button.
    disabled: thread.running,
    onSelect: onDelete,
  };
  const actions = thread.running || IS_REMOTE ? 2 : 3;

  if (title !== null) {
    const commit = () => {
      const next = title.trim();
      if (next && next !== thread.title) {
        onUpdate(thread, { title: next });
      }
      setTitle(null);
    };
    return (
      <li className="flex h-8 items-center rounded-md bg-hover pr-1 pl-8">
        <input
          autoFocus
          value={title}
          aria-label={t("threadTitle")}
          maxLength={120}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            if (event.key === "Enter") {
              commit();
            } else if (event.key === "Escape") {
              setTitle(null);
            }
          }}
          className="h-6 min-w-0 flex-1 rounded border border-line-strong bg-canvas px-1.5 text-ui-13"
        />
      </li>
    );
  }

  return (
    <li className="group/thread relative" onContextMenu={(event) => openMenu(event, menu())}>
      <button
        type="button"
        onClick={(event) => {
          // With Ctrl or Cmd held, the thread opens beside the one in view.
          if ((event.ctrlKey || event.metaKey) && !active && !IS_REMOTE) {
            onOpenSplit();
          } else {
            onSelect();
          }
        }}
        onDoubleClick={() => setTitle(thread.title)}
        aria-current={active ? "page" : undefined}
        className={`flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-8 text-left text-ui-13 ${
          active
            ? "bg-hover text-fg"
            : inSplit
              ? "bg-hover/50 text-fg hover:bg-hover"
              : "text-dim hover:bg-hover hover:text-fg"
        }`}
        data-tooltip={t("threadHint", {
          title: thread.title,
          model: thread.model,
          key: MOD_KEY,
        })}
      >
        <span
          role="img"
          aria-label={label}
          data-tooltip={label}
          // Ends where the title's column begins; a logo on a tile reaches further left.
          className="-ml-8 flex h-3.5 w-6 shrink-0 items-center justify-end text-faint"
        >
          <ProviderLogo id={thread.provider} className="h-3 w-3" />
        </span>
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {thread.worktree ? (
          <span
            role="img"
            aria-label={t("ownWorktree")}
            data-tooltip={t("ownWorktree")}
            className="flex shrink-0 text-faint"
          >
            <BranchIcon className="h-3 w-3" />
          </span>
        ) : null}
        {thread.pinned ? <PinIcon className="h-3 w-3 shrink-0 text-faint" /> : null}
        {thread.running ? (
          <SpinnerIcon className="h-3.5 w-3.5 text-accent group-focus-within/thread:invisible group-hover/thread:invisible" />
        ) : (
          <span className="text-ui-11 text-faint tabular-nums group-focus-within/thread:invisible group-hover/thread:invisible">
            {formatRelativeTime(thread.updatedAt)}
          </span>
        )}
      </button>
      <div
        className={`absolute top-1 right-1 flex rounded-md opacity-0 group-focus-within/thread:opacity-100 group-hover/thread:opacity-100 ${
          active ? "bg-hover" : "bg-sidebar group-hover/thread:bg-hover"
        }`}
        style={{ width: actions * 24 }}
      >
        {thread.archived ? null : (
          <button
            type="button"
            aria-label={t(thread.pinned ? "unpinThread" : "pinThread", { title: thread.title })}
            aria-pressed={thread.pinned}
            data-tooltip={pinLabel}
            onClick={() => onUpdate(thread, { pinned: !thread.pinned })}
            className={`${rowActionClass} ${thread.pinned ? "text-accent" : ""}`}
          >
            <PinIcon className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={t(thread.archived ? "restoreThread" : "archiveThread", {
            title: thread.title,
          })}
          data-tooltip={archiveLabel}
          onClick={() => onUpdate(thread, { archived: !thread.archived })}
          className={rowActionClass}
        >
          <ArchiveIcon className="h-3.5 w-3.5" />
        </button>
        {thread.running || IS_REMOTE ? null : (
          <button
            type="button"
            aria-label={t("deleteThreadNamed", { title: thread.title })}
            data-tooltip={t("deleteThread")}
            onClick={onDelete}
            className={rowActionClass}
          >
            <TrashIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </li>
  );
}

export function Sidebar(props: SidebarProps) {
  const { projects, threads, selection } = props;
  const t = useMessages(sidebarMessages);
  const tKeys = useMessages(keyActionMessages);
  const tRemote = useMessages(remoteMessages);
  const openMenu = useContextMenu();
  const newThreadKeys = useShortcut("newThread");
  const paletteKeys = useShortcut("commandPalette");
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const sections = sidebarProjects(projects);
  const archived = threads.filter(
    (thread) => thread.archived && sections.some((project) => project.id === thread.projectId),
  );

  const toggleProject = (projectId: string) => {
    setCollapsed((current) => {
      const next = current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId];
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      return next;
    });
  };

  return (
    <aside className="app-sidebar flex h-full w-[264px] shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="drag-region flex h-11 shrink-0 items-center gap-2 px-4 [.platform-darwin_&]:pl-20">
        <ProviderLogo id="flixa" className="h-4 w-4" />
        <span className="text-ui-13 font-semibold tracking-tight">Flixa</span>
      </div>

      <div className="px-2 pb-1">
        <button
          type="button"
          onClick={props.onNewThread}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui-13 hover:bg-hover"
        >
          <NewThreadIcon className="h-4 w-4 text-dim" />
          <span className="flex-1">{tKeys("newThread")}</span>
          {newThreadKeys ? (
            <kbd className="font-sans text-ui-11 text-faint">{newThreadKeys}</kbd>
          ) : null}
        </button>
        <button
          type="button"
          onClick={props.onOpenPalette}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui-13 hover:bg-hover"
        >
          <SearchIcon className="h-4 w-4 text-dim" />
          <span className="flex-1">{t("search")}</span>
          {paletteKeys ? (
            <kbd className="font-sans text-ui-11 text-faint">{paletteKeys}</kbd>
          ) : null}
        </button>
      </div>

      <div className="flex items-center justify-between pt-3 pr-2 pb-1 pl-4">
        <span className="text-ui-11 font-medium text-faint">{t("projects")}</span>
        <button
          type="button"
          onClick={props.onAddProject}
          aria-label={t("addProject")}
          data-tooltip={t("addProject")}
          className={`${rowActionClass} remote-hidden`}
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      <nav className="scroll-stable min-h-0 flex-1 overflow-y-auto pb-3 pl-2">
        {sections.map((project) => {
          // Threads without a project: no folder to show, and nothing to remove.
          const fixed = project.id === NO_PROJECT_ID;
          const listed = projectThreads(threads, project.id);
          const draftSelected = selection?.kind === "draft" && selection.projectId === project.id;
          const open = !collapsed.includes(project.id);
          // A paired device starts threads; projects are changed on the computer.
          const builtIn = fixed || IS_REMOTE;
          const rename = () => props.onRenamingProject(project.id);
          // The built-in project's name is the app's own text, so it is in its language.
          const name = fixed ? t("noProject") : project.name;
          return (
            <section key={project.id} className="mb-1">
              {props.renamingProjectId === project.id && !builtIn ? (
                <ProjectNameInput
                  project={project}
                  open={open}
                  onRename={(name) => props.onRenameProject(project, name)}
                  onDone={() => props.onRenamingProject(null)}
                />
              ) : (
                <div
                  className="group/project relative"
                  onContextMenu={(event) =>
                    openMenu(event, [
                      {
                        label: tKeys("newThread"),
                        onSelect: () => props.onSelect({ kind: "draft", projectId: project.id }),
                      },
                      ...(builtIn
                        ? []
                        : [
                            { label: t("rename"), onSelect: rename },
                            {
                              label: t("addFolders"),
                              onSelect: () => props.onAddProjectFolders(project),
                            },
                          ]),
                      ...(IS_REMOTE
                        ? []
                        : [
                            {
                              label: t("openInEditor"),
                              onSelect: () => props.onOpenProject(project),
                            },
                            {
                              label: t("openInTerminal"),
                              onSelect: () => props.onOpenTerminal(project),
                            },
                          ]),
                      ...(builtIn
                        ? []
                        : [
                            {
                              label: t("removeProject"),
                              danger: true,
                              separated: true,
                              onSelect: () => props.onRemoveProject(project),
                            },
                          ]),
                    ])
                  }
                >
                  <button
                    type="button"
                    onClick={(event) => {
                      // The second click of a double-click renames; it does not toggle again.
                      if (event.detail < 2 || builtIn) {
                        toggleProject(project.id);
                      }
                    }}
                    onDoubleClick={() => {
                      if (!builtIn) {
                        // Undo what the first click did.
                        toggleProject(project.id);
                        rename();
                      }
                    }}
                    aria-expanded={open}
                    data-tooltip={
                      fixed
                        ? t("noProjectHint")
                        : t("projectHint", { folders: projectFolders(project).join("\n") })
                    }
                    className="flex h-8 w-full items-center gap-1.5 rounded-md pr-14 pl-1.5 text-left text-ui-13 font-medium hover:bg-hover"
                  >
                    <ChevronRightIcon
                      className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
                    />
                    {fixed ? (
                      <ChatIcon className="h-3.5 w-3.5 text-dim" />
                    ) : (
                      <FolderIcon className="h-3.5 w-3.5 text-dim" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                  </button>
                  <div className="absolute top-1 right-1 flex opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100">
                    {builtIn ? null : (
                      <button
                        type="button"
                        data-tooltip={t("removeProject")}
                        aria-label={t("removeProjectNamed", { name })}
                        onClick={() => props.onRemoveProject(project)}
                        className={rowActionClass}
                      >
                        <XIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      data-tooltip={tKeys("newThread")}
                      aria-label={fixed ? t("newThreadWithoutProject") : t("newThreadIn", { name })}
                      onClick={() => props.onSelect({ kind: "draft", projectId: project.id })}
                      className={rowActionClass}
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
              {open ? (
                <ul className="mt-px flex flex-col gap-px">
                  {draftSelected ? (
                    <li className="flex h-8 items-center rounded-md bg-hover pr-2 pl-8 text-ui-13">
                      {tKeys("newThread")}
                    </li>
                  ) : null}
                  {listed.length === 0 && !draftSelected ? (
                    <li className="flex h-7 items-center pl-8 text-ui-12 text-faint">
                      {t("noThreads")}
                    </li>
                  ) : null}
                  {listed.map((thread) => (
                    <ThreadRow
                      key={thread.id}
                      thread={thread}
                      active={selection?.kind === "thread" && selection.threadId === thread.id}
                      inSplit={props.splitThreadId === thread.id}
                      onSelect={() => props.onSelect({ kind: "thread", threadId: thread.id })}
                      onOpenSplit={() => props.onOpenSplit(thread)}
                      onDelete={() => props.onDeleteThread(thread)}
                      onUpdate={props.onUpdateThread}
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })}
        {archived.length > 0 ? (
          <section className="mt-2">
            <button
              type="button"
              onClick={() => setArchiveOpen((open) => !open)}
              aria-expanded={archiveOpen}
              className="flex h-8 w-full items-center gap-1.5 rounded-md pl-1.5 text-left text-ui-13 text-dim hover:bg-hover hover:text-fg"
            >
              <ChevronRightIcon
                className={`h-3.5 w-3.5 text-faint transition-transform ${archiveOpen ? "rotate-90" : ""}`}
              />
              <ArchiveIcon className="h-3.5 w-3.5" />
              <span className="flex-1">{t("archived")}</span>
              <span className="pr-2 text-ui-11 text-faint tabular-nums">{archived.length}</span>
            </button>
            {archiveOpen ? (
              <ul className="mt-px flex flex-col gap-px">
                {archived.map((thread) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    active={selection?.kind === "thread" && selection.threadId === thread.id}
                    inSplit={props.splitThreadId === thread.id}
                    onSelect={() => props.onSelect({ kind: "thread", threadId: thread.id })}
                    onOpenSplit={() => props.onOpenSplit(thread)}
                    onDelete={() => props.onDeleteThread(thread)}
                    onUpdate={props.onUpdateThread}
                  />
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </nav>

      <div className="border-t border-line p-2">
        <UpdateIndicator
          onOpen={() => {
            showSettingsTab("updates");
            props.onSelect({ kind: "settings" });
          }}
        />
        <RemoteIndicator onOpen={() => props.onSelect({ kind: "settings" })} />
        <button
          type="button"
          onClick={() => props.onSelect({ kind: "settings" })}
          aria-current={selection?.kind === "settings" ? "page" : undefined}
          className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui-13 ${
            selection?.kind === "settings"
              ? "bg-hover text-fg"
              : "text-dim hover:bg-hover hover:text-fg"
          }`}
        >
          <SettingsIcon className="h-4 w-4" />
          {IS_REMOTE ? tRemote("thisDevice") : t("settings")}
        </button>
      </div>
    </aside>
  );
}
