import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { gitListFiles } from "./git";

/** Folders never worth listing when the project is not a git repository. */
const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".venv",
  "__pycache__",
  "dist",
  "build",
  "out",
  "target",
]);
const MAX_FILES = 50_000;
const MAX_DEPTH = 12;
const CACHE_MS = 15_000;

async function walk(root: string): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) {
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        return;
      }
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) {
          await visit(join(dir, entry.name), path, depth + 1);
        }
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  };
  await visit(root, "", 0);
  return files;
}

const cache = new Map<string, { at: number; files: Promise<string[]> }>();

/** Project files with forward slashes: git's list (tracked plus untracked, minus ignored), else a walk. */
export function listProjectFiles(root: string): Promise<string[]> {
  const cached = cache.get(root);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.files;
  }
  const files = gitListFiles(root).then((listed) => listed ?? walk(root));
  cache.set(root, { at: Date.now(), files });
  files.catch(() => cache.delete(root));
  return files;
}

/** Higher is better; 0 means no match. */
function score(path: string, query: string): number {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (name === query) return 6;
  if (name.startsWith(query)) return 5;
  if (name.includes(query)) return 4;
  if (lower.startsWith(query)) return 3.5;
  if (lower.includes(query)) return 3;
  // Letters in order, e.g. `cmppal` for `CommandPalette.tsx`.
  let index = 0;
  for (const letter of query) {
    index = lower.indexOf(letter, index);
    if (index === -1) {
      return 0;
    }
    index += 1;
  }
  return 1;
}

/** The best matches for what was typed after `@`; with nothing typed, the shallowest files. */
export function rankFiles(files: readonly string[], query: string, limit = 20): string[] {
  const needle = query.trim().toLowerCase().replaceAll("\\", "/");
  const depth = (path: string) => path.split("/").length;
  if (!needle) {
    return files.toSorted((a, b) => depth(a) - depth(b) || a.localeCompare(b)).slice(0, limit);
  }
  return files
    .flatMap((path) => {
      const value = score(path, needle);
      return value > 0 ? [{ path, value }] : [];
    })
    .toSorted(
      (a, b) => b.value - a.value || a.path.length - b.path.length || a.path.localeCompare(b.path),
    )
    .slice(0, limit)
    .map((entry) => entry.path);
}
