# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
pnpm install              # Install dependencies
pnpm run dev              # Run CLI directly from TypeScript via tsx (no build needed)
pnpm run build            # Bundle to dist/ with esbuild (required before npm publish)
```

No test runner is configured.

## Publishing

- `main` branch push touching the CLI → canary release (`{version}-canary.{run_number}`) via `.github/workflows/publish-cli.yml` at the monorepo root
- `cli-v*` tag push → stable release via the same workflow
- Uses npm trusted publishing (OIDC provenance, no `NPM_TOKEN` secret needed) with staged publishing: the workflow runs `npm stage publish`, and a maintainer approves each version with `npm stage approve <stage-id>` (2FA) before it is installable

## Architecture

The CLI is built with **commander** and structured as: `src/index.ts` registers commands → `src/commands/*.ts` implement each command → `src/auth/` handles credential storage.

**Auth flow (`src/auth/service.ts`):**
Device auth runs through `@deniai/flixa-api-client` (`packages/api-client`) against `https://deniai.app/api/device-auth` — POST `{action: "initiate"}` to get a `deviceCode`/`userCode`, then poll with `{action: "poll", deviceCode}` every 5s until `approved: true` returns an `apiKey` (or reports that no key could be issued / the API key limit was reached).

**Credential storage (`src/auth/keychain.ts`):**
Platform-specific with fallback chain:

- macOS → `security` CLI (Keychain)
- Linux → `secret-tool` (libsecret), falls back to `~/.flixa/credentials`
- Windows → DPAPI via PowerShell temp script (secret never passed as CLI arg), falls back to `~/.flixa/credentials`

**`claude-code` command (`src/commands/claude-code.ts`):**
Writes the stored API key into `~/.claude.json` (`primaryApiKey`) and `~/.claude/settings.json` (`env.ANTHROPIC_API_KEY`, `env.ANTHROPIC_BASE_URL → https://flixa-api.deniai.app`, the API's origin: Claude Code appends `/v1/messages`) to redirect Claude Code to the Flixa proxy backend. Prompts for confirmation before overwriting existing values.
