# AGENTS.md

This file provides guidance to coding agents when working with this repository.

## Commands

- `pnpm install` — install dependencies
- `pnpm run dev` — run the CLI directly from `src/index.ts` via tsx
- `pnpm run build` — bundle to `dist/` and prepare the published package
- `pnpm run lint` — run oxlint over CLI sources and scripts (the OpenClaw plugin lives in `apps/openclaw-flixa`)
- `pnpm run format:check` — verify oxfmt formatting
- `pnpm run check` — typecheck, lint, format check, regression checks, the agent e2e check, build, and OpenClaw integration contract check
- No unit test runner is configured. `pnpm test` runs `scripts/verify-cli-regressions.ts` and `scripts/verify-agent-e2e.ts` (one full tool-using turn of `flixa chat --print` against a local mock of `/v1/agent/responses`); do not claim other tests passed
- Useful targeted checks:
  - `pnpm run dev --help`
  - `pnpm run dev <command> --help`

## Architecture

- `src/index.ts` is the CLI entrypoint and registers commands from `src/commands/*.ts`.
- Main state is local-only:
  - config in `~/.flixa/config.json`
  - credentials via `src/auth/` with OS-specific secure storage and `~/.flixa/` fallbacks
  - chat/session persistence in `src/sessions/store.ts`
- Agent tools and the Flixa agent loop come from `@deniai/flixa-core` (`packages/core`): the
  core tools (Bash, Read, Write, Edit, Grep, Glob, LS) run on the core Node host, and
  `src/agent-tools/tools.ts` adds the CLI-only tools (GitStatus, GitDiff, TodoWrite, WebFetch,
  BashOutput, KillShell, Skill, Task). `src/agent-tools/runner.ts` runs Flixa turns through the
  core `runAgentLoop`; its CLI modes (default, accept edits, auto, yolo, plan) map to shared
  approval policies in `getCliApprovalPolicy`. BYOK providers still use the AI SDK loop in
  `src/providers/runtime.ts` with the same tools.
- Provider resolution is shared through `src/providers/registry.ts` and `src/providers/runtime.ts`; adding or changing a provider usually requires touching both registry/defaults and command/runtime behavior.
- Slash commands that stand for a prompt (`/init`, `/review`, and the user's own in `.claude/commands` and `.flixa/commands`) come from `@deniai/flixa-core` (`resolveAgentCommand`, `loadCustomCommands`); `src/ui/chat-app.tsx` keeps only the CLI's own commands (`SLASH_COMMANDS`), whose names it reserves. `scripts/verify-agent-e2e.ts` sends one of the user's own.
- A message typed while a Flixa turn runs joins that turn (`steerRef` in `src/ui/chat-app.tsx`, `AgentRunOptions.pendingInput`); commands and `#` notes wait for the turn to end. The saved history then holds the user's messages and the final answer, not the answers in between.
- Skills, sub-agent definitions, hooks, permission rules, memory notes and the tool guards are in `@deniai/flixa-core/node` (they were `src/skills`, `src/subagents`, `src/hooks`, `src/permissions`, `src/memory`); `src/agent-tools/guards.ts` only adds the CLI's `@file` mentions to a prompt.
- MCP servers come from `@deniai/flixa-core/node` (`loadMcpFeatures`): both loops add their tools as `extraTools` and their notes to the system prompt, `getToolApprovalRequest` asks about a call (`mcp__…`) in every mode but yolo, and `src/index.ts` closes the connections when a command is done (a running stdio server would keep the process alive). `@modelcontextprotocol/sdk` is a runtime dependency because the build leaves packages external.
- The system prompt after the agent's own is assembled by `src/instructions/files.ts`: the project's context from core (`projectContextBlocks`: instruction files, git snapshot, commit guidance) with the CLI's skills and sub-agents between them.

## Repo-specific gotchas

- `flixa` provider uses browser device auth; other providers are BYOK API-key flows. `custom-openai` requires a base URL.
- `login` also sets the default provider in local config.
- `logout` only removes saved credentials; it does **not** revert Claude Code settings.
- `claude-code` modifies `~/.claude.json` and `~/.claude/settings.json`, prompts before replacing values, creates `*.bak` backups, and supports only `flixa` and `anthropic`.
- `opencode` (`src/commands/opencode.ts`) writes a `flixa` provider with the current model list into opencode's global config and the key into `~/.flixa/opencode-api-key`, which the config refers to with `{file:…}`. opencode has two config shapes: `providers` / `package` / `settings` (version 2) and `provider` / `npm` / `options` (version 1, which version 2 still reads); `opencodeFormatOf` picks one from `opencode --version`. The entry names opencode's OpenAI package (`@opencode/ai/providers/openai`, `@ai-sdk/openai` in version 1), which calls `/v1/agent/responses`: the OpenAI-compatible package calls Chat Completions, where the backend refuses Claude models. Check a change of the entry against a real opencode, not only the regression checks. What `claude-code`, `codex` and `opencode` write is made by `@deniai/flixa-core/node` (`tool-setup.ts`), which the app's "Use Flixa in other tools" shares: change a file's format there, and keep only prompts and output in the commands.
- When changing terminal UI/interaction patterns, check `copy-this-code-and-it/` first and keep behavior aligned unless a simpler repo architecture forces a small explicit deviation.

## UI And Interaction Parity

- When implementing or changing terminal UI, interaction patterns, mode toggles, footer behavior, autocomplete behavior, or status messaging that already exists in `copy-this-code-and-it/`, inspect the corresponding implementation there first.
- Prefer matching `copy-this-code-and-it/` behavior and information density before inventing a new pattern.
- If behavior must differ because this repository has a simpler architecture, keep the deviation explicit and minimal.
