import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { confirm } from "@inquirer/prompts";
import chalk from "chalk";
import { resolveFlixaBaseUrl } from "@deniai/flixa-api-client";
import {
  buildOpencodeProvider,
  isFlixaOpencodeProvider,
  OPENCODE_PROVIDER_ID,
  opencodeFormatOf,
  opencodeProviderEntry,
  opencodeProvidersKey,
  removeOpencodeProvider,
  setOpencodeProvider,
  toolSetupPaths,
  type OpencodeConfigFormat,
} from "@deniai/flixa-core/node";
import type { Command } from "commander";
import { getApiKey } from "../auth/service.ts";
import { fetchAvailableModels } from "../flixa/api.ts";
import { enforcePrivateFile, ensurePrivateParent } from "../security/paths.ts";
import { writeJson } from "./utils.ts";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The key file opencode's config refers to (`OPENCODE_KEY_REFERENCE` in core). */
const OPENCODE_KEY_FILE = toolSetupPaths().opencodeKey;

/** opencode's global config: the file there is, else the one to create. */
function opencodeConfigPath(): string {
  return toolSetupPaths().opencodeConfig;
}

function installedOpencodeVersion(): string | null {
  // Through a shell: npm and pnpm install a `.cmd` shim on Windows, which only a shell starts.
  const result = spawnSync("opencode --version", {
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf-8",
    timeout: 10_000,
    shell: true,
  });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/**
 * opencode accepts comments and trailing commas, which this command cannot keep when it
 * rewrites the file. Such a file is left alone: the user gets the entry to paste.
 */
function readConfigOrExit(path: string, entry: JsonObject, format: OpencodeConfigFormat) {
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (isObject(parsed)) return parsed;
  } catch {
    // Reported below.
  }
  console.error(
    chalk.red("✗ Could not read the opencode config as plain JSON") +
      chalk.dim(" (it may have comments or trailing commas, which would be lost)."),
  );
  console.error(chalk.dim(`  File: ${path}`));
  console.error(chalk.dim(`  Add this under "${opencodeProvidersKey(format)}" yourself:\n`));
  console.error(JSON.stringify({ [OPENCODE_PROVIDER_ID]: entry }, null, 2));
  process.exit(1);
}

/** True when there was a file to keep a copy of. */
function backupIfExists(path: string): boolean {
  if (!existsSync(path)) return false;
  copyFileSync(path, `${path}.bak`);
  return true;
}

function writeKeyFile(apiKey: string): void {
  ensurePrivateParent(OPENCODE_KEY_FILE);
  // No trailing newline: opencode sends the file's content as the key.
  writeFileSync(OPENCODE_KEY_FILE, apiKey, { encoding: "utf-8", mode: 0o600 });
  enforcePrivateFile(OPENCODE_KEY_FILE);
}

function storedKeyFile(): string | null {
  try {
    return readFileSync(OPENCODE_KEY_FILE, "utf-8");
  } catch {
    return null;
  }
}

