import { useEffect, useId, type ReactNode } from "react";
import type { AgentProgram, AppUpdateState, Settings } from "../../shared/types";
import { api } from "../lib/api";
import { useMessages, type Translator } from "../lib/i18n";
import { useUpdates } from "../lib/use-updates";
import { updatesMessages } from "../messages/updates";
import { SpinnerIcon } from "./Icons";
import { ProviderLogo } from "./ProviderLogo";

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-ui-13 hover:bg-hover disabled:opacity-50";
const primaryClass =
  "h-8 shrink-0 rounded-lg bg-accent px-3 text-ui-13 font-medium text-white hover:bg-accent-strong disabled:opacity-50";

type UpdatesTranslator = Translator<keyof typeof updatesMessages.en>;

function Section(props: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-raised p-5">
      <h2 className="mb-1.5 text-ui-14 font-semibold">{props.title}</h2>
      {props.description ? (
        <p className="mb-3 text-ui-13 leading-relaxed text-dim">{props.description}</p>
      ) : null}
      <div className="flex flex-col gap-3 text-ui-13">{props.children}</div>
    </section>
  );
}

function Switch(props: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 border-t border-line pt-3">
      <span className="min-w-0">
        <span id={id} className="block">
          {props.label}
        </span>
        <span className="mt-0.5 block text-ui-12 leading-snug text-dim">{props.hint}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={props.checked}
        aria-labelledby={id}
        onClick={() => props.onChange(!props.checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
          props.checked ? "bg-accent" : "bg-line-strong"
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
            props.checked ? "translate-x-4" : ""
          }`}
        />
      </button>
    </div>
  );
}

/** Why something failed, and the end of what the program wrote, when there is any. */
function Failure(props: { text: string; output?: string }) {
  return (
    <div role="alert" className="text-ui-12 text-red-600 dark:text-red-400">
      <p className="break-words whitespace-pre-wrap">{props.text}</p>
      {props.output ? (
        <pre className="mt-1.5 max-h-40 overflow-auto rounded-md bg-canvas p-2 font-mono text-ui-11.5 whitespace-pre-wrap text-dim">
          {props.output}
        </pre>
      ) : null}
    </div>
  );
}

function CheckLine(props: {
  t: UpdatesTranslator;
  checking: boolean;
  checkedAt: number | null;
  disabled?: boolean;
  onCheck: () => void;
  children?: ReactNode;
}) {
  const { t } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={buttonClass}
        disabled={props.checking || props.disabled}
        onClick={props.onCheck}
      >
        {t("checkForUpdates")}
      </button>
      {props.children}
      <span role="status" className="flex items-center gap-1.5 text-ui-12 text-dim">
        {props.checking ? (
          <>
            <SpinnerIcon className="h-3.5 w-3.5" /> {t("checking")}
          </>
        ) : props.checkedAt !== null ? (
          t("lastChecked", {
            time: new Date(props.checkedAt).toLocaleString(t.locale, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            }),
          })
        ) : null}
      </span>
    </div>
  );
}

function releaseText(app: AppUpdateState, t: UpdatesTranslator): string | null {
  if (!app.latest) {
    return app.checkedAt !== null && !app.checking && !app.error ? t("newestVersion") : null;
  }
  const { version, publishedAt } = app.latest;
  const time = Date.parse(publishedAt);
  return Number.isNaN(time)
    ? t("versionAvailable", { version })
    : t("versionAvailableReleased", {
        version,
        date: new Date(time).toLocaleDateString(t.locale),
      });
}

function AppUpdates(props: { app: AppUpdateState; onError: (error: unknown) => void }) {
  const { app, onError } = props;
  const t = useMessages(updatesMessages);
  const { latest, installing, error } = app;
  const text = releaseText(app, t);
  return (
    <>
      {text ? <p className={latest ? "font-medium" : ""}>{text}</p> : null}
      <CheckLine
        t={t}
        checking={app.checking}
        checkedAt={app.checkedAt}
        disabled={installing !== null}
        onCheck={() => void api.checkForUpdate().catch(onError)}
      >
        {latest && app.installable ? (
          <button
            type="button"
            className={primaryClass}
            disabled={installing !== null}
            data-tooltip={t("installHint")}
            onClick={() => void api.installUpdate().catch(onError)}
          >
            {t("installAndRestart")}
          </button>
        ) : null}
        {latest ? (
          <button
            type="button"
            className={app.installable ? buttonClass : primaryClass}
            onClick={() => void api.openExternal(latest.url).catch(onError)}
          >
            {t("openReleasePage")}
          </button>
        ) : null}
      </CheckLine>
      {latest && !app.installable ? (
        <p className="text-ui-12 text-dim">{t("installByHand")}</p>
      ) : null}
      {installing ? (
        <p role="status" className="flex items-center gap-1.5 text-ui-12">
          <SpinnerIcon className="h-3.5 w-3.5" />
          {installing.phase === "downloading"
            ? t("downloading", {
                percent: Math.floor((installing.received / installing.total) * 100),
              })
            : t("installing")}
        </p>
      ) : null}
      {error ? (
        <Failure
          text={
            error.kind === "busy"
              ? t("appBusy")
              : error.kind === "failed"
                ? error.message
                : error.output
          }
        />
      ) : null}
    </>
  );
}

function AgentRow(props: {
  program: AgentProgram;
  /** The newest versions were looked up. */
  checked: boolean;
  onError: (error: unknown) => void;
}) {
  const { program, checked, onError } = props;
  const t = useMessages(updatesMessages);
  const { version, latest, updateAvailable, command, error } = program;
  const update = () => void api.updateAgent(program.id).catch(onError);
  // Without a version to compare, the agent's own command may still find a newer one.
  const canTry = checked && command !== null && (latest === null || version === null);
  return (
    <li className="flex flex-col gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-3">
        <ProviderLogo id={program.provider} className="h-5 w-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{program.label}</span>
            <span className="font-mono text-ui-12 text-dim">{version ?? t("unknownVersion")}</span>
          </p>
          <p className="truncate text-ui-12 text-dim">
            {command ? (
              <code className="font-mono text-ui-11.5">{command}</code>
            ) : (
              t("updateByHand")
            )}
          </p>
        </div>
        {program.updating ? (
          <span role="status" className="flex shrink-0 items-center gap-1.5 text-ui-12 text-dim">
            <SpinnerIcon className="h-3.5 w-3.5" /> {t("updating")}
          </span>
        ) : updateAvailable && command ? (
          <button type="button" className={primaryClass} onClick={update}>
            {t("updateTo", { version: latest ?? "" })}
          </button>
        ) : updateAvailable ? (
          <span className="shrink-0 text-ui-12">
            {t("versionAvailable", { version: latest ?? "" })}
          </span>
        ) : canTry ? (
          <button
            type="button"
            className={buttonClass}
            data-tooltip={t("latestUnknown")}
            onClick={update}
          >
            {t("update")}
          </button>
        ) : checked && latest !== null ? (
          <span className="shrink-0 text-ui-12 text-emerald-600 dark:text-emerald-400">
            {t("upToDate")}
          </span>
        ) : null}
      </div>
      {error ? (
        <Failure
          text={
            error.kind === "busy"
              ? t("agentBusy", { agent: program.label })
              : error.kind === "unchanged"
                ? t("agentUnchanged")
                : error.message
          }
          output={error.kind === "unchanged" ? error.output : undefined}
        />
      ) : null}
    </li>
  );
}

/**
 * Settings → Updates: a newer release of the app, and newer versions of the coding agents on
 * this computer. The app looks for either by itself only with its switch here, which is off
 * until the user turns it on, and installs one only when its button is clicked.
 */
export function UpdatesPanel(props: {
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onError: (error: unknown) => void;
}) {
  const { settings, onSettings, onError } = props;
  const t = useMessages(updatesMessages);
  const updates = useUpdates();
  useEffect(() => {
    // The installed versions only; the newest ones are looked up on a click.
    api.readAgentVersions().catch(onError);
  }, [onError]);
  if (!updates) {
    return null;
  }
  const { app, agents } = updates;
  const outdated = (agents.programs ?? []).filter(
    (program) => program.updateAvailable && program.command && !program.updating,
  );
  return (
    <>
      <Section
        title="Flixa App"
        description={t.rich("appDescription", {
          version: <span className="font-mono text-ui-12">{app.current}</span>,
        })}
      >
        <AppUpdates app={app} onError={onError} />
        <Switch
          label={t("autoCheckApp")}
          hint={t("autoCheckAppHint")}
          checked={settings.autoCheckAppUpdates}
          onChange={(autoCheckAppUpdates) => onSettings({ autoCheckAppUpdates })}
        />
      </Section>
      <Section title={t("agents")} description={t("agentsDescription")}>
        {agents.programs === null ? (
          <p role="status" className="flex items-center gap-1.5 text-dim">
            <SpinnerIcon className="h-3.5 w-3.5" /> {t("lookingForAgents")}
          </p>
        ) : agents.programs.length === 0 ? (
          <p className="text-dim">{t("noAgents")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {agents.programs.map((program) => (
              <AgentRow
                key={program.id}
                program={program}
                checked={agents.checkedAt !== null && !agents.checking}
                onError={onError}
              />
            ))}
          </ul>
        )}
        <CheckLine
          t={t}
          checking={agents.checking}
          checkedAt={agents.checkedAt}
          onCheck={() => void api.checkAgentUpdates().catch(onError)}
        >
          {outdated.length > 1 ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                for (const program of outdated) {
                  void api.updateAgent(program.id).catch(onError);
                }
              }}
            >
              {t("updateAll")}
            </button>
          ) : null}
        </CheckLine>
        <Switch
          label={t("autoCheckAgents")}
          hint={t("autoCheckAgentsHint")}
          checked={settings.autoCheckAgentUpdates}
          onChange={(autoCheckAgentUpdates) => onSettings({ autoCheckAgentUpdates })}
        />
      </Section>
    </>
  );
}
