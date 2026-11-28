import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LicenseEntry, LicenseList } from "../shared/types";

/** Written by `scripts/licenses.mjs` when the app is built; absent in `pnpm dev`. */
const LICENSES_FILE = join(import.meta.dirname, "../licenses.json");

function cleanEntry(value: unknown): LicenseEntry | null {
  const entry = (value ?? {}) as Record<string, unknown>;
  if (typeof entry["name"] !== "string" || typeof entry["version"] !== "string") {
    return null;
  }
  const repository = entry["repository"];
  return {
    name: entry["name"],
    version: entry["version"],
    license: typeof entry["license"] === "string" ? entry["license"] : "Unknown",
    text: typeof entry["text"] === "string" ? entry["text"] : "",
    ...(typeof repository === "string" && repository.startsWith("https://") ? { repository } : {}),
  };
}

/** Parse the generated list, dropping anything that is not shaped like an entry. */
export function parseLicenses(text: string): Pick<LicenseList, "app" | "packages"> {
  try {
    const data = JSON.parse(text) as { app?: unknown; packages?: unknown };
    return {
      app: cleanEntry(data.app),
      packages: Array.isArray(data.packages)
        ? data.packages.flatMap((value: unknown) => cleanEntry(value) ?? [])
        : [],
    };
  } catch {
    return { app: null, packages: [] };
  }
}

/**
 * Electron ships the notices for Chromium and its other components as one HTML file next
 * to the executable (inside the bundle's resources on macOS).
 */
export function chromiumNoticesFile(): string | null {
  const candidates = [
    join(dirname(process.execPath), "LICENSES.chromium.html"),
    join(process.resourcesPath ?? "", "LICENSES.chromium.html"),
    join(process.resourcesPath ?? "", "..", "LICENSES.chromium.html"),
  ];
  return candidates.find((path) => existsSync(path)) ?? null;
}

export async function loadLicenses(): Promise<LicenseList> {
  const text = await readFile(LICENSES_FILE, "utf8").catch(() => null);
  return {
    ...(text === null ? { app: null, packages: [] } : parseLicenses(text)),
    generated: text !== null,
    chromiumNotices: chromiumNoticesFile() !== null,
  };
}
