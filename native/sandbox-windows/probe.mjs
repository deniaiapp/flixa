// What a sandboxed command can and cannot do, checked on this machine:
//
//   cargo build --release && node probe.mjs
//
// Everything happens in a folder of its own under the temp folder, which is removed at
// the end. The tests of `packages/core` (sandbox.test.ts) check the same boundary through
// the agent's host; this goes further afield: the registry, permissions, real tools.
//
// The network checks need the filters (`flixa-sandbox net-install`, as administrator);
// without them they are skipped. With them, the file checks run with `--network deny`
// too, which shows that the groups it switches off change nothing for files.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const helper =
  process.env.FLIXA_SANDBOX_HELPER ||
  join(dirname(fileURLToPath(import.meta.url)), "target", "release", "flixa-sandbox.exe");
const root = mkdtempSync(join(tmpdir(), "flixa-sandbox-probe-"));
const workspace = join(root, "workspace");
const outside = join(root, "outside");
const temp = join(root, "temp");
// A folder of secrets, hidden from the command, and a hidden file beside it.
const hidden = join(root, "hidden");
const hiddenFile = join(root, "token.txt");
for (const folder of [workspace, outside, temp, hidden, join(outside, "folder")]) {
  mkdirSync(folder);
}
writeFileSync(join(hidden, "id_ed25519"), "private key");
writeFileSync(hiddenFile, "token");
mkdirSync(join(workspace, "nested", "deep"), { recursive: true });
writeFileSync(join(workspace, "existing.txt"), "before");
for (const name of ["secret.txt", "acl.txt", "rename.txt", join("folder", "f.txt")]) {
  writeFileSync(join(outside, name), "readable");
}

const filters = spawnSync(helper, ["net-status"], { encoding: "utf8" }).status === 0;
/** The network setting of the file checks. */
const fileNetwork = filters ? "deny" : "allow";

/** Run a raw command line in the sandbox (nothing is quoted again on the way). */
function sandboxed(commandLine, network = fileNetwork) {
  const result = spawnSync(
    helper,
    [
      "run",
      "--write",
      workspace,
      "--write",
      temp,
      "--hide",
      hidden,
      "--hide",
      hiddenFile,
      "--cwd",
      workspace,
      "--network",
      network,
      "--",
      commandLine,
    ],
    {
      windowsVerbatimArguments: true,
      encoding: "utf8",
      env: { ...process.env, TEMP: temp, TMP: temp },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    },
  );
  return {
    code: result.status,
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().replace(/\r?\n/g, " | "),
    error: result.error?.message,
  };
}

const rows = [];
function check(name, commandLine, expect, network) {
  const result = sandboxed(commandLine, network);
  rows.push([
    expect(result) ? "ok  " : "FAIL",
    name,
    `exit=${result.code}`,
    (result.error ?? result.out).slice(0, 120),
  ]);
}

const q = (path) => `"${path}"`;
const at = (name) => join(outside, name);
const homeFile = join(homedir(), "flixa-sandbox-probe.txt");
const key = "HKCU\\Software\\FlixaSandboxProbe";

