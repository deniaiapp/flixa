import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LANGUAGES, LOCALE_NAMES } from "../../shared/i18n";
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
  CHAT_FONT_SIZES,
  TEXT_SCALES,
  DEFAULT_SETTINGS,
  CODE_FONT_SIZES,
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
import { helpUrl } from "../lib/help";
import { splitArgs } from "../lib/args";
import { formatEnv, parseEnv } from "../lib/env";
import { formatTokens } from "../lib/format";
import { useMessages } from "../lib/i18n";
import { useShortcut } from "../lib/keybindings";
import { MOD_KEY } from "../lib/platform";
import {
  isSettingsTabId,
  nextSettingsTab,
  SETTINGS_TAB_EVENT,
  SETTINGS_TAB_KEY,
  SETTINGS_TABS,
  type SettingsTabId,
} from "../lib/settings";
import { usePresence } from "../lib/use-presence";
import { modelsMessages } from "../messages/models";
import { settingsMessages, type SettingsMessageKey } from "../messages/settings";
import {
  settingsAgentsMessages,
  settingsProvidersMessages,
  type SettingsAgentsMessageKey,
} from "../messages/settings-providers";
import { ApprovalSelect, ModelSelect, useModels } from "./Controls";
import { EffortSelect } from "./EffortSelect";
import {
  AlertIcon,
  BranchIcon,
  ChatIcon,
  DevicesIcon,
  DownloadIcon,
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
import { FontPicker } from "./FontPicker";
import { scrollParent } from "../lib/scroll-parent";
import { ProviderLogo } from "./ProviderLogo";
import { RemoteAccessPanel } from "./RemoteAccessPanel";
import { TopBar } from "./TopBar";
import { UpdatesPanel } from "./UpdatesPanel";
import { describeUsage, UsageBar, UsageLegend, useFlixaUsage } from "./UsageMeter";

/** One icon per tab; the record's type makes a new tab without one a compile error. */
const TAB_ICONS: Record<SettingsTabId, (props: { className?: string }) => ReactNode> = {
  general: SettingsIcon,
  chat: ChatIcon,
  keyboard: KeyboardIcon,
  git: BranchIcon,
  providers: PlugIcon,
  remote: DevicesIcon,
  updates: DownloadIcon,
  licenses: ScaleIcon,
  about: InfoIcon,
};

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-ui-13 hover:bg-hover disabled:opacity-50";
const primaryClass =
  "h-8 shrink-0 rounded-lg bg-accent px-3 text-ui-13 font-medium text-white hover:bg-accent-strong disabled:opacity-50";
const inputClass =
  "h-8 min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 text-ui-13 placeholder:text-faint focus:border-line-strong";

/** Keys of `settingsMessages`, translated where the choices are shown. */
const THEMES: Array<{ value: Settings["theme"]; label: SettingsMessageKey }> = [
  { value: "system", label: "themeSystem" },
  { value: "light", label: "themeLight" },
  { value: "dark", label: "themeDark" },
];

/** Names of keys: the same in every language. */
const SEND_LABELS: Record<SendShortcut, string> = {
  enter: "Enter",
  "mod-enter": `${MOD_KEY}+Enter`,
};

const WIDTH_LABELS: Record<ChatWidth, SettingsMessageKey> = {
  narrow: "widthNarrow",
  normal: "widthNormal",
  wide: "widthWide",
};

function StatusBadge({ status }: { status: ProviderStatus | undefined }) {
  const t = useMessages(settingsMessages);
  if (!status) {
    return null;
  }
  const ready = status.state === "ready";
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-ui-11 ${
        ready
          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
      }`}
    >
      {t(
        ready
          ? "statusReady"
          : status.state === "signed_out"
            ? "statusNotSetUp"
            : "statusUnavailable",
      )}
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
        <h2 className="text-ui-14 font-semibold">{props.title}</h2>
        <StatusBadge status={props.status} />
      </div>
      {props.description ? (
        <p className="mb-3 text-ui-13 leading-relaxed text-dim">{props.description}</p>
      ) : null}
      {props.status?.detail ? (
        <p className="mb-3 text-ui-12 text-dim">{props.status.detail}</p>
      ) : null}
      <div className="flex flex-col gap-3 text-ui-13">{props.children}</div>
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
          <span className="mt-0.5 block text-ui-12 leading-snug text-dim">{props.hint}</span>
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
            className={`h-7 rounded-md px-3 text-ui-12 ${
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
  const t = useMessages(settingsMessages);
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
        {t("save")}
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
  const t = useMessages(settingsMessages);
  const ta = useMessages(settingsAgentsMessages);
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
        <span className="block">{ta("envTitle")}</span>
        <span className="mt-0.5 block text-ui-12 leading-snug text-dim">
          {props.note
            ? ta("envHintNote", { hint: ta("envHint"), note: props.note })
            : ta("envHint")}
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
          className="min-w-0 flex-1 resize-y rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-ui-12 leading-relaxed placeholder:text-faint focus:border-line-strong"
        />
        <button type="submit" className={buttonClass} disabled={text === null || text === saved}>
          {t("save")}
        </button>
      </div>
      {problem ? <p className="text-ui-12 text-red-600 dark:text-red-400">{problem}</p> : null}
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
  const ta = useMessages(settingsAgentsMessages);
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section title={props.title} status={status} description={ta("codexDescription")}>
      <div className="flex flex-wrap gap-2">
        {status?.state === "ready" ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void api.signOutCodex(provider).catch(onError)}
          >
            {ta("signOutCodex")}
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
            {ta(login.waiting ? "waitingForBrowser" : "signInChatGpt")}
          </button>
        ) : null}
      </div>
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder={ta("pathPlaceholder", { program: "codex" })}
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example="CODEX_HOME=/path/to/another/.codex"
        note={ta("codexEnvNote")}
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
  const ta = useMessages(settingsAgentsMessages);
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section title={props.title} status={status} description={ta("antigravityDescription")}>
      <div
        role="note"
        className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-ui-13"
      >
        <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <p className="leading-relaxed">{ta("antigravityWarning")}</p>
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
            {ta(login.waiting ? "waitingForBrowser" : "signInGoogle")}
          </button>
        </div>
      ) : null}
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder={ta("pathPlaceholder", { program: "agy" })}
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example="GEMINI_API_KEY=your-key"
        note={ta("antigravityEnvNote")}
        onError={onError}
      />
    </Section>
  );
}

