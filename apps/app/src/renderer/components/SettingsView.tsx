import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AppInfo } from "../../shared/ipc";
import {
  API_PROVIDER_IDS,
  BUILTIN_PROVIDER_LABELS,
  CHAT_WIDTHS,
  SEND_SHORTCUTS,
  UI_SCALES,
  effortKey,
  type AccountPlan,
  type AcpAgentConfig,
  type ApiProviderId,
  type ChatWidth,
  type EditorInfo,
  type ProviderId,
  type ProviderStatus,
  type SendShortcut,
  type Settings,
} from "../../shared/types";
import { api, describeError } from "../lib/api";
import { splitArgs } from "../lib/args";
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
  BranchIcon,
  ChatIcon,
  InfoIcon,
  KeyboardIcon,
  PlugIcon,
  PlusIcon,
  ScaleIcon,
  SettingsIcon,
} from "./Icons";
import { KeybindingsPanel } from "./KeybindingsPanel";
import { LicensesPanel, loadLicenses } from "./LicensesPanel";
import { Picker } from "./Picker";
import { ProviderLogo } from "./ProviderLogo";
import { TopBar } from "./TopBar";
import { UpdateCheckRow } from "./UpdateCheckRow";
import { describeUsage, useFlixaUsage } from "./UsageMeter";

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
  provider: ApiProviderId;
  status: ProviderStatus | undefined;
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onError: (error: unknown) => void;
}) {
  const [key, setKey] = useState("");
  const { provider } = props;
  const compatible = provider === "openai-compatible";
  const hasKey = props.status?.state === "ready" && !compatible;
  return (
    <Section
      title={BUILTIN_PROVIDER_LABELS[provider]}
      status={props.status?.state === "signed_out" ? { state: "signed_out" } : props.status}
      description={API_DESCRIPTIONS[provider]}
    >
      {compatible ? (
        <PathForm
          value={props.settings.openaiCompatibleBaseUrl}
          placeholder="http://localhost:11434/v1"
          onSave={(value) => props.onSettings({ openaiCompatibleBaseUrl: value })}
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
}) {
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");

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
              className="flex items-center gap-3 rounded-lg border border-line bg-canvas px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-medium">{agent.name}</span>
                  <StatusBadge status={props.statuses[`acp:${agent.id}`]} />
                </div>
                <code className="block truncate font-mono text-[12px] text-dim">
                  {[agent.command, ...agent.args].join(" ")}
                </code>
              </div>
              <button
                type="button"
                className={buttonClass}
                onClick={() => props.onChange(props.agents.filter((item) => item.id !== agent.id))}
              >
                Remove
              </button>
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

type ProviderTabId = "flixa" | "codex" | "claude-code" | "acp" | ApiProviderId;

/** The pages of the Providers tab: every built-in provider, and one for added agents. */
const PROVIDER_TABS: ReadonlyArray<{ id: ProviderTabId; label: string; group: string }> = [
  { id: "flixa", label: "Deni AI Flixa", group: "Deni AI" },
  { id: "codex", label: "Codex", group: "Agents on this computer" },
  { id: "claude-code", label: "Claude Code", group: "Agents on this computer" },
  { id: "acp", label: "ACP agents", group: "Agents on this computer" },
  ...API_PROVIDER_IDS.map((id) => ({
    id,
    label: BUILTIN_PROVIDER_LABELS[id],
    group: "API keys",
  })),
];

function isApiTab(tab: ProviderTabId): tab is ApiProviderId {
  return API_PROVIDER_IDS.includes(tab as ApiProviderId);
}

function loadProviderTab(): ProviderTabId {
  const saved = localStorage.getItem(PROVIDER_TAB_KEY);
  return PROVIDER_TABS.find((tab) => tab.id === saved)?.id ?? "flixa";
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
}) {
  const ref = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  const addMenu = usePresence(adding);

  const inUse = (tab: ProviderTabId) =>
    tab === "flixa" ||
    // The page in view stays listed while it is being set up.
    tab === props.value ||
    tab === props.defaultProvider ||
    (tab === "acp"
      ? props.agentCount > 0
      : props.statuses[tab]?.state === "ready" && !props.hidden.includes(tab));
  const listed = PROVIDER_TABS.filter((tab) => inUse(tab.id));
  const addable = PROVIDER_TABS.filter((tab) => !inUse(tab.id));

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
                    title={status.state === "ready" ? "Ready" : "Not set up"}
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

      {addable.length > 0 ? (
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
              className={`${addMenu.closing ? "pop-out" : "pop-in"} shadow-pop absolute top-full left-0 z-40 mt-1.5 flex w-56 origin-top-left flex-col rounded-xl border border-line bg-canvas p-1`}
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
  const [codexLogin, setCodexLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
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

  const [providerTab, setProviderTab] = useState<ProviderTabId>(loadProviderTab);
  const selectProviderTab = (next: ProviderTabId) => {
    setProviderTab(next);
    localStorage.setItem(PROVIDER_TAB_KEY, next);
  };

  const selectTab = (next: SettingsTabId) => {
    setTab(next);
    localStorage.setItem(TAB_KEY, next);
  };

  const codexStatus = statuses.codex;
  const flixaUsage = useFlixaUsage(statuses.flixa?.state === "ready", providersVersion);
  const editor = settings.preferredEditor || "file-manager";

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
              options={(editors.some((item) => item.id === editor)
                ? editors
                : [{ id: editor, label: editor }, ...editors]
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
          value={providerTab}
          statuses={statuses}
          agentCount={settings.acpAgents.length}
          defaultProvider={settings.defaultProvider}
          hidden={settings.hiddenProviders}
          onChange={selectProviderTab}
          onAdd={(next) => {
            selectProviderTab(next);
            // Adding a provider that was turned off turns it back on.
            if (settings.hiddenProviders.some((id) => id === next)) {
              updateSettings({
                hiddenProviders: settings.hiddenProviders.filter((id) => id !== next),
              });
            }
          }}
        />
        {/* A new page is a new panel, as with the settings tabs. */}
        <div key={providerTab} className="flex min-w-0 flex-1 flex-col gap-3">
          {providerTab === "flixa" ? (
            <>
              <Section
                title="Deni AI Flixa"
                status={statuses.flixa}
                description="Sign in with your Deni AI account. Requests go to the Flixa API and count toward your Deni AI usage."
              >
                {flixaUsage ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas px-3 py-2.5">
                    <span>{describeUsage(flixaUsage)}</span>
                    {flixaUsage.usedPercent === null ? null : (
                      <span className="h-1.5 overflow-hidden rounded-full bg-hover">
                        <span
                          className="block h-full rounded-full bg-accent"
                          style={{ width: `${flixaUsage.usedPercent}%` }}
                        />
                      </span>
                    )}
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
                label="Deni AI Flixa"
                settings={settings}
                version={providersVersion}
                plan={flixaUsage?.plan}
                onSettings={updateSettings}
              />
            </>
          ) : null}
          {providerTab === "codex" ? (
            <>
              <Section
                title="Codex"
                status={codexStatus}
                description="Runs OpenAI's Codex CLI with its own sign-in: your ChatGPT plan or an OpenAI API key. Codex's usage analytics and feedback uploads are turned off for sessions started here."
              >
                <div className="flex flex-wrap gap-2">
                  {codexStatus?.state === "ready" ? (
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => void api.signOutCodex().catch(onError)}
                    >
                      Sign out of Codex
                    </button>
                  ) : codexStatus?.state === "signed_out" ? (
                    <button
                      type="button"
                      className={primaryClass}
                      disabled={codexLogin.waiting}
                      onClick={() => {
                        setCodexLogin({ waiting: true, error: null });
                        api.startCodexLogin().then(
                          (result) =>
                            setCodexLogin({
                              waiting: false,
                              error: result.ok ? null : result.error,
                            }),
                          (error: unknown) =>
                            setCodexLogin({ waiting: false, error: describeError(error) }),
                        );
                      }}
                    >
                      {codexLogin.waiting ? "Waiting for the browser…" : "Sign in with ChatGPT"}
                    </button>
                  ) : null}
                </div>
                {codexLogin.error ? (
                  <p className="text-red-600 dark:text-red-400">{codexLogin.error}</p>
                ) : null}
                <PathForm
                  value={settings.codexPath}
                  placeholder="Path to codex (empty = auto-detect)"
                  onSave={(value) => updateSettings({ codexPath: value })}
                />
              </Section>

              <ProviderDefaults
                provider="codex"
                label="Codex"
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
            </>
          ) : null}
          {providerTab === "claude-code" ? (
            <>
              <Section
                title="Claude Code"
                status={statuses["claude-code"]}
                description="Runs Claude Code with its own sign-in. Claude Code's telemetry and error reporting are turned off for sessions started here, unless you allow telemetry below."
              >
                <PathForm
                  value={settings.claudeCodePath}
                  placeholder="Path to claude (empty = auto-detect)"
                  onSave={(value) => updateSettings({ claudeCodePath: value })}
                />
                <Toggle
                  label="Allow Claude Code telemetry"
                  hint="Off by default. With it on, Claude Code may send its own usage data and other non-essential traffic to Anthropic, and lists its older models too. Error reporting stays off. Flixa App itself still collects nothing."
                  checked={settings.claudeCodeTelemetry}
                  onChange={(claudeCodeTelemetry) => updateSettings({ claudeCodeTelemetry })}
                />
              </Section>

              <ProviderDefaults
                provider="claude-code"
                label="Claude Code"
                settings={settings}
                version={providersVersion}
                onSettings={updateSettings}
              />
            </>
          ) : null}
          {providerTab === "acp" ? (
            <AcpAgents
              agents={settings.acpAgents}
              statuses={statuses}
              onChange={(acpAgents) => updateSettings({ acpAgents })}
            />
          ) : null}
          {isApiTab(providerTab) ? (
            <>
              <ApiKeySection
                provider={providerTab}
                status={statuses[providerTab]}
                settings={settings}
                onSettings={updateSettings}
                onError={onError}
              />
              <ProviderDefaults
                provider={providerTab}
                label={BUILTIN_PROVIDER_LABELS[providerTab]}
                settings={settings}
                version={providersVersion}
                reasoningToggle
                onSettings={updateSettings}
              />
              <p className="px-1 text-[12px] leading-relaxed text-dim">
                API-key providers run Flixa's own tools and approval rules with the model you pick.
                Keys are encrypted with your system keychain.
              </p>
            </>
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
