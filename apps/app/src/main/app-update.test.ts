import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  AppUpdater,
  downloadAsset,
  installTarget,
  replaceAppImage,
  replaceMacBundle,
  type AppUpdaterOptions,
} from "./app-update";
import { installerName, type ReleaseAsset, type UpdateCheck } from "./updates";

const tempDir = () => mkdtempSync(join(tmpdir(), "flixa-update-"));

function assetOf(content: string, extra: Partial<ReleaseAsset> = {}): ReleaseAsset {
  return {
    name: "installer",
    url: "https://github.com/deniaiapp/flixa/releases/download/app-v1.1.0/installer",
    size: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex"),
    ...extra,
  };
}

const serving = (content: string) =>
  vi.fn(async () => new Response(content)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe("installTarget", () => {
  const yes = () => true;
  const target = (options: Partial<Parameters<typeof installTarget>[0]>) =>
    installTarget({
      packaged: true,
      execPath: "",
      env: {},
      exists: yes,
      writable: yes,
      ...options,
    });

  it("is null for a run from the source tree", () => {
    expect(target({ packaged: false, platform: "win32", execPath: "C:\\app\\App.exe" })).toBeNull();
  });

  it("takes a Windows copy only when the installer put it there", () => {
    const seen: string[] = [];
    const options = { platform: "win32" as const, execPath: "C:\\apps\\Flixa\\Flixa.exe" };
    const exists = (path: string) => {
      seen.push(path);
      return true;
    };
    expect(target({ ...options, exists })).toEqual({ kind: "windows" });
    expect(seen).toEqual(["C:\\apps\\Flixa\\Uninstall Flixa.exe"]);
    expect(target({ ...options, exists: () => false })).toBeNull();
  });

  it("takes a Mac app where it can be replaced", () => {
    const at = (dir: string) => `${dir}/Flixa.app/Contents/MacOS/Flixa`;
    const mac = (dir: string, writable = yes) =>
      target({ platform: "darwin", execPath: at(dir), writable });
    expect(mac("/Applications")).toEqual({ kind: "mac", bundle: "/Applications/Flixa.app" });
    expect(mac("/Volumes/Flixa")).toBeNull();
    expect(mac("/private/var/folders/x/AppTranslocation/1/d")).toBeNull();
    expect(mac("/Applications", () => false)).toBeNull();
  });

  it("takes the AppImage the app runs from", () => {
    const linux = (env: NodeJS.ProcessEnv) =>
      target({ platform: "linux", execPath: "/tmp/.mount_x/flixa-app", env });
    expect(linux({ APPIMAGE: "/home/me/Flixa.AppImage" })).toEqual({
      kind: "linux",
      appImage: "/home/me/Flixa.AppImage",
    });
    expect(linux({})).toBeNull();
  });
});

describe("downloadAsset", () => {
  it("keeps a download that has the size and checksum of the release", async () => {
    const file = join(tempDir(), "installer");
    const progress: number[] = [];
    await downloadAsset(assetOf("new app"), file, (n) => progress.push(n), serving("new app"));
    expect(readFileSync(file, "utf8")).toBe("new app");
    expect(progress.at(-1)).toBe(7);
    expect(existsSync(`${file}.part`)).toBe(false);
  });

  it("deletes one that is not what the release lists", async () => {
    const file = join(tempDir(), "installer");
    for (const served of ["bad app", "new", "new app and then some more"]) {
      await expect(
        downloadAsset(assetOf("new app"), file, undefined, serving(served)),
      ).rejects.toThrow("does not match its checksum");
      expect(existsSync(file)).toBe(false);
      expect(existsSync(`${file}.part`)).toBe(false);
    }
  });

  it("uses an earlier download again, unless it was changed", async () => {
    const file = join(tempDir(), "installer");
    const fetchImpl = serving("new app");
    writeFileSync(file, "new app");
    await downloadAsset(assetOf("new app"), file, undefined, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
    writeFileSync(file, "tampered");
    await downloadAsset(assetOf("new app"), file, undefined, fetchImpl);
    expect(readFileSync(file, "utf8")).toBe("new app");
  });

  it("explains a failed download", async () => {
    const file = join(tempDir(), "installer");
    const missing = (async () => new Response("", { status: 404 })) as typeof fetch;
    await expect(downloadAsset(assetOf("x"), file, undefined, missing)).rejects.toThrow("404");
  });
});

describe("replaceAppImage", () => {
  it("puts the new file under the name of the old one, and makes it executable", async () => {
    const dir = tempDir();
    const appImage = join(dir, "My Flixa.AppImage");
    const download = join(dir, "download");
    writeFileSync(appImage, "old");
    writeFileSync(download, "new");
    chmodSync(download, 0o600);
    await replaceAppImage(download, appImage);
    expect(readFileSync(appImage, "utf8")).toBe("new");
    if (process.platform !== "win32") {
      expect(statSync(appImage).mode & 0o777).toBe(0o755);
    }
  });
});

describe("replaceMacBundle", () => {
  function setup() {
    const dir = tempDir();
    const bundle = join(dir, "Flixa.app");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "version"), "old");
    return { dir, bundle, dmg: join(dir, "update.dmg") };
  }

  /** Plays hdiutil and ditto: the "disk image" has an app in it, which is copied. */
  function tools(failing?: string) {
    const calls: string[] = [];
    const run = async (command: string, args: readonly string[]) => {
      const name = `${command.split("/").at(-1)}${args[0] === "detach" ? " detach" : ""}`;
      calls.push(name);
      if (name === failing) {
        throw new Error(`${name} failed`);
      }
      if (args[0] === "attach") {
        mkdirSync(join(args.at(-2)!, "New.app"));
      } else if (name === "ditto") {
        mkdirSync(args[1]!);
        writeFileSync(join(args[1]!, "version"), "new");
      }
    };
    return { calls, run };
  }

  it("copies, checks the signature, and swaps the app", async () => {
    const { bundle, dmg } = setup();
    const { calls, run } = tools();
    await replaceMacBundle(dmg, bundle, run);
    expect(readFileSync(join(bundle, "version"), "utf8")).toBe("new");
    expect(calls).toEqual(["hdiutil", "ditto", "codesign", "hdiutil detach"]);
  });

  it("leaves the old app where it is when a step fails", async () => {
    for (const failing of ["hdiutil", "ditto", "codesign"]) {
      const { bundle, dmg, dir } = setup();
      await expect(replaceMacBundle(dmg, bundle, tools(failing).run)).rejects.toThrow("failed");
      expect(readFileSync(join(bundle, "version"), "utf8")).toBe("old");
      expect(existsSync(join(dir, ".Flixa.app.new"))).toBe(false);
    }
  });

  // The release workflow runs the tests on a Mac.
  it.runIf(process.platform === "darwin")(
    "does it with a real disk image and signature",
    async () => {
      const { dir, bundle, dmg } = setup();
      const source = join(dir, "source");
      const macOs = join(source, "Flixa.app", "Contents", "MacOS");
      mkdirSync(macOs, { recursive: true });
      execFileSync("/bin/cp", ["/usr/bin/true", join(macOs, "Flixa")]);
      writeFileSync(
        join(source, "Flixa.app", "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Flixa</string><key>CFBundleIdentifier</key><string>app.test.flixa</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
      );
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", join(source, "Flixa.app")]);
      execFileSync("/usr/bin/hdiutil", ["create", "-srcfolder", source, "-quiet", dmg]);
      await replaceMacBundle(dmg, bundle);
      expect(existsSync(join(bundle, "Contents", "MacOS", "Flixa"))).toBe(true);
      expect(existsSync(join(bundle, "version"))).toBe(false);
      execFileSync("/usr/bin/codesign", ["--verify", "--strict", bundle]);
      expect(existsSync(join(`${dmg}.mount`, "Flixa.app"))).toBe(false);
    },
    60_000,
  );
});

describe("AppUpdater", () => {
  const name = installerName("1.1.0") ?? "none";
  const found: UpdateCheck = {
    current: "1.0.0",
    latest: {
      release: { version: "1.1.0", url: "https://github.com/deniaiapp/flixa/", publishedAt: "" },
      assets: [assetOf("new app", { name })],
    },
  };

  function updater(options: Partial<AppUpdaterOptions> = {}) {
    const quit = vi.fn();
    const apply = vi.fn(async () => undefined);
    const made = new AppUpdater({
      current: "1.0.0",
      target: { kind: "windows" },
      downloadDir: join(tempDir(), "updates"),
      busy: () => false,
      changed: () => undefined,
      check: async () => found,
      download: async () => undefined,
      quit,
      apply,
      ...options,
    });
    return { updater: made, quit, apply };
  }

  it("offers the release, and installs it only when asked", async () => {
    const { updater: made, quit, apply } = updater();
    await made.check();
    expect(made.state()).toMatchObject({
      latest: { version: "1.1.0" },
      installable: true,
      installing: null,
    });
    expect(apply).not.toHaveBeenCalled();
    await made.install();
    expect(apply).toHaveBeenCalledOnce();
    // Windows' installer starts the app again; the app only ends.
    expect(quit).toHaveBeenCalledWith(null);
  });

  it("starts the replaced AppImage again", async () => {
    const { updater: made, quit } = updater({
      target: { kind: "linux", appImage: "/a/F.AppImage" },
    });
    await made.check();
    await made.install();
    expect(quit).toHaveBeenCalledWith({ execPath: "/a/F.AppImage" });
  });

  it("has only the release page to offer without a target or a checksum", async () => {
    const { updater: fixed } = updater({ target: null });
    await fixed.check();
    expect(fixed.state()).toMatchObject({ latest: { version: "1.1.0" }, installable: false });
    await expect(fixed.install()).rejects.toThrow("cannot install");
    const { updater: bare } = updater({
      check: async () => ({ ...found, latest: { ...found.latest!, assets: [] } }),
    });
    await bare.check();
    expect(bare.state().installable).toBe(false);
  });

  it("does not end a running thread, also one that started during the download", async () => {
    let running = true;
    const download = vi.fn(async () => {
      running = true;
    });
    const { updater: made, quit, apply } = updater({ busy: () => running, download });
    await made.check();
    await made.install();
    expect(download).not.toHaveBeenCalled();
    running = false;
    await made.install();
    expect(download).toHaveBeenCalledOnce();
    expect(made.state()).toMatchObject({ installing: null, error: { kind: "busy" } });
    expect(apply).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("stays open when the installation fails", async () => {
    const { updater: made, quit } = updater({
      apply: async () => {
        throw new Error("no space left");
      },
    });
    await made.check();
    await made.install();
    expect(quit).not.toHaveBeenCalled();
    expect(made.state().error).toEqual({ kind: "failed", message: "no space left" });
  });

  it("shows why a check failed, but not of one the user did not ask for", async () => {
    const { updater: made } = updater({
      check: async () => {
        throw new Error("offline");
      },
    });
    await made.check(true);
    expect(made.state()).toMatchObject({ error: null, checkedAt: null });
    await made.check();
    expect(made.state().error).toEqual({ kind: "failed", message: "offline" });
  });
});
