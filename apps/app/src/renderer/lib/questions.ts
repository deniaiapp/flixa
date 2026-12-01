/** A click on an option of one of the agent's questions: the labels chosen after it. */
export function toggleAnswer(
  chosen: readonly string[],
  label: string,
  multiSelect: boolean,
): string[] {
  if (chosen.includes(label)) {
    return chosen.filter((other) => other !== label);
  }
  return multiSelect ? [...chosen, label] : [label];
}

/** The answer to a question: the labels chosen, then what the user wrote, if anything. */
export function answerParts(chosen: readonly string[], written: string): string[] {
  const text = written.trim();
  return text ? [...chosen, text] : [...chosen];
}
