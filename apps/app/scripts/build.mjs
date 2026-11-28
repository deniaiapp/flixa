import { rm } from "node:fs/promises";
import { build as viteBuild } from "vite";
import { buildElectron } from "./build-electron.mjs";
import { collectBundledModules, writeLicenses } from "./licenses.mjs";

/** Every file that ends up in a bundle, for the list of third-party licenses. */
const bundled = new Set();

await rm("dist", { recursive: true, force: true });
await viteBuild({
  configFile: "vite.config.ts",
  logLevel: "warn",
  plugins: [collectBundledModules(bundled)],
});
for (const file of await buildElectron()) {
  bundled.add(file);
}
const licenses = await writeLicenses({ files: bundled, outFile: "dist/licenses.json" });
console.log(`\n  dist/licenses.json  ${licenses.packages.length} packages`);
