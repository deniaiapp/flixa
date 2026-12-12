import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import {
  toolAwaitsUser,
  type AssistantMessage,
  type AssistantPart,
  type ChatMessage,
  type CompactionPart,
  type ImageAttachment,
  type ToolPart,
} from "../../shared/types";
import { api } from "../lib/api";
import { formatTokens } from "../lib/format";
import { useMessages } from "../lib/i18n";
import { MARKDOWN_PLUGINS } from "../lib/markdown";
import { answerParts, toggleAnswer } from "../lib/questions";
import { runActivity } from "../lib/run-status";
import { formatElapsed } from "../lib/time";
import { usePresence } from "../lib/use-presence";
import { SettingsContext, useProviderLabel } from "../lib/settings";
import { commonMessages } from "../messages/common";
import { diffMessages } from "../messages/diff";
import { transcriptMessages } from "../messages/transcript";
import { CopyButton } from "./CopyButton";
import { GitContext } from "./GitControls";
import {
  AlertIcon,
  ArrowDownIcon,
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  DiffIcon,
  RewindIcon,
  SpinnerIcon,
  XIcon,
} from "./Icons";

/** A code block with a copy button that appears on hover. */
function CodeBlock({ node: _node, ...props }: React.ComponentProps<"pre"> & { node?: unknown }) {
  const t = useMessages(transcriptMessages);
  const ref = useRef<HTMLPreElement>(null);
  return (
    <div className="group/code relative">
      <pre ref={ref} {...props} />
      <CopyButton
        label={t("copyCode")}
        getText={() => ref.current?.textContent ?? ""}
        className="absolute top-1.5 right-1.5 bg-raised opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100"
      />
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
  pre: CodeBlock,
  // A wide table scrolls on its own instead of stretching the message column.
  table: ({ node: _node, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props} />
    </div>
  ),
};

/** Shown next to a tool call that is not simply done: the key of each status' name. */
const STATUS_LABELS: Partial<Record<ToolPart["status"], keyof typeof transcriptMessages.en>> = {
  pending_approval: "statusNeedsApproval",
  running: "statusRunning",
  failed: "statusFailed",
  denied: "statusDenied",
};

function StatusIcon({ status }: { status: ToolPart["status"] }) {
  switch (status) {
    case "pending_approval":
      return <AlertIcon className="h-3.5 w-3.5 text-amber-500" />;
    case "running":
      return <SpinnerIcon className="h-3.5 w-3.5 text-accent" />;
    case "done":
      return <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />;
    case "failed":
      return <XIcon className="h-3.5 w-3.5 text-red-500" />;
    case "denied":
      return <BanIcon className="h-3.5 w-3.5 text-faint" />;
  }
}

/**
 * The agent's questions, under the tool call that asks them: the options of each as
 * buttons (one choice, or several where the question allows them), and a field for an
 * answer in the user's own words.
 */
function Questions({ questions }: { questions: NonNullable<ToolPart["questions"]> }) {
  const t = useMessages(transcriptMessages);
  const [chosen, setChosen] = useState<string[][]>(() => questions.items.map(() => []));
  const [written, setWritten] = useState<string[]>(() => questions.items.map(() => ""));
  const [responding, setResponding] = useState(false);
  const answers = questions.items.map((_question, index) =>
    answerParts(chosen[index] ?? [], written[index] ?? ""),
  );
  const respond = async (given: string[][] | null) => {
    setResponding(true);
    try {
      await api.respondQuestions(questions.id, given);
    } finally {
      setResponding(false);
    }
  };

  return (
    <div className="space-y-3 px-3 pb-3">
      {questions.items.map((question, index) => (
        <fieldset key={`${index}-${question.header}`} className="min-w-0 space-y-1.5">
          <legend className="text-ui-12 leading-relaxed">
            <span className="mr-2 rounded bg-hover px-1.5 py-0.5 text-ui-11 text-dim">
              {question.header}
            </span>
            {question.question}
          </legend>
          <div
            role={question.multiSelect ? "group" : "radiogroup"}
            aria-label={question.question}
            className="flex flex-col gap-1"
          >
            {question.options.map((option) => {
              const on = (chosen[index] ?? []).includes(option.label);
              return (
                <button
                  key={option.label}
                  type="button"
                  role={question.multiSelect ? "checkbox" : "radio"}
                  aria-checked={on}
                  disabled={responding}
                  onClick={() => {
                    setChosen((previous) =>
                      previous.map((labels, at) =>
                        at === index
                          ? toggleAnswer(labels, option.label, question.multiSelect)
                          : labels,
                      ),
                    );
                    // One answer to such a question: a choice takes the place of what was written.
                    if (!question.multiSelect) {
                      setWritten((previous) =>
                        previous.map((text, at) => (at === index ? "" : text)),
                      );
                    }
                  }}
                  className={`rounded-md border px-2.5 py-1.5 text-left text-ui-12 disabled:opacity-50 ${
                    on ? "border-accent bg-accent/10" : "border-line-strong hover:bg-hover"
                  }`}
                >
                  <span className="font-medium">{option.label}</span>
                  {option.description ? (
                    <span className="block text-dim">{option.description}</span>
                  ) : null}
                </button>
              );
            })}
            <input
              type="text"
              value={written[index] ?? ""}
              disabled={responding}
              aria-label={t("ownAnswerLabel", { question: question.question })}
              placeholder={t("ownAnswerPlaceholder")}
              onChange={(event) => {
                const text = event.target.value;
                setWritten((previous) => previous.map((old, at) => (at === index ? text : old)));
                if (!question.multiSelect && text.trim()) {
                  setChosen((previous) =>
                    previous.map((labels, at) => (at === index ? [] : labels)),
                  );
                }
              }}
              className="h-7 rounded-md border border-line-strong bg-canvas px-2 text-ui-12 outline-none focus:border-accent disabled:opacity-50"
            />
          </div>
        </fieldset>
      ))}
      <div className="touch-actions flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={responding}
          onClick={() => void respond(null)}
          className="h-7 rounded-md border border-line-strong px-3 text-ui-12 hover:bg-hover disabled:opacity-50"
        >
          {t("dismissQuestions")}
        </button>
        <button
          type="button"
          disabled={responding || !answers.every((answer) => answer.length > 0)}
          onClick={() => void respond(answers)}
          className="h-7 rounded-md bg-accent px-3 text-ui-12 font-medium text-white hover:bg-accent-strong disabled:opacity-50"
        >
          {t("answer")}
        </button>
      </div>
    </div>
  );
}

/**
 * A sub-agent's conversation, inside the call that started it: what it wrote, its
 * reasoning and its tool calls, as in a reply.
 */
function SubagentTranscript({ parts, live }: { parts: AssistantPart[]; live: boolean }) {
  const settings = useContext(SettingsContext);
  const lastIndex = parts.length - 1;
  return (
    <div className="flex flex-col gap-2.5 px-3 py-2.5">
      {groupParts(parts).map((block) => {
        if (block.kind === "tools") {
          return (
            <ToolGroup
              key={block.index}
              parts={block.parts}
              fold={
                settings.collapseToolCalls &&
                !live &&
                block.parts.every((part) => part.status === "done" && !toolAwaitsUser(part))
              }
            />
          );
        }
        if (block.part.type === "text") {
          return (
            <div key={block.index} className="markdown chat-text">
              <Markdown remarkPlugins={MARKDOWN_PLUGINS} components={MARKDOWN_COMPONENTS}>
                {block.part.text}
              </Markdown>
            </div>
          );
        }
        if (block.part.type === "reasoning" && settings.showReasoning) {
          return (
            <Reasoning
              key={block.index}
              text={block.part.text}
              live={live && block.index === lastIndex}
            />
          );
        }
        return null;
      })}
    </div>
  );
}

/** What a call was given, in full: the whole command, the task of a sub-agent. */
function ToolInput({ text }: { text: string }) {
  const t = useMessages(transcriptMessages);
  return (
    <div className="group/code relative">
      <pre className="code-text max-h-80 overflow-auto px-3 py-2.5 font-mono leading-relaxed whitespace-pre-wrap">
        {text}
      </pre>
      <CopyButton
        label={t("copyInput")}
        getText={() => text}
        className="absolute top-1.5 right-1.5 bg-raised opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100"
      />
    </div>
  );
}

function ToolRow({ part }: { part: ToolPart }) {
  const t = useMessages(transcriptMessages);
  const [open, setOpen] = useState(false);
  const [responding, setResponding] = useState(false);
  const respond = async (approved: boolean, remember = false) => {
    if (!part.approvalId) {
      return;
    }
    setResponding(true);
    try {
      await api.respondApproval(part.approvalId, approved, remember);
    } finally {
      setResponding(false);
    }
  };
  const hasOutput = Boolean(part.output?.trim());
  const transcript = part.transcript ?? [];
  // Opened, a row shows all there is of its call: its whole input, a sub-agent's
  // conversation, and its output.
  const canOpen = hasOutput || Boolean(part.input) || transcript.length > 0;
  // A call of the sub-agent's that waits for the user shows without being opened.
  const shown =
    canOpen && (open || transcript.some((inner) => inner.type === "tool" && toolAwaitsUser(inner)));
  const pending = part.status === "pending_approval";
  // While the model writes the call, nothing runs yet. Not "Writing": that reads as
  // writing a file, and a Write call would show "Write … Writing".
  const statusKey = part.questions
    ? "statusWaitingForYou"
    : part.writing && part.status === "running"
      ? "statusPreparing"
      : STATUS_LABELS[part.status];
  const statusLabel = statusKey ? t(statusKey) : null;

  return (
    <div className={pending || part.questions ? "bg-amber-500/8" : ""}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={!canOpen}
        aria-expanded={canOpen ? shown : undefined}
        className="group/tool flex h-9 w-full items-center gap-2.5 px-3 text-left enabled:hover:bg-hover/60"
      >
        <StatusIcon status={part.status} />
        <span className="min-w-0 flex-1 truncate font-mono text-ui-12">{part.title}</span>
        {statusLabel ? <span className="shrink-0 text-ui-11 text-faint">{statusLabel}</span> : null}
        {canOpen ? (
          <ChevronRightIcon
            className={`h-3.5 w-3.5 text-faint transition-transform ${shown ? "rotate-90" : ""}`}
          />
        ) : null}
      </button>
      {pending ? (
        <div className="touch-actions flex items-center gap-2 px-3 pb-2.5">
          <span className="min-w-0 flex-1 text-ui-12 text-dim">{part.note}</span>
          <button
            type="button"
            disabled={responding}
            onClick={() => void respond(false)}
            className="h-7 rounded-md border border-line-strong px-3 text-ui-12 hover:bg-hover disabled:opacity-50"
          >
            {t("deny")}
          </button>
          {part.canRemember ? (
            <button
              type="button"
              disabled={responding}
              onClick={() => void respond(true, true)}
              data-tooltip={t("alwaysAllowHint")}
              className="h-7 rounded-md border border-line-strong px-3 text-ui-12 hover:bg-hover disabled:opacity-50"
            >
              {t("alwaysAllow")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={responding}
            onClick={() => void respond(true)}
            className="h-7 rounded-md bg-accent px-3 text-ui-12 font-medium text-white hover:bg-accent-strong disabled:opacity-50"
          >
            {t("allow")}
          </button>
        </div>
      ) : null}
      {part.questions ? <Questions key={part.questions.id} questions={part.questions} /> : null}
      {part.status === "denied" && part.note ? (
        <p className="px-3 pb-2 pl-[2.375rem] text-ui-12 text-dim">{part.note}</p>
      ) : null}
      {shown ? (
        <div className="divide-y divide-line border-t border-line bg-canvas">
          {part.input ? <ToolInput text={part.input} /> : null}
          {transcript.length > 0 ? (
            <SubagentTranscript parts={transcript} live={part.status === "running"} />
          ) : null}
          {hasOutput ? (
            <pre className="code-text max-h-80 overflow-auto px-3 py-2.5 font-mono leading-relaxed whitespace-pre-wrap text-dim">
              {part.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Reasoning({ text, live }: { text: string; live: boolean }) {
  const t = useMessages(transcriptMessages);
  const tCommon = useMessages(commonMessages);
  const [open, setOpen] = useState(false);
  return (
    <div className="text-ui-13 text-dim">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-ml-1 flex h-6 items-center gap-1 rounded-md px-1 hover:text-fg"
      >
        <span className={live ? "shimmer" : ""}>{live ? tCommon("thinking") : t("thought")}</span>
        <ChevronRightIcon
          className={`h-3 w-3 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open ? (
        <p className="mt-1.5 border-l-2 border-line pl-3 leading-relaxed whitespace-pre-wrap">
          {text}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Where the earlier conversation was summarized: a line across the reply, since what the
 * model knows of everything above it is the summary from here on.
 */
function Compaction({ part }: { part: CompactionPart }) {
  const t = useMessages(transcriptMessages);
  const [open, setOpen] = useState(false);
  const { tokensBefore: before, tokensAfter: after } = part;
  const sizes =
    before !== undefined && after !== undefined
      ? t("tokensFromTo", { before: formatTokens(before), after: formatTokens(after) })
      : before !== undefined
        ? t("tokensFrom", { before: formatTokens(before) })
        : after !== undefined
          ? t("tokensTo", { after: formatTokens(after) })
          : null;
  const label =
    part.status === "running"
      ? t("summarizing")
      : part.status === "failed"
        ? t("summarizeFailed")
        : t("summarized");
  const summary = part.status === "done" ? part.summary?.trim() : undefined;
  const text = (
    <>
      <span className={part.status === "running" ? "shimmer" : ""}>{label}</span>
      {sizes && part.status !== "failed" ? <span className="text-faint"> · {sizes}</span> : null}
    </>
  );
  return (
    <div className="text-ui-12 text-dim">
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-line" />
        {summary ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="flex h-6 items-center gap-1 rounded-md px-1 hover:text-fg"
          >
            <span>{text}</span>
            <ChevronRightIcon
              className={`h-3 w-3 text-faint transition-transform ${open ? "rotate-90" : ""}`}
            />
          </button>
        ) : (
          <span className="flex h-6 items-center" role="status">
            {text}
          </span>
        )}
        <span className="h-px flex-1 bg-line" />
      </div>
      {part.status === "failed" && part.note ? (
        <p className="mt-1 text-center text-faint">{part.note}</p>
      ) : null}
      {open && summary ? (
        <p className="mt-1.5 border-l-2 border-line pl-3 text-ui-13 leading-relaxed whitespace-pre-wrap">
          {summary}
        </p>
      ) : null}
    </div>
  );
}

/** A run of tool calls. With `fold`, a finished run is one line that opens the list. */
function ToolGroup({ parts, fold }: { parts: ToolPart[]; fold: boolean }) {
  const t = useMessages(transcriptMessages);
  const [open, setOpen] = useState(false);
  const listClass =
    "divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised text-ui-13";
  if (!fold) {
    return (
      <div className={listClass}>
        {parts.map((part) => (
          <ToolRow key={part.callId} part={part} />
        ))}
      </div>
    );
  }
  return (
    <div className={listClass}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex h-9 w-full items-center gap-2.5 px-3 text-left hover:bg-hover/60"
      >
        <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />
        <span className="min-w-0 flex-1 truncate text-ui-12 text-dim">
          {t.plural("toolCalls", parts.length)}
        </span>
        <ChevronRightIcon
          className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open ? parts.map((part) => <ToolRow key={part.callId} part={part} />) : null}
    </div>
  );
}

type Block =
  | { kind: "part"; index: number; part: Exclude<AssistantPart, ToolPart> }
  | { kind: "tools"; index: number; parts: ToolPart[] };

/**
 * Consecutive tool calls share one list, like a work log. Reasoning with no text (threads
 * saved before empty thinking was dropped) is left out, so it neither shows as an empty
 * "Thought" nor splits a list of tool calls.
 */
function groupParts(parts: AssistantPart[]): Block[] {
  const blocks: Block[] = [];
  parts.forEach((part, index) => {
    const last = blocks.at(-1);
    if (part.type === "reasoning" && !part.text.trim()) {
      return;
    }
    if (part.type !== "tool") {
      blocks.push({ kind: "part", index, part });
    } else if (last?.kind === "tools") {
      last.parts.push(part);
    } else {
      blocks.push({ kind: "tools", index, parts: [part] });
    }
  });
  return blocks;
}

/** Attachments already read from disk, so scrolling and re-renders do not read them again. */
const attachmentUrls = new Map<string, Promise<string | null>>();

function loadAttachment(threadId: string, imageId: string): Promise<string | null> {
  const key = `${threadId}/${imageId}`;
  let url = attachmentUrls.get(key);
  if (!url) {
    url = api.readAttachment(threadId, imageId).catch(() => null);
    attachmentUrls.set(key, url);
  }
  return url;
}

/** One attached image; click to see it larger. */
function AttachedImage({ threadId, image }: { threadId: string; image: ImageAttachment }) {
  const t = useMessages(transcriptMessages);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [zoomed, setZoomed] = useState(false);
  const zoom = usePresence(zoomed);
  useEffect(() => {
    let cancelled = false;
    void loadAttachment(threadId, image.id).then((loaded) => {
      if (!cancelled) setUrl(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [threadId, image.id]);

  if (!url) {
    return (
      <span
        className="flex h-24 w-24 items-center justify-center rounded-xl border border-line bg-raised px-2 text-center text-ui-11 text-faint"
        data-tooltip={image.name}
      >
        {url === null ? t("imageNotFound") : ""}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        aria-label={t("viewImage", { name: image.name })}
        data-tooltip={image.name}
        onClick={() => setZoomed(true)}
        className="overflow-hidden rounded-xl border border-line"
      >
        <img src={url} alt={image.name} className="block max-h-44 max-w-64 object-cover" />
      </button>
      {zoom.mounted ? (
        <div
          role="dialog"
          aria-label={image.name}
          tabIndex={-1}
          inert={zoom.closing}
          ref={(element) => {
            if (!zoom.closing) element?.focus();
          }}
          onClick={() => setZoomed(false)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setZoomed(false);
          }}
          className={`${zoom.closing ? "fade-out" : "fade-in"} fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-10 outline-none`}
        >
          <img
            src={url}
            alt={image.name}
            className={`${zoom.closing ? "pop-out" : "pop-in"} max-h-full max-w-full rounded-lg`}
          />
        </div>
      ) : null}
    </>
  );
}

/** The reply's prose, without reasoning and tool output. */
function replyText(message: AssistantMessage): string {
  return message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The line under a reply in progress: a spinner, what the agent is doing, and how long the
 * turn has been going.
 */
function RunStatus({ message }: { message: AssistantMessage }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div role="status" className="flex items-center gap-2 self-start text-ui-13">
      <SpinnerIcon className="h-3.5 w-3.5 text-accent" />
      <span className="shimmer">{runActivity(message)}</span>
      {/* Not read out each second. */}
      <span aria-hidden="true" className="text-ui-12 text-faint tabular-nums">
        {formatElapsed(now - message.createdAt)}
      </span>
    </div>
  );
}

function AssistantBlock({ threadId, message }: { threadId: string; message: AssistantMessage }) {
  const live = message.status === "running";
  const lastIndex = message.parts.length - 1;
  const git = useContext(GitContext);
  const settings = useContext(SettingsContext);
  const providerLabel = useProviderLabel();
  const { before, after } = message.checkpoint ?? {};
  const changedFiles = git.turnChanges !== false && Boolean(before && after && before !== after);
  const t = useMessages(transcriptMessages);
  const tDiff = useMessages(diffMessages);
  // The line under a finished reply: who wrote it and, where shown, what it used.
  const facts = [
    ...(message.status === "cancelled" ? [t("stopped")] : []),
    providerLabel(message.provider, message.providerLabel),
    message.model,
    ...(settings.showUsage && message.usage?.inputTokens !== undefined
      ? [t("tokensIn", { tokens: formatTokens(message.usage.inputTokens) })]
      : []),
    ...(settings.showUsage && message.usage?.outputTokens !== undefined
      ? [t("tokensOut", { tokens: formatTokens(message.usage.outputTokens) })]
      : []),
    ...(settings.showUsage && message.usage?.costUsd !== undefined
      ? [`$${message.usage.costUsd.toFixed(4)}`]
      : []),
  ];
  return (
    <div className="flex flex-col gap-3">
      {groupParts(message.parts).map((block) => {
        if (block.kind === "tools") {
          return (
            <ToolGroup
              key={block.index}
              parts={block.parts}
              // Calls that failed, were denied, or are still going stay in view.
              fold={
                settings.collapseToolCalls &&
                !live &&
                block.parts.every((part) => part.status === "done")
              }
            />
          );
        }
        // A message the user added to the turn: shown where the agent read it.
        if (block.part.type === "steer") {
          return (
            <div key={block.index} className="flex flex-col items-end gap-1.5">
              {block.part.images?.length ? (
                <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
                  {block.part.images.map((image) => (
                    <AttachedImage key={image.id} threadId={threadId} image={image} />
                  ))}
                </div>
              ) : null}
              {block.part.text ? (
                <div className="chat-text max-w-[80%] rounded-2xl rounded-br-md border border-line bg-raised px-4 py-2.5 leading-relaxed whitespace-pre-wrap">
                  {block.part.text}
                </div>
              ) : null}
            </div>
          );
        }
        if (block.part.type === "compaction") {
          return <Compaction key={block.index} part={block.part} />;
        }
        if (block.part.type === "reasoning" && !settings.showReasoning) {
          // The line under a running reply says that the model is thinking.
          return null;
        }
        return block.part.type === "text" ? (
          <div key={block.index} className="markdown chat-text">
            <Markdown remarkPlugins={MARKDOWN_PLUGINS} components={MARKDOWN_COMPONENTS}>
              {block.part.text}
            </Markdown>
          </div>
        ) : (
          <Reasoning
            key={block.index}
            text={block.part.text}
            live={live && block.index === lastIndex}
          />
        );
      })}
      {live ? <RunStatus message={message} /> : null}
      {message.status === "failed" ? (
        <div className="flex gap-2.5 rounded-xl border border-red-500/30 bg-red-500/8 px-3.5 py-2.5 text-ui-13 text-red-600 dark:text-red-400">
          <AlertIcon className="mt-0.5 h-4 w-4" />
          <span className="min-w-0 whitespace-pre-wrap">{message.error ?? t("runFailed")}</span>
        </div>
      ) : null}
      {!live ? (
        <div className="flex items-center gap-1.5">
          {replyText(message) ? (
            <CopyButton
              label={t("copyReply")}
              getText={() => replyText(message)}
              className="-ml-1"
            />
          ) : null}
          <span
            className="text-ui-11 text-faint"
            data-tooltip={
              message.usage?.inputTokens === undefined || !settings.showUsage
                ? undefined
                : t("usageHint")
            }
          >
            {facts.join(" · ")}
          </span>
          {changedFiles ? (
            <button
              type="button"
              onClick={() => git.showTurn(message.id)}
              data-tooltip={t("showTurnChanges")}
              className="flex h-6 items-center gap-1 rounded-md px-1.5 text-ui-11 text-dim hover:bg-hover hover:text-fg"
            >
              <DiffIcon className="h-3 w-3" />
              {tDiff("panel")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function MessageList({
  threadId,
  messages,
  onRewind,
}: {
  threadId: string;
  messages: ChatMessage[];
  /** Rewind the thread to a user message. Left out while a run is in progress. */
  onRewind?: (messageId: string) => void;
}) {
  const t = useMessages(transcriptMessages);
  const endRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  // Before paint, so a thread opens at its end instead of showing its start for a frame.
  useLayoutEffect(() => {
    if (stickRef.current) {
      endRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        onScroll={(event) => {
          const element = event.currentTarget;
          const near = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
          stickRef.current = near;
          setAtBottom(near);
        }}
        className="scroll-centered min-h-0 flex-1 overflow-y-auto"
      >
        <div className="centered-column flex flex-col gap-6 pt-6 pb-8 [--column-width:var(--chat-width)]">
          {messages.map((message) =>
            message.role === "user" ? (
              <div key={message.id} className="group/user flex flex-col items-end gap-1.5">
                {message.images?.length ? (
                  <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
                    {message.images.map((image) => (
                      <AttachedImage key={image.id} threadId={threadId} image={image} />
                    ))}
                  </div>
                ) : null}
                {message.text || onRewind ? (
                  <div className="flex w-full items-end justify-end gap-1">
                    {onRewind ? (
                      <button
                        type="button"
                        aria-label={t("rewindTo")}
                        data-tooltip={t("rewindToHint")}
                        onClick={() => onRewind(message.id)}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-faint opacity-0 group-focus-within/user:opacity-100 group-hover/user:opacity-100 hover:bg-hover hover:text-fg"
                      >
                        <RewindIcon className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                    {message.text ? (
                      <CopyButton
                        label={t("copyMessage")}
                        getText={() => message.text}
                        className="opacity-0 group-focus-within/user:opacity-100 group-hover/user:opacity-100"
                      />
                    ) : null}
                    {message.text ? (
                      <div className="max-w-[80%] rounded-2xl rounded-br-md border border-line bg-raised px-4 py-2.5 leading-relaxed whitespace-pre-wrap">
                        {message.text}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <AssistantBlock key={message.id} threadId={threadId} message={message} />
            ),
          )}
          <div ref={endRef} />
        </div>
      </div>
      {atBottom ? null : (
        <button
          type="button"
          aria-label={t("scrollToLatest")}
          data-tooltip={t("scrollToBottom")}
          onClick={() => {
            stickRef.current = true;
            endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
          }}
          className="shadow-pop absolute bottom-3 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-canvas text-dim hover:text-fg"
        >
          <ArrowDownIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
