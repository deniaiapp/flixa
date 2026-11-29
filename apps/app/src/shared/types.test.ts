import { describe, expect, it } from "vitest";
import {
  flixaCompactThreshold,
  migrateSettings,
  NO_PROJECT,
  pickProjectFolder,
  SETTINGS_VERSION,
} from "./types";

describe("migrateSettings", () => {
  const OLLAMA = "http://localhost:11434/v1";

  it("clears the server URL older versions gave every installation", () => {
    const settings = migrateSettings({ openaiCompatibleBaseUrl: OLLAMA, theme: "dark" });
    expect(settings.openaiCompatibleBaseUrl).toBe("");
    expect(settings.theme).toBe("dark");
    expect(settings.settingsVersion).toBe(SETTINGS_VERSION);
  });

  it("keeps it where the provider is in use", () => {
    expect(
      migrateSettings({
        openaiCompatibleBaseUrl: OLLAMA,
        defaultModels: { "openai-compatible": "llama3" },
      }).openaiCompatibleBaseUrl,
    ).toBe(OLLAMA);
    expect(
      migrateSettings({ openaiCompatibleBaseUrl: OLLAMA, defaultProvider: "openai-compatible" })
        .openaiCompatibleBaseUrl,
    ).toBe(OLLAMA);
  });

  it("keeps a URL the user set, and one saved by this version", () => {
    expect(
      migrateSettings({ openaiCompatibleBaseUrl: "http://gpu:8000/v1" }).openaiCompatibleBaseUrl,
    ).toBe("http://gpu:8000/v1");
    expect(
      migrateSettings({ openaiCompatibleBaseUrl: OLLAMA, settingsVersion: SETTINGS_VERSION })
        .openaiCompatibleBaseUrl,
    ).toBe(OLLAMA);
  });
});

describe("flixaCompactThreshold", () => {
  it("is the chosen size when the model's window holds it", () => {
    expect(flixaCompactThreshold(200_000, 1_000_000)).toBe(200_000);
    expect(flixaCompactThreshold(800_000, 1_050_000)).toBe(800_000);
  });

  it("is most of the window for a model that holds less", () => {
    expect(flixaCompactThreshold(800_000, 400_000)).toBe(320_000);
    expect(flixaCompactThreshold(200_000, 128_000)).toBe(102_400);
  });

  it("is the chosen size when the window is not known", () => {
    expect(flixaCompactThreshold(400_000, undefined)).toBe(400_000);
  });
});

describe("pickProjectFolder", () => {
  const project = {
    id: "p",
    name: "app",
    path: "/work/app",
    extraPaths: ["/work/api"],
    createdAt: 0,
  };

  it("takes a folder of the project, and the main one when none is named", () => {
    expect(pickProjectFolder(project, "/work/api")).toBe("/work/api");
    expect(pickProjectFolder(project)).toBe("/work/app");
    expect(pickProjectFolder(project, null)).toBe("/work/app");
  });

  it("refuses a folder that is not the project's", () => {
    expect(pickProjectFolder(project, "/etc")).toBeNull();
  });

  it("takes the empty path the window has for threads without a project as none named", () => {
    const scratch = { ...NO_PROJECT, path: "/data/scratch" };
    expect(pickProjectFolder(scratch, NO_PROJECT.path)).toBe("/data/scratch");
  });
});
