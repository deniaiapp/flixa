import { useEffect, useMemo, useRef, useState } from "react";
import type { LicenseEntry, LicenseList } from "../../shared/types";
import { api } from "../lib/api";
import { countLicenses, filterLicenses, licenseLabel } from "../lib/licenses";
import { ChevronRightIcon, OpenIcon, SearchIcon, SpinnerIcon } from "./Icons";

const cardClass = "rounded-xl border border-line bg-raised p-5";
const linkButtonClass =
  "flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-[12px] hover:bg-hover";

function LicenseText({ entry }: { entry: LicenseEntry }) {
  return entry.text ? (
    <pre className="max-h-96 overflow-auto rounded-lg border border-line bg-canvas px-3.5 py-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-dim">
      {entry.text}
    </pre>
  ) : (
    <p className="text-[12px] text-dim">
      This package does not include a license file. It declares its license as {entry.license}.
    </p>
  );
}

function PackageRow({
  entry,
  onError,
}: {
  entry: LicenseEntry;
  onError: (error: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex h-9 w-full items-center gap-2.5 px-3 text-left hover:bg-hover/60"
      >
        <ChevronRightIcon
          className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="min-w-0 truncate font-mono text-[12px]">{entry.name}</span>
        <span className="shrink-0 font-mono text-[11px] text-faint">{entry.version}</span>
        <span className="min-w-0 flex-1" />
        <span className="shrink-0 rounded-md border border-line-strong px-1.5 py-px text-[10.5px] font-medium text-dim">
          {licenseLabel(entry.license)}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2.5 px-3 pt-1 pb-3 pl-9">
          {entry.repository ? (
            <button
              type="button"
              className={`${linkButtonClass} self-start`}
              data-tooltip={entry.repository}
              onClick={() => void api.openExternal(entry.repository ?? "").catch(onError)}
            >
              <OpenIcon className="h-3 w-3" />
              Source
            </button>
          ) : null}
          <LicenseText entry={entry} />
        </div>
      ) : null}
    </li>
  );
}

/** Settings → Licenses: the app's own license and those of everything shipped with it. */
/**
 * The list is part of the build, so it is read once and kept. Reading it again each time the
 * tab opens would flash a loading line before content that is the same every time.
 */
let loadedList: LicenseList | null = null;
let loading: Promise<LicenseList> | null = null;

/** Start reading the list ahead of time (the settings view does, so the tab opens filled in). */
export function loadLicenses(): Promise<LicenseList> {
  loading ??= api.listLicenses().then(
    (list) => {
      loadedList = list;
      return list;
    },
    (error: unknown) => {
      // Let the next attempt try again.
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** How long a first read may take before a loading line shows. */
const LOADING_NOTICE_MS = 400;

export function LicensesPanel({ onError }: { onError: (error: unknown) => void }) {
  const [list, setList] = useState<LicenseList | null>(loadedList);
  const [slow, setSlow] = useState(false);
  const [query, setQuery] = useState("");
  const [license, setLicense] = useState<string | null>(null);
  const [appOpen, setAppOpen] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (loadedList) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => setSlow(true), LOADING_NOTICE_MS);
    loadLicenses().then((loaded) => {
      if (!cancelled) setList(loaded);
    }, onError);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [onError]);

  const packages = list?.packages;
  const counts = useMemo(() => countLicenses(packages ?? []), [packages]);
  const shown = useMemo(
    () => filterLicenses(packages ?? [], query, license),
    [packages, query, license],
  );

  // Another search or filter is another list: it starts at its top.
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [query, license]);

  if (!list) {
    // Nothing for a moment rather than a line that would only flash by.
    return slow ? (
      <div className="flex items-center gap-2 p-2 text-[13px] text-faint">
        <SpinnerIcon className="h-3.5 w-3.5" /> Reading licenses…
      </div>
    ) : null;
  }

  return (
    <>
      <section className={cardClass}>
        <div className="flex items-center gap-2">
          <h2 className="text-[14px] font-semibold">{list.app?.name ?? "Deni AI Flixa App"}</h2>
          <span className="rounded-md border border-line-strong px-1.5 py-px text-[10.5px] font-medium text-dim">
            {list.app?.license ?? "MIT"}
          </span>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-dim">
          Flixa App is open source. You may use, copy, change, and share it under its license.
        </p>
        {list.app ? (
          <div className="mt-3 flex flex-col gap-2.5">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={linkButtonClass}
                aria-expanded={appOpen}
                onClick={() => setAppOpen((value) => !value)}
              >
                {appOpen ? "Hide the license" : "Read the license"}
              </button>
              {list.app.repository ? (
                <button
                  type="button"
                  className={linkButtonClass}
                  data-tooltip={list.app.repository}
                  onClick={() => void api.openExternal(list.app?.repository ?? "").catch(onError)}
                >
                  <OpenIcon className="h-3 w-3" />
                  Source
                </button>
              ) : null}
            </div>
            {appOpen ? <LicenseText entry={list.app} /> : null}
          </div>
        ) : null}
      </section>

      <section className={cardClass}>
        <h2 className="text-[14px] font-semibold">Third-party software</h2>
        {list.generated ? (
          <>
            <p className="mt-1.5 text-[13px] leading-relaxed text-dim">
              {list.packages.length} packages from other authors ship with the app. Each is listed
              with the license it was published under.
            </p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {counts.map(([label, count]) => (
                <li key={label}>
                  <button
                    type="button"
                    aria-pressed={license === label}
                    data-tooltip={license === label ? "Show every package" : `Show only ${label}`}
                    onClick={() => setLicense(license === label ? null : label)}
                    className={`flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] hover:bg-hover ${
                      license === label ? "border-accent text-fg" : "border-line text-dim"
                    }`}
                  >
                    {label}
                    <span className="text-faint tabular-nums">{count}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex h-8 items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 text-dim focus-within:border-line-strong">
              <SearchIcon className="h-3.5 w-3.5" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search packages…"
                aria-label="Search packages"
                className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg placeholder:text-faint"
              />
              <span className="shrink-0 text-[11.5px] text-faint tabular-nums">
                {shown.length === list.packages.length
                  ? list.packages.length
                  : `${shown.length} of ${list.packages.length}`}
              </span>
            </div>
            {shown.length === 0 ? (
              <p className="mt-3 text-[13px] text-faint">No packages match.</p>
            ) : (
              // The list scrolls by itself, so the filters above it and the rest of the page
              // stay where they are.
              <ul
                ref={listRef}
                tabIndex={0}
                aria-label="Packages"
                className="mt-3 max-h-[min(32rem,55vh)] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line bg-canvas"
              >
                {shown.map((entry) => (
                  <PackageRow
                    key={`${entry.name}@${entry.version}`}
                    entry={entry}
                    onError={onError}
                  />
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="mt-1.5 text-[13px] leading-relaxed text-dim">
            The list of packages is made when the app is built, so it is not available in a
            development run. Build the app to see it.
          </p>
        )}
      </section>

      {list.chromiumNotices ? (
        <section className={cardClass}>
          <h2 className="text-[14px] font-semibold">Chromium and Electron components</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-dim">
            Electron includes Chromium, Node.js, and many other components. Their notices come with
            the app as one file, which opens in your browser.
          </p>
          <button
            type="button"
            className={`${linkButtonClass} mt-3`}
            onClick={() => void api.openChromiumLicenses().catch(onError)}
          >
            <OpenIcon className="h-3 w-3" />
            Open the notices
          </button>
        </section>
      ) : null}
    </>
  );
}
