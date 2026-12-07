import { spawn } from "node:child_process";
import electronPath from "electron";
import { build, createServer } from "vite";
import { buildElectron } from "./build-electron.mjs";

/**
 * Vite dev server for the renderer, esbuild watch for main/preload, Electron restarts. The
 * page remote devices open is served from the built renderer, so it is built too, again on
 * every change (the app then has the devices reload it).
 */
const server = await createServer({ configFile: "vite.config.ts" });
await server.listen();
const rendererBuild = await build({
  configFile: "vite.config.ts",
  logLevel: "warn",
  // The old files stay until the new ones are written: a device loading the page mid-build
  // finds no gap.
  build: { watch: {}, emptyOutDir: false },
});
const url = server.resolvedUrls?.local[0] ?? "http://localhost:5317/";

let child = null;
let restartTimer = null;
let quitting = false;

function launch() {
  child = spawn(String(electronPath), ["."], {
    stdio: "inherit",
    env: { ...process.env, FLIXA_APP_DEV_URL: url },
  });
  child.on("exit", () => {
    if (!quitting && child?.killed !== true) {
      // The window was closed: stop the dev session.
      void shutdown();
    }
  });
}

function restart() {
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    if (child) {
      const old = child;
      child = null;
      old.removeAllListeners("exit");
      old.kill();
    }
    launch();
  }, 200);
}

const contexts = await buildElectron({ watch: true, onRebuild: restart });

async function shutdown() {
  quitting = true;
  child?.kill();
  await Promise.all(contexts.map((ctx) => ctx.dispose()));
  await rendererBuild.close?.();
  await server.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
