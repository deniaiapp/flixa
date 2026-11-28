import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/types";
import { Store } from "./store";

const dir = mkdtempSync(join(tmpdir(), "flixa-store-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Store settings", () => {
  it("fills in defaults for settings a saved file does not have", async () => {
    const store = new Store(dir);
    await store.init();
    expect(await store.getSettings()).toEqual(DEFAULT_SETTINGS);
    expect((await store.updateSettings({ theme: "dark" })).chatWidth).toBe("normal");
  });

  it("keeps every change when several are made at once", async () => {
    const store = new Store(dir);
    await store.init();
    await Promise.all([
      store.updateSettings({ sendShortcut: "mod-enter" }),
      store.updateSettings({ chatWidth: "wide" }),
      store.updateSettings({ showUsage: false }),
      store.updateSettings({ uiScale: 125 }),
    ]);
    expect(await store.getSettings()).toMatchObject({
      theme: "dark",
      sendShortcut: "mod-enter",
      chatWidth: "wide",
      showUsage: false,
      uiScale: 125,
    });
  });

  it("changes settings from their current values, one change at a time", async () => {
    const store = new Store(dir);
    await store.init();
    let notified = 0;
    store.onSettingsChanged = () => {
      notified += 1;
    };
    const remember = (provider: string, model: string) =>
      store.changeSettings((current) => ({
        defaultModels: { ...current.defaultModels, [provider]: model },
      }));
    await Promise.all([remember("flixa", "a"), remember("codex", "b"), remember("flixa", "c")]);
    expect((await store.getSettings()).defaultModels).toEqual({ flixa: "c", codex: "b" });
    expect(notified).toBe(3);
  });
});
