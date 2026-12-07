import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  isHostName,
  isRemotePort,
  MAX_REMOTE_HOSTS,
  needsCertificate,
  type MadeCertificateKind,
  type RemoteAddress,
  type RemoteSettings,
  type RemoteError,
  type RemoteState,
} from "../../shared/remote";
import type { Settings } from "../../shared/types";
import { api } from "../lib/api";
import { useMessages, type Translator } from "../lib/i18n";
import { qrModules, qrPath } from "../lib/qr";
import { formatRelativeTime } from "../lib/time";
import { settingsRemoteMessages } from "../messages/settings-remote";
import { ConfirmDialog } from "./ConfirmDialog";
import { CopyButton } from "./CopyButton";
import { AlertIcon } from "./Icons";
import { Picker } from "./Picker";

const buttonClass =
  "h-8 shrink-0 rounded-lg border border-line-strong px-3 text-ui-12 hover:bg-hover disabled:opacity-50";
const inputClass =
  "h-8 min-w-0 rounded-lg border border-line bg-canvas px-2.5 font-mono text-ui-12 placeholder:text-faint focus:border-line-strong";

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
      <span className="flex shrink-0 items-center gap-2">{props.children}</span>
    </div>
  );
}

function Switch(props: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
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
        onClick={() => props.onChange(!props.checked)}
        className={`relative h-5 w-9 rounded-full transition-colors ${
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

function addressLabel(
  entry: RemoteAddress,
  t: Translator<keyof typeof settingsRemoteMessages.en>,
  https: boolean,
): string {
  return entry.kind === "tailscale"
    ? `${entry.address} · Tailscale`
    : entry.kind === "loopback"
      ? t("addressLoopback", { address: entry.address })
      : https || !needsCertificate(entry.kind)
        ? `${entry.address} · ${entry.name}`
        : t("addressNeedsCertificate", { address: entry.address, name: entry.name });
}

/** Why remote access is not listening, in the app's language. */
function errorText(
  error: RemoteError,
  t: Translator<keyof typeof settingsRemoteMessages.en>,
): string {
  switch (error.kind) {
    case "portInUse":
      return t("errorPortInUse", { port: error.port });
    case "portDenied":
      return t("errorPortDenied", { port: error.port });
    case "addressGone":
      return t("errorAddressGone", { address: error.address });
    case "needsCertificate":
      return t("errorNeedsCertificate");
    case "notBuilt":
      return t("errorNotBuilt");
    case "other":
      return error.message;
  }
}

/** A certificate with less than this left is said to expire soon. */
const EXPIRES_SOON_MS = 14 * 24 * 60 * 60 * 1000;

/** The pairing link as a QR code, always dark on white so a camera reads it in either theme. */
function QrCode({ text, label }: { text: string; label?: string }) {
  const t = useMessages(settingsRemoteMessages);
  const code = useMemo(() => {
    try {
      const modules = qrModules(text);
      return { size: modules.length + 8, path: qrPath(modules) };
    } catch {
      return null;
    }
  }, [text]);
  if (!code) {
    return null;
  }
  return (
    <svg
      role="img"
      aria-label={label ?? t("qrCode")}
      viewBox={`0 0 ${code.size} ${code.size}`}
      shapeRendering="crispEdges"
      className="h-44 w-44 shrink-0 rounded-lg bg-white"
    >
      <path d={code.path} fill="#000" />
    </svg>
  );
}

type RemoteTranslator = Translator<keyof typeof settingsRemoteMessages.en>;

/** One way to get a certificate: what it is, whether it is the one in use, and its button. */
function CertificateMethod(props: {
  title: string;
  description: ReactNode;
  note?: ReactNode;
  recommended?: boolean;
  active: boolean;
  t: RemoteTranslator;
  children: ReactNode;
}) {
  const { t } = props;
  return (
    <div
      className={`flex items-start gap-4 rounded-lg border px-3.5 py-3 ${
        props.active ? "border-accent/50 bg-accent/5" : "border-line bg-canvas"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-ui-13 font-medium">{props.title}</span>
          {props.recommended ? (
            <span className="rounded-md bg-accent/12 px-1.5 py-px text-ui-10.5 font-medium text-accent">
              {t("recommended")}
            </span>
          ) : null}
          {props.active ? (
            <span className="rounded-md border border-line-strong px-1.5 py-px text-ui-10.5 font-medium text-dim">
              {t("inUse")}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 text-ui-12 leading-relaxed text-dim">{props.description}</p>
        {props.note ? (
          <p className="mt-1 text-ui-11.5 leading-relaxed text-faint">{props.note}</p>
        ) : null}
      </div>
      <div className="shrink-0 pt-0.5">{props.children}</div>
    </div>
  );
}

/**
 * The app's own authority, once made: the fingerprint to compare with what a device shows
 * when it installs it, and a way to delete it. Devices install it under "Pair a device".
 */
function AuthorityInfo(props: {
  authority: NonNullable<RemoteState["authority"]>;
  t: RemoteTranslator;
  onDelete: () => void;
}) {
  const { authority, t } = props;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3.5">
      <h3 className="text-ui-13 font-medium">{t("authorityTitle")}</h3>
      <p className="text-ui-12 leading-relaxed text-dim">{t("authorityText")}</p>
      <div className="text-ui-11.5 leading-relaxed text-faint">
        {t("fingerprint")}
        <code className="mt-0.5 block font-mono break-all text-dim select-all">
          {authority.fingerprint}
        </code>
      </div>
      <div className="flex justify-end">
        <button type="button" onClick={props.onDelete} className={buttonClass}>
          {t("deleteAuthority")}
        </button>
      </div>
    </div>
  );
}

/** A link with its QR code, to open on the device. */
function LinkCode(props: { url: string; qrLabel?: string; copyLabel: string }) {
  return (
    <div className="flex items-start gap-4">
      <QrCode text={props.url} label={props.qrLabel} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-start gap-1 rounded-lg border border-line bg-canvas py-1.5 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 font-mono text-ui-11.5 leading-relaxed break-all select-all">
            {props.url}
          </code>
          <CopyButton getText={() => props.url} label={props.copyLabel} />
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → Remote access: turn it on, pick where it listens, pair devices with the link
 * or its QR code, and remove them again.
 */
export function RemoteAccessPanel(props: {
  settings: Settings;
  onSettingsChange: (settings: Settings) => void;
  onError: (error: unknown) => void;
}) {
  const { onError } = props;
  const t = useMessages(settingsRemoteMessages);
  const [state, setState] = useState<RemoteState | null>(null);
  const remote = props.settings.remoteAccess;
  const [port, setPort] = useState(String(remote.port));
  const [hosts, setHosts] = useState(remote.hosts.join(", "));
  const [certFile, setCertFile] = useState(remote.certFile);
  const [keyFile, setKeyFile] = useState(remote.keyFile);
  /** The certificate action running, if any: its button says so, the others wait. */
  const [working, setWorking] = useState<"tailscale" | MadeCertificateKind | null>(null);
  const [deletingAuthority, setDeletingAuthority] = useState(false);
  // What was saved elsewhere (Tailscale's certificate) shows in the boxes.
  const [savedFiles, setSavedFiles] = useState(`${remote.certFile}\n${remote.keyFile}`);
  if (savedFiles !== `${remote.certFile}\n${remote.keyFile}`) {
    setSavedFiles(`${remote.certFile}\n${remote.keyFile}`);
    setCertFile(remote.certFile);
    setKeyFile(remote.keyFile);
  }
  const https = Boolean(remote.certFile);
  const filesChanged = certFile.trim() !== remote.certFile || keyFile.trim() !== remote.keyFile;
  const filesValid = Boolean(certFile.trim()) === Boolean(keyFile.trim());
  const certificate = state?.certificate ?? null;
  const kind = state?.certificateKind ?? null;
  /** Run a certificate action, then show what it changed. */
  const certificateAction = (
    action: "tailscale" | MadeCertificateKind,
    run: () => Promise<RemoteState>,
  ) => {
    setWorking(action);
    run()
      .then(async (next) => {
        setState(next);
        props.onSettingsChange(await api.getSettings());
      })
      .catch(onError)
      .finally(() => setWorking(null));
  };

  useEffect(() => {
    const load = () => void api.remoteState().then(setState, onError);
    load();
    return api.onRemoteChanged(load);
  }, [onError]);

  const save = (patch: Partial<RemoteSettings>) => {
    api
      .updateSettings({ remoteAccess: { ...remote, ...patch } })
      .then(props.onSettingsChange, onError);
  };

  const portNumber = Number(port);
  const hostList = hosts
    .split(/[\s,]+/)
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const hostsValid = hostList.length <= MAX_REMOTE_HOSTS && hostList.every(isHostName);
  const addresses = state?.addresses ?? [];
  const options = (
    addresses.some((entry) => entry.address === remote.address)
      ? addresses
      : [
          { address: remote.address, name: t("notAvailableNow"), kind: "lan" as const },
          ...addresses,
        ]
  ).map((entry) => ({
    value: entry.address,
    label: addressLabel(entry, t, https),
    // Plain HTTP is never served there: set a certificate first.
    disabled: !https && needsCertificate(entry.kind),
  }));
  const overNetwork = !remote.address.startsWith("127.");
  const pairDescription = t("pairDescription");

  return (
    <>
      <Section title={t("title")} description={t("description")}>
        <Switch
          label={t("allowDevices")}
          hint={t("allowDevicesHint")}
          checked={remote.enabled}
          onChange={(enabled) => save({ enabled })}
        />
        {remote.enabled && state?.error ? (
          <p role="alert" className="flex gap-2 text-ui-12 text-amber-600 dark:text-amber-400">
            <AlertIcon className="mt-0.5 h-3.5 w-3.5" />
            <span>{t("notListening", { error: errorText(state.error, t) })}</span>
          </p>
        ) : null}
        <div className="flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/8 px-3 py-2.5 text-ui-12 leading-relaxed">
          <AlertIcon className="mt-0.5 h-3.5 w-3.5 text-amber-500" />
          <span>
            {t.rich("warning", {
              lead: <strong>{t("warningLead")}</strong>,
            })}
          </span>
        </div>
      </Section>

      <Section title={t("whereItListens")}>
        <Row label={t("address")} hint={t("addressHint")}>
          <Picker
            label={t("address")}
            value={remote.address}
            options={options}
            onChange={(address) => save({ address })}
          />
        </Row>
        <Row label={t("port")} hint={t("portHint")}>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (isRemotePort(portNumber)) save({ port: portNumber });
            }}
          >
            <input
              value={port}
              inputMode="numeric"
              aria-label={t("port")}
              onChange={(event) => setPort(event.target.value)}
              className={`${inputClass} w-24`}
            />
            <button
              type="submit"
              disabled={!isRemotePort(portNumber) || portNumber === remote.port}
              className={buttonClass}
            >
              {t("save")}
            </button>
          </form>
        </Row>
        <Row
          label={t("otherNames")}
          hint={t.rich("otherNamesHint", { example: <code>my-pc.example.ts.net</code> })}
        >
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (hostsValid) save({ hosts: hostList });
            }}
          >
            <input
              value={hosts}
              aria-label={t("otherNames")}
              aria-invalid={!hostsValid}
              placeholder="my-pc.example.ts.net"
              onChange={(event) => setHosts(event.target.value)}
              className={`${inputClass} w-56 ${hostsValid ? "" : "border-red-500/60"}`}
            />
            <button
              type="submit"
              disabled={!hostsValid || hostList.join(",") === remote.hosts.join(",")}
              className={buttonClass}
            >
              {t("save")}
            </button>
          </form>
        </Row>
        <Switch
          label={t("allowApprovalChanges")}
          hint={t("allowApprovalChangesHint")}
          checked={remote.allowApprovalChanges}
          onChange={(allowApprovalChanges) => save({ allowApprovalChanges })}
        />
      </Section>

      <Section title={t("https")} description={t("httpsDescription")}>
        <p className="text-ui-12 text-dim">
          {certificate
            ? t(
                Date.parse(certificate.validTo) - Date.now() < EXPIRES_SOON_MS
                  ? "httpsExpiresSoon"
                  : "httpsOn",
                {
                  names:
                    [...certificate.names, ...certificate.addresses].join(", ") || remote.address,
                  date: new Date(certificate.validTo).toLocaleDateString(t.locale, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  }),
                },
              )
            : https
              ? null
              : t("httpsOff")}
        </p>
        <div className="flex flex-col gap-2">
          <CertificateMethod
            t={t}
            title={t("methodTailscale")}
            recommended
            active={kind === "tailscale"}
            description={t("methodTailscaleText")}
            note={t.rich("tailscaleCertificateHint", { command: <code>tailscale cert</code> })}
          >
            <button
              type="button"
              disabled={working !== null}
              onClick={() => certificateAction("tailscale", () => api.remoteTailscaleCertificate())}
              className={buttonClass}
            >
              {working === "tailscale"
                ? t("working")
                : kind === "tailscale"
                  ? t("renewCertificate")
                  : t("tailscaleCertificate")}
            </button>
          </CertificateMethod>
          {(["authority", "self-signed"] as const).map((made) => (
            <CertificateMethod
              key={made}
              t={t}
              title={t(made === "authority" ? "methodAuthority" : "methodSelfSigned")}
              active={kind === made}
              description={t(made === "authority" ? "methodAuthorityText" : "methodSelfSignedText")}
            >
              <button
                type="button"
                disabled={working !== null || !state?.canMakeCertificate}
                onClick={() => certificateAction(made, () => api.remoteMakeCertificate(made))}
                className={buttonClass}
              >
                {working === made
                  ? t("working")
                  : kind === made
                    ? t("makeCertificateAgain")
                    : t("makeCertificate")}
              </button>
            </CertificateMethod>
          ))}
          {state && !state.canMakeCertificate ? (
            <p className="text-ui-11.5 text-faint">{t("noPrivateAddress")}</p>
          ) : null}
        </div>
        {state?.authority ? (
          <AuthorityInfo
            t={t}
            authority={state.authority}
            onDelete={() => setDeletingAuthority(true)}
          />
        ) : null}
        <details className="group">
          <summary className="cursor-pointer text-ui-12 text-dim select-none hover:text-fg">
            {t("ownFiles")}
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <p className="text-ui-12 leading-relaxed text-dim">{t("ownFilesText")}</p>
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (filesValid) save({ certFile: certFile.trim(), keyFile: keyFile.trim() });
              }}
            >
              <Row label={t("certFile")} hint={t("certFileHint")}>
                <input
                  value={certFile}
                  aria-label={t("certFile")}
                  spellCheck={false}
                  onChange={(event) => setCertFile(event.target.value)}
                  className={`${inputClass} w-72`}
                />
              </Row>
              <Row label={t("keyFile")} hint={t("keyFileHint")}>
                <input
                  value={keyFile}
                  aria-label={t("keyFile")}
                  spellCheck={false}
                  onChange={(event) => setKeyFile(event.target.value)}
                  className={`${inputClass} w-72`}
                />
              </Row>
              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={!filesValid || !filesChanged}
                  className={buttonClass}
                >
                  {t("save")}
                </button>
              </div>
            </form>
          </div>
        </details>
        {https ? (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => save({ certFile: "", keyFile: "" })}
              className={buttonClass}
            >
              {t("removeCertificate")}
            </button>
          </div>
        ) : null}
      </Section>
      {deletingAuthority ? (
        <ConfirmDialog
          title={t("deleteAuthorityTitle")}
          confirmLabel={t("deleteAuthority")}
          onConfirm={async () => {
            try {
              setState(await api.remoteDeleteAuthority());
              props.onSettingsChange(await api.getSettings());
            } catch (error) {
              onError(error);
            }
          }}
          onClose={() => setDeletingAuthority(false)}
        >
          {t("deleteAuthorityText")}
        </ConfirmDialog>
      ) : null}

      {remote.enabled && state?.running ? (
        <Section
          title={t("pairDevice")}
          description={
            overNetwork
              ? pairDescription
              : t(remote.hosts.length > 0 ? "pairDescriptionNames" : "pairDescriptionLoopback", {
                  description: pairDescription,
                })
          }
        >
          {state.pairingLocked ? (
            <p role="alert" className="text-ui-12 text-amber-600 dark:text-amber-400">
              {t("pairingLocked")}
            </p>
          ) : null}
          {kind === "authority" && state.authority?.url ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-ui-13 font-medium">{t("setupStep")}</h3>
              <p className="text-ui-12 leading-relaxed text-dim">{t("setupStepText")}</p>
              <LinkCode
                url={state.authority.url}
                qrLabel={t("setupQr")}
                copyLabel={t("copyLink")}
              />
              <h3 className="mt-2 text-ui-13 font-medium">{t("pairStep")}</h3>
              <p className="text-ui-12 leading-relaxed text-dim">{t("pairStepText")}</p>
            </div>
          ) : null}
          {state.pairingUrl ? <LinkCode url={state.pairingUrl} copyLabel={t("copyLink")} /> : null}
          <div>
            <button
              type="button"
              onClick={() => void api.remoteNewPairingLink().then(setState, onError)}
              className={buttonClass}
            >
              {t("newPairingLink")}
            </button>
          </div>
        </Section>
      ) : null}

      <Section
        title={t("pairedDevices")}
        description={state && state.sessions.length > 0 ? t("pairedDescription") : t("noDevices")}
      >
        {state && state.sessions.length > 0 ? (
          <>
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-canvas">
              {state.sessions.map((session) => (
                <li key={session.id} className="flex h-10 items-center gap-3 pr-1.5 pl-3">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full ${session.connected ? "bg-emerald-500" : "bg-line-strong"}`}
                  />
                  <span className="min-w-0 flex-1 truncate">{session.device}</span>
                  <span className="shrink-0 text-ui-12 text-dim">
                    {session.connected
                      ? t("connected")
                      : t("lastSeen", { time: formatRelativeTime(session.lastSeenAt) })}
                  </span>
                  <button
                    type="button"
                    aria-label={t("removeDevice", { device: session.device })}
                    onClick={() => void api.remoteRevoke(session.id).then(setState, onError)}
                    className="h-7 shrink-0 rounded-md px-2 text-ui-12 text-dim hover:bg-hover hover:text-fg"
                  >
                    {t("remove")}
                  </button>
                </li>
              ))}
            </ul>
            <div>
              <button
                type="button"
                onClick={() => void api.remoteRevoke(null).then(setState, onError)}
                className={buttonClass}
              >
                {t("removeAll")}
              </button>
            </div>
          </>
        ) : null}
      </Section>
    </>
  );
}
