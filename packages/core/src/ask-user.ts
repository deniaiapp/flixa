import type { AgentTool } from "./types";
import { isRecord, toJson } from "./util";

/**
 * `AskUserQuestion`: the agent asks the user to choose, instead of guessing. The tool is
 * the same in every client; a client gives it the way it asks (a list in the terminal, a
 * card in the app, a quick pick in the editor) and offers it only where a user is there
 * to answer.
 */

export const ASK_USER_TOOL_NAME = "AskUserQuestion";

export const MAX_USER_QUESTIONS = 4;
export const MIN_QUESTION_OPTIONS = 2;
export const MAX_QUESTION_OPTIONS = 4;

export interface UserQuestionOption {
  label: string;
  /** What choosing it means. */
  description?: string;
}

export interface UserQuestion {
  question: string;
  /** A few words that name the question, for a tab or a title. */
  header: string;
  options: UserQuestionOption[];
  /** The user may choose several options. */
  multiSelect: boolean;
}

/**
 * How a client asks. It resolves to the answers in the questions' order, each the labels
 * the user chose or what they typed instead (they can always answer in their own words),
 * or to null when the user dismissed the questions.
 */
export type AskUser = (
  questions: readonly UserQuestion[],
  /** The turn's signal, and the id of the tool call that asks (for a client that shows it). */
  call: { signal?: AbortSignal; callId?: string },
) => Promise<string[][] | null>;

const DESCRIPTION = [
  "Ask the user one to four multiple-choice questions and wait for their answers.",
  "Use it when the request is ambiguous in a way that changes what you would do, or to let the user choose between approaches you have worked out.",
  "Do not ask what you can find out with your other tools, and do not ask for permission to go on.",
  "Give each question two to four distinct options; the user can always answer in their own words instead, so do not add an 'Other' option.",
  "Put the option you recommend first and say so in its label.",
].join(" ");

/** The questions of a call, checked. Throws with what the model should correct. */
export function parseUserQuestions(input: Record<string, unknown>): UserQuestion[] {
  const raw = input["questions"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_USER_QUESTIONS) {
    throw new Error(`questions must be a list of 1 to ${MAX_USER_QUESTIONS} questions.`);
  }
  return raw.map((entry, index): UserQuestion => {
    const where = `questions[${index}]`;
    if (!isRecord(entry)) {
      throw new Error(`${where} must be an object.`);
    }
    const question = typeof entry["question"] === "string" ? entry["question"].trim() : "";
    if (!question) {
      throw new Error(`${where}.question is missing.`);
    }
    const options = Array.isArray(entry["options"]) ? entry["options"] : [];
    if (options.length < MIN_QUESTION_OPTIONS || options.length > MAX_QUESTION_OPTIONS) {
      throw new Error(
        `${where}.options must have ${MIN_QUESTION_OPTIONS} to ${MAX_QUESTION_OPTIONS} options.`,
      );
    }
    const labels = new Set<string>();
    const parsed = options.map((option, optionIndex): UserQuestionOption => {
      const label =
        isRecord(option) && typeof option["label"] === "string" ? option["label"].trim() : "";
      if (!label) {
        throw new Error(`${where}.options[${optionIndex}].label is missing.`);
      }
      if (labels.has(label)) {
        throw new Error(`${where}.options has the label "${label}" twice.`);
      }
      labels.add(label);
      const description =
        isRecord(option) && typeof option["description"] === "string"
          ? option["description"].trim()
          : "";
      return description ? { label, description } : { label };
    });
    const header = typeof entry["header"] === "string" ? entry["header"].trim() : "";
    return {
      question,
      header: header || `Question ${index + 1}`,
      options: parsed,
      multiSelect: entry["multiSelect"] === true,
    };
  });
}

/** The tool, for a client that can ask the user. */
export function createAskUserQuestionTool(ask: AskUser): AgentTool {
  return {
    name: ASK_USER_TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: MAX_USER_QUESTIONS,
          items: {
            type: "object",
            properties: {
              question: {
                type: "string",
                description: "The complete question, ending with a question mark.",
              },
              header: {
                type: "string",
                description: "A label of one to three words for the question, e.g. 'Auth method'.",
              },
              options: {
                type: "array",
                minItems: MIN_QUESTION_OPTIONS,
                maxItems: MAX_QUESTION_OPTIONS,
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "The choice, in one to five words." },
                    description: {
                      type: "string",
                      description: "What choosing it means, or its trade-off.",
                    },
                  },
                  required: ["label", "description"],
                  additionalProperties: false,
                },
              },
              multiSelect: {
                type: "boolean",
                description: "True when the user may choose several options.",
              },
            },
            required: ["question", "header", "options", "multiSelect"],
            additionalProperties: false,
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
    category: "other",
    // It is a question to the user already: no mode asks them whether it may be asked.
    interactive: true,
    title: (input) => {
      const first = Array.isArray(input["questions"]) ? input["questions"][0] : undefined;
      const header = isRecord(first) && typeof first["header"] === "string" ? first["header"] : "";
      return header ? `Ask: ${header}` : "Ask the user";
    },
    async execute(input, context) {
      const questions = parseUserQuestions(input);
      const answers = await ask(questions, { signal: context.signal, callId: context.callId });
      if (answers === null) {
        return {
          ok: false,
          output: toJson({
            answered: false,
            note: "The user dismissed the questions without answering. Do not ask them again; go on with your best judgment, or stop and say what you need.",
          }),
          summary: "Questions dismissed",
        };
      }
      const given = questions.map((question, index) => {
        const answer = (answers[index] ?? []).map((part) => part.trim()).filter(Boolean);
        return { question: question.question, answer: question.multiSelect ? answer : answer[0] };
      });
      return {
        ok: true,
        output: toJson({ answered: true, answers: given }),
        summary: given
          .map((entry) =>
            Array.isArray(entry.answer) ? entry.answer.join(", ") : (entry.answer ?? "(no answer)"),
          )
          .join(" · "),
      };
    },
  };
}
