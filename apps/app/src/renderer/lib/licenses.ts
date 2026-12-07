import type { LicenseEntry } from "../../shared/types";
import { licensesMessages } from "../messages/licenses";
import { messagesFor } from "./i18n";

/**
 * The label for a package.json license value, in the window's language; npm's "see the
 * file" marker is not a name.
 */
export function licenseLabel(license: string): string {
  return /^see license/i.test(license) ? messagesFor(licensesMessages)("ownTerms") : license;
}

/**
 * Packages under `license` (a label from `countLicenses`; null for any) whose name,
 * version, or license contains every word typed.
 */
export function filterLicenses(
  packages: LicenseEntry[],
  query: string,
  license: string | null = null,
): LicenseEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return packages.filter((entry) => {
    const label = licenseLabel(entry.license);
    if (license !== null && label !== license) {
      return false;
    }
    const haystack = `${entry.name} ${entry.version} ${label}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** How many packages use each license, most used first. */
export function countLicenses(packages: LicenseEntry[]): Array<[license: string, count: number]> {
  const counts = new Map<string, number>();
  for (const entry of packages) {
    const label = licenseLabel(entry.license);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
