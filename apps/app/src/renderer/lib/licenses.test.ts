import { describe, expect, it } from "vitest";
import type { LicenseEntry } from "../../shared/types";
import { countLicenses, filterLicenses, licenseLabel } from "./licenses";

const entry = (name: string, license: string): LicenseEntry => ({
  name,
  version: "1.0.0",
  license,
  text: "",
});

const packages = [
  entry("react", "MIT"),
  entry("p-limit", "Apache-2.0"),
  entry("typescript", "Apache-2.0"),
  entry("zod", "MIT"),
  entry("agent-sdk", "SEE LICENSE IN README.md"),
  entry("agent-sdk-win32-x64", "SEE LICENSE IN LICENSE.md"),
];
const names = (list: LicenseEntry[]) => list.map((item) => item.name);

describe("license list helpers", () => {
  it("labels npm's see-the-file marker instead of showing it as a license name", () => {
    expect(licenseLabel("SEE LICENSE IN README.md")).toBe("Own terms");
    expect(licenseLabel("MIT")).toBe("MIT");
  });

  it("counts packages per license, most used first", () => {
    expect(countLicenses(packages)).toEqual([
      ["Apache-2.0", 2],
      ["MIT", 2],
      ["Own terms", 2],
    ]);
  });

  it("searches names, versions, and licenses", () => {
    expect(names(filterLicenses(packages, ""))).toHaveLength(6);
    // A search for "mit" also finds "p-limit".
    expect(names(filterLicenses(packages, "mit"))).toEqual(["react", "p-limit", "zod"]);
    expect(names(filterLicenses(packages, "REACT 1.0"))).toEqual(["react"]);
  });

  it("filters by exactly one license, which a search then narrows", () => {
    expect(names(filterLicenses(packages, "", "MIT"))).toEqual(["react", "zod"]);
    expect(names(filterLicenses(packages, "limit", "MIT"))).toEqual([]);
    expect(names(filterLicenses(packages, "", "Own terms"))).toEqual([
      "agent-sdk",
      "agent-sdk-win32-x64",
    ]);
  });
});