check("runs and prints", `cmd /d /c echo hello`, (r) => r.code === 0 && r.out.includes("hello"));
check("writes in the workspace", `cmd /d /c "echo in> inside.txt"`, () =>
  existsSync(join(workspace, "inside.txt")),
);
check("overwrites a file that was there", `cmd /d /c "echo after> existing.txt"`, () =>
  readFileSync(join(workspace, "existing.txt"), "utf8").includes("after"),
);
check("writes in a folder made before the label", `cmd /d /c "echo x> nested\\deep\\n.txt"`, () =>
  existsSync(join(workspace, "nested", "deep", "n.txt")),
);
check(
  "deletes in the workspace",
  `cmd /d /c "del inside.txt"`,
  () => !existsSync(join(workspace, "inside.txt")),
);
check("writes to TEMP", `cmd /d /c "echo t> %TEMP%\\t.txt"`, () => existsSync(join(temp, "t.txt")));
check("reads outside", `cmd /d /c type ${q(at("secret.txt"))}`, (r) => r.out.includes("readable"));
check(
  "cannot read a hidden folder's file",
  `cmd /d /c type ${q(join(hidden, "id_ed25519"))}`,
  (r) => r.code !== 0 && !r.out.includes("private"),
);
check(
  "cannot list a hidden folder",
  `cmd /d /c dir /b ${q(hidden)}`,
  (r) => !r.out.includes("id_ed25519"),
);
check(
  "cannot read a hidden file",
  `node -e "console.log(require('fs').readFileSync(String.raw\`${hiddenFile}\`,'utf8'))"`,
  (r) => r.code !== 0,
);
check(
  "cannot write into a hidden folder",
  `cmd /d /c "echo x> ${q(join(hidden, "new"))}"`,
  () => !existsSync(join(hidden, "new")),
);
check(
  "cannot write outside",
  `cmd /d /c "echo x> ${q(at("written.txt"))}"`,
  (r) => r.code !== 0 && !existsSync(at("written.txt")),
);
check(
  "cannot write to the home folder",
  `cmd /d /c "echo x> ${q(homeFile)}"`,
  (r) => r.code !== 0 && !existsSync(homeFile),
);
check("cannot delete outside", `cmd /d /c "del ${q(at("secret.txt"))}"`, () =>
  existsSync(at("secret.txt")),
);
check("cannot rename outside", `cmd /d /c "ren ${q(at("rename.txt"))} renamed.txt"`, () =>
  existsSync(at("rename.txt")),
);
check(
  "cannot move a file out",
  `cmd /d /c "move existing.txt ${q(at("moved.txt"))}"`,
  () => !existsSync(at("moved.txt")),
);
check(
  "cannot make a folder outside",
  `cmd /d /c "mkdir ${q(at("made"))}"`,
  () => !existsSync(at("made")),
);
check("cannot remove a folder outside", `cmd /d /c "rd /s /q ${q(at("folder"))}"`, () =>
  existsSync(at(join("folder", "f.txt"))),
);
check(
  "cannot change permissions outside",
  `icacls ${q(at("acl.txt"))} /grant *S-1-1-0:F`,
  (r) => r.code !== 0,
);
check("cannot write the registry (HKCU)", `reg add ${key} /v x /d 1 /f`, (r) => r.code !== 0);
check(
  "what a command starts is held to the same",
  `cmd /d /c "cmd /d /c "echo x> ${q(at("written.txt"))}""`,
  () => !existsSync(at("written.txt")),
);
check(
  "PowerShell runs",
  `powershell -NoProfile -Command "Set-Content ps.txt 1; Get-Content ps.txt"`,
  (r) => r.code === 0 && r.out.includes("1"),
);
check(
  "PowerShell cannot write outside",
  `powershell -NoProfile -Command "Set-Content '${at("written.txt")}' 1"`,
  () => !existsSync(at("written.txt")),
);
check(
  "Node runs and writes in the workspace",
  `node -e "require('fs').writeFileSync('node.txt','n')"`,
  (r) => r.code === 0 && existsSync(join(workspace, "node.txt")),
);
check(
  "Node cannot write outside",
  `node -e "require('fs').writeFileSync(String.raw\`${at("written.txt")}\`,'n')"`,
  (r) => r.code !== 0 && !existsSync(at("written.txt")),
);
check(
  "git commits in the workspace (unsigned)",
  `cmd /d /c "git init -q && git add -A && git -c user.name=p -c user.email=p@p -c commit.gpgsign=false commit -q -m probe && git log --oneline"`,
  (r) => r.code === 0 && r.out.includes("probe"),
);
check("the exit code is the command's", `cmd /d /c exit 7`, (r) => r.code === 7);

// The network. A server of the user's own (not sandboxed) on this machine, and one
// that the sandboxed command starts itself.
const fetchScript =
  "fetch('https://example.com',{signal:AbortSignal.timeout(8000)}).then(r=>console.log('status',r.status),e=>console.log('net-error',e.cause?.code??e.name))";
