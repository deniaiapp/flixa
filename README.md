# Flixa

Flixa by Deni AI: AI coding agent for the terminal, VS Code, Zed and Flixa App.

## Get Flixa

| Where     | How                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal  | `npm install -g @deniai/flixa`, then `flixa login` and `flixa chat` ([apps/cli](apps/cli/README.md))                                                                                      |
| VS Code   | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=deniai.flixa) or [Open VSX](https://open-vsx.org/extension/deniai/flixa) ([apps/vscode](apps/vscode/README.md)) |
| Zed       | ACP agent `@deniai/flixa-zed` ([apps/zed](apps/zed/README.md))                                                                                                                            |
| Flixa App | Desktop app with remote access from your phone; downloads on [Releases](https://github.com/deniaiapp/flixa/releases) ([apps/app](apps/app/README.md), [INSTALL.md](apps/app/INSTALL.md))  |
| OpenClaw  | `openclaw plugins install clawhub:@deniai/openclaw-flixa` ([apps/openclaw-flixa](apps/openclaw-flixa/README.md), [skills/flixa-ship](skills/flixa-ship/README.md))                        |

Sign in with a Deni AI account. The CLI and Flixa App also work with your own API keys.

## Repository

| Path                     | What it is                                         |
| ------------------------ | -------------------------------------------------- |
| `apps/cli`               | Flixa CLI (`@deniai/flixa` on npm)                 |
| `apps/vscode`            | VS Code extension                                  |
| `apps/zed`               | ACP agent for Zed                                  |
| `apps/app`               | Flixa App (Electron)                               |
| `apps/openclaw-flixa`    | OpenClaw CLI backend                               |
| `apps/backend`           | Flixa API (`flixa-api.deniai.app`)                 |
| `packages/api-client`    | Shared API client                                  |
| `packages/core`          | Shared agent tools, approval policy and agent loop |
| `skills/flixa-ship`      | Flixa Ship skill for OpenClaw                      |
| `native/sandbox-windows` | Windows helper of the command sandbox (Rust)       |

## Development

Node.js 26+ and pnpm 12.

```sh
pnpm install
pnpm run check   # typecheck, lint, format check, tests, build
```

One package: `pnpm --filter <name> run <script>`. See [AGENTS.md](AGENTS.md) for more.

## License

[MIT](LICENSE)
