import { describe, expect, it } from "vitest";
import { NO_HISTORY, stepHistory } from "./prompt-history";

const history = ["first", "second"];

describe("stepHistory", () => {
  it("walks back from the newest prompt and stops at the oldest", () => {
    const one = stepHistory(history, NO_HISTORY, "typing", -1);
    expect(one?.text).toBe("second");
    const two = stepHistory(history, one!.cursor, one!.text, -1);
    expect(two?.text).toBe("first");
    expect(stepHistory(history, two!.cursor, two!.text, -1)).toBeNull();
  });

  it("restores what was being written on the way back down", () => {
    const one = stepHistory(history, NO_HISTORY, "typing", -1);
    const two = stepHistory(history, one!.cursor, one!.text, -1);
    const back = stepHistory(history, two!.cursor, two!.text, 1);
    expect(back?.text).toBe("second");
    const draft = stepHistory(history, back!.cursor, back!.text, 1);
    expect(draft).toEqual({ cursor: NO_HISTORY, text: "typing" });
  });

  it("does nothing going down outside the history, or with no history", () => {
    expect(stepHistory(history, NO_HISTORY, "typing", 1)).toBeNull();
    expect(stepHistory([], NO_HISTORY, "", -1)).toBeNull();
  });
});