/** Names of products: the same in every language. */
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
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
    <Section title={tp("externalTools")} description={tp("externalToolsDescription")}>
      {tools.map(({ tool, connected, files }) => (
        <Row
          key={tool}
          label={EXTERNAL_TOOL_LABELS[tool]}
          hint={tp.rich(connected ? "toolConnected" : "toolNotConnected", {
            files: <span className="break-all">{files.join(", ")}</span>,
          })}
        >
          {connected ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy !== null}
              onClick={() => change(tool, false)}
            >
              {t("remove")}
            </button>
          ) : (
            <button
              type="button"
              className={buttonClass}
              disabled={busy !== null || !props.signedIn}
              onClick={() => change(tool, true)}
            >
              {tp(busy === tool ? "settingUp" : "setUp")}
            </button>
          )}
        </Row>
      ))}
      {props.signedIn ? null : <p className="text-ui-12 text-dim">{tp("signInForTools")}</p>}
      {problem ? <p className="text-red-600 dark:text-red-400">{problem}</p> : null}
    </Section>
  );
}

/**
 * What Settings says about each agent built in through its ACP server. The texts are keys
 * of `settingsAgentsMessages`, translated where they are shown.
 */
const ACP_PRESET_COPY: Readonly<
  Record<
    AcpPresetId,
    {
      description: SettingsAgentsMessageKey;
      /** The program whose path can be set. */
      program: string;
      envExample: string;
      envNote: SettingsAgentsMessageKey;
      /** The button of a sign-in the app can start; without one the agent's own command does it. */
      signIn?: SettingsAgentsMessageKey;
    }
  >
