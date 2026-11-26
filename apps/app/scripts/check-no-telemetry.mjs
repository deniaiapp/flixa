import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Guard for the "no telemetry" promise: fail when a known analytics, crash-reporting, or
 * auto-update package is declared, or when the source calls Electron's crash reporter or
 * auto-updater.
 */
const BANNED_PACKAGES = [
  /^@sentry\//,
  /^@bugsnag\//,
  /^@datadog\//,
  /^@amplitude\//,
  /^@segment\//,
  /^@vercel\/analytics$/,
  /^@opentelemetry\//,
  /^posthog/,
  /^mixpanel/,
  /^analytics-node$/,
  /^applicationinsights$/,
  /^newrelic$/,
  /^rollbar$/,
  /^logrocket/,
  /^electron-updater$/,
  /^update-electron-app$/,
  /^electron-google-analytics/,
  /^universal-analytics$/,
  /^nucleus-nodejs$/,
];

const BANNED_SOURCE = [
  { pattern: /crashReporter\s*\.\s*start/, label: "crashReporter.start" },
  { pattern: /\bautoUpdater\b/, label: "autoUpdater" },
  { pattern: /experimental_telemetry\s*:\s*\{\s*isEnabled\s*:\s*true/, label: "AI SDK telemetry" },
];

const problems = [];

const manifest = JSON.parse(await readFile("package.json", "utf8"));
for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
  for (const name of Object.keys(manifest[field] ?? {})) {
    if (BANNED_PACKAGES.some((pattern) => pattern.test(name))) {
      problems.push(`package.json ${field}: ${name}`);
    }
  }
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(path);
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
      yield path;
    }
  }
}

for await (const file of walk("src")) {
  const text = await readFile(file, "utf8");
  for (const { pattern, label } of BANNED_SOURCE) {
    if (pattern.test(text)) {
      problems.push(`${file}: ${label}`);
    }
  }
}

if (problems.length > 0) {
  console.error("Telemetry check failed. Flixa App ships without telemetry:");
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  process.exit(1);
}
console.log("Telemetry check passed: no analytics, crash reporting, or auto-update code.");
