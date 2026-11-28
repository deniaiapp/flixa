import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
// The build script is plain JavaScript; its helpers are tested here with the code that
// reads what it writes.
// @ts-expect-error -- no type declarations for the build script
import * as build from "../../scripts/licenses.mjs";
import { parseLicenses } from "./licenses";

const dir = mkdtempSync(join(tmpdir(), "flixa-licenses-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function makePackage(path: string, manifest: object, files: Record<string, string> = {}): string {
  const root = join(dir, path);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, name), text);
  }
  return root;
}

describe("the license list build", () => {
  it("finds the package a bundled file belongs to", () => {
    const base = join(dir, "node_modules");
    expect(build.packageRootOf(join(base, "react", "cjs", "react.js"))).toBe(join(base, "react"));
    expect(build.packageRootOf(join(base, "@ai-sdk", "openai", "dist", "index.mjs"))).toBe(
      join(base, "@ai-sdk", "openai"),
    );
    // pnpm's layout nests the real package under another node_modules.
    const nested = join(base, ".pnpm", "ai@7.0.0", "node_modules", "ai");
    expect(build.packageRootOf(join(nested, "dist", "index.mjs"))).toBe(nested);
    expect(build.packageRootOf(join(dir, "src", "main", "index.ts"))).toBeNull();
  });

  it("reads the license name from the forms package.json allows", () => {
    expect(build.licenseName({ license: " MIT " })).toBe("MIT");
    expect(build.licenseName({ license: { type: "ISC" } })).toBe("ISC");
    expect(build.licenseName({ licenses: [{ type: "MIT" }, "Apache-2.0"] })).toBe(
      "MIT OR Apache-2.0",
    );
    expect(build.licenseName({})).toBe("Unknown");
  });

  it("turns repository fields into https links, or leaves them out", () => {
    const url = (repository: unknown) => build.repositoryUrl({ repository });
    expect(url("git+https://github.com/a/b.git")).toBe("https://github.com/a/b");
    expect(url({ type: "git", url: "git://github.com/a/b.git" })).toBe("https://github.com/a/b");
    expect(url("git@github.com:a/b.git")).toBe("https://github.com/a/b");
    expect(url("github:a/b")).toBe("https://github.com/a/b");
    expect(url("a/b")).toBe("https://github.com/a/b");
    expect(url("http://example.com/a")).toBeUndefined();
    expect(url(undefined)).toBeUndefined();
  });

  it("describes a package with its license text", async () => {
    const root = makePackage(
      "pkg-a",
      { name: "pkg-a", version: "1.2.3", license: "MIT", repository: "a/pkg-a" },
      { "LICENSE-MIT.txt": "MIT text", LICENSE: "Main text", "README.md": "readme" },
    );
    const entry = await build.describePackage(root);
    expect(entry).toMatchObject({
      name: "pkg-a",
      version: "1.2.3",
      license: "MIT",
      repository: "https://github.com/a/pkg-a",
    });
    expect(entry.text).toContain("Main text");
    expect(entry.text).toContain("MIT text");
    expect(entry.text).not.toContain("readme");
    expect(await build.describePackage(join(dir, "missing"))).toBeNull();
  });

  it("writes the app, bundled packages, and nothing from the workspace", async () => {
    const app = makePackage(
      "app",
      { name: "@deniai/flixa-app", productName: "Flixa App", version: "0.1.0", license: "MIT" },
      { LICENSE: "App license" },
    );
    const dep = makePackage(
      "app/node_modules/dep",
      { name: "dep", version: "2.0.0", license: "ISC" },
      { LICENSE: "Dep license" },
    );
    makePackage("app/node_modules/@deniai/flixa-core", {
      name: "@deniai/flixa-core",
      version: "0.0.0",
    });
    await build.writeLicenses({
      appDir: app,
      unbundled: { alone: ["dep", "not-installed"], withDependencies: [] },
      files: [
        join(dep, "index.js"),
        join(dep, "lib", "other.js"),
        join(app, "node_modules", "@deniai", "flixa-core", "src", "index.ts"),
        join(app, "src", "main.ts"),
      ],
      outFile: join(app, "licenses.json"),
    });
    const list = parseLicenses(readFileSync(join(app, "licenses.json"), "utf8"));
    expect(list.app).toMatchObject({ name: "Flixa App", license: "MIT", text: "App license" });
    expect(list.packages).toEqual([
      { name: "dep", version: "2.0.0", license: "ISC", text: "Dep license" },
    ]);
  });
});

describe("packages shipped outside the bundles", () => {
  it("lists a package's dependencies but not its peer dependencies", async () => {
    const app = makePackage(
      "outside",
      { name: "app", version: "1.0.0", license: "MIT" },
      { LICENSE: "App" },
    );
    const modules = "outside/node_modules";
    makePackage(`${modules}/sdk`, {
      name: "sdk",
      version: "1.0.0",
      license: "MIT",
      dependencies: { helper: "*" },
      optionalDependencies: { "sdk-win32": "*", "sdk-linux": "*" },
      peerDependencies: { peer: "*" },
    });
    makePackage(`${modules}/helper`, { name: "helper", version: "1.0.0", license: "ISC" });
    makePackage(`${modules}/sdk-win32`, { name: "sdk-win32", version: "1.0.0", license: "MIT" });
    // Installed, but only as a peer: electron-builder leaves it out of the app.
    makePackage(`${modules}/peer`, { name: "peer", version: "1.0.0", license: "MIT" });
    const list = await build.writeLicenses({
      appDir: app,
      unbundled: { alone: [], withDependencies: ["sdk"] },
      files: [],
      outFile: join(app, "licenses.json"),
    });
    expect(list.packages.map((entry: { name: string }) => entry.name)).toEqual([
      "helper",
      "sdk",
      "sdk-win32",
    ]);
  });
});

describe("parseLicenses", () => {
  it("drops malformed entries and links that are not https", () => {
    const list = parseLicenses(
      JSON.stringify({
        app: { name: "App", version: "1.0.0", license: "MIT", text: "x" },
        packages: [
          { name: "ok", version: "1.0.0", license: "MIT", text: "t", repository: "http://x" },
          { name: "no-version" },
          "nonsense",
        ],
      }),
    );
    expect(list.app?.name).toBe("App");
    expect(list.packages).toEqual([{ name: "ok", version: "1.0.0", license: "MIT", text: "t" }]);
    expect(parseLicenses("not json")).toEqual({ app: null, packages: [] });
  });
});
