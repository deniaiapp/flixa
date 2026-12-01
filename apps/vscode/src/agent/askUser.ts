import * as vscode from 'vscode';
import type { UserQuestion } from '@deniai/flixa-core';

const OTHER_LABEL = 'Other…';

/**
 * The agent's questions to the user, one quick pick each (several choices where the
 * question allows them). "Other…" opens an input box for an answer in the user's own
 * words. Resolves to null when the user closes a pick or the turn is stopped.
 */
export async function askUserInEditor(
  questions: readonly UserQuestion[],
  signal?: AbortSignal,
): Promise<string[][] | null> {
  const cancellation = new vscode.CancellationTokenSource();
  const onAbort = () => cancellation.cancel();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const answers: string[][] = [];
    for (const [index, question] of questions.entries()) {
      if (signal?.aborted) {
        return null;
      }
      const title =
        questions.length > 1
          ? `${question.header} (${index + 1}/${questions.length})`
          : question.header;
      const items: vscode.QuickPickItem[] = [
        ...question.options.map((option) => ({ label: option.label, detail: option.description })),
        { label: OTHER_LABEL, detail: 'Answer in your own words' },
      ];
      const options = { title, placeHolder: question.question, ignoreFocusOut: true };
      const picked = question.multiSelect
        ? await vscode.window.showQuickPick(
            items,
            { ...options, canPickMany: true },
            cancellation.token,
          )
        : await vscode.window.showQuickPick(items, options, cancellation.token);
      const labels = (Array.isArray(picked) ? picked : picked ? [picked] : []).map(
        (item) => item.label,
      );
      if (labels.length === 0) {
        return null;
      }
      const answer = labels.filter((label) => label !== OTHER_LABEL);
      if (labels.includes(OTHER_LABEL)) {
        const typed = await vscode.window.showInputBox(
          { title, prompt: question.question, ignoreFocusOut: true },
          cancellation.token,
        );
        if (!typed?.trim()) {
          return null;
        }
        answer.push(typed.trim());
      }
      answers.push(answer);
    }
    return answers;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    cancellation.dispose();
  }
}
