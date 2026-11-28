import { useEffect, useRef, useState } from "react";
import type { EditorInfo } from "../../shared/types";
import { api } from "../lib/api";
import { usePresence } from "../lib/use-presence";
import { useShortcut } from "../lib/keybindings";
import { CheckIcon, OpenIcon } from "./Icons";
import { iconButtonClass } from "./TopBar";

export const FILE_MANAGER_ID = "file-manager";

/** Open the project in the editor used last (the file manager until one is picked). */
export async function openProjectInPreferred(projectId: string): Promise<void> {
  const { preferredEditor } = await api.getSettings();
  await api.openProjectIn(projectId, preferredEditor || FILE_MANAGER_ID);
}

/** Top-bar menu: open the project folder in the file manager or an editor found on PATH. */
export function OpenInMenu({
  projectId,
  onError,
}: {
  projectId: string;
  onError: (error: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const openKeys = useShortcut("openProject");
  const { mounted, closing } = usePresence(open);
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [preferred, setPreferred] = useState(FILE_MANAGER_ID);
  const rootRef = useRef<HTMLDivElement>(null);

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
        aria-label="Open project in…"
        aria-haspopup="menu"
        aria-expanded={open}
        data-tooltip={
          openKeys ? `Open project in… (${openKeys} opens the last one used)` : "Open project in…"
        }
        onClick={() => setOpen((value) => !value)}
        className={iconButtonClass}
      >
        <OpenIcon className="h-3.5 w-3.5" />
      </button>
      {mounted ? (
        <div
          role="menu"
          aria-label="Open project in"
          inert={closing}
          className={`${closing ? "pop-out" : "pop-in"} shadow-pop absolute top-full right-0 z-50 mt-1.5 w-52 origin-top-right rounded-xl border border-line bg-canvas p-1`}
        >
          {editors.map((editor) => (
            <button
              key={editor.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void api.openProjectIn(projectId, editor.id).catch(onError);
              }}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover"
            >
              <span className="min-w-0 flex-1 truncate">{editor.label}</span>
              {editor.id === preferred ? <CheckIcon className="h-3.5 w-3.5 text-accent" /> : null}
            </button>
          ))}
          {editors.length === 0 ? (
            <p className="px-2.5 py-2 text-[12px] text-faint">Looking for editors…</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
