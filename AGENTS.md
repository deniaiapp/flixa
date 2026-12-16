# Agent guide for the Flixa monorepo

The Flixa API backend and its clients: a CLI, a VS Code extension, a Zed ACP agent, and
an OpenClaw plugin. pnpm workspace, Node.js 26+, TypeScript 7, oxlint, oxfmt,
vitest, esbuild.

## Layout

| Path                     | Package                              | Notes                                                                                                                |
| ------------------------ | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `apps/cli`               | `@deniai/flixa` (npm)                | Ink/commander CLI. See `apps/cli/AGENTS.md`.                                                                         |
| `apps/vscode`            | `flixa` (Marketplace / Open VSX)     | Extension (CommonJS esbuild bundle). See `apps/vscode/AGENTS.md`.                                                    |
| `apps/vscode/webview-ui` | `flixa-webview-ui` (private)         | React 19 + Vite + Tailwind 4 chat UI, built into `webview-ui/build` for the VSIX.                                    |
| `apps/zed`               | `@deniai/flixa-zed` (npm)            | ACP agent for Zed. ACP Registry metadata lives in `apps/zed/acp-registry/`.                                          |
| `apps/openclaw-flixa`    | `@deniai/openclaw-flixa` (npm)       | OpenClaw CLI backend; its version follows `apps/cli/package.json`.                                                   |
| `apps/backend`           | `@deniai/flixa-backend` (private)    | Hono API at `flixa-api.deniai.app` (Docker image). See `apps/backend/AGENTS.md`.                                     |
| `apps/app`               | `@deniai/flixa-app` (private)        | Flixa App (Electron): Flixa, Codex, Claude Code, Antigravity, OpenCode, Grok Build, Pi, API keys, ACP. No telemetry. |
| `packages/api-client`    | `@deniai/flixa-api-client` (private) | Shared API client. Consumed as TypeScript source and bundled into each app.                                          |
| `packages/core`          | `@deniai/flixa-core` (private)       | Shared agent tools, tool hosts, approval policy, and agent loop. Bundled too.                                        |
| `skills/flixa-ship`      | ClawHub skill                        | Published together with the CLI.                                                                                     |
| `native/sandbox-windows` | `flixa-sandbox.exe` (Rust, unsigned) | The Windows helper of the command sandbox. Not a pnpm package: `cargo build --release`.                              |

The webview UI stays nested under `apps/vscode` because the extension loads
`webview-ui/build` relative to its own root and `vsce` packages only that directory.

## Commands

Run from the repository root:

- `pnpm install` — one lockfile for the whole workspace (`pnpm-lock.yaml`).
- `pnpm run typecheck | lint | test | build` — fan out to every package that has the script.
- `pnpm run format` / `pnpm run format:check` — oxfmt over the whole repository.
- `pnpm run check` — all of the above.
- One package: `pnpm --filter <name> run <script>` (for example
  `pnpm --filter @deniai/flixa run check`, `pnpm --filter flixa run compile`).

`apps/backend` tests use `node:test` through `tsx` (not vitest). Its Docker image is built
from the repository root: `docker build -f apps/backend/Dockerfile .`
(`apps/backend/Dockerfile.dockerignore` applies). Local runs read `apps/backend/.env`.

`apps/cli` has no unit tests; its `test` script runs `scripts/verify-cli-regressions.ts` and
`scripts/verify-agent-e2e.ts` (a full tool-using turn against a local mock Responses server).
`pnpm --filter flixa run package` builds a VSIX locally; never run the `publish*` scripts.

## Shared configuration

- `tsconfig.base.json` holds the shared strict options; each package extends it and keeps
  its own module/target settings.
- `.oxlintrc.json` and `.oxfmtrc.json` are shared. oxfmt overrides keep the existing
  style of `apps/vscode` and `apps/zed` (single quotes; tabs in the webview UI).
- `.git-blame-ignore-revs` lists the one-time formatting commit.
- Generated: `apps/cli/src/providers/models-dev.generated.ts` (`pnpm --filter @deniai/flixa run providers:update`).

## API client rules

- Base URLs (`https://deniai.app`, `https://flixa-api.deniai.app`) are defined only in
  `packages/api-client/src/urls.ts`. Overrides: `FLIXA_BASE_URL` (agent base, `…/v1/agent`)
  and `DENI_AI_BASE_URL`. Non-https URLs are refused unless loopback or
  `FLIXA_ALLOW_INSECURE_BASE_URL=1`.
- Client identification headers come from `createClientHeaders({ kind, version })`; do not
  hand-write `User-Agent` / `x-client` / `x-flixa-client` / `originator` in apps.
