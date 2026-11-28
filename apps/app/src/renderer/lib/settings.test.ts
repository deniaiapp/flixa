import { describe, expect, it } from "vitest";
import { isSettingsTabId, nextSettingsTab } from "./settings";

describe("settings tabs", () => {
  it("moves between tabs with the arrow keys and wraps around", () => {
    expect(nextSettingsTab("general", "ArrowRight")).toBe("chat");
    expect(nextSettingsTab("general", "ArrowLeft")).toBe("about");
    expect(nextSettingsTab("about", "ArrowRight")).toBe("general");
    expect(nextSettingsTab("git", "Home")).toBe("general");
    expect(nextSettingsTab("git", "End")).toBe("about");
    expect(nextSettingsTab("git", "Enter")).toBeNull();
  });

  it("recognizes a saved tab id", () => {
    expect(isSettingsTabId("providers")).toBe(true);
    // API keys moved into the Providers tab.
    expect(isSettingsTabId("api-keys")).toBe(false);
    expect(isSettingsTabId("nope")).toBe(false);
    expect(isSettingsTabId(null)).toBe(false);
  });
});
