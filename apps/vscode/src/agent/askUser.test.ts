import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserQuestion } from '@deniai/flixa-core';

type Item = { label: string; detail?: string };
type PickOptions = { title: string; placeHolder: string; canPickMany?: boolean };

const picks: Array<{ items: Item[]; options: PickOptions }> = [];
let pickAnswers: Array<Item | Item[] | undefined> = [];
let typedAnswers: Array<string | undefined> = [];

vi.doMock('vscode', () => ({
  CancellationTokenSource: class {
    token = {};
    cancel() {}
    dispose() {}
  },
  window: {
    showQuickPick: async (items: Item[], options: PickOptions) => {
      picks.push({ items, options });
      return pickAnswers.shift();
    },
    showInputBox: async () => typedAnswers.shift(),
  },
}));

let askUserInEditor: typeof import('./askUser').askUserInEditor;
beforeAll(async () => {
  ({ askUserInEditor } = await import('./askUser'));
});

const questions: UserQuestion[] = [
  {
    question: 'Which database?',
    header: 'Database',
    options: [{ label: 'Postgres', description: 'What the others use.' }, { label: 'SQLite' }],
    multiSelect: false,
  },
  {
    question: 'Which checks?',
    header: 'CI',
    options: [{ label: 'Lint' }, { label: 'Tests' }],
    multiSelect: true,
  },
];

beforeEach(() => {
  picks.length = 0;
  pickAnswers = [];
  typedAnswers = [];
});

describe('askUserInEditor', () => {
  it('asks each question in a quick pick and returns the labels chosen', async () => {
    pickAnswers = [{ label: 'SQLite' }, [{ label: 'Lint' }, { label: 'Tests' }]];
    expect(await askUserInEditor(questions)).toEqual([['SQLite'], ['Lint', 'Tests']]);
    expect(picks.map((pick) => pick.options)).toEqual([
      { title: 'Database (1/2)', placeHolder: 'Which database?', ignoreFocusOut: true },
      { title: 'CI (2/2)', placeHolder: 'Which checks?', ignoreFocusOut: true, canPickMany: true },
    ]);
    expect(picks[0]?.items).toEqual([
      { label: 'Postgres', detail: 'What the others use.' },
      { label: 'SQLite', detail: undefined },
      { label: 'Other…', detail: 'Answer in your own words' },
    ]);
  });

  it('takes an answer in the user’s own words', async () => {
    pickAnswers = [{ label: 'Other…' }, [{ label: 'Lint' }, { label: 'Other…' }]];
    typedAnswers = ['MySQL', ' a smoke test '];
    expect(await askUserInEditor(questions)).toEqual([['MySQL'], ['Lint', 'a smoke test']]);
  });

  it('is dismissed when a pick is closed, nothing is chosen, or nothing is typed', async () => {
    pickAnswers = [undefined];
    expect(await askUserInEditor(questions)).toBeNull();
    pickAnswers = [{ label: 'SQLite' }, []];
    expect(await askUserInEditor(questions)).toBeNull();
    pickAnswers = [{ label: 'Other…' }];
    typedAnswers = [undefined];
    expect(await askUserInEditor(questions)).toBeNull();
    expect(await askUserInEditor(questions, AbortSignal.abort())).toBeNull();
  });
});
