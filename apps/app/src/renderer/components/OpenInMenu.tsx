import { useEffect, useRef, useState } from "react";
import {
  FILE_MANAGER_ID,
  TERMINAL_ID,
  projectFolders,
  type EditorInfo,
  type Project,
} from "../../shared/types";
import { api } from "../lib/api";
import { useMessages } from "../lib/i18n";
import { usePresence } from "../lib/use-presence";
import { useShortcut } from "../lib/keybindings";
import { terminalMessages } from "../messages/terminal";
import { CheckIcon, OpenIcon } from "./Icons";
import { iconButtonClass } from "./TopBar";

const FOLDERS_KEY = "flixa.openIn.folders";

function loadOpenFolders(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The folder of a project that "Open in" opens: the one picked last in the menu, while the
 * project still has it, else the main folder.
 */
export function openFolderOf(project: Project): string {
  const saved = loadOpenFolders()[project.id];
  return saved !== undefined && projectFolders(project).includes(saved) ? saved : project.path;
}

/** Remember the folder picked for a project; the main folder needs no entry. */
function rememberOpenFolder(project: Project, folder: string): void {
  const folders = loadOpenFolders();
  if (folder === project.path) {
    delete folders[project.id];
  } else {
    folders[project.id] = folder;
  }
  localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders));
}

/**
 * A short name for each folder: its last segment, with the one before it where two folders
 * share the last.
 */
export function folderLabels(folders: readonly string[]): string[] {
  const segments = folders.map((folder) => folder.split(/[\\/]+/).filter(Boolean));
  const last = segments.map((parts, index) => parts.at(-1) ?? folders[index] ?? "");
  return segments.map((parts, index) =>
    last.filter((name) => name === last[index]).length > 1 && parts.length > 1
      ? parts.slice(-2).join("/")
      : (last[index] ?? ""),
  );
}

/** Open the project in the editor used last (the file manager until one is picked). */
export async function openProjectInPreferred(project: Project): Promise<void> {
  const { preferredEditor } = await api.getSettings();
  await api.openProjectIn(project.id, preferredEditor || FILE_MANAGER_ID, openFolderOf(project));
}

/** Open the system's terminal in the project. */
export async function openProjectTerminal(project: Project): Promise<void> {
  await api.openProjectIn(project.id, TERMINAL_ID, openFolderOf(project));
}

const itemClass =
  "flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-ui-13 hover:bg-hover";

/**
 * Top-bar menu: open the project in the file manager, the terminal, or an editor found on
 * PATH. A project with several folders also lists them, to pick the one that is opened.
 */
export function OpenInMenu({
  project,
  onError,
}: {
  project: Project;
  onError: (error: unknown) => void;
}) {
  const t = useMessages(terminalMessages);
  const [open, setOpen] = useState(false);
  const openKeys = useShortcut("openProject");
  const terminalKeys = useShortcut("openTerminal");
  const { mounted, closing } = usePresence(open);
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [preferred, setPreferred] = useState(FILE_MANAGER_ID);
  // The folder picked here is kept in localStorage; this only draws the menu again.
  const [, setPicks] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const folders = projectFolders(project);
  const labels = folderLabels(folders);
  const folder = openFolderOf(project);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void Promise.all([api.listEditors(), api.getSettings()]).then(([list, settings]) => {
      if (!cancelled) {
        setEditors(list);
        setPreferred(settings.preferredEditor || FILE_MANAGER_ID);
      }
    }, onError);
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelled = true;
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, onError]);

  return (
    <div
      ref={rootRef}
      className="no-drag relative"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label={t("openProjectIn")}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tooltip={
          openKeys ? t("openProjectInLastUsed", { keys: openKeys }) : t("openProjectIn")
        }
        onClick={() => setOpen((value) => !value)}
        className={iconButtonClass}
      >
        <OpenIcon className="h-3.5 w-3.5" />
      </button>
      {mounted ? (
        <div
          role="menu"
          aria-label={t("openProjectInMenu")}
          inert={closing}
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop absolute top-full right-0 z-50 mt-1.5 w-56 origin-top-right rounded-xl border border-line bg-canvas p-1`}
        >
          {folders.length > 1 ? (
            <div
              role="group"
              aria-label={t("folderToOpen")}
              className="mb-1 border-b border-line pb-1"
            >
              <p className="px-2.5 pt-1.5 pb-1 text-ui-11 font-medium text-faint">{t("folder")}</p>
              {folders.map((path, index) => (
                <button
                  key={path}
                  type="button"
                  role="menuitemradio"
                  aria-checked={path === folder}
                  data-tooltip={path}
                  onClick={() => {
                    rememberOpenFolder(project, path);
                    setPicks((count) => count + 1);
                  }}
                  className={itemClass}
                >
                  <span className="min-w-0 flex-1 truncate">{labels[index]}</span>
                  {index === 0 ? (
                    <span className="text-ui-11 text-faint">{t("mainFolder")}</span>
                  ) : null}
                  <CheckIcon
                    className={`h-3.5 w-3.5 text-accent ${path === folder ? "" : "invisible"}`}
                  />
                </button>
              ))}
            </div>
          ) : null}
          {editors.map((editor, index) => (
            <div key={editor.id} className="flex flex-col">
              {/* Editors are set apart from the file manager and the terminal. */}
              {editor.kind === "editor" && index > 0 && editors[index - 1]?.kind !== "editor" ? (
                <div className="mx-1 my-1 border-t border-line" />
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void api.openProjectIn(project.id, editor.id, folder).catch(onError);
                }}
                className={itemClass}
              >
                <span className="min-w-0 flex-1 truncate">{editor.label}</span>
                {editor.kind === "terminal" && terminalKeys ? (
                  <kbd className="font-sans text-ui-11 text-faint">{terminalKeys}</kbd>
                ) : null}
                {editor.id === preferred ? <CheckIcon className="h-3.5 w-3.5 text-accent" /> : null}
              </button>
            </div>
          ))}
          {editors.length === 0 ? (
            <p className="px-2.5 py-2 text-ui-12 text-faint">{t("lookingForEditors")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
