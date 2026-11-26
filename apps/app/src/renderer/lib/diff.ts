export interface DiffLine {
  kind: "add" | "del" | "context";
  text: string;
  oldNumber?: number;
  newNumber?: number;
}

export interface DiffHunk {
  /** The `@@ -1,3 +1,4 @@ …` line. */
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  /** Set when the file was renamed. */
  oldPath?: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

function stripPrefix(path: string): string {
  return path.replace(/^[ab]\//, "");
}

/** Both paths of a `diff --git a/x b/x` line, for files that have no `---`/`+++` lines. */
function headerPath(line: string): string {
  const rest = line.slice("diff --git ".length);
  const half = (rest.length - 1) / 2;
  // An unrenamed file repeats its path: `a/<path> b/<path>`.
  if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3)) {
    return rest.slice(2, half);
  }
  return stripPrefix(rest.slice(rest.lastIndexOf(" b/") + 1));
}

/** Parse `git diff` output into files, hunks, and numbered lines. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldNumber = 0;
  let newNumber = 0;

  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = {
        path: headerPath(line),
        status: "modified",
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) {
      continue;
    }
    if (hunk === null || !/^[ +\-\\]/.test(line)) {
      // File header lines, up to the first hunk; a hunk ends at anything that is not a line.
      if (line.startsWith("@@")) {
        const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        oldNumber = Number(match?.[1] ?? 0);
        newNumber = Number(match?.[2] ?? 0);
        hunk = { header: line, lines: [] };
        file.hunks.push(hunk);
      } else if (line.startsWith("new file mode")) {
        file.status = "added";
      } else if (line.startsWith("deleted file mode")) {
        file.status = "deleted";
      } else if (line.startsWith("rename from ")) {
        file.status = "renamed";
        file.oldPath = line.slice("rename from ".length);
      } else if (line.startsWith("rename to ")) {
        file.path = line.slice("rename to ".length);
      } else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
        file.binary = true;
      } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
        file.path = stripPrefix(line.slice(4).replace(/\t$/, ""));
      }
      continue;
    }
    const marker = line[0];
    const content = line.slice(1);
    if (marker === "+") {
      hunk.lines.push({ kind: "add", text: content, newNumber });
      newNumber += 1;
      file.additions += 1;
    } else if (marker === "-") {
      hunk.lines.push({ kind: "del", text: content, oldNumber });
      oldNumber += 1;
      file.deletions += 1;
    } else if (marker === " ") {
      hunk.lines.push({ kind: "context", text: content, oldNumber, newNumber });
      oldNumber += 1;
      newNumber += 1;
    }
    // `\ No newline at end of file` is not shown.
  }
  return files;
}

export function diffTotals(files: DiffFile[]): { additions: number; deletions: number } {
  return files.reduce(
    (total, file) => ({
      additions: total.additions + file.additions,
      deletions: total.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}
