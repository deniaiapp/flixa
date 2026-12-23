import type { AppRelease } from "../shared/types";

/**
 * The update check: one anonymous request for the public release list of the app's
 * repository. It runs when the user clicks "Check for updates", and by itself only with
 * `Settings.autoCheckAppUpdates`, which is off by default (see the "No telemetry" rule in
 * AGENTS.md). Nothing is downloaded here; `app-update.ts` does that, on the user's click.
 */
const RELEASES_URL = "https://api.github.com/repos/deniaiapp/flixa/releases?per_page=100";
const RELEASE_PAGE_PREFIX = "https://github.com/deniaiapp/flixa/releases/";
const DOWNLOAD_PREFIX = "https://github.com/deniaiapp/flixa/releases/download/";
/** Releases of the app are tagged `app-v<version>`; the repository has other products too. */
const TAG_PREFIX = "app-v";
const TIMEOUT_MS = 15_000;
/** Far more than an installer takes; a release that claims more is not downloaded. */
const MAX_ASSET_BYTES = 1024 * 1024 * 1024;

/** An installer of a release, with what its download is checked against. */
export interface ReleaseAsset {
  name: string;
  url: string;
  /** Bytes. */
  size: number;
  /** Hexadecimal. */
  sha256: string;
}

export interface FoundRelease {
  release: AppRelease;
  assets: ReleaseAsset[];
}

export interface UpdateCheck {
  /** The installed version. */
  current: string;
  /** The newest release that is newer than the installed one; null when there is none. */
  latest: FoundRelease | null;
}

export interface Version {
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
 * The files of a release that the app may download: under the release's own address, with a
 * size and the SHA-256 that GitHub computed when they were uploaded.
 */
function releaseAssets(value: unknown, tag: string): ReleaseAsset[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry: unknown): ReleaseAsset[] => {
    const asset = (entry ?? {}) as Record<string, unknown>;
    const { name, size, digest, browser_download_url: url } = asset;
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(typeof digest === "string" ? digest : "")?.[1];
    if (
      typeof name !== "string" ||
      !/^[A-Za-z0-9._-]+$/.test(name) ||
      url !== `${DOWNLOAD_PREFIX}${tag}/${name}` ||
      typeof size !== "number" ||
      !(size > 0 && size <= MAX_ASSET_BYTES) ||
      !sha256
    ) {
      return [];
    }
    return [{ name, url, size, sha256 }];
  });
}

/** The name of the installer for a computer (`artifactName` in electron-builder.yml). */
export function installerName(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const suffix =
    platform === "win32" && arch === "x64"
      ? "win-x64.exe"
      : platform === "darwin" && (arch === "arm64" || arch === "x64")
        ? `mac-${arch}.dmg`
        : platform === "linux" && arch === "x64"
          ? "linux-x86_64.AppImage"
          : null;
  return suffix ? `Flixa-App-${version}-${suffix}` : null;
}

/**
 * The newest release that is newer than `current`, from GitHub's release list. Someone on
 * a stable version is not offered a prerelease; someone on a beta is offered either.
 */
export function newestRelease(current: string, releases: unknown): FoundRelease | null {
  const installed = parseVersion(current);
  if (!installed || !Array.isArray(releases)) {
    return null;
  }
  let best: { version: Version; found: FoundRelease } | null = null;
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
        found: {
          release: {
            version: text,
            url,
            publishedAt: typeof publishedAt === "string" ? publishedAt : "",
          },
          assets: releaseAssets(release["assets"], tag),
        },
      };
    }
  }
  return best?.found ?? null;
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
