import { Hono } from "hono";
import { html } from "hono/html";
import {
  queryClientSignalLogs,
  type ClientSignalLogEntry,
  type ClientSignalLogOutcome,
} from "../../utils/deni/clientSignalLog";
import { queryHttpErrorLogs, type HttpErrorLogEntry } from "../../utils/httpErrorLog";

export const adminLogsRouter = new Hono();

const PAGE_SIZE = 200;
const RANGES = [
  ["all", "Any time", 0],
  ["5m", "Last 5 minutes", 5 * 60_000],
  ["1h", "Last hour", 60 * 60_000],
  ["24h", "Last 24 hours", 24 * 60 * 60_000],
] as const;
const OUTCOMES: ClientSignalLogOutcome[] = [
  "allowed",
  "plan_allowed",
  "missing_rejected",
  "legacy_update_required",
  "enforcement_disabled",
  "already_banned",
  "silent_rule_banned",
];

function errorRow(entry: HttpErrorLogEntry) {
  return html`<tr>
    <td>${entry.at}</td>
    <td>${entry.method} ${entry.path}</td>
    <td class="${entry.status >= 500 ? "server-error" : "client-error"}">${entry.status}</td>
    <td>${entry.code ?? "—"}</td>
    <td>${entry.type ?? "—"}</td>
    <td>${entry.durationMs} ms</td>
  </tr>`;
}

function clientSignalRow(entry: ClientSignalLogEntry) {
  const headers = Object.entries(entry.headers)
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
  return html`<tr>
    <td>${entry.at}</td>
    <td>${entry.method} ${entry.path}</td>
    <td>${entry.outcome}</td>
    <td>${entry.client ?? "—"}</td>
    <td>${entry.userId}</td>
    <td>
      ${
        headers
          ? html`<details>
              <summary>Show headers</summary>
              <pre>${headers}</pre>
            </details>`
          : "—"
      }
    </td>
  </tr>`;
}