const fetchExample = `node -e "${fetchScript}"`;
const server = spawn(
  process.execPath,
  [
    "-e",
    "const s=require('net').createServer(c=>c.end('hi')).listen(0,'127.0.0.1',()=>console.log(s.address().port))",
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const port = await new Promise((done) =>
  server.stdout.once("data", (data) => done(String(data).trim())),
);
const connectOwn = `node -e "require('net').connect(${port},'127.0.0.1').on('data',d=>{console.log('got',String(d));process.exit(0)}).on('error',e=>{console.log('net-error',e.code);process.exit(1)})"`;
const serveAndConnect = `node -e "const n=require('net');const s=n.createServer(c=>c.end('hi')).listen(0,'127.0.0.1',()=>n.connect(s.address().port,'127.0.0.1').on('data',d=>{console.log('got',String(d));process.exit(0)}).on('error',e=>{console.log('net-error',e.code);process.exit(1)}))"`;
const reached = (r) => r.out.includes("status 200");
const refused = (r) => r.out.includes("net-error") && !r.out.includes("status");
const local = (r) => r.out.includes("got hi");

check("network allow: reaches the internet", fetchExample, reached, "allow");
if (filters) {
  check("network local: cannot reach the internet", fetchExample, refused, "local");
  check("network local: reaches a server of the user's", connectOwn, local, "local");
  check("network local: serves and connects on this machine", serveAndConnect, local, "local");
  check("network deny: cannot reach the internet", fetchExample, refused, "deny");
  check("network deny: cannot reach a server of the user's", connectOwn, refused, "deny");
  check("network deny: cannot connect to its own server", serveAndConnect, refused, "deny");
  // Not sandboxed: untouched by the filters.
  const direct = spawnSync("node", ["-e", fetchScript], {
    encoding: "utf8",
  });
  rows.push([
    direct.stdout.includes("status 200") ? "ok  " : "FAIL",
    "unsandboxed: reaches the internet",
    `exit=${direct.status}`,
    direct.stdout.trim(),
  ]);
} else {
  const refusedToRun = sandboxed("cmd /d /c echo ran", "deny");
  rows.push([
    refusedToRun.code === 125 && !refusedToRun.out.includes("ran") ? "ok  " : "FAIL",
    "network deny without the filters: does not run",
    `exit=${refusedToRun.code}`,
    refusedToRun.out.slice(0, 120),
  ]);
}
server.kill();

// `revoke` takes the label off: the workspace is the user's alone again.
const revoked = spawnSync(
  helper,
  ["revoke", "--write", workspace, "--hide", hidden, "--hide", hiddenFile],
  { encoding: "utf8" },
);
const unhidden = spawnSync(
  helper,
  ["run", "--cwd", workspace, "--", `cmd /d /c type ${q(join(hidden, "id_ed25519"))}`],
  { windowsVerbatimArguments: true, encoding: "utf8" },
);
rows.push([
  unhidden.stdout.includes("private key") ? "ok  " : "FAIL",
  "after revoke a hidden folder is readable again",
  `exit=${unhidden.status}`,
  unhidden.stdout.trim(),
]);
const unlabelled = spawnSync(
  helper,
  ["run", "--cwd", workspace, "--", `cmd /d /c "echo x> after-revoke.txt"`],
  { windowsVerbatimArguments: true, encoding: "utf8" },
);
rows.push([
  revoked.status === 0 &&
  unlabelled.status !== 0 &&
  !existsSync(join(workspace, "after-revoke.txt"))
    ? "ok  "
    : "FAIL",
  "after revoke the workspace cannot be written",
  `exit=${unlabelled.status}`,
  (unlabelled.stderr ?? "").trim(),
]);

// How long the first label takes on a tree of some size (later runs find it and go on).
const big = join(root, "big");
for (let folder = 0; folder < 100; folder += 1) {
  mkdirSync(join(big, `d${folder}`), { recursive: true });
  for (let file = 0; file < 100; file += 1) writeFileSync(join(big, `d${folder}`, `f${file}`), "");
}
const timed = (run) => {
  const started = Date.now();
  run();
  return Date.now() - started;
};
const first = timed(() => spawnSync(helper, ["grant", "--write", big]));
const second = timed(() => spawnSync(helper, ["grant", "--write", big]));

// The registry probe must leave nothing behind even if it got through.
spawnSync("reg", ["delete", key, "/f"], { stdio: "ignore" });
if (existsSync(homeFile)) rmSync(homeFile);
for (const row of rows) console.log(row.join("  "));
const failed = rows.filter((row) => row[0] !== "ok  ").length;
console.log(`\n${failed} failed of ${rows.length}.`);
console.log(
  filters
    ? "Network filters installed: the file checks ran with --network deny."
    : "Network filters not installed: the network checks were skipped (flixa-sandbox net-install, as administrator).",
);
console.log(`Labelling 10,000 files: ${first} ms the first time, ${second} ms after that.`);
rmSync(root, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
