// Keep a separate process-local buffer so frequent client decisions cannot
// evict HTTP errors. Entries contain metadata only, not request or response bodies.
const MAX_ENTRIES = 2_000;

export type HttpErrorLogEntry = {
  at: string;
  method: string;
  path: string;
  status: number;
  type: string | null;
  code: string | null;
  durationMs: number;
};

const entries: HttpErrorLogEntry[] = [];

export function recordHttpErrorLog(input: Omit<HttpErrorLogEntry, "at">): void {
  entries.push({ ...input, at: new Date().toISOString() });
  if (entries.length > MAX_ENTRIES) entries.shift();
}

export function queryHttpErrorLogs(
  query: { since?: string; path?: string; status?: number; code?: string; limit?: number } = {},
): HttpErrorLogEntry[] {
  const path = query.path?.trim().toLowerCase();
  const code = query.code?.trim().toLowerCase();
  const limit = query.limit ?? 200;
  const matches: HttpErrorLogEntry[] = [];
  for (let i = entries.length - 1; i >= 0 && matches.length < limit; i--) {
    const entry = entries[i]!;
    if (query.since && entry.at < query.since) continue;
    if (query.status !== undefined && entry.status !== query.status) continue;
    if (path && !entry.path.toLowerCase().includes(path)) continue;
    if (code && !entry.code?.toLowerCase().includes(code)) continue;
    matches.push(entry);
  }
  return matches;
}
