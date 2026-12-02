import { build, context } from "esbuild";

/**
 * Bundle the main process (ESM) and the preload script (CommonJS, required by sandboxed
 * preloads). Workspace packages and the AI SDK are bundled; Electron, the Claude Agent
 * SDK (kept as the package it is published as), and the pseudoterminal
 * library (a native module with a prebuilt binary per platform) stay external.
 */
const shared = {
  bundle: true,
  platform: "node",
  target: "node22",
  sourcemap: "linked",
  logLevel: "info",
  // esbuild 0.28 drops the call that initializes `zod/v4/mini` for the AI SDK once the MCP
  // SDK's dynamic import makes that module lazy; `sideEffects: false` is what lets it.
  ignoreAnnotations: true,
  external: ["electron", "@anthropic-ai/claude-agent-sdk", "@lydell/node-pty"],
};

const configs = [
  {
    ...shared,
    entryPoints: ["src/main/index.ts"],
    outfile: "dist/main/index.js",
    format: "esm",
    // CommonJS dependencies inside the ESM bundle still call require().
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  },
  {
    ...shared,
    entryPoints: ["src/preload/index.ts"],
    outfile: "dist/preload/index.cjs",
    format: "cjs",
  },
];

/**
 * Build once and return the files that went into the bundles, or watch, call `onRebuild`
 * after each successful rebuild, and return the esbuild contexts to dispose.
 */
export async function buildElectron({ watch = false, onRebuild } = {}) {
  if (!watch) {
    const results = await Promise.all(
      configs.map((config) => build({ ...config, metafile: true })),
    );
    return results.flatMap((result) => Object.keys(result.metafile.inputs));
  }
  const notify = {
    name: "notify-rebuild",
    setup(pluginBuild) {
      pluginBuild.onEnd((result) => {
        if (result.errors.length === 0) {
          onRebuild?.();
        }
      });
    },
  };
  const contexts = await Promise.all(
    configs.map((config) => context({ ...config, plugins: [notify] })),
  );
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  return contexts;
}
