import { rm } from "node:fs/promises";
import { build as viteBuild } from "vite";
import { buildElectron } from "./build-electron.mjs";

await rm("dist", { recursive: true, force: true });
await viteBuild({ configFile: "vite.config.ts", logLevel: "warn" });
await buildElectron();
