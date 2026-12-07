import { tm } from "../messages";
import type { ProviderId } from "../../shared/types";
import { describeLaunch, mergeEnv } from "../executables";
import { AcpProvider, launchCommand } from "./acp";
import { NO_ENV, type EnvSource } from "./types";

/** The Antigravity CLI. */
const ANTIGRAVITY_COMMAND = "agy";

/**
 * `agy acp` is Antigravity's Agent Client Protocol server (JSON-RPC over stdio).
 * `--disable-telemetry` is its documented switch: sessions started here send none.
 */
export const ANTIGRAVITY_ARGS: readonly string[] = ["acp", "--disable-telemetry"];

/** Antigravity's sign-in with a Google account, in the browser. */
const GOOGLE_SIGN_IN = "oauth-personal";

/**
 * Google Antigravity, through its CLI's ACP server. Antigravity runs its own tools and
 * keeps its own sign-in (a Google account, or `GEMINI_API_KEY` in its environment); the
 * app sets the model and thinking level among the options a session lists.
 */
export function createAntigravityProvider(options: {
  /** Path to `agy`. Empty means auto-detect on PATH. */
  path: () => Promise<string>;
  /** The models or the sign-in changed. */
  onChanged: () => void;
  /** Set for an Antigravity added again in Settings. */
  id?: ProviderId;
  label?: string;
  /** The user's environment variables for Antigravity. */
  env?: EnvSource;
}): AcpProvider {
  const env = options.env ?? NO_ENV;
  return new AcpProvider(
    {
      id: options.id ?? "antigravity",
      label: options.label ?? "Antigravity",
      launch: async () =>
        launchCommand(
          (await options.path()).trim() || ANTIGRAVITY_COMMAND,
          ANTIGRAVITY_ARGS,
          mergeEnv(process.env, [await env()]),
        ),
      found: (launch) => tm("usingProgram", { program: describeLaunch(launch) }),
      notFound: () => tm("antigravityNotFound"),
      probe: true,
      authMethod: GOOGLE_SIGN_IN,
      get signInHint() {
        return tm("antigravitySignIn");
      },
      onChanged: options.onChanged,
    },
    env,
  );
}
