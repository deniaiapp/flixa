import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AppInfo } from "../../shared/ipc";
import {
  API_PROVIDER_IDS,
  BUILTIN_PROVIDER_LABELS,
  type AcpAgentConfig,
  type ApiProviderId,
  type ProviderId,
  type ProviderStatus,
  type Settings,
} from "../../shared/types";
import { api, describeError } from "../lib/api";
import { splitArgs } from "../lib/args";
import { TopBar } from "./TopBar";
import { describeUsage, useFlixaUsage } from "./UsageMeter";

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

function GroupHeading({ children }: { children: ReactNode }) {
  return <h2 className="mt-4 px-1 text-[12px] font-medium text-faint first:mt-0">{children}</h2>;
}

export function SettingsView(props: {
  settings: Settings;
  /** Bumped when a provider's sign-in or configuration changes. */
  providersVersion: number;
  onSettingsChange: (settings: Settings) => void;
  onError: (error: unknown) => void;
}) {
  const { settings, providersVersion, onSettingsChange, onError } = props;
  const [statuses, setStatuses] = useState<Partial<Record<ProviderId, ProviderStatus>>>({});
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [flixaLogin, setFlixaLogin] = useState<
    | { state: "idle" }
    | { state: "waiting"; code?: string; url?: string }
    | { state: "error"; message: string }
  >({ state: "idle" });
  const [codexLogin, setCodexLogin] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });

  const refresh = useCallback(() => {
    api.listProviders().then((providers) => {
      for (const provider of providers) {
        api.providerStatus(provider.id).then(
          (status) => setStatuses((previous) => ({ ...previous, [provider.id]: status })),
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

  const codexStatus = statuses.codex;
  const flixaUsage = useFlixaUsage(statuses.flixa?.state === "ready", providersVersion);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <TopBar>
        <h1 className="text-[13px] font-medium">Settings</h1>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-2xl flex-col gap-3 px-6 py-8">
          <GroupHeading>Deni AI</GroupHeading>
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
                  One pool shared with Deni AI chat and Deni Run. A model's tier sets how fast it
                  spends it: the model list shows each model's tier and multiplier.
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

          <GroupHeading>Agents on this computer</GroupHeading>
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
                        setCodexLogin({ waiting: false, error: result.ok ? null : result.error }),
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

          <Section
            title="Claude Code"
            status={statuses["claude-code"]}
            description="Runs Claude Code with its own sign-in. Claude Code's telemetry and error reporting are turned off for sessions started here."
          >
            <PathForm
              value={settings.claudeCodePath}
              placeholder="Path to claude (empty = auto-detect)"
              onSave={(value) => updateSettings({ claudeCodePath: value })}
            />
          </Section>

          <AcpAgents
            agents={settings.acpAgents}
            statuses={statuses}
            onChange={(acpAgents) => updateSettings({ acpAgents })}
          />

          <GroupHeading>API keys</GroupHeading>
          <p className="-mt-1 px-1 text-[12px] leading-relaxed text-dim">
            These run Flixa's own tools and approval rules with the model you pick. Keys are
            encrypted with your system keychain.
          </p>
          {API_PROVIDER_IDS.map((provider) => (
            <ApiKeySection
              key={provider}
              provider={provider}
              status={statuses[provider]}
              settings={settings}
              onSettings={updateSettings}
              onError={onError}
            />
          ))}

          <GroupHeading>App</GroupHeading>
          <Section title="Appearance">
            <div className="flex items-center justify-between gap-3">
              <span id="theme-label">Theme</span>
              <div
                role="radiogroup"
                aria-labelledby="theme-label"
                className="flex rounded-lg border border-line bg-canvas p-0.5"
              >
                {THEMES.map((theme) => (
                  <button
                    key={theme.value}
                    type="button"
                    role="radio"
                    aria-checked={settings.theme === theme.value}
                    onClick={() => updateSettings({ theme: theme.value })}
                    className={`h-7 rounded-md px-3 text-[12px] ${
                      settings.theme === theme.value
                        ? "bg-hover font-medium text-fg"
                        : "text-dim hover:text-fg"
                    }`}
                  >
                    {theme.label}
                  </button>
                ))}
              </div>
            </div>
          </Section>

          <Section title="Notifications">
            <label className="flex items-center justify-between gap-3">
              <span>
                Notify when a run finishes or needs approval
                <span className="block text-[12px] text-dim">
                  Only while the window is in the background. Shown by your system; nothing is sent
                  anywhere.
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.notifications}
                onChange={(event) => updateSettings({ notifications: event.target.checked })}
                className="h-4 w-4 accent-(--color-accent)"
              />
            </label>
          </Section>

          <Section title="Privacy">
            <p>
              Flixa App has <strong>no telemetry</strong>: no analytics, usage tracking, crash
              reporting, or update pings. Threads and settings stay in this computer's app data
              folder. The app only talks to the providers you use and opens links you click in your
              browser.
            </p>
            <button
              type="button"
              className={`${buttonClass} self-start`}
              onClick={() =>
                void api
                  .openExternal("https://github.com/deniaiapp/flixa/tree/main/apps/app")
                  .catch(onError)
              }
            >
              View the source code
            </button>
          </Section>

          {info ? (
            <p className="pt-2 text-center text-[12px] text-faint">
              {info.name} {info.version} · Electron {info.electron} · MIT License
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
