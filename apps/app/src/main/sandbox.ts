import { fileURLToPath } from "node:url";
import { bundledSandboxHelper } from "@deniai/flixa-core/node";

/**
 * The sandbox helper of this build (Windows): the main process is `dist/main/index.js`,
 * and the build puts the helper under `dist/native` (unpacked from the archive). None
 * when the app runs from its sources.
 */
export const BUNDLED_SANDBOX_HELPER = bundledSandboxHelper(
  fileURLToPath(new URL("..", import.meta.url)),
);
