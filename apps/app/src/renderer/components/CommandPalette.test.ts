import { describe, expect, it } from "vitest";
import { filterPaletteItems, type PaletteItem } from "./CommandPalette";

const run = () => undefined;
const items: PaletteItem[] = [
  { id: "new", group: "Actions", label: "New thread", run },
  { id: "settings", group: "Actions", label: "Settings", keywords: "theme api keys", run },
  { id: "t1", group: "Threads", label: "Fix the login bug", hint: "website", run },
];

describe("filterPaletteItems", () => {
  it("returns everything for an empty query", () => {
    expect(filterPaletteItems(items, "  ")).toEqual(items);
  });

  it("matches every word against the label, hint, and keywords", () => {
    expect(filterPaletteItems(items, "login website").map((item) => item.id)).toEqual(["t1"]);
    expect(filterPaletteItems(items, "THEME").map((item) => item.id)).toEqual(["settings"]);
    expect(filterPaletteItems(items, "login settings")).toEqual([]);
  });
});
