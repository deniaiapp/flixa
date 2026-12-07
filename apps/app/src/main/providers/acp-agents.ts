import { tm } from "../messages";
import type { AcpPresetId, ProviderId } from "../../shared/types";
import { describeLaunch, mergeEnv, type Launch } from "../executables";
import { AcpProvider, launchCommand } from "./acp";
import { NO_ENV, type EnvSource } from "./types";

/** What it takes to run one of the agents built in through its ACP server. */
interface AcpPreset {
  label: string;
  /** The program that speaks ACP over stdio, looked up on PATH unless Settings has a path. */
  command: string;
  args: readonly string[];
  /**
   * The agent's documented switches for what it sends about its use, set over anything
   * the user gave: sessions started here send none.
   */
  env: Readonly<Record<string, string>>;
  /** The status line of an agent that is not installed. */
  notFound: string;
  /** The sign-in the app starts when the agent offers it; without one, its first. */
  authMethod?: string;
  /** What to do about a missing sign-in, said after "<name> is not signed in." */
  signInHint: string;
}

export const ACP_PRESETS: Readonly<Record<AcpPresetId, AcpPreset>> = {
  /** `opencode acp` is OpenCode's ACP server. OpenCode collects no usage data to turn off. */
  opencode: {
    label: "OpenCode",
    command: "opencode",
    args: ["acp"],
    env: {},
    get notFound() {
      return tm("opencodeNotFound");
    },
    get signInHint() {
      return tm("opencodeSignIn");
    },
  },
  /**
   * `grok agent stdio` is Grok Build's ACP server. `DISABLE_TELEMETRY` turns its usage
   * metrics off, `GROK_TELEMETRY_ENABLED` its product analytics, `DISABLE_ERROR_REPORTING`
   * its crash reports.
   */
  grok: {
    label: "Grok Build",
    command: "grok",
    args: ["agent", "stdio"],
    env: {
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      GROK_TELEMETRY_ENABLED: "false",
    },
    get notFound() {
      return tm("grokNotFound");
    },
    authMethod: "grok.com",
    get signInHint() {
      return tm("grokSignIn");
    },
  },
  /**
   * Pi has no ACP server of its own: `pi-acp` (npm, the adapter the ACP registry lists) is
   * one that runs `pi --mode rpc`. `PI_TELEMETRY` turns off Pi's install ping and
   * `PI_SKIP_VERSION_CHECK` its look for a newer version; the adapter passes both on.
   */
  pi: {
    label: "Pi",
    command: "pi-acp",
    args: [],
    env: { PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1" },
    get notFound() {
      return tm("piNotFound");
    },
    get signInHint() {
      return tm("piSignIn");
    },
  },
};

/**
 * The program a launch starts, as the user knows it: an npm or pnpm shim on Windows is
 * started through `cmd.exe`, and it is the shim that says which agent runs.
 */
function describeAgentLaunch(launch: Launch): string {
  const shim = /(^|[\\/])cmd\.exe$/i.test(launch.command)
    ? launch.args.find((arg) => /\.cmd$/i.test(arg))
    : undefined;
  return shim ?? describeLaunch(launch);
}

/**
 * OpenCode, Grok Build or Pi, through the agent's ACP server. The agent runs its own tools
 * and keeps its own sign-in; the app sets the model and thinking level among the options a
 * session lists.
 */
export function createAcpPresetProvider(
  preset: AcpPresetId,
  options: {
    /** Path to the agent's program. Empty means auto-detect on PATH. */
    path: () => Promise<string>;
    /** The models or the sign-in changed. */
    onChanged: () => void;
    /** Set for an agent added again in Settings. */
    id?: ProviderId;
    label?: string;
    /** The user's environment variables for the agent. */
    env?: EnvSource;
  },
): AcpProvider {
  const spec = ACP_PRESETS[preset];
  const env = options.env ?? NO_ENV;
  return new AcpProvider(
    {
      id: options.id ?? preset,
      label: options.label ?? spec.label,
      launch: async () => {
        const launch = launchCommand(
          (await options.path()).trim() || spec.command,
          spec.args,
          mergeEnv(process.env, [await env()]),
        );
        return launch ? { ...launch, env: { ...launch.env, ...spec.env } } : null;
      },
      found: (launch) => tm("usingProgram", { program: describeAgentLaunch(launch) }),
      notFound: () => spec.notFound,
      probe: true,
      ...(spec.authMethod ? { authMethod: spec.authMethod } : {}),
      get signInHint() {
        return spec.signInHint;
      },
      onChanged: options.onChanged,
    },
    env,
  );
}
