// Puts the sandbox helper into a client's build, where the core looks for it
// (`bundledSandboxHelper`): <folder>/native/win32-<arch>/flixa-sandbox.exe.
//
//   node native/sandbox-windows/stage.mjs <folder>
//
// For each architecture it takes, in order: dist/win32-<arch>/ here (where CI puts the
// helpers it built), then a local `cargo build --release [--target <triple>]`. A client
// built without one goes without the sandbox; FLIXA_REQUIRE_SANDBOX_HELPER=1 (set by the
// release workflows) makes a missing helper an error instead.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { arch } from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2];
if (!target) {
  console.error("usage: node native/sandbox-windows/stage.mjs <folder>");
  process.exit(64);
}
const required = process.env.FLIXA_REQUIRE_SANDBOX_HELPER === "1";
const TRIPLES = { x64: "x86_64-pc-windows-msvc", arm64: "aarch64-pc-windows-msvc" };
const NAME = "flixa-sandbox.exe";

const missing = [];
for (const [cpu, triple] of Object.entries(TRIPLES)) {
  const candidates = [
    join(here, "dist", `win32-${cpu}`, NAME),
    join(here, "target", triple, "release", NAME),
    // A plain `cargo build --release` builds for the machine it runs on.
    ...(process.platform === "win32" && arch === cpu
      ? [join(here, "target", "release", NAME)]
      : []),
  ];
  const source = candidates.find((path) => existsSync(path));
  if (!source) {
    missing.push(cpu);
    continue;
  }
  const destination = resolve(target, "native", `win32-${cpu}`, NAME);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  console.log(`  sandbox helper (win32-${cpu}) -> ${destination}`);
}
if (missing.length < Object.keys(TRIPLES).length) {
  // The licenses of the code the helper is built from go with it.
  copyFileSync(
    join(here, "THIRD-PARTY-NOTICES.txt"),
    resolve(target, "native", "THIRD-PARTY-NOTICES.txt"),
  );
}
if (missing.length) {
  const message = `no sandbox helper for win32-${missing.join(", win32-")} (build native/sandbox-windows)`;
  if (required) {
    console.error(`error: ${message}`);
    process.exit(1);
  }
  console.log(`  ${message}: this build goes without it`);
}
