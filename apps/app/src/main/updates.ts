import type { UpdateCheck } from "../shared/types";

/**
 * The update check. It runs only when the user clicks "Check for updates" in the settings:
 * one anonymous request for the public release list of the app's repository. Nothing is
 * downloaded or installed; the user gets a link to the release page. Never call this on a
 * timer or at startup (see the "No telemetry" rule in AGENTS.md).
 */
const RELEASES_URL = "https://api.github.com/repos/deniaiapp/flixa/releases?per_page=100";
const RELEASE_PAGE_PREFIX = "https://github.com/deniaiapp/flixa/releases/";
/** Releases of the app are tagged `app-v<version>`; the repository has other products too. */
const TAG_PREFIX = "app-v";
const TIMEOUT_MS = 15_000;

interface Version {
  numbers: [number, number, number];
  /** Empty for a stable version. */
  prerelease: string[];
}

export function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (!match) {
    return null;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** Semantic-version order: negative when `a` is older than `b`. */
export function compareVersions(a: Version, b: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = a.numbers[index]! - b.numbers[index]!;
    if (difference !== 0) {
      return difference;
    }
  }
  // A stable version is newer than its own prereleases.
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return b.prerelease.length - a.prerelease.length;
  }
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === undefined || right === undefined) {
      return left === undefined ? -1 : 1;
    }
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      if (Number(left) !== Number(right)) {
        return Number(left) - Number(right);
      }
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

/**
 * The newest release that is newer than `current`, from GitHub's release list. Someone on
 * a stable version is not offered a prerelease; someone on a beta is offered either.
 */
export function newestRelease(current: string, releases: unknown): UpdateCheck["latest"] {
  const installed = parseVersion(current);
  if (!installed || !Array.isArray(releases)) {
    return null;
  }
  let best: { version: Version; release: NonNullable<UpdateCheck["latest"]> } | null = null;
  for (const value of releases) {
    const release = (value ?? {}) as Record<string, unknown>;
    const tag = release["tag_name"];
    const url = release["html_url"];
    if (
      release["draft"] === true ||
      typeof tag !== "string" ||
      !tag.startsWith(TAG_PREFIX) ||
      typeof url !== "string" ||
      !url.startsWith(RELEASE_PAGE_PREFIX)
    ) {
      continue;
    }
    const text = tag.slice(TAG_PREFIX.length);
    const version = parseVersion(text);
    if (!version || compareVersions(version, installed) <= 0) {
      continue;
    }
    if (version.prerelease.length > 0 && installed.prerelease.length === 0) {
      continue;
    }
    if (!best || compareVersions(version, best.version) > 0) {
      const publishedAt = release["published_at"];
      best = {
        version,
        release: {
          version: text,
          url,
          publishedAt: typeof publishedAt === "string" ? publishedAt : "",
        },
      };
    }
  }
  return best?.release ?? null;
}

export async function checkForUpdate(
  current: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateCheck> {
  let response: Response;
  try {
    // No version, identifier or token is sent: GitHub sees an anonymous read of a public list.
    response = await fetchImpl(RELEASES_URL, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "flixa-app" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error("Could not reach GitHub to check for updates.");
  }
  if (response.status === 403 || response.status === 429) {
    throw new Error("GitHub is limiting requests from this network. Try again later.");
  }
  if (!response.ok) {
    throw new Error(`GitHub answered the update check with status ${response.status}.`);
  }
  let releases: unknown;
  try {
    releases = await response.json();
  } catch {
    throw new Error("GitHub's answer to the update check could not be read.");
  }
  if (!Array.isArray(releases)) {
    throw new Error("GitHub's answer to the update check could not be read.");
  }
  return { current, latest: newestRelease(current, releases) };
}
