import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { NewImage } from "../../shared/types";
import { api } from "../lib/api";
import { IMAGE_TYPES, MAX_IMAGES, readImages, type PendingImage } from "../lib/images";
import { useMessages } from "../lib/i18n";
import { applyMention, findMention } from "../lib/mentions";
import { applySlash, findSlash, matchCommands, slashName, type SlashCommand } from "../lib/slash";
import { useLastValue, usePresence } from "../lib/use-presence";
import { IS_MAC, MOD_KEY } from "../lib/platform";
import { NO_HISTORY, stepHistory } from "../lib/prompt-history";
import { SettingsContext } from "../lib/settings";
import { composerMessages } from "../messages/composer";
import { ArrowUpIcon, FileIcon, PaperclipIcon, StopIcon, XIcon } from "./Icons";

interface ComposerProps {
  running: boolean;
  disabled?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  onSend: (text: string, images: NewImage[]) => Promise<void>;
  onStop?: () => void;
  /** Unsent text is kept under this key (per thread or project) across views and restarts. */
  draftKey?: string;
  /** Earlier prompts, oldest first, for the Up and Down arrows. */
  history?: readonly string[];
  /** Allow sending while a run is in progress; the message waits its turn. */
  queueWhileRunning?: boolean;
  /** The project whose files `@` searches. Without it, `@` is plain text. */
  projectId?: string;
  /** The thread whose worktree `@` searches instead of the project's folder. */
  worktreeThreadId?: string;
  /** What a `/` at the start of the message offers. Without them, it is plain text. */
  commands?: readonly SlashCommand[];
  /** Shown above the text box (queued follow-ups). */
  above?: ReactNode;
  /** Controls shown under the text box (model, approval). */
  children?: ReactNode;
}

/** The text box grows with its content up to this height, then scrolls. */
const MAX_TEXT_HEIGHT = 260;

function draftStorageKey(key: string): string {
  return `flixa.draft.${key}`;
}

function loadDraft(key: string | undefined): string {
  return key ? (localStorage.getItem(draftStorageKey(key)) ?? "") : "";
}

function saveDraft(key: string | undefined, text: string): void {
  if (!key) {
    return;
  }
  if (text) {
    localStorage.setItem(draftStorageKey(key), text);
  } else {
    localStorage.removeItem(draftStorageKey(key));
  }
}

/** Files matching the `@query` being typed; null while there is no mention. */
function useFileMatches(
  projectId: string | undefined,
  query: string | null,
  threadId: string | undefined,
): string[] | null {
  const [matches, setMatches] = useState<string[]>([]);
  useEffect(() => {
    if (!projectId || query === null) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      api.searchFiles(projectId, query, threadId).then(
        (files) => {
          if (!cancelled) setMatches(files);
        },
        () => {
          if (!cancelled) setMatches([]);
        },
      );
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, query, threadId]);
  // The previous list stays up while the next one loads, so the menu does not flicker.
  return !projectId || query === null ? null : matches;
}

