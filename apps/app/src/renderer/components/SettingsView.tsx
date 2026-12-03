import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AppInfo } from "../../shared/ipc";
import {
  ACP_PRESET_IDS,
  API_PROVIDER_IDS,
  BUILTIN_PROVIDER_LABELS,
  CHAT_WIDTHS,
  COMPACT_SIZES,
  DEFAULT_OPENAI_COMPATIBLE_URL,
  MAX_EXTRA_PROVIDERS,
  MAX_PROVIDER_NAME_LENGTH,
  SEND_SHORTCUTS,
  UI_SCALES,
  baseProviderId,
  effortKey,
  isAcpPresetId,
  isApiProviderId,
  isBuiltinProviderId,
  isRepeatableProviderId,
  nextExtraProviderId,
  type AccountPlan,
  type AcpAgentConfig,
  type AcpPresetId,
  type ApiProviderId,
  type BuiltinProviderId,
  type ChatWidth,
  type EditorInfo,
  type ExternalToolId,
  type ExternalToolStatus,
  type ExtraProvider,
  type ExtraProviderId,
  type ProviderId,
  type ProviderNames,
  type RepeatableProviderId,
  type ProviderStatus,
  type SendShortcut,
  type Settings,
} from "../../shared/types";
import { api, describeError } from "../lib/api";
import { splitArgs } from "../lib/args";
import { formatEnv, parseEnv } from "../lib/env";
import { formatTokens } from "../lib/format";
import { shortcutSuffix, useShortcut } from "../lib/keybindings";
import { MOD_KEY } from "../lib/platform";
import {
  isSettingsTabId,
  nextSettingsTab,
  SETTINGS_TABS,
  type SettingsTabId,
} from "../lib/settings";
import { usePresence } from "../lib/use-presence";
import { ApprovalSelect, ModelSelect, useModels } from "./Controls";
import { EffortSelect } from "./EffortSelect";
import {
  AlertIcon,
  BranchIcon,
  ChatIcon,
  InfoIcon,
  KeyboardIcon,
  PlugIcon,
  PlusIcon,
  ScaleIcon,
  SettingsIcon,
} from "./Icons";
import { ConfirmDialog } from "./ConfirmDialog";
import { InstallAgent } from "./InstallAgent";
import { KeybindingsPanel } from "./KeybindingsPanel";
import { LicensesPanel, loadLicenses } from "./LicensesPanel";
import { Picker } from "./Picker";
import { ProviderLogo } from "./ProviderLogo";
import { TopBar } from "./TopBar";
import { UpdateCheckRow } from "./UpdateCheckRow";
import { describeUsage, UsageBar, UsageLegend, useFlixaUsage } from "./UsageMeter";

const TAB_KEY = "flixa.settings.tab";

/** One icon per tab; the record's type makes a new tab without one a compile error. */
const TAB_ICONS: Record<SettingsTabId, (props: { className?: string }) => ReactNode> = {
  general: SettingsIcon,
  chat: ChatIcon,
  keyboard: KeyboardIcon,
  git: BranchIcon,
  providers: PlugIcon,
  licenses: ScaleIcon,
  about: InfoIcon,
};

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-[13px] hover:bg-hover disabled:opacity-50";
const primaryClass =
  "h-8 shrink-0 rounded-lg bg-accent px-3 text-[13px] font-medium text-white hover:bg-accent-strong disabled:opacity-50";
const inputClass =
  "h-8 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 text-[13px] placeholder:text-faint focus:border-line-strong";

const THEMES: Array<{ value: Settings["theme"]; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const SEND_LABELS: Record<SendShortcut, string> = {
  enter: "Enter",
  "mod-enter": `${MOD_KEY}+Enter`,
};

const WIDTH_LABELS: Record<ChatWidth, string> = {
  narrow: "Narrow",
  normal: "Normal",
  wide: "Wide",
};

function StatusBadge({ status }: { status: ProviderStatus | undefined }) {
  if (!status) {
    return null;
  }
  const ready = status.state === "ready";
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] ${
        ready
          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
      }`}
    >
      {ready ? "Ready" : status.state === "signed_out" ? "Not set up" : "Unavailable"}
    </span>
  );
}

function Section(props: {
  title: string;
  status?: ProviderStatus;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-raised p-5">
      <div className="mb-1.5 flex items-center gap-2">
        <h2 className="text-[14px] font-semibold">{props.title}</h2>
        <StatusBadge status={props.status} />
      </div>
      {props.description ? (
        <p className="mb-3 text-[13px] leading-relaxed text-dim">{props.description}</p>
      ) : null}
      {props.status?.detail ? (
        <p className="mb-3 text-[12px] text-dim">{props.status.detail}</p>
      ) : null}
      <div className="flex flex-col gap-3 text-[13px]">{props.children}</div>
    </section>
  );
}

/** One setting: its name and an explanation on the left, its control on the right. */
function Row(props: { label: string; hint?: ReactNode; labelId?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="min-w-0">
        <span id={props.labelId} className="block">
          {props.label}
        </span>
        {props.hint ? (
          <span className="mt-0.5 block text-[12px] leading-snug text-dim">{props.hint}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center">{props.children}</span>
    </div>
  );
}

function Toggle(props: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Row label={props.label} hint={props.hint} labelId={id}>
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-labelledby={id}
        disabled={props.disabled}
        onClick={() => props.onChange(!props.checked)}
        className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-50 ${
          props.checked ? "bg-accent" : "bg-line-strong"
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
            props.checked ? "translate-x-4" : ""
          }`}
        />
      </button>
    </Row>
  );
}

