import { describe, expect, it } from "vitest";
import {
  checkForUpdate,
  compareVersions,
  installerName,
  newestRelease,
  parseVersion,
} from "./updates";

function release(version: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: `app-v${version}`,
    html_url: `https://github.com/deniaiapp/flixa/releases/tag/app-v${version}`,
    published_at: "2026-11-28T13:36:34Z",
    draft: false,
    ...extra,
  };
}

function order(a: string, b: string): number {
  return Math.sign(compareVersions(parseVersion(a)!, parseVersion(b)!));
}

describe("compareVersions", () => {
  it("orders versions as semantic versioning does", () => {
    expect(order("0.1.0", "0.1.1")).toBe(-1);
    expect(order("0.10.0", "0.9.9")).toBe(1);
    expect(order("1.0.0", "1.0.0")).toBe(0);
    expect(order("0.1.0-beta.2", "0.1.0-beta.1")).toBe(1);
    expect(order("0.1.0-beta.10", "0.1.0-beta.9")).toBe(1);
    expect(order("0.1.0-beta.2", "0.1.0")).toBe(-1);
    expect(order("0.1.0-beta", "0.1.0-beta.1")).toBe(-1);
    expect(order("0.1.0-alpha.5", "0.1.0-beta.1")).toBe(-1);
    expect(order("0.1.0-1", "0.1.0-beta")).toBe(-1);
  });

  it("refuses what is not a version", () => {
    expect(parseVersion("v1.0.0")).toBeNull();
    expect(parseVersion("1.0")).toBeNull();
    expect(parseVersion("latest")).toBeNull();
  });
});

describe("newestRelease", () => {
  it("picks the newest release that is newer than the installed one", () => {
    const releases = [release("0.1.0-beta.2"), release("0.1.0-beta.3"), release("0.1.0-beta.1")];
    expect(newestRelease("0.1.0-beta.1", releases)?.release).toEqual({
      version: "0.1.0-beta.3",
      url: "https://github.com/deniaiapp/flixa/releases/tag/app-v0.1.0-beta.3",
      publishedAt: "2026-11-28T13:36:34Z",
    });
  });

  it("finds nothing when the installed version is the newest", () => {
    expect(newestRelease("0.1.0-beta.2", [release("0.1.0-beta.2"), release("0.1.0-beta.1")])).toBe(
      null,
    );
    expect(newestRelease("0.1.0-beta.2", [])).toBeNull();
  });

  it("does not offer a prerelease to a stable version", () => {
    const releases = [release("0.2.0-beta.1"), release("0.1.1")];
    expect(newestRelease("0.1.0", releases)?.release.version).toBe("0.1.1");
    expect(newestRelease("0.1.0-beta.2", releases)?.release.version).toBe("0.2.0-beta.1");
  });

  it("skips drafts, other products, and links that are not the repository's release pages", () => {
    const releases = [
      release("9.0.0", { draft: true }),
      { ...release("9.0.0"), tag_name: "cli-v9.0.0" },
      release("9.0.0", { html_url: "https://example.com/releases/tag/app-v9.0.0" }),
      release("not-a-version"),
      null,
      "text",
    ];
    expect(newestRelease("0.1.0", releases)).toBeNull();
    expect(newestRelease("0.1.0", { message: "Not Found" })).toBeNull();
  });
});

describe("the files of a release", () => {
  const base = "https://github.com/deniaiapp/flixa/releases/download/app-v0.2.0/";
  const asset = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    size: 10,
    digest: `sha256:${"a".repeat(64)}`,
    browser_download_url: `${base}${name}`,
    ...extra,
  });

  it("keeps only those with a checksum, at the release's own address", () => {
    const assets = [
      asset("good.exe"),
      asset("no-digest.exe", { digest: null }),
      asset("md5.exe", { digest: "md5:abc" }),
      asset("elsewhere.exe", { browser_download_url: "https://example.com/elsewhere.exe" }),
      asset("huge.exe", { size: 5e9 }),
      asset("../up.exe"),
    ];
    expect(newestRelease("0.1.0", [release("0.2.0", { assets })])?.assets).toEqual([
      { name: "good.exe", url: `${base}good.exe`, size: 10, sha256: "a".repeat(64) },
    ]);
  });

  it("names the installer of each computer as electron-builder does", () => {
    expect(installerName("0.15.0", "win32", "x64")).toBe("Flixa-App-0.15.0-win-x64.exe");
    expect(installerName("0.15.0", "darwin", "arm64")).toBe("Flixa-App-0.15.0-mac-arm64.dmg");
    expect(installerName("0.15.0", "linux", "x64")).toBe("Flixa-App-0.15.0-linux-x86_64.AppImage");
    expect(installerName("0.15.0", "linux", "arm64")).toBeNull();
  });
});

describe("checkForUpdate", () => {
  it("asks GitHub for the release list without saying who asks", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), init });
      return Response.json([release("0.1.0-beta.2")]);
    }) as typeof fetch;

    const result = await checkForUpdate("0.1.0-beta.1", fetchImpl);

    expect(result.current).toBe("0.1.0-beta.1");
    expect(result.latest?.release.version).toBe("0.1.0-beta.2");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(
      "https://api.github.com/repos/deniaiapp/flixa/releases?per_page=100",
    );
    // The installed version and any identifier stay on this computer.
    expect(requests[0]!.url).not.toContain("0.1.0");
    expect(requests[0]!.init?.headers).toEqual({
      Accept: "application/vnd.github+json",
      "User-Agent": "flixa-app",
    });
  });

  it("explains a failed check", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(checkForUpdate("0.1.0", failing)).rejects.toThrow("Could not reach GitHub");

    const limited = (async () => new Response("", { status: 403 })) as typeof fetch;
    await expect(checkForUpdate("0.1.0", limited)).rejects.toThrow("limiting requests");

    const broken = (async () => new Response("", { status: 500 })) as typeof fetch;
    await expect(checkForUpdate("0.1.0", broken)).rejects.toThrow("status 500");

    const odd = (async () => Response.json({ message: "?" })) as typeof fetch;
    await expect(checkForUpdate("0.1.0", odd)).rejects.toThrow("could not be read");
  });
});