export function Composer(props: ComposerProps) {
  const t = useMessages(composerMessages);
  const [text, setText] = useState(() => loadDraft(props.draftKey));
  const [caret, setCaret] = useState(text.length);
  const [sending, setSending] = useState(false);
  const [cursor, setCursor] = useState(NO_HISTORY);
  const [images, setImages] = useState<PendingImage[]>([]);
  const [imageNote, setImageNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Position of the `@` whose menu was closed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);
  /** The command menu was closed with Escape; typing opens it again. */
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  /** Where to put the caret after the next render (inserting a mention). */
  const nextCaret = useRef<number | null>(null);

  const { sendShortcut } = useContext(SettingsContext);
  const sendKeys = sendShortcut === "enter" ? "Enter" : `${MOD_KEY}+Enter`;
  const queueing = props.running && props.queueWhileRunning === true;
  const hasContent = text.trim().length > 0 || images.length > 0;
  const canSend = (!props.running || queueing) && !props.disabled && !sending && hasContent;

  const found = props.projectId ? findMention(text, caret) : null;
  const mention = found && found.start !== dismissed ? found : null;
  const matches = useFileMatches(
    props.projectId,
    mention ? mention.query : null,
    props.worktreeThreadId,
  );
  const menuOpen = mention !== null && matches !== null && matches.length > 0;
  const menu = usePresence(menuOpen);
  // The list as it was, while it plays its way out.
  const shownMatches = useLastValue(menuOpen ? matches : null) ?? [];
  const slash = props.commands?.length && !slashDismissed ? findSlash(text, caret) : null;
  const slashMatches = slash ? matchCommands(props.commands ?? [], slash.query) : [];
  const slashOpen = slashMatches.length > 0;
  const slashMenu = usePresence(slashOpen);
  const shownCommands = useLastValue(slashOpen ? slashMatches : null) ?? [];
  const activeIndex = Math.min(
    active,
    Math.max(0, (slashOpen ? slashMatches.length : (matches?.length ?? 1)) - 1),
  );

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_TEXT_HEIGHT)}px`;
    if (nextCaret.current !== null) {
      element.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = null;
    }
  }, [text]);

  useEffect(() => {
    // A prompt recalled from the history is not a draft until it is edited.
    saveDraft(props.draftKey, cursor.index === null ? text : cursor.draft);
  }, [props.draftKey, text, cursor]);

  useEffect(() => {
    menuRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, menuOpen, slashOpen]);

  const send = async () => {
    if (!canSend) {
      return;
    }
    setSending(true);
    try {
      await props.onSend(
        text,
        images.map(({ name, mediaType, dataBase64 }) => ({ name, mediaType, dataBase64 })),
      );
      // Cleared here too: sending the first message unmounts this box before its effect runs.
      saveDraft(props.draftKey, "");
      setText("");
      setImages([]);
      setImageNote(null);
      setCursor(NO_HISTORY);
    } finally {
      setSending(false);
    }
  };

  const addFiles = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    const result = await readImages(files, MAX_IMAGES - images.length);
    setImages((current) => [...current, ...result.images].slice(0, MAX_IMAGES));
    setImageNote(result.note);
    textRef.current?.focus();
  };

  const pickMention = (path: string | undefined) => {
    if (!mention || !path) {
      return;
    }
    const next = applyMention(text, mention, path);
    nextCaret.current = next.caret;
    setText(next.text);
    setCaret(next.caret);
    setCursor(NO_HISTORY);
    setActive(0);
    textRef.current?.focus();
  };

  /** Run one of the app's commands, or write an agent's out for its arguments. */
  const pickCommand = (command: SlashCommand | undefined) => {
    if (!command) {
      return;
    }
    setActive(0);
    setCursor(NO_HISTORY);
    if (command.run) {
      setText("");
      setCaret(0);
      command.run();
      return;
    }
    const next = applySlash(text, command.name);
    nextCaret.current = next.caret;
    setText(next.text);
    setCaret(next.caret);
    textRef.current?.focus();
  };

  /** Up on the first line and Down on the last step through earlier prompts. */
  const browseHistory = (direction: 1 | -1): boolean => {
    const element = textRef.current;
    if (!element || !props.history?.length || element.selectionStart !== element.selectionEnd) {
      return false;
    }
    const position = element.selectionStart;
    const onEdgeLine =
      direction === -1
        ? !text.slice(0, position).includes("\n")
        : !text.slice(position).includes("\n");
    // Outside the history, Up only starts it from an empty box, so editing is not hijacked.
    if (!onEdgeLine || (cursor.index === null && text !== "")) {
      return false;
    }
    const next = stepHistory(props.history, cursor, text, direction);
    if (!next) {
      return false;
    }
    setCursor(next.cursor);
    setText(next.text);
    return true;
  };

  return (
    <div className="mx-auto w-full max-w-(--chat-width) px-6 pb-5">
      {props.above}
      <div
        onClick={(event) => {
          if (event.target === event.currentTarget) textRef.current?.focus();
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          setDragging(false);
          if (event.dataTransfer.files.length > 0) {
            event.preventDefault();
            void addFiles([...event.dataTransfer.files]);
          }
        }}
        className={`shadow-card relative rounded-2xl border bg-raised transition-colors focus-within:border-line-strong ${
          dragging ? "border-accent" : "border-line"
        }`}
      >
        {menu.mounted ? (
          <div
            ref={menuRef}
            role="listbox"
            aria-label={t("files")}
            inert={menu.closing}
            className={`${menu.closing ? "pop-out" : "pop-in"} shadow-pop absolute bottom-full left-2 z-40 mb-1.5 max-h-64 w-[min(34rem,calc(100%-1rem))] origin-bottom-left overflow-y-auto rounded-xl border border-line bg-canvas p-1`}
          >
            {shownMatches.map((path, index) => {
              const slash = path.lastIndexOf("/");
              return (
                <div
                  key={path}
                  role="option"
                  aria-selected={index === activeIndex}
                  data-active={index === activeIndex}
                  onPointerMove={() => setActive(index)}
                  // Keep the caret in the text box while picking with the mouse.
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => pickMention(path)}
                  className={`flex h-8 items-center gap-2 rounded-lg px-2.5 text-ui-13 ${
                    index === activeIndex ? "bg-hover" : ""
                  }`}
                >
                  <FileIcon className="h-3.5 w-3.5 text-faint" />
                  <span className="shrink-0 truncate">{path.slice(slash + 1)}</span>
                  <span className="min-w-0 flex-1 truncate text-ui-11.5 text-faint">
                    {slash === -1 ? "" : path.slice(0, slash)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        {slashMenu.mounted ? (
          <div
            ref={menuRef}
            role="listbox"
            aria-label={t("commands")}
            inert={slashMenu.closing}
            className={`${slashMenu.closing ? "pop-out" : "pop-in"} shadow-pop absolute bottom-full left-2 z-40 mb-1.5 max-h-64 w-[min(34rem,calc(100%-1rem))] origin-bottom-left overflow-y-auto rounded-xl border border-line bg-canvas p-1`}
          >
            {shownCommands.map((command, index) => (
              <div
                key={command.name}
                role="option"
                aria-selected={index === activeIndex}
                data-active={index === activeIndex}
                onPointerMove={() => setActive(index)}
                // Keep the caret in the text box while picking with the mouse.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pickCommand(command)}
                className={`flex h-8 items-center gap-2 rounded-lg px-2.5 text-ui-13 ${
                  index === activeIndex ? "bg-hover" : ""
                }`}
              >
                <span className="shrink-0 font-mono text-ui-12">/{command.name}</span>
                {command.argumentHint ? (
                  <span className="max-w-40 shrink-0 truncate font-mono text-ui-11.5 text-faint">
                    {command.argumentHint}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-ui-12 text-dim">
                  {command.description}
                </span>
                {command.shortcut ? (
                  <kbd className="shrink-0 font-sans text-ui-11 text-faint">{command.shortcut}</kbd>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {images.length > 0 ? (
          <ul aria-label={t("attachedImages")} className="flex flex-wrap gap-2 px-3 pt-3">
            {images.map((image) => (
              <li key={image.id} className="group/image relative">
                <img
                  src={`data:${image.mediaType};base64,${image.dataBase64}`}
                  alt={image.name}
                  data-tooltip={image.name}
                  className="h-14 w-14 rounded-lg border border-line object-cover"
                />
                <button
                  type="button"
                  aria-label={t("removeImage", { name: image.name })}
                  data-tooltip={t("remove")}
                  onClick={() =>
                    setImages((current) => current.filter(({ id }) => id !== image.id))
                  }
                  className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-canvas text-dim opacity-0 group-focus-within/image:opacity-100 group-hover/image:opacity-100 hover:text-fg"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {imageNote ? <p className="px-4 pt-2 text-ui-12 text-amber-500">{imageNote}</p> : null}

        <textarea
          ref={textRef}
          value={text}
          autoFocus={props.autoFocus}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setCursor(NO_HISTORY);
            setDismissed(null);
            setSlashDismissed(false);
            setActive(0);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            const files = [...event.clipboardData.files].filter((file) =>
              file.type.startsWith("image/"),
            );
            if (files.length > 0) {
              event.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }
            if (slashOpen) {
              const command = slashMatches[activeIndex];
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((activeIndex + step + slashMatches.length) % slashMatches.length);
                return;
              }
              // An agent's command already written out in full is sent, not picked again.
              const written = command && !command.run && slashName(text) === command.name;
              if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !written)) {
                event.preventDefault();
                pickCommand(command);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setSlashDismissed(true);
                return;
              }
            }
            if (menuOpen) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setActive((activeIndex + step + matches.length) % matches.length);
                return;
              }
              if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
                event.preventDefault();
                pickMention(matches[activeIndex]);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDismissed(mention.start);
                return;
              }
            }
            const modifier = IS_MAC ? event.metaKey : event.ctrlKey;
            if (event.key === "Enter" && (sendShortcut === "enter" ? !event.shiftKey : modifier)) {
              event.preventDefault();
              void send();
            } else if (
              (event.key === "ArrowUp" || event.key === "ArrowDown") &&
              !event.shiftKey &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              browseHistory(event.key === "ArrowUp" ? -1 : 1)
            ) {
              event.preventDefault();
            }
          }}
          rows={2}
          placeholder={props.placeholder ?? t("placeholder")}
          className="chat-text block w-full resize-none bg-transparent px-4 pt-3.5 pb-2 leading-relaxed placeholder:text-faint"
        />
        <div className="flex items-end gap-2 px-2 pb-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              accept={IMAGE_TYPES.join(",")}
              onChange={(event) => {
                void addFiles([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              aria-label={t("attachImages")}
              data-tooltip={t("attachImagesHint")}
              disabled={images.length >= MAX_IMAGES}
              onClick={() => fileRef.current?.click()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg disabled:opacity-40"
            >
              <PaperclipIcon className="h-3.5 w-3.5" />
            </button>
            {props.children}
          </div>
          {props.running ? (
            <button
              type="button"
              onClick={props.onStop}
              aria-label={t("stop")}
              data-tooltip={t("stop")}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-fg text-canvas hover:opacity-85"
            >
              <StopIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}
          {!props.running || (queueing && hasContent) ? (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!canSend}
              aria-label={queueing ? t("queueMessage") : t("send")}
              data-tooltip={
                queueing ? t("queueHint", { keys: sendKeys }) : t("sendHint", { keys: sendKeys })
              }
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-strong disabled:bg-hover disabled:text-faint"
            >
              <ArrowUpIcon />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