> = {
  opencode: {
    description: "opencodeDescription",
    program: "opencode",
    envExample: "ANTHROPIC_API_KEY=your-key",
    envNote: "opencodeEnvNote",
  },
  grok: {
    description: "grokDescription",
    program: "grok",
    envExample: "XAI_API_KEY=your-key",
    envNote: "grokEnvNote",
    signIn: "signInGrok",
  },
  pi: {
    description: "piDescription",
    program: "pi-acp",
    envExample: "PI_ACP_PI_COMMAND=/path/to/pi",
    envNote: "piEnvNote",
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
  const ta = useMessages(settingsAgentsMessages);
  const copy = ACP_PRESET_COPY[props.preset];
  const [login, setLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <Section title={props.title} status={status} description={ta(copy.description)}>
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
            {ta(login.waiting ? "waitingForBrowser" : copy.signIn)}
          </button>
        </div>
      ) : null}
      {login.error ? <p className="text-red-600 dark:text-red-400">{login.error}</p> : null}
      <PathForm
        value={props.path}
        placeholder={ta("pathPlaceholder", { program: copy.program })}
        onSave={props.onPath}
      />
      <EnvEditor
        provider={provider}
        example={copy.envExample}
        note={ta(copy.envNote)}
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
  const ta = useMessages(settingsAgentsMessages);
  return (
    <Section title={props.title} status={props.status} description={ta("claudeDescription")}>
      <InstallAgent
        provider={props.provider}
        label="Claude Code"
        status={props.status}
        onError={props.onError}
      />
      <PathForm
        value={props.path}
        placeholder={ta("pathPlaceholder", { program: "claude" })}
        onSave={props.onPath}
      />
      <EnvEditor
        provider={props.provider}
        example="CLAUDE_CONFIG_DIR=/path/to/another/.claude"
        note={ta("claudeEnvNote")}
        onError={props.onError}
      />
      <Choice
        label={ta("toolsAndRules")}
        hint={ta("toolsAndRulesHint")}
        value={props.settings.claudeCodeHarness}
        options={[
          { value: "claude-code", label: ta("harnessClaudeCode") },
          { value: "flixa", label: ta("harnessFlixa") },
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
          title={ta("harnessWarningTitle")}
          confirmLabel={ta("harnessConfirm")}
          onClose={() => setWarning(false)}
          onConfirm={() => props.onSettings({ claudeCodeHarness: "flixa" })}
        >
          <span className="block">{ta("harnessWarningAccount")}</span>
          <span className="mt-2 block">{ta("harnessWarningApproval")}</span>
        </ConfirmDialog>
      ) : null}
      <Toggle
        label={ta("allowClaudeTelemetry")}
        hint={ta("allowClaudeTelemetryHint")}
        checked={props.settings.claudeCodeTelemetry}
        onChange={(claudeCodeTelemetry) => props.onSettings({ claudeCodeTelemetry })}
      />
      {/* What the plan usage meter makes Claude Code ask Anthropic, said where its traffic is set. */}
      <p className="mt-3 text-ui-12 leading-relaxed text-dim">
        {ta("claudeUsageNotice")}{" "}
        <button
          type="button"
          className="underline hover:text-fg"
          onClick={() =>
            void api
              .openExternal(helpUrl(ta.locale, "flixa/app/usage#claude-code-plan-usage"))
              .catch(props.onError)
          }
        >
          {ta("learnMore")}
        </button>
      </p>
    </Section>
  );
}

type ProvidersMessageKey = keyof typeof settingsProvidersMessages.en;

