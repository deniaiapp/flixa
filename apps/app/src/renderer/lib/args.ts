/** Split an argument string on whitespace, keeping "quoted parts" together. */
export function splitArgs(value: string): string[] {
  const args: string[] = [];
  for (const match of value.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    args.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return args;
}
