import {
  isEnvName,
  MAX_ENV_VALUE_LENGTH,
  MAX_ENV_VARIABLES,
  type ProviderEnv,
} from "../../shared/types";
import { envMessages } from "../messages/env";
import { messagesFor } from "./i18n";

/** Environment variables as the text box shows them: one `NAME=value` per line. */
export function formatEnv(env: ProviderEnv): string {
  return Object.entries(env)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");
}

/**
 * Read `NAME=value` lines. Blank lines and lines starting with `#` are skipped; the value
 * is everything after the first `=`, taken as written (no quotes needed).
 */
export function parseEnv(text: string): { env: ProviderEnv } | { error: string } {
  const t = messagesFor(envMessages);
  const env: ProviderEnv = {};
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const equals = line.indexOf("=");
    const name = (equals === -1 ? line : line.slice(0, equals)).trim();
    const at = { line: index + 1 };
    if (equals === -1) {
      return { error: t("notAssignment", at) };
    }
    if (!isEnvName(name)) {
      return { error: t("badName", at) };
    }
    if (name in env) {
      return { error: t("setTwice", { ...at, name }) };
    }
    const value = line.slice(equals + 1).trim();
    if (value.length > MAX_ENV_VALUE_LENGTH) {
      return { error: t("valueTooLong", { ...at, name }) };
    }
    env[name] = value;
  }
  if (Object.keys(env).length > MAX_ENV_VARIABLES) {
    return { error: t("tooMany", { max: MAX_ENV_VARIABLES }) };
  }
  return { env };
}
