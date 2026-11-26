/** Reasoning levels from fastest to most thorough, as providers name them. */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Efforts ordered from fastest to smartest; names not in the list keep their order at the end. */
export function sortEfforts(efforts: readonly string[]): string[] {
  const rank = (effort: string) => {
    const index = EFFORT_ORDER.indexOf(effort);
    return index === -1 ? EFFORT_ORDER.length : index;
  };
  return [...new Set(efforts)].toSorted((a, b) => rank(a) - rank(b));
}
