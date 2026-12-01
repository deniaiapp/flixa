# flixa-sandbox (Windows)

The helper behind the sandbox for the agent's shell commands on Windows
(`packages/core/src/node/sandbox.ts`). A command it runs can read what you can read but
the secrets it was told to keep from it, change (write, delete, rename, change
permissions) only the folders it was allowed to, and reach on the network only what it
was allowed to.

```text
flixa-sandbox grant  [--write <dir>...] [--hide <path>...]
flixa-sandbox revoke [--write <dir>...] [--hide <path>...]
flixa-sandbox run    [--write <dir>...] [--hide <path>...] [--cwd <dir>] [--network allow|local|deny] -- <command line>
flixa-sandbox net-install [--user-sid <sid>]     # as administrator
flixa-sandbox net-uninstall                      # as administrator
flixa-sandbox net-status  [--user-sid <sid>]
```

Everything after `--` is the command line, passed on as it is. The exit code is the
command's; 125 means the sandbox itself failed (or refused to run the command), 64 a
wrong call. `net-status` exits 0 when the network filters are installed for the user and
3 when they are not.

## How it works

### Files

The command runs with a copy of your own token at **low integrity**. Windows refuses a
process every kind of change to anything of a higher integrity level than its own,
whatever the permissions say, and everything you own is at medium unless it is labelled
otherwise: your profile, your other projects, `HKEY_CURRENT_USER`. `grant` labels a folder
as low, with a label its content inherits, so that folder can be changed and nothing else.
The command and everything it starts are in a job that ends with the helper.

No administrator rights are needed for this, and nothing is installed.

A write-restricted token was tried first and dropped: Windows does not count deleting as
writing for such a token, so a sandboxed command could delete any file of yours.

### Secrets

`grant --hide` labels a folder (with a label its content inherits, now and later) or a
file as medium with **no read up**: a process below medium can neither read nor list it.
You read it as before, and so do your programs, which run at medium. `revoke --hide`
takes the label off.

`packages/core` hides your keys and tokens this way by default (`~/.ssh`, `~/.aws`,
`~/.npmrc`, `~/.flixa`, the profiles of Chromium browsers and more; see
`defaultHiddenPaths`). Edge keeps working with its profile labelled: its own sandboxed
processes do not read the profile (checked with a profile of its own, cookies kept across
restarts). Firefox is not on the list, since its sandboxed content processes read parts
of its profile. npm and pnpm run with `~/.npmrc` hidden (pnpm warns that it cannot read
it).

### Network

`--network` says what the command may reach:

| `--network`       | Reaches                                                    |
| ----------------- | ---------------------------------------------------------- |
| `allow` (default) | everything, as an unsandboxed command                      |
| `local`           | this machine's own addresses only (dev servers, databases) |
| `deny`            | nothing, `localhost` included                              |

`local` and `deny` rely on filters in the Windows Filtering Platform (WFP), which an
administrator installs once with `net-install`. They are persistent (they stay across
restarts until `net-uninstall`), and without them `run --network local|deny` does not run
the command: it would reach the network all the same.

A sandboxed command runs as you, so a filter cannot tell it apart by its account. It
tells it by groups. Every token of a signed-in user holds `S-1-5-15` ("This Organization")
and `S-1-2-0` ("LOCAL"), groups no file's permissions name; the sandbox's token holds the
first as deny-only with `local`, and both with `deny`. WFP matches a connection's token
against a security descriptor with an access check, so a deny-only group does not count.
At each layer (connecting and accepting, IPv4 and IPv6) the first filter that matches
decides:

1. permit when `S-1-5-15` is enabled: everything that is not sandboxed, and `allow`;
2. permit a loopback connection when `S-1-2-0` is enabled: `local`;
3. block for your account: what is left of your processes is the sandbox.

The first two are shared by all users of the machine; the third is per user (`--user-sid`
installs it for another account than the one running `net-install`, for when the
administrator is someone else). Every signed-in account may read the filters, which is
how `run` and `net-status` find them without administrator rights.

Two things were tried first and dropped: a filter on the integrity level (the filter
engine refuses a descriptor with an integrity label, `ERROR_NOT_SUPPORTED`), and a filter
session that ends with the helper (fine for a try, but each command would need
administrator rights).

## What it does not do