/** A short list of choices shown side by side. */
function Choice<T extends string | number>(props: {
  label: string;
  hint?: ReactNode;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <Row label={props.label} hint={props.hint} labelId={id}>
      <div
        role="radiogroup"
        aria-labelledby={id}
        className="flex rounded-lg border border-line bg-canvas p-0.5"
      >
        {props.options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={props.value === option.value}
            onClick={() => props.onChange(option.value)}
            className={`h-7 rounded-md px-3 text-[12px] ${
              props.value === option.value
                ? "bg-hover font-medium text-fg"
                : "text-dim hover:text-fg"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </Row>
  );
}

function PathForm(props: { value: string; placeholder: string; onSave: (value: string) => void }) {
  const [value, setValue] = useState(props.value);
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave(value.trim());
      }}
    >
      <input
        placeholder={props.placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className={inputClass}
      />
      <button type="submit" className={buttonClass}>
        Save
      </button>
    </form>
  );
}

/**
 * The environment variables of an agent's process, as `NAME=value` lines. They are read
 * from and saved to the main process, which keeps them encrypted like the API keys.
 */
function EnvEditor(props: {
  provider: ProviderId;
  /** A variable worth knowing about, shown while the box is empty. */
  example: string;
  /** What else the user should know about this agent's variables. */
  note?: string;
  onError: (error: unknown) => void;
}) {
  const { provider, onError } = props;
  const id = useId();
  /** What is saved, and what the box holds; both null until the saved ones are read. */
  const [saved, setSaved] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getProviderEnv(provider).then((env) => {
      if (!cancelled) {
        setSaved(formatEnv(env));
        setText(formatEnv(env));
      }
    }, onError);
    return () => {
      cancelled = true;
    };
  }, [provider, onError]);

  const value = text ?? "";
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseEnv(value);
        if ("error" in parsed) {
          setProblem(parsed.error);
          return;
        }
        setProblem(null);
        api.setProviderEnv(provider, parsed.env).then(() => {
          setSaved(formatEnv(parsed.env));
          setText(formatEnv(parsed.env));
        }, onError);
      }}
    >
      <label htmlFor={id} className="min-w-0">
        <span className="block">Environment variables</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-dim">
          One NAME=value per line, set for the processes this provider starts, over the app's own
          environment. Encrypted with your system keychain. Saving ends the provider's running
          sessions. {props.note}
        </span>
      </label>
      <div className="flex items-start gap-2">
        <textarea
          id={id}
          spellCheck={false}
          autoComplete="off"
          rows={Math.min(10, Math.max(2, value.split("\n").length))}
          placeholder={props.example}
          value={value}
          disabled={text === null}
          onChange={(event) => {
            setText(event.target.value);
            setProblem(null);
          }}
          className="min-w-0 flex-1 resize-y rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-[12px] leading-relaxed placeholder:text-faint focus:border-line-strong"
        />
        <button type="submit" className={buttonClass} disabled={text === null || text === saved}>
          Save
        </button>
      </div>
      {problem ? <p className="text-[12px] text-red-600 dark:text-red-400">{problem}</p> : null}
    </form>
  );
}

/** Codex, or a Codex added again: its sign-in, executable, and environment variables. */
function CodexSection(props: {
  provider: ProviderId;
  title: string;
  status: ProviderStatus | undefined;
  path: string;
  onPath: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const { provider, status, onError } = props;
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section
      title={props.title}
      status={status}
      description="Runs OpenAI's Codex CLI with its own sign-in: your ChatGPT plan or an OpenAI API key. Codex's usage analytics and feedback uploads are turned off for sessions started here."
    >
      <div className="flex flex-wrap gap-2">
        {status?.state === "ready" ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void api.signOutCodex(provider).catch(onError)}
          >
            Sign out of Codex
          </button>
        ) : status?.state === "signed_out" ? (
          <button
            type="button"
            className={primaryClass}
            disabled={login.waiting}
            onClick={() => {
              setLogin({ waiting: true, error: null });
              api.startCodexLogin(provider).then(
                (result) => setLogin({ waiting: false, error: result.ok ? null : result.error }),
                (error: unknown) => setLogin({ waiting: false, error: describeError(error) }),
              );
            }}
          >
            {login.waiting ? "Waiting for the browser…" : "Sign in with ChatGPT"}
          </button>
        ) : null}
      </div>
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder="Path to codex (empty = auto-detect)"
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example="CODEX_HOME=/path/to/another/.codex"
        note="CODEX_HOME points Codex at another folder for its sign-in and configuration."
        onError={onError}
      />
    </Section>
  );
}

/**
 * Antigravity, or an Antigravity added again: its sign-in, executable, and environment
 * variables.
 */
function AntigravitySection(props: {
  provider: ProviderId;
  title: string;
  status: ProviderStatus | undefined;
  path: string;
  onPath: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const { provider, status, onError } = props;
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section
      title={props.title}
      status={status}
      description="Runs Google Antigravity through its CLI (agy acp) with its own sign-in: your Google account, or a Gemini API key in its environment. Antigravity's telemetry is turned off for sessions started here. It lists its Gemini models; pick one and a thinking level under the message box."
    >
      <div
        role="note"
        className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-[13px]"
      >
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <p className="leading-relaxed">
          Google can suspend a Google account whose Antigravity sign-in is used from software other
          than its own. Google staff have said that an app like this one, where you write every
          message yourself, may use agy acp, but its terms do not say so, and Flixa App cannot
          promise how Google will treat your account. A Gemini API key (GEMINI_API_KEY below) signs
          Antigravity in without your Google account.
        </p>
      </div>
      {status?.state === "signed_out" ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primaryClass}
            disabled={login.waiting}
            onClick={() => {
              setLogin({ waiting: true, error: null });
              api.startAgentLogin(provider).then(
                (result) => setLogin({ waiting: false, error: result.ok ? null : result.error }),
                (error: unknown) => setLogin({ waiting: false, error: describeError(error) }),
              );
            }}
          >
            {login.waiting ? "Waiting for the browser…" : "Sign in with Google"}
          </button>
        </div>
      ) : null}
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder="Path to agy (empty = auto-detect)"
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example="GEMINI_API_KEY=your-key"
        note="GEMINI_API_KEY signs Antigravity in with a Gemini API key instead of a Google account."
        onError={onError}
      />
    </Section>
  );
}

const EXTERNAL_TOOL_LABELS: Readonly<Record<ExternalToolId, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/**
 * Claude Code, Codex and OpenCode, pointed at Flixa with this app's sign-in or taken off
 * it again: what `flixa claude-code`, `flixa codex` and `flixa opencode` do in a terminal.
 */
function ExternalToolsSection(props: {
  /** Signed in to Flixa: there is a key to give the tools. */
  signedIn: boolean;
  /** Changes when a provider's state may have. */
  version: unknown;
}) {
  const [tools, setTools] = useState<ExternalToolStatus[]>([]);
  const [busy, setBusy] = useState<ExternalToolId | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.externalTools().then(
      (next) => {
        if (!cancelled) setTools(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [props.version]);

  const change = (tool: ExternalToolId, connect: boolean) => {
    setBusy(tool);
    setProblem(null);
    (connect ? api.connectExternalTool(tool) : api.disconnectExternalTool(tool))
      .then(setTools, (error: unknown) => setProblem(describeError(error)))
      .finally(() => setBusy(null));
  };

  return (
    <Section
      title="Use Flixa in other tools"
      description="Point Claude Code, Codex or OpenCode at Flixa with this sign-in, so they run on your Deni AI plan in a terminal too. Flixa's address and key are written into the tool's own settings in place of the provider it uses now; each file that is replaced is kept beside it as a .bak copy."
    >
      {tools.map(({ tool, connected, files }) => (
        <Row
          key={tool}
          label={EXTERNAL_TOOL_LABELS[tool]}
          hint={
            <>
              {connected ? "Set up: it sends its requests to Flixa. " : "Not set up. "}
              <span className="break-all">{files.join(", ")}</span>
            </>
          }
        >
          {connected ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy !== null}
              onClick={() => change(tool, false)}
            >
              Remove
            </button>
          ) : (
            <button
              type="button"
              className={buttonClass}
              disabled={busy !== null || !props.signedIn}
              onClick={() => change(tool, true)}
            >
              {busy === tool ? "Setting up…" : "Set up"}
            </button>
          )}
        </Row>
      ))}
      {props.signedIn ? null : (
        <p className="text-[12px] text-dim">Sign in above to set a tool up.</p>
      )}
      {problem ? <p className="text-red-600 dark:text-red-400">{problem}</p> : null}
    </Section>
  );
}

/** What Settings says about each agent built in through its ACP server. */
const ACP_PRESET_COPY: Readonly<
  Record<
    AcpPresetId,
    {
      description: string;
      /** The program whose path can be set. */
      program: string;
      envExample: string;
      envNote: string;
      /** The button of a sign-in the app can start; without one the agent's own command does it. */
      signIn?: string;
    }
  >
> = {
  opencode: {
    description:
      "Runs OpenCode through its ACP server (opencode acp), with the providers and sign-ins you set up in OpenCode. It lists its models; pick one under the message box.",
    program: "opencode",
    envExample: "ANTHROPIC_API_KEY=your-key",
    envNote:
      "OpenCode reads a provider's API key from its environment, beside the sign-ins of opencode auth login.",
  },
  grok: {
    description:
      "Runs xAI's Grok Build through its ACP server (grok agent stdio) with its own sign-in: your Grok account, or an xAI API key in its environment. Grok Build's usage metrics, analytics and crash reports are turned off for sessions started here.",
    program: "grok",
    envExample: "XAI_API_KEY=your-key",
    envNote: "XAI_API_KEY signs Grok Build in with an xAI API key instead of a Grok account.",
    signIn: "Sign in with Grok",
  },
  pi: {
    description:
      "Runs Pi through pi-acp, its ACP adapter, with the providers and keys you set up in Pi. Pi does not ask before it runs a tool, so a thread's approval mode does not apply to it. Pi's install ping and version check are turned off for sessions started here.",
    program: "pi-acp",
    envExample: "PI_ACP_PI_COMMAND=/path/to/pi",
    envNote: "PI_ACP_PI_COMMAND tells the adapter where Pi is when it is not on PATH.",
  },
};

/**
 * OpenCode, Grok Build or Pi, or one of them added again: its sign-in, executable, and
 * environment variables.
 */
function AcpPresetSection(props: {
  preset: AcpPresetId;
  provider: ProviderId;
  title: string;
  status: ProviderStatus | undefined;
  path: string;
  onPath: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const { provider, status, onError } = props;
  const copy = ACP_PRESET_COPY[props.preset];
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section title={props.title} status={status} description={copy.description}>
      {copy.signIn && status?.state === "signed_out" ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primaryClass}
            disabled={login.waiting}
            onClick={() => {
              setLogin({ waiting: true, error: null });
              api.startAgentLogin(provider).then(
                (result) => setLogin({ waiting: false, error: result.ok ? null : result.error }),
                (error: unknown) => setLogin({ waiting: false, error: describeError(error) }),
              );
            }}
          >
            {login.waiting ? "Waiting for the browser…" : copy.signIn}
          </button>
        </div>
      ) : null}
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder={`Path to ${copy.program} (empty = auto-detect)`}
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example={copy.envExample}
        note={copy.envNote}
        onError={onError}
      />
    </Section>
  );
}

/** Claude Code, or a Claude Code added again: its executable and environment variables. */
function ClaudeCodeSection(props: {
  provider: ProviderId;
  title: string;
  status: ProviderStatus | undefined;
  path: string;
  onPath: (path: string) => void;
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onError: (error: unknown) => void;
}) {
  /** The warning shown before Flixa's tools are turned on. */
  const [warning, setWarning] = useState(false);
  return (
    <Section
      title={props.title}
      status={props.status}
      description="Runs Claude Code with its own sign-in. Claude Code's telemetry and error reporting are turned off for sessions started here, unless you allow telemetry below."
    >
      <InstallAgent
        provider={props.provider}
        label="Claude Code"
        status={props.status}
        onError={props.onError}
      />
      <PathForm
        value={props.path}
        placeholder="Path to claude (empty = auto-detect)"
        onSave={props.onPath}
      />
      <EnvEditor
        provider={props.provider}
        example="CLAUDE_CONFIG_DIR=/path/to/another/.claude"
        note="CLAUDE_CONFIG_DIR points Claude Code at another folder for its sign-in and settings. The telemetry switches below stay as they are set here."
        onError={props.onError}
      />
      <Choice
        label="Tools and rules"
        hint="Claude Code's own tools and settings, or Flixa's tools and approval rules on your Claude Code sign-in. Flixa's may put your Claude account at risk."
        value={props.settings.claudeCodeHarness}
        options={[
          { value: "claude-code", label: "Claude Code's" },
          { value: "flixa", label: "Flixa's" },
        ]}
        onChange={(claudeCodeHarness) => {
          // Flixa's is turned on only past a warning; going back needs none.
          if (claudeCodeHarness === "flixa") {
            setWarning(true);
          } else {
            props.onSettings({ claudeCodeHarness });
          }
        }}
      />
      {warning ? (
        <ConfirmDialog
          title="Use Flixa's tools with Claude Code?"
          confirmLabel="Use Flixa's tools"
          onClose={() => setWarning(false)}
          onConfirm={() => props.onSettings({ claudeCodeHarness: "flixa" })}
        >
          <span className="block">
            Your Claude account may be restricted or suspended for this. Anthropic does not let
            other apps offer Claude subscription sign-in or its usage limits for agents of their
            own, including ones built on the Claude Agent SDK, and says it may enforce that without
            notice. With Flixa's tools, a session is Flixa's agent running on your Claude Code
            sign-in.
          </span>
          <span className="mt-2 block">
            Flixa App has no approval from Anthropic for this. To use Claude models with Flixa's
            tools at no such risk, add an Anthropic API key under Providers instead.
          </span>
        </ConfirmDialog>
      ) : null}
      <Toggle
        label="Allow Claude Code telemetry"
        hint="Off by default, and one setting for every Claude Code provider. With it on, Claude Code may send its own usage data and other non-essential traffic to Anthropic, and lists its older models too. Error reporting stays off. Flixa App itself still collects nothing."
        checked={props.settings.claudeCodeTelemetry}
        onChange={(claudeCodeTelemetry) => props.onSettings({ claudeCodeTelemetry })}
      />
    </Section>
  );
}

const API_NOTE =
  "API-key providers run Flixa's own tools and approval rules with the model you pick. Keys are encrypted with your system keychain.";

const API_DESCRIPTIONS: Record<ApiProviderId, string> = {
  anthropic: "Claude models with your Anthropic API key. Sent only to api.anthropic.com.",
  openai:
    "OpenAI models with your API key (billed to the API, not ChatGPT). Sent only to api.openai.com.",
  google:
    "Gemini models with your Google AI Studio key. Sent only to generativelanguage.googleapis.com.",
  openrouter: "Hundreds of models through one OpenRouter key. Sent only to openrouter.ai.",
  "openai-compatible":
    "Any server with an OpenAI-style API: Ollama, LM Studio, vLLM, Groq, DeepSeek, and more. The key is optional.",
};

function ApiKeySection(props: {
  /** The provider the key is saved for: a built-in one, or one added again. */
  provider: ApiProviderId | ExtraProviderId;
  /** The API it calls. */
  base: ApiProviderId;
  title: string;
  status: ProviderStatus | undefined;
  /** OpenAI-compatible: the server's URL. */
  baseUrl: string;
  onBaseUrl: (url: string) => void;
  onError: (error: unknown) => void;
}) {
  const [key, setKey] = useState("");
  const { provider } = props;
  const compatible = props.base === "openai-compatible";
  const hasKey = props.status?.state === "ready" && !compatible;
  return (
    <Section
      title={props.title}
      status={props.status?.state === "signed_out" ? { state: "signed_out" } : props.status}
      description={API_DESCRIPTIONS[props.base]}
    >
      {compatible ? (
        <PathForm
          // The URL arrives a moment after the page when the provider was just added.
          key={props.baseUrl}
          value={props.baseUrl}
          placeholder={DEFAULT_OPENAI_COMPATIBLE_URL}
          onSave={props.onBaseUrl}
        />
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          api.setApiKey(provider, key).then(() => setKey(""), props.onError);
        }}
      >
        <input
          type="password"
          autoComplete="off"
          placeholder={hasKey ? "Replace key" : compatible ? "API key (optional)" : "API key"}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          className={inputClass}
        />
        <button type="submit" className={primaryClass} disabled={!key.trim()}>
          Save
        </button>
        {hasKey || compatible ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void api.clearApiKey(provider).catch(props.onError)}
          >
            Remove key
          </button>
        ) : null}
      </form>
    </Section>
  );
}

function AcpAgents(props: {
  agents: AcpAgentConfig[];
  statuses: Partial<Record<ProviderId, ProviderStatus>>;
  onChange: (agents: AcpAgentConfig[]) => void;
  onError: (error: unknown) => void;
}) {
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  /** The agent whose environment variables are open. */
  const [envOf, setEnvOf] = useState<string | null>(null);
  /** The agent whose name is being changed, and the name as typed so far. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  const add = () => {
    const base =
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "agent";
    let id = base;
    for (let n = 2; props.agents.some((agent) => agent.id === id); n += 1) {
      id = `${base}-${n}`;
    }
    props.onChange([
      ...props.agents,
      { id, name: name.trim(), command: command.trim(), args: splitArgs(args) },
    ]);
    setName("");
    setCommand("");
    setArgs("");
  };

  return (
    <Section
      title="ACP agents"
      description="Add any agent that speaks the Agent Client Protocol over stdio, such as Gemini CLI in its ACP mode. The agent signs in and runs tools on its own; file reads and writes it asks the app for stay inside the project."
    >
      {props.agents.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {props.agents.map((agent) => (
            <li
              key={agent.id}
              className="flex flex-col gap-3 rounded-lg border border-line bg-canvas px-3 py-2"
            >
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {renaming?.id === agent.id ? (
                      <form
                        className="flex min-w-0 flex-1 gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const next = renaming.name.trim();
                          if (next) {
                            props.onChange(
                              props.agents.map((item) =>
                                item.id === agent.id ? { ...item, name: next } : item,
                              ),
                            );
                          }
                          setRenaming(null);
                        }}
                      >
                        <input
                          autoFocus
                          aria-label="Name"
                          maxLength={MAX_PROVIDER_NAME_LENGTH}
                          value={renaming.name}
                          onChange={(event) =>
                            setRenaming({ id: agent.id, name: event.target.value })
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                              setRenaming(null);
                            }
                          }}
                          className={inputClass}
                        />
                        <button type="submit" className={buttonClass}>
                          Save
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="font-medium">{agent.name}</span>
                        <StatusBadge status={props.statuses[`acp:${agent.id}`]} />
                      </>
                    )}
                  </div>
                  <code className="block truncate font-mono text-[12px] text-dim">
                    {[agent.command, ...agent.args].join(" ")}
                  </code>
                </div>
                {renaming?.id === agent.id ? null : (
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => setRenaming({ id: agent.id, name: agent.name })}
                  >
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  className={buttonClass}
                  aria-expanded={envOf === agent.id}
                  onClick={() => setEnvOf(envOf === agent.id ? null : agent.id)}
                >
                  Environment
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() =>
                    props.onChange(props.agents.filter((item) => item.id !== agent.id))
                  }
                >
                  Remove
                </button>
              </div>
              {envOf === agent.id ? (
                <div className="border-t border-line pt-3 pb-1">
                  <EnvEditor
                    provider={`acp:${agent.id}`}
                    example="NAME=value"
                    onError={props.onError}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <input
          aria-label="Agent name"
          placeholder="Name (e.g. Gemini CLI)"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <input
          aria-label="Agent command"
          placeholder="Command (e.g. gemini)"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <input
          aria-label="Agent arguments"
          placeholder="Arguments"
          value={args}
          onChange={(event) => setArgs(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <button type="submit" className={buttonClass} disabled={!name.trim() || !command.trim()}>
          Add agent
        </button>
      </form>
    </Section>
  );
}

const PROVIDER_TAB_KEY = "flixa.settings.provider";

type ProviderTabId =
  | "flixa"
  | "codex"
  | "claude-code"
  | "antigravity"
  | AcpPresetId
  | "acp"
  | ApiProviderId
  | ExtraProviderId;

interface ProviderTab {
  id: ProviderTabId;
  label: string;
  group: string;
  /** Set on a provider added again: the built-in one it repeats. */
  base?: RepeatableProviderId;
}

/** The pages every installation has: one per built-in provider, and one for added agents. */
const PROVIDER_TABS: readonly ProviderTab[] = [
  { id: "flixa", label: "Deni AI Flixa", group: "Deni AI" },
  { id: "codex", label: "Codex", group: "Agents on this computer" },
  { id: "claude-code", label: "Claude Code", group: "Agents on this computer" },
  { id: "antigravity", label: "Antigravity", group: "Agents on this computer" },
  ...ACP_PRESET_IDS.map((id) => ({
    id,
    label: BUILTIN_PROVIDER_LABELS[id],
    group: "Agents on this computer",
  })),
  { id: "acp", label: "ACP agents", group: "Agents on this computer" },
  ...API_PROVIDER_IDS.map((id) => ({
    id,
    label: BUILTIN_PROVIDER_LABELS[id],
    group: "API keys",
  })),
];

/**
 * The pages of the Providers tab, under the names the user gave the providers: each provider
 * added again comes after the one it repeats.
 */
function providerTabs(extras: readonly ExtraProvider[], names: ProviderNames): ProviderTab[] {
  return PROVIDER_TABS.flatMap((tab) => [
    isBuiltinProviderId(tab.id) ? { ...tab, label: names[tab.id] || tab.label } : tab,
    ...extras.flatMap((extra): ProviderTab[] => {
      const base = baseProviderId(extra.id);
      return base === tab.id && isRepeatableProviderId(base)
        ? [{ id: extra.id, label: extra.name, group: tab.group, base }]
        : [];
    }),
  ]);
}

function isApiTab(tab: ProviderTabId): tab is ApiProviderId {
  return API_PROVIDER_IDS.includes(tab as ApiProviderId);
}

function loadProviderTab(): ProviderTabId {
  // A page that is no longer there (a removed provider) shows as the first one.
  return (localStorage.getItem(PROVIDER_TAB_KEY) as ProviderTabId | null) ?? "flixa";
}

/**
 * Statuses from the last time Settings was open, shown until fresh ones arrive, so the
 * list of providers does not fill in one by one.
 */
let lastStatuses: Partial<Record<ProviderId, ProviderStatus>> = {};

/**
 * The providers in use, and a + button for the rest. A provider is listed once it is set
 * up (signed in, has a key, has agents) and not turned off; the others wait in the + menu,
 * so the list is as long as what you actually use.
 */
function ProviderTabs(props: {
  tabs: readonly ProviderTab[];
  value: ProviderTabId;
  statuses: Partial<Record<ProviderId, ProviderStatus>>;
  /** How many ACP agents are added, shown on their page's tab. */
  agentCount: number;
  defaultProvider: ProviderId;
  /** Providers turned off; they wait in the + menu. */
  hidden: readonly ProviderId[];
  onChange: (value: ProviderTabId) => void;
  /** A provider was picked from the + menu. */
  onAdd: (value: ProviderTabId) => void;
  /** "Another …" was picked from the + menu: add the provider again. */
  onAddAgain: (base: RepeatableProviderId) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  const addMenu = usePresence(adding);

  const inUse = ({ id: tab, base }: ProviderTab) =>
    tab === "flixa" ||
    // One the user added stays listed until they remove it.
    base !== undefined ||
    // The page in view stays listed while it is being set up.
    tab === props.value ||
    tab === props.defaultProvider ||
    (tab === "acp"
      ? props.agentCount > 0
      : props.statuses[tab]?.state === "ready" && !props.hidden.includes(tab));
  const listed = props.tabs.filter(inUse);
  const addable = props.tabs.filter((tab) => !inUse(tab));
  // A provider in use can be added again, for another account or setup. Never Flixa.
  const repeatable = listed.flatMap((tab) =>
    isRepeatableProviderId(tab.id) &&
    props.tabs.filter((other) => other.base === tab.id).length < MAX_EXTRA_PROVIDERS
      ? [{ base: tab.id, label: tab.label }]
      : [],
  );

  useEffect(() => {
    if (!adding) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!addRef.current?.contains(event.target as Node)) {
        setAdding(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [adding]);

  return (
    // Stays in view while a long page scrolls.
    <div className="sticky top-6 flex w-44 shrink-0 flex-col rounded-xl border border-line bg-raised p-1.5">
      <div
        ref={ref}
        role="tablist"
        aria-label="Providers"
        aria-orientation="vertical"
        onKeyDown={(event) => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step === 0) {
            return;
          }
          event.preventDefault();
          const index = listed.findIndex((tab) => tab.id === props.value);
          const next = listed[(index + step + listed.length) % listed.length];
          if (next) {
            props.onChange(next.id);
            ref.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
          }
        }}
        className="flex flex-col gap-0.5"
      >
        {listed.map((tab, index) => {
          const selected = tab.id === props.value;
          const status = tab.id === "acp" ? undefined : props.statuses[tab.id];
          const heading = tab.group !== listed[index - 1]?.group ? tab.group : null;
          return (
            <div key={tab.id} className="flex flex-col">
              {heading ? (
                <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-faint">{heading}</div>
              ) : null}
              <button
                type="button"
                role="tab"
                data-tab={tab.id}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => props.onChange(tab.id)}
                className={`flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] ${
                  selected
                    ? "bg-hover font-medium text-fg"
                    : "text-dim hover:bg-hover/60 hover:text-fg"
                }`}
              >
                <ProviderLogo id={tab.id} />
                <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                {tab.id === "acp" && props.agentCount > 0 ? (
                  <span className="text-[11px] text-faint tabular-nums">{props.agentCount}</span>
                ) : null}
                {status ? (
                  <span
                    data-tooltip={status.state === "ready" ? "Ready" : "Not set up"}
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      status.state === "ready" ? "bg-emerald-500" : "bg-line-strong"
                    }`}
                  />
                ) : null}
              </button>
            </div>
          );
        })}
      </div>

      {addable.length > 0 || repeatable.length > 0 ? (
        <div ref={addRef} className="relative mt-1.5 border-t border-line pt-1.5">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={adding}
            onClick={() => setAdding((open) => !open)}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover/60 hover:text-fg ${
              adding ? "bg-hover/60 text-fg" : "text-dim"
            }`}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            Add provider
          </button>
          {addMenu.mounted ? (
            <div
              role="menu"
              aria-label="Add provider"
              inert={addMenu.closing}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setAdding(false);
                }
              }}
              className={`${addMenu.closing ? "pop-out" : "pop-in"} shadow-pop absolute top-full left-0 z-40 mt-1.5 flex max-h-[60vh] w-56 origin-top-left flex-col overflow-y-auto rounded-xl border border-line bg-canvas p-1`}
            >
              {addable.map((tab, index) => {
                const heading = tab.group !== addable[index - 1]?.group ? tab.group : null;
                return (
                  <div key={tab.id} className="flex flex-col">
                    {heading ? (
                      <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-faint">
                        {heading}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      autoFocus={index === 0}
                      onClick={() => {
                        setAdding(false);
                        props.onAdd(tab.id);
                      }}
                      className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover"
                    >
                      <ProviderLogo id={tab.id} />
                      {tab.id === "acp" ? "ACP agent" : tab.label}
                    </button>
                  </div>
                );
              })}
              {repeatable.length > 0 ? (
                <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-faint">
                  Another account or setup
                </div>
              ) : null}
              {repeatable.map((item, index) => (
                <button
                  key={item.base}
                  type="button"
                  role="menuitem"
                  autoFocus={addable.length === 0 && index === 0}
                  onClick={() => {
                    setAdding(false);
                    props.onAddAgain(item.base);
                  }}
                  className="flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover focus-visible:bg-hover"
                >
                  <ProviderLogo id={item.base} />
                  <span className="min-w-0 truncate">Another {item.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What a new thread with this provider starts with: the model, and its effort. */
function ProviderDefaults(props: {
  provider: ProviderId;
  label: string;
  settings: Settings;
  /** Change to reload the models, e.g. after signing in. */
  version: unknown;
  /** The Deni AI account's plan, when known. */
  plan?: AccountPlan;
  /** API-key providers: let the user say whether the model takes a reasoning effort. */
  reasoningToggle?: boolean;
  onSettings: (patch: Partial<Settings>) => void;
}) {
  const { provider, settings } = props;
  const { models, loading } = useModels(provider, props.version);
  const saved = settings.defaultModels[provider];
  // The same rule as a new thread: the saved model while the list still has it, else the first.
  const model =
    saved && (loading || models.some((option) => option.id === saved))
      ? saved
      : (models[0]?.id ?? saved ?? "");
  const option = models.find((candidate) => candidate.id === model);
  const key = effortKey(provider, model);
  const isDefault = settings.defaultProvider === provider;
  const shown = isDefault || !settings.hiddenProviders.includes(provider);
  const show = (
    <Toggle
      label="Show in the model menu"
      hint={
        isDefault
          ? "The provider new threads start with is always shown."
          : "Turn off to leave this provider out of the model menu of a new thread. Threads that already use it keep working."
      }
      checked={shown}
      disabled={isDefault}
      onChange={(next) =>
        props.onSettings({
          hiddenProviders: next
            ? settings.hiddenProviders.filter((id) => id !== provider)
            : [...settings.hiddenProviders, provider],
        })
      }
    />
  );
  if (!shown) {
    return (
      <Section title="New threads" description="This provider is turned off for new threads.">
        {show}
      </Section>
    );
  }
  return (
    <Section
      title="New threads"
      description="What a new thread starts with. Each can still be changed when you write the first message."
    >
      {show}
      <Row
        label={`Start new threads with ${props.label}`}
        hint={isDefault ? "New threads open with this provider." : undefined}
      >
        {isDefault ? (
          <span className="text-[12px] text-dim">Default</span>
        ) : (
          <button
            type="button"
            className={buttonClass}
            onClick={() => props.onSettings({ defaultProvider: provider })}
          >
            Make default
          </button>
        )}
      </Row>
      <Row label="Model" hint="The model picked when a new thread opens.">
        <ModelSelect
          models={models}
          loading={loading}
          value={model}
          plan={props.plan}
          onChange={(next) =>
            props.onSettings({ defaultModels: { ...settings.defaultModels, [provider]: next } })
          }
        />
      </Row>
      {props.reasoningToggle && option ? (
        <Toggle
          label={`${option.label} takes a reasoning effort`}
          hint="Set from the provider's model list and the model's name. Turn it on for a model that reasons, or off if the model rejects an effort."
          checked={Boolean(option.efforts?.length)}
          onChange={(reasons) =>
            props.onSettings({ reasoningModels: { ...settings.reasoningModels, [key]: reasons } })
          }
        />
      ) : null}
      {option?.efforts?.length ? (
        <Row label="Effort" hint="How hard this model thinks, from faster to smarter.">
          <EffortSelect
            model={option}
            value={settings.defaultEfforts[key]}
            onChange={(next) => {
              const defaultEfforts = { ...settings.defaultEfforts };
              if (next) {
                defaultEfforts[key] = next;
              } else {
                delete defaultEfforts[key];
              }
              props.onSettings({ defaultEfforts });
            }}
          />
        </Row>
      ) : null}
    </Section>
  );
}

/**
 * The page of a built-in provider added again: the same controls as the first one's page,
 * with its own name, sign-in or key, executable, and environment variables.
 */
function ExtraProviderPage(props: {
  extra: ExtraProvider;
  status: ProviderStatus | undefined;
  settings: Settings;
  version: unknown;
  onSettings: (patch: Partial<Settings>) => void;
  onChange: (extra: ExtraProvider) => void;
  onRemove: () => void;
  onError: (error: unknown) => void;
}) {
  const { extra, status, settings, onError } = props;
  const base = baseProviderId(extra.id);
  const [name, setName] = useState(extra.name);
  return (
    <>
      {base === "codex" ? (
        <CodexSection
          provider={extra.id}
          title={extra.name}
          status={status}
          path={extra.path}
          onPath={(path) => props.onChange({ ...extra, path })}
          onError={onError}
        />
      ) : null}
      {base === "claude-code" ? (
        <ClaudeCodeSection
          provider={extra.id}
          title={extra.name}
          status={status}
          path={extra.path}
          onPath={(path) => props.onChange({ ...extra, path })}
          settings={settings}
          onSettings={props.onSettings}
          onError={onError}
        />
      ) : null}
      {base === "antigravity" ? (
        <AntigravitySection
          provider={extra.id}
          title={extra.name}
          status={status}
          path={extra.path}
          onPath={(path) => props.onChange({ ...extra, path })}
          onError={onError}
        />
      ) : null}
      {isAcpPresetId(base) ? (
        <AcpPresetSection
          preset={base}
          provider={extra.id}
          title={extra.name}
          status={status}
          path={extra.path}
          onPath={(path) => props.onChange({ ...extra, path })}
          onError={onError}
        />
      ) : null}
      {isApiProviderId(base) ? (
        <ApiKeySection
          provider={extra.id}
          base={base}
          title={extra.name}
          status={status}
          baseUrl={extra.baseUrl}
          onBaseUrl={(baseUrl) => props.onChange({ ...extra, baseUrl })}
          onError={onError}
        />
      ) : null}
      <ProviderDefaults
        provider={extra.id}
        label={extra.name}
        settings={settings}
        version={props.version}
        reasoningToggle={isApiProviderId(base)}
        onSettings={props.onSettings}
      />
      <Section
        title="This provider"
        description={`Added beside ${base ? settings.providerNames[base] || BUILTIN_PROVIDER_LABELS[base] : "the first one"}, and set up on its own: nothing here changes the first one.`}
      >
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) {
              props.onChange({ ...extra, name: name.trim() });
            }
          }}
        >
          <input
            aria-label="Name"
            placeholder="Name"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
          <button
            type="submit"
            className={buttonClass}
            disabled={!name.trim() || name.trim() === extra.name}
          >
            Rename
          </button>
        </form>
        <Row
          label="Remove this provider"
          hint="Its key and environment variables are deleted. Threads that use it stay, and can be continued with another provider."
        >
          <button type="button" className={buttonClass} onClick={props.onRemove}>
            Remove
          </button>
        </Row>
      </Section>
      {isApiProviderId(base) ? (
        <p className="px-1 text-[12px] leading-relaxed text-dim">{API_NOTE}</p>
      ) : null}
    </>
  );
}

/** The name of a built-in provider: the user's own, or back to the one it came with. */
function ProviderNameSection(props: {
  /** The name the provider came with. */
  label: string;
  /** The user's name for it; empty when it has none. */
  name: string;
  onChange: (name: string) => void;
}) {
  const [name, setName] = useState(props.name);
  const next = name.trim();
  return (
    <Section
      title="Name"
      description="What this provider is called in the model menu, in threads, and under replies. Nothing else changes."
    >
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          props.onChange(next === props.label ? "" : next);
        }}
      >
        <input
          aria-label="Name"
          placeholder={props.label}
          maxLength={MAX_PROVIDER_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={inputClass}
        />
        <button type="submit" className={buttonClass} disabled={next === props.name}>
          Rename
        </button>
        {props.name ? (
          <button
            type="button"
            className={buttonClass}
            data-tooltip={`Call it ${props.label} again`}
            onClick={() => {
              setName("");
              props.onChange("");
            }}
          >
            Reset
          </button>
        ) : null}
      </form>
    </Section>
  );
}

function TabIcon({ id, selected }: { id: SettingsTabId; selected: boolean }) {
  const Icon = TAB_ICONS[id];
  return <Icon className={`h-3.5 w-3.5 ${selected ? "text-accent" : ""}`} />;
}

function loadTab(): SettingsTabId {
  const saved = localStorage.getItem(TAB_KEY);
  // API keys used to have a tab of their own; they are pages of Providers now.
  return isSettingsTabId(saved) ? saved : saved === "api-keys" ? "providers" : "general";
}

export function SettingsView(props: {
  settings: Settings;
  /** Bumped when a provider's sign-in or configuration changes. */
  providersVersion: number;
  onSettingsChange: (settings: Settings) => void;
  onError: (error: unknown) => void;
}) {
  const { settings, providersVersion, onSettingsChange, onError } = props;
  const [tab, setTab] = useState<SettingsTabId>(loadTab);
  const [statuses, setStatuses] = useState(lastStatuses);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [flixaLogin, setFlixaLogin] = useState<
    | { state: "idle" }
    | { state: "waiting"; code?: string; url?: string }
    | { state: "error"; message: string }
  >({ state: "idle" });
  const tabsRef = useRef<HTMLDivElement>(null);

  const refresh = useCallback(() => {
    api.listProviders().then((providers) => {
      for (const provider of providers) {
        api.providerStatus(provider.id).then(
          (status) => {
            lastStatuses = { ...lastStatuses, [provider.id]: status };
            setStatuses((previous) => ({ ...previous, [provider.id]: status }));
          },
          () => undefined,
        );
      }
    }, onError);
  }, [onError]);

  useEffect(() => {
    refresh();
  }, [refresh, providersVersion]);

  useEffect(() => {
    api.appInfo().then(setInfo, onError);
    api.listEditors().then(setEditors, () => undefined);
    // Read ahead, so the Licenses tab opens with its content instead of a loading line.
    loadLicenses().catch(() => undefined);
    return api.onFlixaLogin((event) => {
      if (event.type === "code") {
        setFlixaLogin({ state: "waiting", code: event.userCode, url: event.verificationUrl });
        void api.openExternal(event.verificationUrl).catch(() => undefined);
      } else if (event.ok) {
        setFlixaLogin({ state: "idle" });
      } else {
        setFlixaLogin({ state: "error", message: event.message });
      }
    });
  }, [onError]);

  const updateSettings = (patch: Partial<Settings>) => {
    api.updateSettings(patch).then(onSettingsChange, onError);
  };

  const tabs = providerTabs(settings.extraProviders, settings.providerNames);
  /** A built-in provider under the name the user gave it. */
  const nameOf = (id: BuiltinProviderId) =>
    settings.providerNames[id] || BUILTIN_PROVIDER_LABELS[id];
  const nameSection = (id: BuiltinProviderId) => (
    <ProviderNameSection
      key={id}
      label={BUILTIN_PROVIDER_LABELS[id]}
      name={settings.providerNames[id] ?? ""}
      onChange={(name) =>
        updateSettings({ providerNames: { ...settings.providerNames, [id]: name } })
      }
    />
  );
  const [savedProviderTab, setProviderTab] = useState<ProviderTabId>(loadProviderTab);
  const providerTab = tabs.some((item) => item.id === savedProviderTab)
    ? savedProviderTab
    : "flixa";
  /** The provider added again whose page is in view. */
  const extra = settings.extraProviders.find((item) => item.id === providerTab);
  const selectProviderTab = (next: ProviderTabId) => {
    setProviderTab(next);
    localStorage.setItem(PROVIDER_TAB_KEY, next);
  };

  const selectTab = (next: SettingsTabId) => {
    setTab(next);
    localStorage.setItem(TAB_KEY, next);
  };

  const flixaUsage = useFlixaUsage(statuses.flixa?.state === "ready", providersVersion);
  const editor = settings.preferredEditor || "file-manager";
  // The terminal is opened by its own shortcut, not as "the editor".
  const openers = editors.filter((item) => item.kind !== "terminal");

  const openKeys = useShortcut("openProject");
  let panel: ReactNode;
  if (tab === "general") {
    panel = (
      <>
        <Section title="Appearance">
          <Choice
            label="Theme"
            value={settings.theme}
            options={THEMES}
            onChange={(theme) => updateSettings({ theme })}
          />
          <Choice
            label="Interface scale"
            hint="Zooms the whole window."
            value={settings.uiScale}
            options={UI_SCALES.map((scale) => ({ value: scale, label: `${scale}%` }))}
            onChange={(uiScale) => updateSettings({ uiScale })}
          />
        </Section>

        <Section title="Threads">
          <Row
            label="Approval mode for new threads"
            hint="Follows the mode you last started a thread with."
          >
            <ApprovalSelect
              value={settings.defaultApproval}
              onChange={(defaultApproval) => updateSettings({ defaultApproval })}
            />
          </Row>
          <Toggle
            label="Write thread titles"
            hint="A new thread is named from your first message by the provider's light model, such as GPT-6 Luna or Claude Haiku; ACP agents name their own. Off, the title is the start of that message."
            checked={settings.generateTitles}
            onChange={(generateTitles) => updateSettings({ generateTitles })}
          />
          <Toggle
            label="Ask before deleting a thread"
            checked={settings.confirmDelete}
            onChange={(confirmDelete) => updateSettings({ confirmDelete })}
          />
          <Row
            label="Open projects in"
            hint={`What the top-bar button and its shortcut${shortcutSuffix(openKeys)} open. Editors are found on PATH.`}
          >
            <Picker
              label="Editor"
              value={editor}
              options={(openers.some((item) => item.id === editor)
                ? openers
                : [{ id: editor, label: editor }, ...openers]
              ).map((item) => ({ value: item.id, label: item.label }))}
              onChange={(preferredEditor) => updateSettings({ preferredEditor })}
            />
          </Row>
        </Section>

        <Section title="Notifications">
          <Toggle
            label="Notify when a run finishes or needs approval"
            hint="Only while the window is in the background. Shown by your system; nothing is sent anywhere."
            checked={settings.notifications}
            onChange={(notifications) => updateSettings({ notifications })}
          />
        </Section>
      </>
    );
  } else if (tab === "chat") {
    panel = (
      <>
        <Section title="Message box">
          <Choice
            label="Send with"
            hint={
              settings.sendShortcut === "enter"
                ? "Shift+Enter starts a new line."
                : "Enter starts a new line."
            }
            value={settings.sendShortcut}
            options={SEND_SHORTCUTS.map((value) => ({ value, label: SEND_LABELS[value] }))}
            onChange={(sendShortcut) => updateSettings({ sendShortcut })}
          />
        </Section>

        <Section title="Transcript">
          <Choice
            label="Width"
            hint="How wide the messages and the message box can get."
            value={settings.chatWidth}
            options={CHAT_WIDTHS.map((value) => ({ value, label: WIDTH_LABELS[value] }))}
            onChange={(chatWidth) => updateSettings({ chatWidth })}
          />
          <Toggle
            label="Fold finished tool calls"
            hint="A finished group of tool calls becomes one line you can open. Calls that failed or were denied stay visible."
            checked={settings.collapseToolCalls}
            onChange={(collapseToolCalls) => updateSettings({ collapseToolCalls })}
          />
          <Toggle
            label="Show reasoning"
            hint="The model's thinking, as a line you can open."
            checked={settings.showReasoning}
            onChange={(showReasoning) => updateSettings({ showReasoning })}
          />
          <Toggle
            label="Show token counts and cost"
            hint="Under each reply, when the provider reports them."
            checked={settings.showUsage}
            onChange={(showUsage) => updateSettings({ showUsage })}
          />
        </Section>
      </>
    );
  } else if (tab === "keyboard") {
    panel = (
      <KeybindingsPanel
        overrides={settings.keybindings}
        onChange={(keybindings) => updateSettings({ keybindings })}
      />
    );
  } else if (tab === "git") {
    panel = (
      <>
        <Section
          title="Snapshots"
          description="In a git repository, the app can save the project folder as a tree object before and after each turn. Nothing refers to these objects, and the index, branches, and files are not touched."
        >
          <Toggle
            label="Snapshot the project around each turn"
            hint="Needed for a turn's Changes and for restoring files when you rewind. Turns run while this is off have neither."
            checked={settings.turnSnapshots}
            onChange={(turnSnapshots) => updateSettings({ turnSnapshots })}
          />
        </Section>
        <Section title="Changes panel">
          <Toggle
            label="Ignore whitespace"
            hint="Leaves out lines that differ only in spaces or tabs."
            checked={settings.diffIgnoreWhitespace}
            onChange={(diffIgnoreWhitespace) => updateSettings({ diffIgnoreWhitespace })}
          />
        </Section>
      </>
    );
  } else if (tab === "providers") {
    panel = (
      <div className="flex items-start gap-4">
        <ProviderTabs
          tabs={tabs}
          value={providerTab}
          statuses={statuses}
          agentCount={settings.acpAgents.length}
          defaultProvider={settings.defaultProvider}
          hidden={settings.hiddenProviders}
          onChange={selectProviderTab}
          onAdd={(next) => {
            selectProviderTab(next);
            updateSettings({
              // Adding a provider that was turned off turns it back on.
              ...(settings.hiddenProviders.some((id) => id === next)
                ? { hiddenProviders: settings.hiddenProviders.filter((id) => id !== next) }
                : {}),
              // An OpenAI-compatible server starts at Ollama's address, to keep or change.
              ...(next === "openai-compatible" && !settings.openaiCompatibleBaseUrl.trim()
                ? { openaiCompatibleBaseUrl: DEFAULT_OPENAI_COMPATIBLE_URL }
                : {}),
            });
          }}
          onAddAgain={(base) => {
            const id = nextExtraProviderId(base, settings.extraProviders);
            const added: ExtraProvider = {
              id,
              // "Claude Code 2", after the number in its id.
              name: `${nameOf(base)} ${id.slice(id.indexOf(":") + 1)}`,
              path: "",
              baseUrl: base === "openai-compatible" ? DEFAULT_OPENAI_COMPATIBLE_URL : "",
            };
            selectProviderTab(id);
            updateSettings({ extraProviders: [...settings.extraProviders, added] });
          }}
        />
        {/* A new page is a new panel, as with the settings tabs. */}
        <div key={providerTab} className="flex min-w-0 flex-1 flex-col gap-3">
          {providerTab === "flixa" ? (
            <>
              <Section
                title={nameOf("flixa")}
                status={statuses.flixa}
                description="Sign in with your Deni AI account. Requests go to the Flixa API and count toward your Deni AI usage."
              >
                {flixaUsage ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <span>{describeUsage(flixaUsage)}</span>
                    {flixaUsage.usedPercent === null ? null : (
                      <UsageBar usage={flixaUsage} className="h-1.5" />
                    )}
                    <UsageLegend usage={flixaUsage} />
                    <span className="text-[12px] text-dim">
                      One pool shared with Deni AI chat and Deni Run. A model's tier sets how fast
                      it spends it: the model list shows each model's tier and multiplier.
                    </span>
                  </div>
                ) : null}
                {flixaLogin.state === "waiting" ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-canvas px-3 py-2">
                    <span>
                      Code:{" "}
                      <code className="font-mono text-[15px] font-semibold">
                        {flixaLogin.code ?? "…"}
                      </code>
                    </span>
                    {flixaLogin.url ? (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => void api.openExternal(flixaLogin.url ?? "").catch(onError)}
                      >
                        Open sign-in page
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        void api.cancelFlixaLogin();
                        setFlixaLogin({ state: "idle" });
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}
                {flixaLogin.state === "error" ? (
                  <p className="text-red-600 dark:text-red-400">{flixaLogin.message}</p>
                ) : null}
                <div className="flex gap-2">
                  {statuses.flixa?.state === "ready" ? (
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => void api.signOutFlixa().catch(onError)}
                    >
                      Sign out
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={primaryClass}
                      disabled={flixaLogin.state === "waiting"}
                      onClick={() => {
                        setFlixaLogin({ state: "waiting" });
                        void api.startFlixaLogin().catch(onError);
                      }}
                    >
                      Sign in
                    </button>
                  )}
                </div>
              </Section>

              <ProviderDefaults
                provider="flixa"
                label={nameOf("flixa")}
                settings={settings}
                version={providersVersion}
                plan={flixaUsage?.plan}
                onSettings={updateSettings}
              />

              <ExternalToolsSection
                signedIn={statuses.flixa?.state === "ready"}
                version={providersVersion}
              />

              <Section
                title="Context"
                description="A long thread is summarized so it keeps fitting in the model's context: the earlier conversation is replaced with a summary, and the transcript shows where."
              >
                <Choice
                  label="Summarize at"
                  hint="Tokens in the conversation. A larger size keeps more detail for longer, and each request then costs more of your usage. A model with a smaller context window is summarized at 80% of it."
                  value={settings.flixaCompactAt}
                  options={COMPACT_SIZES.map((value) => ({ value, label: formatTokens(value) }))}
                  onChange={(flixaCompactAt) => updateSettings({ flixaCompactAt })}
                />
              </Section>
              {nameSection("flixa")}
            </>
          ) : null}
          {providerTab === "codex" ? (
            <>
              <CodexSection
                provider="codex"
                title={nameOf("codex")}
                status={statuses.codex}
                path={settings.codexPath}
                onPath={(codexPath) => updateSettings({ codexPath })}
                onError={onError}
              />
              <ProviderDefaults
                provider="codex"
                label={nameOf("codex")}
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
              {nameSection("codex")}
            </>
          ) : null}
          {providerTab === "claude-code" ? (
            <>
              <ClaudeCodeSection
                provider="claude-code"
                title={nameOf("claude-code")}
                status={statuses["claude-code"]}
                path={settings.claudeCodePath}
                onPath={(claudeCodePath) => updateSettings({ claudeCodePath })}
                settings={settings}
                onSettings={updateSettings}
                onError={onError}
              />
              <ProviderDefaults
                provider="claude-code"
                label={nameOf("claude-code")}
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
              {nameSection("claude-code")}
            </>
          ) : null}
          {providerTab === "antigravity" ? (
            <>
              <AntigravitySection
                provider="antigravity"
                title={nameOf("antigravity")}
                status={statuses.antigravity}
                path={settings.antigravityPath}
                onPath={(antigravityPath) => updateSettings({ antigravityPath })}
                onError={onError}
              />
              <ProviderDefaults
                provider="antigravity"
                label={nameOf("antigravity")}
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
              {nameSection("antigravity")}
            </>
          ) : null}
          {isAcpPresetId(providerTab) ? (
            <>
              <AcpPresetSection
                key={providerTab}
                preset={providerTab}
                provider={providerTab}
                title={nameOf(providerTab)}
                status={statuses[providerTab]}
                path={settings.agentPaths[providerTab] ?? ""}
                onPath={(path) =>
                  updateSettings({ agentPaths: { ...settings.agentPaths, [providerTab]: path } })
                }
                onError={onError}
              />
              <ProviderDefaults
                provider={providerTab}
                label={nameOf(providerTab)}
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
              {nameSection(providerTab)}
            </>
          ) : null}
          {providerTab === "acp" ? (
            <AcpAgents
              agents={settings.acpAgents}
              statuses={statuses}
              onChange={(acpAgents) => updateSettings({ acpAgents })}
              onError={onError}
            />
          ) : null}
          {isApiTab(providerTab) ? (
            <>
              <ApiKeySection
                provider={providerTab}
                base={providerTab}
                title={nameOf(providerTab)}
                status={statuses[providerTab]}
                baseUrl={settings.openaiCompatibleBaseUrl}
                onBaseUrl={(openaiCompatibleBaseUrl) => updateSettings({ openaiCompatibleBaseUrl })}
                onError={onError}
              />
              <ProviderDefaults
                provider={providerTab}
                label={nameOf(providerTab)}
                settings={settings}
                version={providersVersion}
                reasoningToggle
                onSettings={updateSettings}
              />
              {nameSection(providerTab)}
              <p className="px-1 text-[12px] leading-relaxed text-dim">{API_NOTE}</p>
            </>
          ) : null}
          {extra ? (
            <ExtraProviderPage
              extra={extra}
              status={statuses[extra.id]}
              settings={settings}
              version={providersVersion}
              onSettings={updateSettings}
              onChange={(next) =>
                updateSettings({
                  extraProviders: settings.extraProviders.map((item) =>
                    item.id === next.id ? next : item,
                  ),
                })
              }
              onRemove={() => {
                selectProviderTab(baseProviderId(extra.id) ?? "flixa");
                updateSettings({
                  extraProviders: settings.extraProviders.filter((item) => item.id !== extra.id),
                });
              }}
              onError={onError}
            />
          ) : null}
        </div>
      </div>
    );
  } else if (tab === "licenses") {
    panel = <LicensesPanel onError={onError} />;
  } else {
    panel = (
      <>
        <Section title="Privacy">
          <p>
            Flixa App has <strong>no telemetry</strong>: no analytics, usage tracking, crash
            reporting, or update pings. Threads and settings stay in this computer's app data
            folder. The app only talks to the providers you use and opens links you click in your
            browser. It looks for a newer version only when you click{" "}
            <strong>Check for updates</strong> below.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => void api.openDataFolder().catch(onError)}
            >
              Open the data folder
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() =>
                void api
                  .openExternal("https://github.com/deniaiapp/flixa/tree/main/apps/app")
                  .catch(onError)
              }
            >
              View the source code
            </button>
          </div>
        </Section>
        {info ? (
          <Section title="Version">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
              <dt className="text-dim">{info.name}</dt>
              <dd className="font-mono text-[12px]">{info.version}</dd>
              <dt className="text-dim">Electron</dt>
              <dd className="font-mono text-[12px]">{info.electron}</dd>
              <dt className="text-dim">Platform</dt>
              <dd className="font-mono text-[12px]">{info.platform}</dd>
              <dt className="text-dim">License</dt>
              <dd>MIT</dd>
            </dl>
            <UpdateCheckRow onError={onError} />
          </Section>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar>
        <h1 className="text-[13px] font-medium">Settings</h1>
      </TopBar>
      <div className="shrink-0 border-b border-line">
        <div
          ref={tabsRef}
          role="tablist"
          aria-label="Settings"
          onKeyDown={(event) => {
            const next = nextSettingsTab(tab, event.key);
            if (next) {
              event.preventDefault();
              selectTab(next);
              tabsRef.current?.querySelector<HTMLElement>(`#settings-tab-${next}`)?.focus();
            }
          }}
          className="mx-auto flex max-w-2xl gap-1 overflow-x-auto overflow-y-hidden px-5"
        >
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls="settings-panel"
              tabIndex={tab === item.id ? 0 : -1}
              onClick={() => selectTab(item.id)}
              className={`flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[13px] ${
                tab === item.id
                  ? "border-accent font-medium text-fg"
                  : "border-transparent text-dim hover:text-fg"
              }`}
            >
              <TabIcon id={item.id} selected={tab === item.id} />
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="scroll-centered min-h-0 flex-1 overflow-y-auto">
        <div
          // A new tab is a new panel: without the key, React reuses the controls that sit in
          // the same place on both tabs, and a switch animates from the other tab's value.
          key={tab}
          role="tabpanel"
          id="settings-panel"
          aria-labelledby={`settings-tab-${tab}`}
          // The Providers tab has its own navigation beside the page, so it gets more room.
          className={`centered-column flex flex-col gap-3 py-6 ${
            tab === "providers" ? "[--column-width:54rem]" : "[--column-width:42rem]"
          }`}
        >
          {panel}
        </div>
      </div>
    </div>
  );
}
