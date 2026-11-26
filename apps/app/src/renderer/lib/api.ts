import type { AppApi } from "../../shared/ipc";

declare global {
  interface Window {
    flixa: AppApi;
  }
}

/** The main-process API exposed by the preload script. */
export const api: AppApi = window.flixa;

/** Error text without Electron's `Error invoking remote method '…':` prefix. */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "");
}