/** Keys of `settingsProvidersMessages`, translated where the page is shown. */
const API_DESCRIPTIONS: Record<ApiProviderId, ProvidersMessageKey> = {
  anthropic: "apiAnthropic",
  openai: "apiOpenai",
  google: "apiGoogle",
  openrouter: "apiOpenrouter",
  "openai-compatible": "apiOpenaiCompatible",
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
  const { provider } = props;
  const compatible = props.base === "openai-compatible";
  const hasKey = props.status?.state === "ready" && !compatible;
  return (
    <Section
      title={props.title}
      status={props.status?.state === "signed_out" ? { state: "signed_out" } : props.status}
      description={tp(API_DESCRIPTIONS[props.base])}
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
          placeholder={tp(hasKey ? "replaceKey" : compatible ? "apiKeyOptional" : "apiKey")}
          value={key}
          onChange={(event) => setKey(event.target.value)}
          className={inputClass}
        />
        <button type="submit" className={primaryClass} disabled={!key.trim()}>
          {t("save")}
        </button>
        {hasKey || compatible ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void api.clearApiKey(provider).catch(props.onError)}
          >
            {tp("removeKey")}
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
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
    <Section title={tp("acpAgents")} description={tp("acpDescription")}>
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
                          aria-label={t("name")}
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
                          {t("save")}
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="font-medium">{agent.name}</span>
                        <StatusBadge status={props.statuses[`acp:${agent.id}`]} />
                      </>
                    )}
                  </div>
                  <code className="block truncate font-mono text-ui-12 text-dim">
                    {[agent.command, ...agent.args].join(" ")}
                  </code>
                </div>
                {renaming?.id === agent.id ? null : (
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => setRenaming({ id: agent.id, name: agent.name })}
                  >
                    {t("rename")}
                  </button>
                )}
                <button
                  type="button"
                  className={buttonClass}
                  aria-expanded={envOf === agent.id}
                  onClick={() => setEnvOf(envOf === agent.id ? null : agent.id)}
                >
                  {tp("environment")}
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() =>
                    props.onChange(props.agents.filter((item) => item.id !== agent.id))
                  }
                >
                  {t("remove")}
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
          aria-label={tp("agentName")}
          placeholder={tp("agentNamePlaceholder")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <input
          aria-label={tp("agentCommand")}
          placeholder={tp("agentCommandPlaceholder")}
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <input
          aria-label={tp("agentArguments")}
          placeholder={tp("agentArgumentsPlaceholder")}
          value={args}
          onChange={(event) => setArgs(event.target.value)}
          className={`${inputClass} basis-40`}
        />
        <button type="submit" className={buttonClass} disabled={!name.trim() || !command.trim()}>
          {tp("addAgent")}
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
  /** The provider's name. The page of the added agents (`acp`) has none: see `acpAgents`. */
  label: string;
  /** The heading it is listed under: a key of `settingsProvidersMessages`. */
  group: "groupDeniAi" | "groupLocalAgents" | "groupApiKeys";
  /** Set on a provider added again: the built-in one it repeats. */
  base?: RepeatableProviderId;
}

