/**
 * Stepping through earlier prompts with the arrow keys. `index` counts back from the newest
 * prompt (0); `null` means the text being written, which is restored on the way back down.
 */
export interface HistoryCursor {
  index: number | null;
  /** What was in the box before stepping into the history. */
  draft: string;
}

export const NO_HISTORY: HistoryCursor = { index: null, draft: "" };

/** Move one prompt older (`-1`) or newer (`1`). Returns null when there is nowhere to go. */
export function stepHistory(
  history: readonly string[],
  cursor: HistoryCursor,
  text: string,
  direction: 1 | -1,
): { cursor: HistoryCursor; text: string } | null {
  if (direction === -1) {
    const index = cursor.index === null ? 0 : cursor.index + 1;
    const prompt = history[history.length - 1 - index];
    if (prompt === undefined) {
      return null;
    }
    return { cursor: { index, draft: cursor.index === null ? text : cursor.draft }, text: prompt };
  }
  if (cursor.index === null) {
    return null;
  }
  if (cursor.index === 0) {
    return { cursor: NO_HISTORY, text: cursor.draft };
  }
  const index = cursor.index - 1;
  return { cursor: { ...cursor, index }, text: history[history.length - 1 - index] ?? "" };
}
