import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, NO_PROJECT_ID } from "../shared/types";
import { cleanExtraPaths, Store } from "./store";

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

describe("Store projects", () => {
  it("finds a saved project, and none for an id it does not know", async () => {
    const store = new Store(dir);
    await store.init();
    const added = await store.addProject(join(dir, "work"), "work");
    expect(await store.getProject(added.id)).toEqual(added);
    expect(await store.getProject("missing")).toBeNull();
  });

  it("has a built-in project for threads without one, with a scratch folder of its own", async () => {
    const store = new Store(dir);
    await store.init();
    const project = await store.getProject(NO_PROJECT_ID);
    expect(project).toMatchObject({ id: NO_PROJECT_ID, name: "No project" });
    expect(project?.path).toBe(join(dir, "scratch"));
    expect(existsSync(join(dir, "scratch"))).toBe(true);
    // It is not one of the saved projects.
    expect((await store.listProjects()).map((saved) => saved.id)).not.toContain(NO_PROJECT_ID);
  });
});

describe("projects with more than one folder", () => {
  const at = (...parts: string[]) => join(dir, "multi", ...parts);

  it("keeps the folders picked with the main one, and adds and removes folders later", async () => {
    const store = new Store(dir);
    await store.init();
    const project = await store.addProject(at("app"), "app", [at("api"), at("docs")]);
    expect(project.extraPaths).toEqual([at("api"), at("docs")]);

    const removed = await store.setProjectFolders(project.id, [at("app"), at("docs")]);
    expect(removed.extraPaths).toEqual([at("docs")]);
    expect((await store.getProject(project.id))?.extraPaths).toEqual([at("docs")]);

    // A project with no additional folders is saved as it was before there were any.
    const single = await store.setProjectFolders(project.id, [at("app")]);
    expect(single).not.toHaveProperty("extraPaths");
    expect(single.path).toBe(at("app"));
    await expect(store.setProjectFolders(project.id, [])).rejects.toThrow("needs a folder");
  });

  it("renames a project and leaves its folders alone", async () => {
    const store = new Store(dir);
    await store.init();
    const project = await store.addProject(at("named"), "named", [at("named-extra")]);
    const renamed = await store.renameProject(project.id, "Storefront");
    expect(renamed).toEqual({ ...project, name: "Storefront" });
    expect(await store.getProject(project.id)).toEqual(renamed);
    await expect(store.renameProject(NO_PROJECT_ID, "Chats")).rejects.toThrow("not found");
  });

  it("takes the folders in the order given: the first is the main one", async () => {
    const store = new Store(dir);
    await store.init();
    const project = await store.addProject(at("one"), "one", [at("two"), at("three")]);
    const reordered = await store.setProjectFolders(project.id, [
      at("three"),
      at("one"),
      at("two"),
    ]);
    expect(reordered).toMatchObject({
      id: project.id,
      name: "one",
      path: at("three"),
      extraPaths: [at("one"), at("two")],
    });
  });

  it("adds the folders to the project a main folder already belongs to", async () => {
    const store = new Store(dir);
    await store.init();
    const first = await store.addProject(at("web"), "web");
    const again = await store.addProject(at("web"), "web", [at("shared")]);
    expect(again.id).toBe(first.id);
    expect(again.extraPaths).toEqual([at("shared")]);
  });

  it("drops folders that add nothing: repeats, the main folder, and ones inside another", () => {
    expect(
      cleanExtraPaths(at("app"), [
        at("api"),
        at("api"),
        at("app"),
        at("app", "src"),
        at("api", "routes"),
        at("docs"),
      ]),
    ).toEqual([at("api"), at("docs")]);
    // A folder that covers one picked before it takes its place.
    expect(cleanExtraPaths(at("app"), [at("libs", "ui"), at("libs")])).toEqual([at("libs")]);
  });
});