- Device login, usage (`/v1/deni/usage`), models (`/v1/models`), web search
  (`/v1/agent/search`, `searchWeb`), and error-envelope parsing live in the package. Apps own storage (CLI keychain/file, VS Code SecretStorage, Zed
  file) and UX copy.
- Apps import `@deniai/flixa-api-client` as a devDependency (`workspace:*`) and must bundle
  it: the CLI build has an esbuild plugin for this; VS Code and Zed bundle everything.
- Add vitest coverage in `packages/api-client/src/*.test.ts` (mock `fetch`) for changes.

## Shared agent core (`packages/core`)

- Tools use the CLI-style names `Bash`, `Read`, `Write`, `Edit`, `Grep`, `Glob`, `LS`, and
  `Delete`. Each tool is an `AgentTool` (JSON Schema input, `execute(input, ctx)`) that only
  talks to a `ToolHost`. The Node host (`@deniai/flixa-core/node`) serves the CLI and Zed;
  the VS Code host lives in `apps/vscode/src/agent/host.ts`. Client-only tools (the CLI's
  GitStatus, GitDiff, TodoWrite, WebFetch, BashOutput, KillShell, Skill, Task) stay in the
  client as `AgentTool`s.
- Approval modes `ALL_APPROVE`, `AUTO_APPROVE`, `SAFE_APPROVE`, `MANUAL_APPROVE` (the
  extension's contract) are policies over tool categories; `needsApproval(tool, input, mode)`
  also applies the shared shell-safety rules (`assessCommandSafety`: blocked commands never
  run, risky ones skip the AI review). The CLI expresses its own modes as policies.
- `runAgentLoop` streams `/v1/agent/responses`, runs tools through the policy (approval and
  AI review are client callbacks), emits typed events, honors an AbortSignal, and compacts
  locally (the server's `/responses/compact` rejects `openai/*` models). The CLI (Flixa
  provider), Zed, and the extension's agent mode use it; BYOK providers in the CLI keep the
  AI SDK loop with the same tools.
- Saved sessions with the old Cursor-style names are mapped by `migrateLegacyResponseItems`
  / `mapLegacyToolArguments` when replayed.
- Slash commands of the Flixa agent are the same in every client. `commands.ts` has the
  built-in ones (`/compact`, `/context`, `/memory`, `/mcp`, `/init`, `/review`) and what a
  message does (`resolveAgentCommand`: a prompt to send in its place, or `compact` /
  `context` / `memory` / `mcp` for the client to run); `node/commands.ts` reads the user's prompt templates
  (`loadCustomCommands`: `.claude/commands` and `.flixa/commands` of the home folder and
  of every folder down to the working one). A client keeps its own commands (`/model`,
  `/help`) by passing their names as `reserved`. The app, the CLI, the extension and Zed
  all resolve through it; none has a loader of its own.
- The rest of what every client shares is in the same package:
  - `compactOnRequest` (`compact.ts`): what `/compact` does, the last request included.
  - `node/instructions.ts`: the project's context after a client's own system prompt
    (`buildProjectContext`: `~/.flixa/AGENTS.md`, then `CLAUDE.md`, `AGENTS.md` and
    `.claude/CLAUDE.md` of every folder down to the working one, a git snapshot, and commit
    guidance for a message that asks for a commit).
  - `context.ts`: what a conversation's context holds, by kind of content
    (`responsesContextParts`), for `/context` and the app's context meter.
  - `node/skills.ts`, `node/subagents.ts`, `node/hooks.ts`, `node/permissions.ts`,
    `node/memory.ts`: the user's skills, sub-agent definitions, lifecycle hooks, permission
    rules and memory notes, read from `.flixa` and `.claude` folders and settings (a
    project's allow rules and hooks only with `FLIXA_TRUST_PROJECT_SETTINGS` /
    `FLIXA_TRUST_PROJECT_HOOKS`).
  - `node/features.ts`: `loadAgentFeatures(workspaceRoot)` gives a turn of `runAgentLoop`
    all of it at once: `promptBlocks` and `tools` (the skills and the `Skill` tool),
    `beforeToolCall` (deny rules, `PreToolUse` hooks, ask rules), `afterToolCall`
    (`PostToolUse`), `requestApproval` (allow rules, and `Notification` before the user
    is asked), `preparePrompt` (`SessionStart` with a session's first message, then
    `UserPromptSubmit`), `finishTurn` (`Stop`) and `beforeCompact` (`PreCompact`, for
    `AgentLoopOptions.beforeCompact`). The other hook events are in `node/guards.ts`
    too: `runPreCompactHooks` before a `/compact`, `runSubagentStopHooks` (through
    `withSubagents(…, guards)` or called by a client's own sub-agent loop), and
    `endAgentSessions(reason)`, which runs `SessionEnd` for the sessions that started
    in this process (the CLI, the extension and the app call it when they shut down;
    Zed does not: the editor ends its process). The app (Flixa and the API-key providers), the extension and Zed
    use it; the CLI composes the same pieces with its own modes.
  - `node/task.ts`: sub-agents. `withSubagents(loopOptions, workspaceRoot)` adds the `Task`
    tool and names the definitions there are; a task runs as a `runAgentLoop` of its own
    with the parent's client, host, mode and guards (`createSubagentRunner`), and the
    client sees its tool calls but not its text (with `onSubagentEvent`, all of its
    events instead, each with the id of its `Task` call: the app). Used wherever a turn is one
    `runAgentLoop` (the app's Flixa provider, the extension, Zed). The CLI and the app's
    API-key providers run the same `Task` tool (`createTaskTool`) on their own loops.
  - `node/memory.ts`: `/memory` (`runMemoryCommand`) and the one-line `# note`
    (`saveMemoryShortcut`), which every client answers itself.
  - `node/mcp.ts`, `node/mcp-config.ts`: the user's MCP servers (stdio, HTTP, SSE; the
    only place that imports `@modelcontextprotocol/sdk`, loaded on first use).
    `loadMcpServerConfigs` reads `mcpServers` from `~/.claude.json`, `~/.flixa/mcp.json`
    and a project's `.mcp.json` / `.flixa/mcp.json`; a project's server is not started
    until the user approved that definition (`approveMcpServer`, kept in
    `~/.flixa/mcp-approved.json`) or set `FLIXA_TRUST_PROJECT_MCP=1`.
    `withMcpServers(features, workspaceRoot)` adds their tools (`mcp__<server>__<tool>`,
    category `mcp`) and what they say about themselves to a turn's features; connections
    stay open between turns in one pool per process (`closeMcpConnections` at shutdown).
    `/mcp` is `runMcpCommand`. A remote server that answers 401 is listed as
    `needs-auth`; `/mcp login <server>` (`node/mcp-auth.ts`, `signInToMcpServer`) runs
    the OAuth flow of the MCP specification with the SDK's `auth()` (discovery, dynamic
    registration or the definition's `oauth.clientId`, PKCE, a loopback callback on
    127.0.0.1) and keeps the tokens in `~/.flixa/mcp-auth.json` by name and URL; a
    connection sends and renews them, and never registers or opens a browser by itself.
    A client passes `onNotice` (the address to open, while the command waits) and may
    pass `openUrl`. The app, the extension and Zed (which also passes the
    editor's own servers as `clientServers`) use `withMcpServers`; the CLI calls
    `loadMcpFeatures` for both of its loops and asks through its own approval prompt.
    The `mcp` category asks the user in every mode but `ALL_APPROVE`; an allow rule that
    names the server or the tool lifts it.
  - `node/sandbox.ts`: the sandbox for shell commands, which the user turns on in
    `~/.flixa/settings.json` (`sandbox.enabled`, `sandbox.writePaths`, `sandbox.network`:
    `allow` | `local` | `deny`, an unknown value is `deny`; `sandbox.hidePaths`,
    `sandbox.hideDefaults`; never a project's file). `defaultHiddenPaths` lists the
    secrets a command may not read unless the user turns the list off. `createCommandSandbox(workspaceRoot)` is null when it is off; a client gives it
    to `createNodeToolHost({ sandbox })`, whose `runCommand` and background commands then
    run through it. On Windows it is `native/sandbox-windows` (`flixa-sandbox.exe`, found
    beside each client's bundle, or through `FLIXA_SANDBOX_HELPER`): low integrity for the command, a
    low label on the folders it may change, a medium "no read up" label on the hidden
    ones, and for `local` / `deny` groups of its token
    switched off that persistent WFP filters (`flixa-sandbox net-install`, administrator,
    once) tell apart. Other systems have none yet, and an enabled sandbox that cannot be
    had refuses commands (fail closed), as does a `local` / `deny` without the filters. `Bash` takes
    `run_outside_sandbox`, which `needsApproval` sends to the user in every mode; a failed
    sandboxed command's result says so (`CommandResult.sandboxNote`). The CLI, Zed and the
    app's Flixa and API-key providers pass it; the extension's host has no sandbox.
  - `node/tool-setup.ts`: pointing other coding tools at Flixa. The edits of Claude
    Code's JSON files, Codex's `config.toml` and opencode's config (both of its shapes:
    `opencodeFormatOf`) are here once, as functions over text and objects, with
    `connectExternalTool` / `disconnectExternalTool` / `externalToolState` on top for a
    client that asks no questions (the app; each replaced file is kept as `*.bak`, and a
    file that would lose something of the user's throws `ToolSetupFileError` with nothing
    written). The CLI's `claude-code`, `codex` and `opencode` commands use the functions
    with their own prompts. This is not agent behavior, but it is the one other thing every
    client that offers it must do alike.
  - `web-search.ts`: `WebSearch`, a search through the Flixa API
    (`createWebSearchTool(client)` with the turn's `ResponsesClientConfig`), paid from
    the user's usage pool. Its category is `network`: the user is asked in every mode but
    `ALL_APPROVE` (the loop sends a `review` decision about anything but a shell command
    to the user, since the reviewer judges commands), and an allow rule `WebSearch` lifts
    it. Offered where a turn talks to Flixa: the CLI's Flixa provider (with its own
    prompt, like `WebFetch`), the app's Flixa provider, the extension and Zed; the
    API-key providers have no search.
  - `ask-user.ts`: `AskUserQuestion`, the agent's multiple-choice questions to the user.
    `createAskUserQuestionTool(ask)` takes the way a client asks (`AskUser`: the questions
    and the asking call's id in, the chosen labels or the user's own words out, null when
    dismissed) and is offered only where someone can answer: the CLI's chat (a list above
    the prompt, `src/ui/questions.ts`), the app (a card under the tool call,
    `RunContext.askUser`), the extension (quick picks) and Zed (permission requests whose
    options are the question's). The tool is `interactive`: no approval mode asks before
    it, and sub-agents never get it.
  - Messages sent during a turn: `AgentLoopOptions.pendingInput`. The app, the CLI and
    the extension feed it; Zed does not (a new prompt there replaces the running one).
  - Loaders take a `SearchScope` (`home`, `stopAt`) so tests read nothing of the machine
    they run on. A test of a client sets `HOME` and `USERPROFILE` to a folder of its own.
- **Features of the Flixa agent live here, not in a client.** A client is the interface:
  it lists, shows and asks. Before adding agent behavior to an app, add it to this package
  with its tests, and call it from every client that can offer it.
- Add vitest coverage in `packages/core/src/*.test.ts` for changes.

## Releases and CI

- `.github/workflows/ci.yml` — typecheck, lint, format check, tests, builds, VSIX package
  (no publish); the CLI also runs on Windows. Runs on pushes to `main`, pull requests and
  manual runs. Its `changes` job picks the jobs a change needs: Markdown and `LICENSE`
  alone run only the format check (`skills/**` counts as code), the Windows CLI job runs
  for the CLI, the OpenClaw plugin, `packages/`, `skills/` and workspace config, and the
  sandbox helper for `native/sandbox-windows` and the core's sandbox code. A manual run
  runs every job.
- `publish-cli.yml` — CLI + OpenClaw plugin + Flixa Ship skill: canary on `main` pushes
  touching them, stable on `cli-v*` tags. A push to `main` whose commit already carries a
  `cli-v*` tag (the daily catalog refresh, or a release pushed with `git push --atomic`)
  stages no canary. npm versions are staged (`npm stage publish`
  through trusted publishing) and go live only after a maintainer runs
  `npm stage approve <stage-id>` with 2FA; ClawHub publishes are not staged. The OpenClaw
  plugin is published without `--wait`: ClawHub runs its security checks afterwards
  (often 5 to 15 minutes), so a rejected upload does not fail the run; check ClawHub.
- `update-providers.yml` — daily models.dev refresh that bumps the CLI patch version and
  pushes a `cli-v*` tag.
- `release-vscode.yml` — `vscode-v*` tags, or a manual run with "publish" ticked (secret
  `VSCE_PAT`; Open VSX through trusted publishing, no secret).
- Push release tags one at a time: GitHub starts no workflow when more than three tags are
  pushed at once.
- `release-zed.yml` — `zed-v*` tags or a manual run. Staged on npm like the CLI: live only
  after `npm stage approve <stage-id>`.
- Never publish from a local machine, and never run `vsce publish`, `ovsx publish`, or
  `npm publish` by hand.

## Conventions

- Conventional commits, scoped by package where useful (`feat(cli): …`, `fix(vscode): …`).
- Keep changes scoped to the package you are working on; update the package's own
  `AGENTS.md`/README when its commands or behavior change.
- Code, identifiers, and commit messages in English.
