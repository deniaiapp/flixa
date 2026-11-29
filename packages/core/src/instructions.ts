/** Whether a message asks for a commit: `commit this`, `git commit`, `コミットして`. */
export function looksLikeCommitRequest(prompt?: string): boolean {
  const text = prompt?.trim();
  return !!text && /\bgit\s+commit\b|\bcommit(?:ting|ted|s)?\b|コミット/i.test(text);
}

/**
 * How to commit carefully, for a turn whose message asks for a commit; undefined for any
 * other turn, so the guidance is only in the prompt when it matters.
 */
export function commitWorkflowGuidance(latestUserPrompt?: string): string | undefined {
  if (!looksLikeCommitRequest(latestUserPrompt)) {
    return undefined;
  }
  return [
    "Commit workflow guidance for this turn:",
    "- Before creating any commit, inspect the current state with `git status --short`.",
    "- Review the actual changes with `git diff --staged`; if nothing is staged yet, also inspect `git diff` before deciding what to commit.",
    "- Read `git log --oneline -10` before writing the commit message so the message matches the repository's existing style.",
    "- Stage only the files relevant to the requested change. Avoid broad staging commands such as `git add -A` or `git add .` unless the user explicitly asked to commit every current change.",
    "- Never use placeholder commit messages like `commit`, `update`, or `changes`.",
    "- Do not use `git commit --amend` and do not skip hooks unless the user explicitly requests it.",
    "- If there is nothing meaningful to commit, explain that instead of creating an empty commit.",
    "- After committing, run `git status --short` to confirm the resulting worktree state.",
  ].join("\n");
}
