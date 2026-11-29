import { existsSync, realpathSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";

/**
 * Builds `dist/licenses.json`, the list the app's Licenses tab shows: every npm package
 * whose code ships in the app, with its license text. The list comes from what the
 * bundlers actually included (esbuild's metafile, Rollup's module list), plus the packages
 * that ship outside the bundles.
 */

const LICENSE_FILE = /^(licen[sc]e|copying|unlicense)([.-].*)?$/i;

/** The folder of the npm package a bundled file belongs to; null for the app's own files. */
export function packageRootOf(file) {
  const path = resolve(file);
  const marker = `${sep}node_modules${sep}`;
  const start = path.lastIndexOf(marker);
  if (start === -1) {
    return null;
  }
  const parts = path.slice(start + marker.length).split(sep);
  const name = parts[0]?.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1);
  if (name.some((part) => !part)) {
    return null;
  }
  return join(path.slice(0, start + marker.length), ...name);
}

/** A package.json `license` (or old `licenses`) field as one line of text. */
export function licenseName(manifest) {
  const { license, licenses } = manifest;
  if (typeof license === "string" && license.trim()) {
    return license.trim();
  }
  if (license && typeof license === "object" && typeof license.type === "string") {
    return license.type;
  }
  if (Array.isArray(licenses)) {
    const names = licenses.map((entry) => (typeof entry === "string" ? entry : entry?.type));
    if (names.every((name) => typeof name === "string" && name)) {
      return names.join(" OR ");
    }
  }
  return "Unknown";
}

/** A package.json `repository` field as an https URL to open, when it has one. */
export function repositoryUrl(manifest) {
  const repository = manifest.repository;
  let url = typeof repository === "string" ? repository : repository?.url;
  if (typeof url !== "string" || !url.trim()) {
    return undefined;
  }
  url = url.trim();
  const shorthand = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(url);
  if (shorthand) {
    return `https://github.com/${shorthand[1]}`;
  }
  url = url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/\.git$/, "");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

async function readManifest(dir) {
  try {
    return JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** One package's entry for the list; null when the folder is not a package. */
export async function describePackage(dir) {
  const manifest = await readManifest(dir);
  if (!manifest || typeof manifest.name !== "string" || typeof manifest.version !== "string") {
    return null;
  }
  const files = (await readdir(dir).catch(() => [])).filter((name) => LICENSE_FILE.test(name));
  // `LICENSE` before `LICENSE-APACHE`, and both before anything longer.
  files.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const texts = [];
  for (const file of files.slice(0, 3)) {
    const text = (await readFile(join(dir, file), "utf8").catch(() => "")).trim();
    if (text) {
      texts.push(files.length > 1 ? `${file}\n\n${text}` : text);
    }
  }
  const repository = repositoryUrl(manifest);
  return {
    name: manifest.name,
    version: manifest.version,
    license: licenseName(manifest),
    ...(repository ? { repository } : {}),
    text: texts.join("\n\n────────\n\n"),
  };
}

/**
 * A package and what is installed with it, as folders: its dependencies and the optional
 * ones present on this platform. Peer dependencies are left out, because electron-builder
 * does not pack them: the installer was checked, and of the Claude Agent SDK's peers
 * (`@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `zod`) none is in it.
 */
async function withDependencies(link, seen = new Set()) {
  // pnpm links packages into place; a package's own dependencies sit beside its real folder.
  const dir = realpathSync(link);
  if (seen.has(dir)) {
    return seen;
  }
  seen.add(dir);
  const manifest = await readManifest(dir);
  const require = createRequire(join(dir, "package.json"));
  const names = [
    ...Object.keys(manifest?.dependencies ?? {}),
    ...Object.keys(manifest?.optionalDependencies ?? {}),
  ];
  for (const name of names) {
    let found = null;
    for (const base of require.resolve.paths(name) ?? []) {
      if (existsSync(join(base, name, "package.json"))) {
        found = join(base, name);
        break;
      }
    }
    // An optional package for another platform is not installed, and so not shipped.
    if (found) {
      await withDependencies(found, seen);
    }
  }
  return seen;
}

function installedPackage(appDir, name) {
  const require = createRequire(join(appDir, "package.json"));
  for (const base of require.resolve.paths(name) ?? []) {
    if (existsSync(join(base, name, "package.json"))) {
      return join(base, name);
    }
  }
  return null;
}

/**
 * Packages shipped outside the bundles: Electron itself, Tailwind's base styles in the CSS,
 * the Claude Agent SDK, which stays external so it can start Claude Code, and the
 * terminal's pseudoterminal library with its prebuilt binary.
 */
export const SHIPPED_UNBUNDLED = {
  alone: ["electron", "tailwindcss"],
  withDependencies: ["@anthropic-ai/claude-agent-sdk", "@lydell/node-pty"],
  // The SDK's copy of Claude Code is installed with it but left out of the installers
  // (electron-builder.yml): the app starts the user's own.
  notShipped: [/^@anthropic-ai\/claude-agent-sdk-/],
};

/**
 * Write the license list.
 *
 * @param {object} options
 * @param {Iterable<string>} options.files Every file the bundlers included.
 * @param {string} options.outFile Where to write the JSON.
 * @param {string} [options.appDir] The app's package folder.
 * @param {typeof SHIPPED_UNBUNDLED} [options.unbundled] Packages shipped outside the bundles.
 */
export async function writeLicenses({
  files,
  outFile,
  appDir = process.cwd(),
  unbundled = SHIPPED_UNBUNDLED,
}) {
  const dirs = new Set();
  for (const file of files) {
    const root = packageRootOf(file);
    if (root) {
      dirs.add(root);
    }
  }
  for (const name of unbundled.alone) {
    const dir = installedPackage(appDir, name);
    if (dir) dirs.add(dir);
  }
  for (const name of unbundled.withDependencies) {
    const dir = installedPackage(appDir, name);
    if (dir) {
      for (const dependency of await withDependencies(dir)) dirs.add(dependency);
    }
  }

  const packages = new Map();
  for (const dir of dirs) {
    const entry = await describePackage(dir);
    // Workspace packages are this repository's own code, under the app's license.
    const shipped = !(unbundled.notShipped ?? []).some((pattern) => pattern.test(entry?.name));
    if (entry && shipped && !entry.name.startsWith("@deniai/")) {
      packages.set(`${entry.name}@${entry.version}`, entry);
    }
  }

  const manifest = await readManifest(appDir);
  const repository = repositoryUrl(manifest);
  const list = {
    app: {
      name: manifest.productName ?? manifest.name,
      version: manifest.version,
      license: licenseName(manifest),
      ...(repository ? { repository } : {}),
      text: (await readFile(join(appDir, "LICENSE"), "utf8")).trim(),
    },
    packages: [...packages.values()].toSorted(
      (a, b) =>
        a.name.localeCompare(b.name, "en") ||
        a.version.localeCompare(b.version, "en", { numeric: true }),
    ),
  };
  await writeFile(outFile, `${JSON.stringify(list)}\n`, "utf8");
  return list;
}

/** A Vite (Rollup) plugin that records every module that ends up in the renderer bundle. */
export function collectBundledModules(files) {
  return {
    name: "flixa-collect-bundled-modules",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk") {
          for (const id of Object.keys(chunk.modules)) {
            // Virtual modules start with a NUL byte; real ones may carry a `?query`.
            if (!id.startsWith("\0")) {
              files.add(id.split("?")[0]);
            }
          }
        }
      }
    },
  };
}
