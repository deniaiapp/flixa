/** An `@…` being typed: where the `@` is, and what follows it up to the caret. */
export interface Mention {
  start: number;
  query: string;
}

const MAX_QUERY = 100;

/** The file mention the caret is in, if any: an `@` at the start of a word, with no space after it. */
export function findMention(text: string, caret: number): Mention | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || (start > 0 && !/\s/.test(before[start - 1] ?? ""))) {
    return null;
  }
  const query = before.slice(start + 1);
  if (query.length > MAX_QUERY || /\s/.test(query)) {
    return null;
  }
  return { start, query };
}

/** Replace the mention being typed with `@path ` and say where the caret goes. */
export function applyMention(
  text: string,
  mention: Mention,
  path: string,
): { text: string; caret: number } {
  const end = mention.start + 1 + mention.query.length;
  const rest = text.slice(end);
  const inserted = `@${path}${rest.startsWith(" ") ? "" : " "}`;
  return {
    text: `${text.slice(0, mention.start)}${inserted}${rest}`,
    caret: mention.start + inserted.length + (rest.startsWith(" ") ? 1 : 0),
  };
}