/** The pages every installation has: one per built-in provider, and one for added agents. */
const PROVIDER_TABS: readonly ProviderTab[] = [
  { id: "flixa", label: BUILTIN_PROVIDER_LABELS.flixa, group: "groupDeniAi" },
  { id: "codex", label: BUILTIN_PROVIDER_LABELS.codex, group: "groupLocalAgents" },
  { id: "claude-code", label: BUILTIN_PROVIDER_LABELS["claude-code"], group: "groupLocalAgents" },
  { id: "antigravity", label: BUILTIN_PROVIDER_LABELS.antigravity, group: "groupLocalAgents" },
  ...ACP_PRESET_IDS.map((id) => ({
    id,
    label: BUILTIN_PROVIDER_LABELS[id],
    group: "groupLocalAgents" as const,
  })),
  { id: "acp", label: "", group: "groupLocalAgents" },
  ...API_PROVIDER_IDS.map((id) => ({
    id,
    label: BUILTIN_PROVIDER_LABELS[id],
    group: "groupApiKeys" as const,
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
  const ref = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  const addMenu = usePresence(adding);
  // Where the + menu opens and how tall it may get: below the button while there is room,
  // else above it, never past the page it is on (which clips it). Taller than that, it scrolls.
  const [addPlace, setAddPlace] = useState({ up: false, maxHeight: 320 });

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

  useLayoutEffect(() => {
    if (!adding) {
      return;
    }
    const place = () => {
      const box = addRef.current?.getBoundingClientRect();
      if (!box) {
        return;
      }
      const page = scrollParent(addRef.current);
      const top = Math.max(0, page?.top ?? 0);
      const bottom = Math.min(window.innerHeight, page?.bottom ?? window.innerHeight);
      // The menu's 6px gap from the button, and 12px from the page's edge.
      const below = bottom - box.bottom - 18;
      const above = box.top - top - 18;
      const up = below < 240 && above > below;
      setAddPlace({ up, maxHeight: Math.max(96, up ? above : below) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [adding]);

  return (
    // Stays in view while a long page scrolls.
    <div className="sticky top-6 flex w-44 shrink-0 flex-col rounded-xl border border-line bg-raised p-1.5">
      <div
        ref={ref}
        role="tablist"
        aria-label={t("tabProviders")}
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
            <div key={tab.id} className="flex shrink-0 flex-col">
              {heading ? (
                <div className="px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                  {tp(heading)}
                </div>
              ) : null}
              <button
                type="button"
                role="tab"
                data-tab={tab.id}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => props.onChange(tab.id)}
                className={`flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-ui-13 ${
                  selected
                    ? "bg-hover font-medium text-fg"
                    : "text-dim hover:bg-hover/60 hover:text-fg"
                }`}
              >
                <ProviderLogo id={tab.id} />
                <span className="min-w-0 flex-1 truncate">
                  {tab.id === "acp" ? tp("acpAgents") : tab.label}
                </span>
                {tab.id === "acp" && props.agentCount > 0 ? (
                  <span className="text-ui-11 text-faint tabular-nums">{props.agentCount}</span>
                ) : null}
                {status ? (
                  <span
                    data-tooltip={t(status.state === "ready" ? "statusReady" : "statusNotSetUp")}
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
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-ui-13 hover:bg-hover/60 hover:text-fg ${
              adding ? "bg-hover/60 text-fg" : "text-dim"
            }`}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            {tp("addProvider")}
          </button>
          {addMenu.mounted ? (
            <div
              role="menu"
              aria-label={tp("addProvider")}
              inert={addMenu.closing}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setAdding(false);
                }
              }}
              style={{ maxHeight: addPlace.maxHeight }}
              className={`${addMenu.closing ? "pop-out" : "pop-in"} ${
                addPlace.up
                  ? "bottom-full mb-1.5 origin-bottom-left"
                  : "top-full mt-1.5 origin-top-left"
              } shadow-pop absolute left-0 z-40 flex w-56 flex-col overflow-y-auto overscroll-contain rounded-xl border border-line bg-canvas p-1`}
            >
              {addable.map((tab, index) => {
                const heading = tab.group !== addable[index - 1]?.group ? tab.group : null;
                return (
                  <div key={tab.id} className="flex flex-col">
                    {heading ? (
                      <div className="px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                        {tp(heading)}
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
                      className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-ui-13 hover:bg-hover focus-visible:bg-hover"
                    >
                      <ProviderLogo id={tab.id} />
                      {tab.id === "acp" ? tp("acpAgent") : tab.label}
                    </button>
                  </div>
                );
              })}
              {repeatable.length > 0 ? (
                <div className="shrink-0 px-2.5 pt-2 pb-1 text-ui-11 font-medium text-faint">
                  {tp("anotherAccount")}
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
                  className="flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-left text-ui-13 hover:bg-hover focus-visible:bg-hover"
                >
                  <ProviderLogo id={item.base} />
                  <span className="min-w-0 truncate">
                    {tp("anotherProvider", { name: item.label })}
                  </span>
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
  const tp = useMessages(settingsProvidersMessages);
  const tm = useMessages(modelsMessages);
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
      label={tp("showInModelMenu")}
      hint={tp(isDefault ? "showInModelMenuDefaultHint" : "showInModelMenuHint")}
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
      <Section title={tp("newThreads")} description={tp("providerOff")}>
        {show}
      </Section>
    );
  }
  return (
    <Section title={tp("newThreads")} description={tp("newThreadsDescription")}>
      {show}
      <Row
        label={tp("startWith", { name: props.label })}
        hint={isDefault ? tp("startWithHint") : undefined}
      >
        {isDefault ? (
          <span className="text-ui-12 text-dim">{tp("isDefault")}</span>
        ) : (
          <button
            type="button"
            className={buttonClass}
            onClick={() => props.onSettings({ defaultProvider: provider })}
          >
            {tp("makeDefault")}
          </button>
        )}
      </Row>
      <Row label={tm("model")} hint={tp("modelHint")}>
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
          label={tp("takesEffort", { model: option.label })}
          hint={tp("takesEffortHint")}
          checked={Boolean(option.efforts?.length)}
          onChange={(reasons) =>
            props.onSettings({ reasoningModels: { ...settings.reasoningModels, [key]: reasons } })
          }
        />
      ) : null}
      {option?.efforts?.length ? (
        <Row label={tp("effort")} hint={tp("effortHint")}>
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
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
        title={tp("thisProvider")}
        description={
          base
            ? tp("addedBeside", {
                name: settings.providerNames[base] || BUILTIN_PROVIDER_LABELS[base],
              })
            : tp("addedBesideFirst")
        }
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
            aria-label={t("name")}
            placeholder={t("name")}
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
            {t("rename")}
          </button>
        </form>
        <Row label={tp("removeThisProvider")} hint={tp("removeThisProviderHint")}>
          <button type="button" className={buttonClass} onClick={props.onRemove}>
            {t("remove")}
          </button>
        </Row>
      </Section>
      {isApiProviderId(base) ? (
        <p className="px-1 text-ui-12 leading-relaxed text-dim">{tp("apiNote")}</p>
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
  const [name, setName] = useState(props.name);
  const next = name.trim();
  return (
    <Section title={t("name")} description={tp("nameDescription")}>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          props.onChange(next === props.label ? "" : next);
        }}
      >
        <input
          aria-label={t("name")}
          placeholder={props.label}
          maxLength={MAX_PROVIDER_NAME_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={inputClass}
        />
        <button type="submit" className={buttonClass} disabled={next === props.name}>
          {t("rename")}
        </button>
        {props.name ? (
          <button
            type="button"
            className={buttonClass}
            data-tooltip={tp("callItAgain", { name: props.label })}
            onClick={() => {
              setName("");
              props.onChange("");
            }}
          >
            {t("reset")}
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
  const saved = localStorage.getItem(SETTINGS_TAB_KEY);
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
  const t = useMessages(settingsMessages);
  const tp = useMessages(settingsProvidersMessages);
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
    const follow = () => setTab(loadTab());
    window.addEventListener(SETTINGS_TAB_EVENT, follow);
    return () => window.removeEventListener(SETTINGS_TAB_EVENT, follow);
  }, []);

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
    localStorage.setItem(SETTINGS_TAB_KEY, next);
  };

  const { usage: flixaUsage } = useFlixaUsage(statuses.flixa?.state === "ready", providersVersion);
  const editor = settings.preferredEditor || "file-manager";
  // The terminal is opened by its own shortcut, not as "the editor".
  const openers = editors.filter((item) => item.kind !== "terminal");

  const openKeys = useShortcut("openProject");
  const sizeLabel = (size: number, standard: number) =>
    size === standard ? t("fontSizeDefault", { size }) : t("fontSize", { size });
  let panel: ReactNode;
  if (tab === "general") {
    panel = (
      <>
        <Section title={t("appearance")}>
          <Choice
            label={t("theme")}
            value={settings.theme}
            options={THEMES.map((theme) => ({ value: theme.value, label: t(theme.label) }))}
            onChange={(theme) => updateSettings({ theme })}
          />
          <Choice
            label={t("language")}
            value={settings.language}
            options={LANGUAGES.map((language) => ({
              value: language,
              label: language === "system" ? t("languageSystem") : LOCALE_NAMES[language],
            }))}
            onChange={(language) => updateSettings({ language })}
          />
          <Row label={t("font")} hint={t("fontHint")}>
            <FontPicker
              label={t("font")}
              kind="sans"
              value={settings.uiFonts}
              onChange={(uiFonts) => updateSettings({ uiFonts })}
            />
          </Row>
          <Row label={t("codeFont")} hint={t("codeFontHint")}>
            <FontPicker
              label={t("codeFont")}
              kind="mono"
              value={settings.codeFonts}
              onChange={(codeFonts) => updateSettings({ codeFonts })}
            />
          </Row>
          <Choice
            label={t("textScale")}
            hint={t("textScaleHint")}
            value={settings.textScale}
            options={TEXT_SCALES.map((scale) => ({ value: scale, label: `${scale}%` }))}
            onChange={(textScale) => updateSettings({ textScale })}
          />
          <Row label={t("chatFontSize")} hint={t("chatFontSizeHint")}>
            <Picker
              label={t("chatFontSize")}
              value={String(settings.chatFontSize)}
              options={CHAT_FONT_SIZES.map((size) => ({
                value: String(size),
                label: sizeLabel(size, DEFAULT_SETTINGS.chatFontSize),
              }))}
              onChange={(size) =>
                updateSettings({ chatFontSize: Number(size) as Settings["chatFontSize"] })
              }
            />
          </Row>
          <Row label={t("codeFontSize")} hint={t("codeFontSizeHint")}>
            <Picker
              label={t("codeFontSize")}
              value={String(settings.codeFontSize)}
              options={CODE_FONT_SIZES.map((size) => ({
                value: String(size),
                label: sizeLabel(size, DEFAULT_SETTINGS.codeFontSize),
              }))}
              onChange={(size) =>
                updateSettings({ codeFontSize: Number(size) as Settings["codeFontSize"] })
              }
            />
          </Row>
          <Choice
            label={t("interfaceScale")}
            hint={t("interfaceScaleHint")}
            value={settings.uiScale}
            options={UI_SCALES.map((scale) => ({ value: scale, label: `${scale}%` }))}
            onChange={(uiScale) => updateSettings({ uiScale })}
          />
        </Section>

        <Section title={t("threads")}>
          <Row label={t("defaultApproval")} hint={t("defaultApprovalHint")}>
            <ApprovalSelect
              value={settings.defaultApproval}
              onChange={(defaultApproval) => updateSettings({ defaultApproval })}
            />
          </Row>
          <Toggle
            label={t("writeTitles")}
            hint={t("writeTitlesHint")}
            checked={settings.generateTitles}
            onChange={(generateTitles) => updateSettings({ generateTitles })}
          />
          <Toggle
            label={t("confirmDelete")}
            checked={settings.confirmDelete}
            onChange={(confirmDelete) => updateSettings({ confirmDelete })}
          />
          <Row
            label={t("openProjectsIn")}
            hint={
              openKeys ? t("openProjectsInHintKeys", { keys: openKeys }) : t("openProjectsInHint")
            }
          >
            <Picker
              label={t("editor")}
              value={editor}
              options={(openers.some((item) => item.id === editor)
                ? openers
                : [{ id: editor, label: editor }, ...openers]
              ).map((item) => ({ value: item.id, label: item.label }))}
              onChange={(preferredEditor) => updateSettings({ preferredEditor })}
            />
          </Row>
        </Section>

        <Section title={t("notifications")}>
          <Toggle
            label={t("notifyRuns")}
            hint={t("notifyRunsHint")}
            checked={settings.notifications}
            onChange={(notifications) => updateSettings({ notifications })}
          />
        </Section>
      </>
    );
  } else if (tab === "chat") {
    panel = (
      <>
        <Section title={t("messageBox")}>
          <Choice
            label={t("sendWith")}
            hint={t(
              settings.sendShortcut === "enter" ? "sendWithEnterHint" : "sendWithModEnterHint",
            )}
            value={settings.sendShortcut}
            options={SEND_SHORTCUTS.map((value) => ({ value, label: SEND_LABELS[value] }))}
            onChange={(sendShortcut) => updateSettings({ sendShortcut })}
          />
          <Toggle
            label={t("closeModelMenu")}
            hint={t("closeModelMenuHint")}
            checked={settings.closeModelMenuOnPick}
            onChange={(closeModelMenuOnPick) => updateSettings({ closeModelMenuOnPick })}
          />
        </Section>

        <Section title={t("transcript")}>
          <Choice
            label={t("width")}
            hint={t("widthHint")}
            value={settings.chatWidth}
            options={CHAT_WIDTHS.map((value) => ({ value, label: t(WIDTH_LABELS[value]) }))}
            onChange={(chatWidth) => updateSettings({ chatWidth })}
          />
          <Toggle
            label={t("foldToolCalls")}
            hint={t("foldToolCallsHint")}
            checked={settings.collapseToolCalls}
            onChange={(collapseToolCalls) => updateSettings({ collapseToolCalls })}
          />
          <Toggle
            label={t("showReasoning")}
            hint={t("showReasoningHint")}
            checked={settings.showReasoning}
            onChange={(showReasoning) => updateSettings({ showReasoning })}
          />
          <Toggle
            label={t("showUsage")}
            hint={t("showUsageHint")}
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
        <Section title={t("snapshots")} description={t("snapshotsDescription")}>
          <Toggle
            label={t("snapshotTurns")}
            hint={t("snapshotTurnsHint")}
            checked={settings.turnSnapshots}
            onChange={(turnSnapshots) => updateSettings({ turnSnapshots })}
          />
        </Section>
        <Section title={t("changesPanel")}>
          <Toggle
            label={t("ignoreWhitespace")}
            hint={t("ignoreWhitespaceHint")}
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
                description={tp("flixaDescription")}
              >
                {flixaUsage ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <span>{describeUsage(flixaUsage)}</span>
                    {flixaUsage.usedPercent === null ? null : (
                      <UsageBar usage={flixaUsage} className="h-1.5" />
                    )}
                    <UsageLegend usage={flixaUsage} />
                    <span className="text-ui-12 text-dim">{tp("usagePoolNote")}</span>
                  </div>
                ) : null}
                {flixaLogin.state === "waiting" ? (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-canvas px-3 py-2">
                    <span>
                      {tp.rich("loginCode", {
                        code: (
                          <code className="font-mono text-ui-15 font-semibold">
                            {flixaLogin.code ?? "…"}
                          </code>
                        ),
                      })}
                    </span>
                    {flixaLogin.url ? (
                      <button
                        type="button"
                        className={buttonClass}
                        onClick={() => void api.openExternal(flixaLogin.url ?? "").catch(onError)}
                      >
                        {tp("openSignInPage")}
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
                      {tp("cancel")}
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
                      {tp("signOut")}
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
                      {tp("signIn")}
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

              <Section title={tp("context")} description={tp("contextDescription")}>
                <Choice
                  label={tp("summarizeAt")}
                  hint={tp("summarizeAtHint")}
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
              <p className="px-1 text-ui-12 leading-relaxed text-dim">{tp("apiNote")}</p>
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
  } else if (tab === "remote") {
    panel = (
      <RemoteAccessPanel
        settings={settings}
        onSettingsChange={onSettingsChange}
        onError={onError}
      />
    );
  } else if (tab === "updates") {
    panel = <UpdatesPanel settings={settings} onSettings={updateSettings} onError={onError} />;
  } else if (tab === "licenses") {
    panel = <LicensesPanel onError={onError} />;
  } else {
    panel = (
      <>
        <Section title={t("privacy")}>
          <p>
            {t.rich("privacyText", {
              noTelemetry: <strong>{t("noTelemetry")}</strong>,
              updates: <strong>{t("tabUpdates")}</strong>,
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => void api.openDataFolder().catch(onError)}
            >
              {t("openDataFolder")}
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
              {t("viewSource")}
            </button>
          </div>
        </Section>
        {info ? (
          <Section title={t("version")}>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
              <dt className="text-dim">{info.name}</dt>
              <dd className="font-mono text-ui-12">{info.version}</dd>
              <dt className="text-dim">Electron</dt>
              <dd className="font-mono text-ui-12">{info.electron}</dd>
              <dt className="text-dim">{t("platform")}</dt>
              <dd className="font-mono text-ui-12">{info.platform}</dd>
              <dt className="text-dim">{t("license")}</dt>
              <dd>MIT</dd>
            </dl>
            <div className="flex border-t border-line pt-3">
              <button type="button" className={buttonClass} onClick={() => selectTab("updates")}>
                {t("tabUpdates")}
              </button>
            </div>
          </Section>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar>
        <h1 className="text-ui-13 font-medium">{t("settings")}</h1>
      </TopBar>
      <div className="shrink-0 border-b border-line">
        <div
          ref={tabsRef}
          role="tablist"
          aria-label={t("settings")}
          onKeyDown={(event) => {
            const next = nextSettingsTab(tab, event.key);
            if (next) {
              event.preventDefault();
              selectTab(next);
              tabsRef.current?.querySelector<HTMLElement>(`#settings-tab-${next}`)?.focus();
            }
          }}
          className="mx-auto flex w-fit max-w-full gap-1 overflow-x-auto overflow-y-hidden px-5"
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
              className={`flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-ui-13 ${
                tab === item.id
                  ? "border-accent font-medium text-fg"
                  : "border-transparent text-dim hover:text-fg"
              }`}
            >
              <TabIcon id={item.id} selected={tab === item.id} />
              {t(item.label)}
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