export function registerOpencodeCommand(program: Command): void {
  const opencode = program
    .command("opencode")
    .description("Configure opencode to use Flixa with your Deni AI sign-in")
    .option("--dry-run", "Show planned opencode changes without writing files")
    .action(async (options: { dryRun?: boolean }) => {
      const apiKey = getApiKey();
      if (!apiKey) {
        console.error(chalk.red("✗ Not logged in.") + " Run `flixa login` first.");
        process.exit(1);
      }
      if (options.dryRun) {
        console.log(chalk.yellow("Dry run only. No files will be written."));
      }

      const models = await fetchAvailableModels({ apiKey });
      if (models.length === 0) {
        console.error(chalk.red("✗ Flixa returned no models.") + " Try again in a moment.");
        process.exit(1);
      }

      const version = installedOpencodeVersion();
      const format = opencodeFormatOf(version);
      const entry = buildOpencodeProvider(format, { baseUrl: resolveFlixaBaseUrl(), models });
      const configPath = opencodeConfigPath();
      const config = readConfigOrExit(configPath, entry, format);

      console.log(chalk.bold(`\n${configPath}`));
      console.log(
        chalk.dim(
          `  opencode: ${version ?? "not found on PATH"} → "${opencodeProvidersKey(format)}.${OPENCODE_PROVIDER_ID}", ${models.length} models`,
        ),
      );

      const current = opencodeProviderEntry(config, "v1") ?? opencodeProviderEntry(config, "v2");
      let configChanged = false;
      let backedUp = false;
      if (JSON.stringify(opencodeProviderEntry(config, format)) === JSON.stringify(entry)) {
        console.log(chalk.dim("  provider: already set, skipping"));
      } else if (
        current === undefined ||
        isFlixaOpencodeProvider(current) ||
        (await confirm({
          message: `  A "${OPENCODE_PROVIDER_ID}" provider that this command did not write exists, replace it?`,
          default: true,
        }))
      ) {
        setOpencodeProvider(config, format, entry);
        configChanged = true;
        if (options.dryRun) {
          console.log(chalk.dim("  dry-run: skipping write"));
        } else {
          backedUp = backupIfExists(configPath);
          writeJson(configPath, config);
        }
      } else {
        console.log(chalk.dim("  provider: skipped"));
      }

      console.log(chalk.bold(`\n${OPENCODE_KEY_FILE}`));
      const keyChanged = storedKeyFile() !== apiKey;
      if (!keyChanged) {
        console.log(chalk.dim("  key: already set, skipping"));
      } else if (options.dryRun) {
        console.log(chalk.dim("  dry-run: skipping write"));
      } else {
        writeKeyFile(apiKey);
      }

      console.log();
      if (configChanged || keyChanged) {
        console.log(
          chalk.green(
            options.dryRun
              ? "✓ opencode changes previewed."
              : "✓ opencode configured to use Flixa.",
          ),
        );
        if (backedUp) {
          console.log(chalk.dim(`The config file as it was is kept as ${configPath}.bak.`));
        }
      } else {
        console.log(chalk.dim("No changes made."));
      }

      const example = models.find((model) => model.default) ?? models[0]!;
      console.log();
      console.log(chalk.dim("Pick a Flixa model with /models in opencode, or start it with one:"));
      console.log(chalk.cyan(`  opencode -m ${OPENCODE_PROVIDER_ID}/${example.id}`));
      console.log(
        chalk.dim("Run `flixa opencode` again after `flixa login` or when Flixa adds models."),
      );
    });

  opencode
    .command("unset")
    .description("Remove the Flixa provider written by `flixa opencode`")
    .option("--dry-run", "Show planned changes without writing files")
    .action((_options: unknown, command: Command) => {
      // The parent `opencode` command declares the same flag and swallows it.
      const options = command.optsWithGlobals<{ dryRun?: boolean }>();
      if (options.dryRun) {
        console.log(chalk.yellow("Dry run only. No files will be written."));
      }

      const configPath = opencodeConfigPath();
      let removed = false;
      console.log(chalk.bold(`\n${configPath}`));
      if (!existsSync(configPath)) {
        console.log(chalk.dim("  not found, skipping"));
      } else {
        let config: unknown;
        try {
          config = JSON.parse(readFileSync(configPath, "utf-8"));
        } catch {
          console.error(
            chalk.red("✗ Could not read the opencode config as plain JSON.") +
              ` Remove "${OPENCODE_PROVIDER_ID}" from it yourself.`,
          );
          process.exit(1);
        }
        if (isObject(config) && removeOpencodeProvider(config)) {
          removed = true;
          console.log(chalk.green("  provider: removed"));
          if (!options.dryRun) {
            backupIfExists(configPath);
            writeJson(configPath, config);
          }
        } else {
          console.log(chalk.dim("  provider: not written by this command, skipping"));
        }
      }

      console.log(chalk.bold(`\n${OPENCODE_KEY_FILE}`));
      if (!existsSync(OPENCODE_KEY_FILE)) {
        console.log(chalk.dim("  not found, skipping"));
      } else {
        removed = true;
        console.log(chalk.green("  key: removed"));
        if (!options.dryRun) rmSync(OPENCODE_KEY_FILE, { force: true });
      }

      console.log();
      console.log(
        removed
          ? chalk.green(
              options.dryRun ? "✓ opencode unset previewed." : "✓ Removed Flixa from opencode.",
            )
          : chalk.dim("No changes made."),
      );
    });
}