- **Reading is restricted only where you hide something.** A secret that is not on the
  list (a `.env` in another project, a key file somewhere else) can be read, and with
  the network allowed sent somewhere. The sandbox is built to keep a command from
  damaging what is outside the workspace; hiding and the network filters narrow what it
  can take, but do not make a wall.
- **A hidden file that a program replaces** (writes a new file and renames it over the
  old one, as git does with `~/.git-credentials`) loses its label until the next
  `grant`; a hidden folder keeps its label for what is made in it. `packages/core` labels
  again with a sandbox's first command.
- **It is not a wall against code written to get out.** Integrity levels are a boundary
  Windows enforces, but the command still runs as you. Treat it as a guard against an
  agent's mistakes.
- **A label stays** on a folder until `revoke` takes it off, and while it is there any
  low-integrity program of yours may change the folder (or, for a hidden one, may not
  read it), not only this sandbox. The first label walks the tree once (about a second
  for 10,000 files; a browser profile has tens of thousands); after that it is found and
  left alone.

What the network filters do not cover:

- **Names are still resolved.** Windows resolves names in the DNS Client service, not in
  the command, so a command kept off the network can still look names up, and a name can
  carry data out to a DNS server that someone watches.
- **Other programs that reach the network for a caller.** The filters see the process
  that connects. A service that downloads or uploads on a sandboxed command's behalf
  connects as itself.
- **With `local`, anything listening on this machine.** A local proxy (for example one
  set in `HTTP_PROXY`) reaches the network for whoever connects to it. Use `deny` where
  that matters.
- **Your processes whose token lacks `S-1-5-15`** are blocked like the sandbox once the
  filters are in. Programs you start after signing in hold it; a scheduled task of yours
  that runs while you are signed out may not. `net-uninstall` takes the filters away.

## What stops working inside

Anything that writes outside the allowed folders, or talks to a service of yours that
runs at medium integrity:

- package installs (`npm install` writes its cache in `%LOCALAPPDATA%`, pnpm its store),
  and with `local` or `deny` anything that downloads;
- signed commits and anything else that needs the SSH or GPG agent, and pushes that need
  the credential manager;
- global configuration (`git config --global`, `npm config set`);
- with `deny`, tests that start a server and connect to it.

Tests, builds, formatters, unsigned commits and scripts that stay in the workspace work.
For the rest the agent asks to run the command outside the sandbox, and you are asked.

## Build and check

```sh
cargo build --release          # target/release/flixa-sandbox.exe
node probe.mjs                 # what a sandboxed command can and cannot do, on this machine
```

`probe.mjs` works in a folder of its own under the temp folder and removes it; its hidden
folder and file are its own, not yours. With the
network filters installed it also checks `local` and `deny`, and runs its file checks
with `--network deny`, which shows that the groups it switches off change nothing for
files; without them it checks that `deny` refuses to run. The tests of `packages/core`
(`sandbox.test.ts`) use the built helper too, and are skipped without it (the network
ones without the filters).

## Shipping

`.github/workflows/sandbox-helper.yml` builds the helper for x64 and Arm (arm64) Windows
and uploads it as the artifact `sandbox-helper`; in CI it also runs `probe.mjs` and the
core's sandbox tests on it, a second time with the network filters installed (the
runner is an administrator; `net-install` refuses an account whose own programs the
filters would cut off, and then that part is skipped). The release workflows of the
CLI, the Zed agent and the app download it into `dist/` here, and each client's build
runs `stage.mjs`, which copies it beside the bundle:
`<dist>/native/win32-<arch>/flixa-sandbox.exe`, with `THIRD-PARTY-NOTICES.txt` (the
licenses of `windows-sys` and the Rust standard library, which the helper is built from).
The core finds it there (`bundledSandboxHelper`; in the app, unpacked from `app.asar`),
and `FLIXA_SANDBOX_HELPER` points at another build. A release build without the helper
fails (`FLIXA_REQUIRE_SANDBOX_HELPER=1`); a local one takes `cargo build --release`'s, or
goes without.

The helper is not code-signed. Files that npm installs carry no mark of the web, so
SmartScreen does not ask about it; where Smart App Control is on, Windows blocks unsigned
programs it does not know, and the sandbox cannot be had there (commands then do not run
while it is on).
