import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, createReadStream, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, posix, win32 } from "node:path";
import { promisify } from "node:util";
import type { AppUpdateState, UpdateError } from "../shared/types";
import {
  checkForUpdate,
  installerName,
  type FoundRelease,
  type ReleaseAsset,
  type UpdateCheck,
} from "./updates";

/**
 * Installing a newer release of the app over this copy. It happens only on the user's click
 * (`AppUpdater.install`), with the release the last check found: its installer is downloaded
 * from the repository's releases, compared with the size and SHA-256 GitHub lists for it, and
 * put in place of this copy, which then restarts. The builds carry no developer signature,
 * so that checksum, read from GitHub over HTTPS, is what the download is held to.
 */

/** A slow connection may take this long for the 130 MB. */
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;
/** How often the window hears about the download, in milliseconds. */
const PROGRESS_INTERVAL_MS = 200;

/** What an update replaces. */
export type InstallTarget =
  /** Installed by the app's own installer, which finds its folder again. */
  { kind: "windows" } | { kind: "mac"; bundle: string } | { kind: "linux"; appImage: string };

function canWrite(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * What this copy of the app is, when the app can replace it. Null for a run from the source
 * tree, an unpacked build, a Mac app started from its disk image or from the read-only place
 * macOS runs a quarantined app in, and a folder the user cannot write to.
 */
export function installTarget(options: {
  packaged: boolean;
  execPath: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  writable?: (path: string) => boolean;
}): InstallTarget | null {
  const { packaged, execPath } = options;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const writable = options.writable ?? canWrite;
  if (!packaged) {
    return null;
  }
  if (platform === "win32") {
    const name = win32.basename(execPath);
    return exists(win32.join(win32.dirname(execPath), `Uninstall ${name}`))
      ? { kind: "windows" }
      : null;
  }
  if (platform === "darwin") {
    // <name>.app/Contents/MacOS/<name>
    const bundle = posix.dirname(posix.dirname(posix.dirname(execPath)));
    const fixed =
      bundle.endsWith(".app") &&
      !bundle.startsWith("/Volumes/") &&
      !bundle.includes("/AppTranslocation/");
    return fixed && writable(bundle) && writable(posix.dirname(bundle))
      ? { kind: "mac", bundle }
      : null;
  }
  const appImage = (options.env ?? process.env)["APPIMAGE"];
  return appImage && exists(appImage) && writable(posix.dirname(appImage))
    ? { kind: "linux", appImage }
    : null;
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

/**
 * Download an installer to `file`. It gets that name only once it has the size and checksum
 * GitHub lists; a file already there that has them is used as it is.
 */
export async function downloadAsset(
  asset: ReleaseAsset,
  file: string,
  onProgress: (received: number) => void = () => undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (existsSync(file) && (await sha256Of(file)) === asset.sha256) {
    return;
  }
  let response: Response;
  try {
    response = await fetchImpl(asset.url, {
      headers: { "User-Agent": "flixa-app" },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new Error("Could not reach GitHub to download the update.");
  }
  if (!response.ok || !response.body) {
    throw new Error(`GitHub answered the download with status ${response.status}.`);
  }
  const partial = `${file}.part`;
  const hash = createHash("sha256");
  let received = 0;
  try {
    const target = await open(partial, "w", 0o600);
    try {
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > asset.size) {
          break;
        }
        hash.update(chunk);
        await target.writeFile(chunk);
        onProgress(received);
      }
    } finally {
      await target.close();
    }
    if (received !== asset.size || hash.digest("hex") !== asset.sha256) {
      throw new Error("The downloaded update does not match its checksum, so it was deleted.");
    }
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

/** Runs a program of the system to its end; throws with what it wrote when it fails. */
export type RunTool = (command: string, args: readonly string[]) => Promise<void>;

const execFileAsync = promisify(execFile);
const runTool: RunTool = async (command, args) => {
  await execFileAsync(command, [...args], { timeout: 10 * 60_000 });
};

/** Where the replaced app waits to be deleted: it still runs while it is replaced. */
function replacedBundle(bundle: string): string {
  return join(dirname(bundle), `.${basename(bundle)}.old`);
}

/**
 * Put the app in the disk image `dmg` where `bundle` is. The new one is copied beside it and
 * its signature checked first, so that the swap itself is two renames; when the second one
 * fails, the old app goes back.
 */
export async function replaceMacBundle(
  dmg: string,
  bundle: string,
  run: RunTool = runTool,
): Promise<void> {
  const mount = `${dmg}.mount`;
  const next = join(dirname(bundle), `.${basename(bundle)}.new`);
  const old = replacedBundle(bundle);
  await rm(next, { recursive: true, force: true });
  await rm(old, { recursive: true, force: true });
  await mkdir(mount, { recursive: true });
  await run("/usr/bin/hdiutil", [
    "attach",
    "-nobrowse",
    "-readonly",
    "-noautoopen",
    "-mountpoint",
    mount,
    dmg,
  ]);
  try {
    const app = (await readdir(mount)).find((name) => name.endsWith(".app"));
    if (!app) {
      throw new Error("The update's disk image has no app in it.");
    }
    await run("/usr/bin/ditto", [join(mount, app), next]);
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", next]);
  } catch (error) {
    await rm(next, { recursive: true, force: true });
    throw error;
  } finally {
    await run("/usr/bin/hdiutil", ["detach", mount, "-force"]).catch(() => undefined);
  }
  await rename(bundle, old);
  try {
    await rename(next, bundle);
  } catch (error) {
    await rename(old, bundle);
    await rm(next, { recursive: true, force: true });
    throw error;
  }
}

/** Put a downloaded AppImage where the running one is; the file keeps the user's name for it. */
export async function replaceAppImage(download: string, appImage: string): Promise<void> {
  const next = join(dirname(appImage), `.${basename(appImage)}.new`);
  try {
    await copyFile(download, next);
    await chmod(next, 0o755);
    await rename(next, appImage);
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

/**
 * The switches of the app's own installer: no pages, over the copy that is there, and start
 * the app when done. It waits for this process to end (`--updated`).
 */
export const WINDOWS_INSTALLER_ARGS: readonly string[] = ["--updated", "/S", "--force-run"];

/** Start the installer so that it outlives the app. Resolves once it runs. */
function startInstaller(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...WINDOWS_INSTALLER_ARGS], {
      // Not the app's folder, which the installer replaces.
      cwd: dirname(file),
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export interface AppUpdaterOptions {
  current: string;
  /** Null when this copy cannot be replaced. */
  target: InstallTarget | null;
  /** Holds the download until the next start. */
  downloadDir: string;
  /** Something runs that a restart would end. */
  busy: () => boolean;
  changed: () => void;
  /** End the app; with a program, start that one (or, with none, the app) once it ended. */
  quit: (relaunch: { execPath?: string } | null) => void;
  check?: (current: string) => Promise<UpdateCheck>;
  download?: typeof downloadAsset;
  /** Puts the download in place; tests give their own. */
  apply?: (target: InstallTarget, file: string) => Promise<void>;
}

async function applyUpdate(target: InstallTarget, file: string): Promise<void> {
  if (target.kind === "windows") {
    await startInstaller(file);
  } else if (target.kind === "mac") {
    await replaceMacBundle(file, target.bundle);
  } else {
    await replaceAppImage(file, target.appImage);
  }
}

function failure(error: unknown): UpdateError {
  return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
}

export class AppUpdater {
  private found: FoundRelease | null = null;
  private checking: Promise<void> | null = null;
  private checkedAt: number | null = null;
  private installing: AppUpdateState["installing"] = null;
  private error: UpdateError | null = null;

  constructor(private readonly options: AppUpdaterOptions) {}

  state(): AppUpdateState {
    return {
      current: this.options.current,
      checking: this.checking !== null,
      checkedAt: this.checkedAt,
      latest: this.found?.release ?? null,
      installable: this.options.target !== null && this.asset() !== null,
      installing: this.installing,
      error: this.error,
    };
  }

  private asset(): ReleaseAsset | null {
    const name = this.found ? installerName(this.found.release.version) : null;
    return this.found?.assets.find((asset) => asset.name === name) ?? null;
  }

  /** `quiet`: the app's own check; the user asked nothing, so a failure is not shown. */
  check(quiet = false): Promise<void> {
    if (this.installing) {
      return Promise.resolve();
    }
    this.checking ??= this.runCheck(quiet).finally(() => {
      this.checking = null;
      this.options.changed();
    });
    this.options.changed();
    return this.checking;
  }

  private async runCheck(quiet: boolean): Promise<void> {
    try {
      const result = await (this.options.check ?? checkForUpdate)(this.options.current);
      this.found = result.latest;
      this.checkedAt = Date.now();
      this.error = null;
    } catch (error) {
      if (!quiet) {
        this.error = failure(error);
      }
    }
  }

  async install(): Promise<void> {
    const { target, downloadDir, busy, changed } = this.options;
    const asset = this.asset();
    if (this.installing) {
      return;
    }
    if (!target || !asset) {
      throw new Error("The app cannot install this update itself.");
    }
    this.error = null;
    if (busy()) {
      this.error = { kind: "busy" };
      changed();
      return;
    }
    this.installing = { phase: "downloading", received: 0, total: asset.size };
    changed();
    try {
      await mkdir(downloadDir, { recursive: true });
      const file = join(downloadDir, asset.name);
      let toldAt = 0;
      await (this.options.download ?? downloadAsset)(asset, file, (received) => {
        this.installing = { phase: "downloading", received, total: asset.size };
        if (Date.now() - toldAt >= PROGRESS_INTERVAL_MS) {
          toldAt = Date.now();
          changed();
        }
      });
      // A thread may have started meanwhile. The download stays for the next click.
      if (busy()) {
        this.installing = null;
        this.error = { kind: "busy" };
        changed();
        return;
      }
      this.installing = { phase: "installing" };
      changed();
      await (this.options.apply ?? applyUpdate)(target, file);
    } catch (error) {
      this.installing = null;
      this.error = failure(error);
      changed();
      return;
    }
    // Windows' installer starts the app again itself.
    this.options.quit(
      target.kind === "windows"
        ? null
        : target.kind === "linux"
          ? { execPath: target.appImage }
          : {},
    );
  }

  /** Delete what an earlier update left: its download, and the Mac app it replaced. */
  async cleanUp(): Promise<void> {
    const { target, downloadDir } = this.options;
    // Windows' installer starts the app a moment before it ends itself, and until then its
    // file cannot be deleted.
    await rm(downloadDir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 500,
    }).catch(() => undefined);
    if (target?.kind === "mac") {
      await rm(replacedBundle(target.bundle), { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }
}
