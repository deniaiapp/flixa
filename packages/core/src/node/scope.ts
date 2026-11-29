import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

/**
 * Where the agent's files are looked for: the user's home folder, and every folder from
 * the top of the file system down to the working one. Tests name both, so that nothing of
 * the machine they run on is read.
 */
export interface SearchScope {
  /** The user's home folder; the real one if unset. */
  home?: string;
  /** The topmost folder above the working one that is looked at; the file system's root if unset. */
  stopAt?: string;
}

export function homeFolder(scope: SearchScope = {}): string {
  return scope.home ?? homedir();
}

/** The folders from the top (`stopAt`, or the root) down to `cwd`, the working one last. */
export function foldersDownTo(cwd: string, scope: SearchScope = {}): string[] {
  const top = scope.stopAt ? resolve(scope.stopAt) : null;
  const folders: string[] = [];
  for (let current = resolve(cwd); ; current = dirname(current)) {
    folders.push(current);
    if (current === top || dirname(current) === current) {
      break;
    }
  }
  return folders.reverse();
}