adminLogsRouter.get("/logs", (c) => {
  const clientView = c.req.query("view") === "client";
  const range = RANGES.find(([value]) => c.req.query("range") === value) ?? RANGES[0];
  const since = range[2] ? new Date(Date.now() - range[2]).toISOString() : undefined;
  const path = c.req.query("path")?.trim().slice(0, 512) ?? "";
  const statusInput = c.req.query("status") ?? "";
  const status = /^[45]\d{2}$/.test(statusInput) ? Number(statusInput) : undefined;
  const code = c.req.query("code")?.trim().slice(0, 64) ?? "";
  const outcome = OUTCOMES.find((value) => value === c.req.query("outcome")) ?? "";
  const userId = c.req.query("userId")?.trim().slice(0, 256) ?? "";
  const query = { path, since, limit: PAGE_SIZE };
  const rows = clientView
    ? queryClientSignalLogs({ ...query, outcome, userId }).map(clientSignalRow)
    : queryHttpErrorLogs({ ...query, status, code }).map(errorRow);

  return c.html(
    html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="robots" content="noindex,nofollow" />
          <title>Logs · Flixa Admin</title>
          <style>
            :root {
              color-scheme: dark;
              font-family: system-ui, sans-serif;
              background: #0f1419;
              color: #e7ecf3;
            }
            body {
              max-width: 90rem;
              margin: auto;
              padding: 1.25rem;
            }
            h1 {
              font-size: 1.4rem;
              margin: 0 0 0.5rem;
            }
            p {
              color: #aebbd0;
            }
            a {
              color: #85c1f0;
            }
            nav {
              display: flex;
              gap: 0.9rem;
              flex-wrap: wrap;
              margin: 1rem 0;
            }
            nav a[aria-current="page"] {
              color: inherit;
              font-weight: 700;
            }
            form {
              display: flex;
              flex-wrap: wrap;
              align-items: end;
              gap: 0.75rem;
              padding: 0.85rem;
              border: 1px solid #2d3a4d;
              border-radius: 0.5rem;
              background: #1a2332;
            }
            label {
              display: grid;
              gap: 0.3rem;
              font-size: 0.85rem;
            }
            input,
            select,
            button {
              font: inherit;
              padding: 0.4rem;
              border-radius: 0.35rem;
            }
            button,
            summary {
              cursor: pointer;
            }
            .table-wrap {
              overflow-x: auto;
              border: 1px solid #2d3a4d;
              border-radius: 0.5rem;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              text-align: left;
            }
            th,
            td {
              padding: 0.65rem;
              border-bottom: 1px solid #2d3a4d;
              vertical-align: top;
            }
            th {
              white-space: nowrap;
              background: #1a2332;
            }
            td {
              font:
                0.82rem ui-monospace,
                monospace;
              overflow-wrap: anywhere;
            }
            td:first-child {
              white-space: nowrap;
            }
            pre {
              white-space: pre-wrap;
              margin: 0.5rem 0 0;
              max-width: 24rem;
            }
            .server-error {
              color: #ff9b9e;
            }
            .client-error {
              color: #f1cb85;
            }
          </style>
        </head>
        <body>
          <header>
            <h1>Logs</h1>
            <a href="/admin/rules">Silent ban rules</a> · <a href="/admin/logout">Log out</a>
          </header>
          <main>
            <nav aria-label="Log type">
              <a href="/admin/logs" aria-current="${clientView ? "false" : "page"}">API errors</a>
              <a href="/admin/logs?view=client" aria-current="${clientView ? "page" : "false"}"
                >Client signals</a
              >
            </nav>
            <form action="/admin/logs" method="get">
              ${clientView ? html`<input type="hidden" name="view" value="client" />` : ""}
              <label
                >Time range
                <select name="range">
                  ${RANGES.map(([value, label]) => html`<option value="${value}" ${value === range[0] ? " selected" : ""}>${label}</option>`)}
                </select>
              </label>
              <label
                >Path
                <input
                  type="search"
                  name="path"
                  value="${path}"
                  maxlength="512"
                  placeholder="/v1/…"
                />
              </label>
              ${
                clientView
                  ? html`<label
                        >Outcome
                        <select name="outcome">
                          <option value="">Any outcome</option>
                          ${OUTCOMES.map((value) => html`<option value="${value}" ${value === outcome ? " selected" : ""}>${value}</option>`)}
                        </select>
                      </label>
                      <label
                        >User ID
                        <input type="search" name="userId" value="${userId}" maxlength="256"
                      /></label>`
                  : html`<label
                        >Status
                        <input
                          type="number"
                          name="status"
                          min="400"
                          max="599"
                          value="${status ?? ""}"
                          placeholder="503"
                        />
                      </label>
                      <label
                        >Error code
                        <input
                          type="search"
                          name="code"
                          value="${code}"
                          maxlength="64"
                          placeholder="missing_api_key"
                        />
                      </label>`
              }
              <button type="submit">Apply filters</button>
              <a href="${clientView ? "/admin/logs?view=client" : "/admin/logs"}">Reset</a>
            </form>
            <p>
              ${rows.length} shown (up to ${PAGE_SIZE}). This instance only; cleared on restart.
            </p>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time (UTC)</th>
                    <th scope="col">Request</th>
                    ${
                      clientView
                        ? html`<th scope="col">Outcome</th>
                            <th scope="col">Client</th>
                            <th scope="col">User</th>
                            <th scope="col">Headers</th>`
                        : html`<th scope="col">Status</th>
                            <th scope="col">Code</th>
                            <th scope="col">Type</th>
                            <th scope="col">Duration</th>`
                    }
                  </tr>
                </thead>
                <tbody>
                  ${
                    rows.length
                      ? rows
                      : html`<tr>
                          <td colspan="6">No matching logs.</td>
                        </tr>`
                  }
                </tbody>
              </table>
            </div>
          </main>
        </body>
      </html>`,
  );
});
