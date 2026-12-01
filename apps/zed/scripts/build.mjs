// Bundles the two entry points, with their dependencies, into single ESM files.
import { build } from "esbuild";

/** @type {import("esbuild").BuildOptions} */
const shared = {
  bundle: true,
  platform: "node",
  format: "esm",
  minify: true,
  // Some bundled dependencies are CommonJS and `require` Node's own modules (cross-spawn,
  // which the MCP SDK starts stdio servers with): an ESM file has no `require` of its own.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
};

await build({ ...shared, entryPoints: ["src/index.ts"], outfile: "dist/flixa-zed.js" });
await build({ ...shared, entryPoints: ["src/flixa-acp.ts"], outdir: "dist" });
