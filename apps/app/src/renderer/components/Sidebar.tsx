import { useState } from "react";
import { ProviderLogo } from "./ProviderLogo";
import {
  MAX_PROJECT_NAME,
  NO_PROJECT_ID,
  projectFolders,
  type Project,
  type ThreadSummary,
} from "../../shared/types";
import { useShortcut } from "../lib/keybindings";
import { MOD_KEY } from "../lib/platform";
import { useProviderLabel } from "../lib/settings";
import { projectThreads, sidebarProjects } from "../lib/thread-order";
import { useContextMenu, type ContextMenuItem } from "./ContextMenu";
import { formatRelativeTime } from "../lib/time";
import {
  ArchiveIcon,
  ChatIcon,
  ChevronRightIcon,
  FolderIcon,
  NewThreadIcon,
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
        aria-label="Project name"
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
        className="h-6 min-w-0 flex-1 rounded border border-line-strong bg-canvas px-1.5 text-[13px] font-medium"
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
  const label = useProviderLabel()(thread.provider, thread.providerLabel);
  const [title, setTitle] = useState<string | null>(null);
  const openMenu = useContextMenu();
  const menu = (): ContextMenuItem[] => [
    { label: "Rename", onSelect: () => setTitle(thread.title) },
    // The thread in view is already open; one cannot be in both panes.
    { label: "Open to the side", disabled: active || inSplit, onSelect: onOpenSplit },
    ...(thread.archived
      ? []
      : [
          {
            label: thread.pinned ? "Unpin" : "Pin to top",
            onSelect: () => onUpdate(thread, { pinned: !thread.pinned }),
          },
        ]),
    {
      label: thread.archived ? "Restore from archive" : "Archive",
      onSelect: () => onUpdate(thread, { archived: !thread.archived }),
    },
    {
      label: "Delete",
      danger: true,
      separated: true,
      // A running thread is stopped first, as with the row's own button.
      disabled: thread.running,
      onSelect: onDelete,
    },
  ];
  const actions = thread.running ? 2 : 3;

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
          aria-label="Thread title"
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
          className="h-6 min-w-0 flex-1 rounded border border-line-strong bg-canvas px-1.5 text-[13px]"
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
          if ((event.ctrlKey || event.metaKey) && !active) {
            onOpenSplit();
          } else {
            onSelect();
          }
        }}
        onDoubleClick={() => setTitle(thread.title)}
        aria-current={active ? "page" : undefined}
        className={`flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-8 text-left text-[13px] ${
          active
            ? "bg-hover text-fg"
            : inSplit
              ? "bg-hover/50 text-fg hover:bg-hover"
              : "text-dim hover:bg-hover hover:text-fg"
        }`}
        data-tooltip={`${thread.title} · ${thread.model}\nDouble-click to rename; ${MOD_KEY}+click to open to the side; right-click for more`}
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
        {thread.pinned ? <PinIcon className="h-3 w-3 shrink-0 text-faint" /> : null}
        {thread.running ? (
          <SpinnerIcon className="h-3.5 w-3.5 text-accent group-focus-within/thread:invisible group-hover/thread:invisible" />
        ) : (
          <span className="text-[11px] text-faint tabular-nums group-focus-within/thread:invisible group-hover/thread:invisible">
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
            aria-label={`${thread.pinned ? "Unpin" : "Pin"} ${thread.title}`}
            aria-pressed={thread.pinned}
            data-tooltip={thread.pinned ? "Unpin" : "Pin to top"}
            onClick={() => onUpdate(thread, { pinned: !thread.pinned })}
            className={`${rowActionClass} ${thread.pinned ? "text-accent" : ""}`}
          >
            <PinIcon className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={`${thread.archived ? "Restore" : "Archive"} ${thread.title}`}
          data-tooltip={thread.archived ? "Restore from archive" : "Archive"}
          onClick={() => onUpdate(thread, { archived: !thread.archived })}
          className={rowActionClass}
        >
          <ArchiveIcon className="h-3.5 w-3.5" />
        </button>
        {thread.running ? null : (
          <button
            type="button"
            aria-label={`Delete ${thread.title}`}
            data-tooltip="Delete thread"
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
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="drag-region flex h-11 shrink-0 items-center gap-2 px-4 [.platform-darwin_&]:pl-20">
        <ProviderLogo id="flixa" className="h-4 w-4" />
        <span className="text-[13px] font-semibold tracking-tight">Flixa</span>
      </div>

      <div className="px-2 pb-1">
        <button
          type="button"
          onClick={props.onNewThread}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover"
        >
          <NewThreadIcon className="h-4 w-4 text-dim" />
          <span className="flex-1">New thread</span>
          {newThreadKeys ? (
            <kbd className="font-sans text-[11px] text-faint">{newThreadKeys}</kbd>
          ) : null}
        </button>
        <button
          type="button"
          onClick={props.onOpenPalette}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover"
        >
          <SearchIcon className="h-4 w-4 text-dim" />
          <span className="flex-1">Search</span>
          {paletteKeys ? (
            <kbd className="font-sans text-[11px] text-faint">{paletteKeys}</kbd>
          ) : null}
        </button>
      </div>

      <div className="flex items-center justify-between pt-3 pr-2 pb-1 pl-4">
        <span className="text-[11px] font-medium text-faint">Projects</span>
        <button
          type="button"
          onClick={props.onAddProject}
          aria-label="Add project"
          data-tooltip="Add project"
          className={rowActionClass}
        >
          <PlusIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      <nav className="scroll-stable min-h-0 flex-1 overflow-y-auto pb-3 pl-2">
        {sections.map((project) => {
          // Threads without a project: no folder to show, and nothing to remove.
          const builtIn = project.id === NO_PROJECT_ID;
          const listed = projectThreads(threads, project.id);
          const draftSelected = selection?.kind === "draft" && selection.projectId === project.id;
          const open = !collapsed.includes(project.id);
          const rename = () => props.onRenamingProject(project.id);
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
                        label: "New thread",
                        onSelect: () => props.onSelect({ kind: "draft", projectId: project.id }),
                      },
                      ...(builtIn
                        ? []
                        : [
                            { label: "Rename", onSelect: rename },
                            {
                              label: "Add folders…",
                              onSelect: () => props.onAddProjectFolders(project),
                            },
                          ]),
                      { label: "Open in editor", onSelect: () => props.onOpenProject(project) },
                      { label: "Open in terminal", onSelect: () => props.onOpenTerminal(project) },
                      ...(builtIn
                        ? []
                        : [
                            {
                              label: "Remove project",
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
                      builtIn
                        ? "Threads that are not tied to a project folder"
                        : `${projectFolders(project).join("\n")}\nDouble-click to rename; right-click for more`
                    }
                    className="flex h-8 w-full items-center gap-1.5 rounded-md pr-14 pl-1.5 text-left text-[13px] font-medium hover:bg-hover"
                  >
                    <ChevronRightIcon
                      className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
                    />
                    {builtIn ? (
                      <ChatIcon className="h-3.5 w-3.5 text-dim" />
                    ) : (
                      <FolderIcon className="h-3.5 w-3.5 text-dim" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  </button>
                  <div className="absolute top-1 right-1 flex opacity-0 group-focus-within/project:opacity-100 group-hover/project:opacity-100">
                    {builtIn ? null : (
                      <button
                        type="button"
                        data-tooltip="Remove project"
                        aria-label={`Remove ${project.name}`}
                        onClick={() => props.onRemoveProject(project)}
                        className={rowActionClass}
                      >
                        <XIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      data-tooltip="New thread"
                      aria-label={
                        builtIn ? "New thread without a project" : `New thread in ${project.name}`
                      }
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
                    <li className="flex h-8 items-center rounded-md bg-hover pr-2 pl-8 text-[13px]">
                      New thread
                    </li>
                  ) : null}
                  {listed.length === 0 && !draftSelected ? (
                    <li className="flex h-7 items-center pl-8 text-[12px] text-faint">
                      No threads yet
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
              className="flex h-8 w-full items-center gap-1.5 rounded-md pl-1.5 text-left text-[13px] text-dim hover:bg-hover hover:text-fg"
            >
              <ChevronRightIcon
                className={`h-3.5 w-3.5 text-faint transition-transform ${archiveOpen ? "rotate-90" : ""}`}
              />
              <ArchiveIcon className="h-3.5 w-3.5" />
              <span className="flex-1">Archived</span>
              <span className="pr-2 text-[11px] text-faint tabular-nums">{archived.length}</span>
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
        <button
          type="button"
          onClick={() => props.onSelect({ kind: "settings" })}
          aria-current={selection?.kind === "settings" ? "page" : undefined}
          className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] ${
            selection?.kind === "settings"
              ? "bg-hover text-fg"
              : "text-dim hover:bg-hover hover:text-fg"
          }`}
        >
          <SettingsIcon className="h-4 w-4" />
          Settings
        </button>
      </div>
    </aside>
  );
}
