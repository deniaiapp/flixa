import type { UserQuestion } from "@deniai/flixa-core";

/**
 * The agent's questions (`AskUserQuestion`) as the chat asks them: one question at a time,
 * its options in a list with "Other" after them for an answer in the user's own words.
 * Kept apart from the Ink component so that what a key does can be checked without a
 * terminal.
 */
export interface QuestionPromptState {
  questions: readonly UserQuestion[];
  /** The question being asked. */
  index: number;
  /** The highlighted row: an option, or the "Other" row after the last one. */
  cursor: number;
  /** The rows ticked so far, for a question that takes several. */
  checked: readonly number[];
  /** The user is typing their own answer to this question. */
  typing: boolean;
  /** The answers to the questions before this one. */
  answers: readonly string[][];
}

export type QuestionKey = "up" | "down" | "space" | "enter" | "escape";

export type QuestionStep =
  | { kind: "asking"; state: QuestionPromptState }
  | { kind: "answered"; answers: string[][] }
  | { kind: "dismissed" };

export const OTHER_ROW_LABEL = "Other (type your answer)";

export function startQuestionPrompt(questions: readonly UserQuestion[]): QuestionPromptState {
  return { questions, index: 0, cursor: 0, checked: [], typing: false, answers: [] };
}

/** The rows of the question being asked: its options, then "Other". */
export function questionRows(state: QuestionPromptState): string[] {
  const question = state.questions[state.index];
  return [...(question?.options.map((option) => option.label) ?? []), OTHER_ROW_LABEL];
}

function answerWith(state: QuestionPromptState, answer: string[]): QuestionStep {
  const answers = [...state.answers, answer];
  if (state.index + 1 >= state.questions.length) {
    return { kind: "answered", answers };
  }
  return {
    kind: "asking",
    state: { ...state, index: state.index + 1, cursor: 0, checked: [], typing: false, answers },
  };
}

/** What a key does while the list of a question is shown (not while the user types). */
export function stepQuestionPrompt(state: QuestionPromptState, key: QuestionKey): QuestionStep {
  const question = state.questions[state.index];
  if (!question || key === "escape") {
    // Escape leaves the typing of an answer first, and the questions after that.
    return state.typing && question
      ? { kind: "asking", state: { ...state, typing: false } }
      : { kind: "dismissed" };
  }
  const rows = questionRows(state);
  const other = rows.length - 1;
  switch (key) {
    case "up":
      return {
        kind: "asking",
        state: { ...state, cursor: state.cursor <= 0 ? other : state.cursor - 1 },
      };
    case "down":
      return {
        kind: "asking",
        state: { ...state, cursor: state.cursor >= other ? 0 : state.cursor + 1 },
      };
    case "space": {
      if (!question.multiSelect) {
        return { kind: "asking", state };
      }
      const checked = state.checked.includes(state.cursor)
        ? state.checked.filter((row) => row !== state.cursor)
        : [...state.checked, state.cursor].sort((left, right) => left - right);
      return { kind: "asking", state: { ...state, checked } };
    }
    case "enter": {
      // Several: the ticked rows, or the highlighted one when none is ticked.
      const chosen =
        question.multiSelect && state.checked.length > 0 ? state.checked : [state.cursor];
      if (chosen.includes(other)) {
        return { kind: "asking", state: { ...state, checked: chosen, typing: true } };
      }
      return answerWith(
        state,
        chosen.map((row) => rows[row] ?? ""),
      );
    }
  }
}

/** The user typed their own answer; it goes with the other rows they ticked, if any. */
export function submitTypedAnswer(state: QuestionPromptState, text: string): QuestionStep {
  const typed = text.trim();
  if (!typed) {
    return { kind: "asking", state };
  }
  const rows = questionRows(state);
  const other = rows.length - 1;
  return answerWith(state, [
    ...state.checked.filter((row) => row !== other).map((row) => rows[row] ?? ""),
    typed,
  ]);
}
