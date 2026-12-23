# Agent guide for apps/app

Electron app (`@deniai/flixa-app`, private): main process in `src/main`, sandboxed
preload in `src/preload`, React 19 + Tailwind 4 renderer in `src/renderer`, and code both
sides share in `src/shared`. See `README.md` for features, privacy, and commands.

## Layout

- `src/shared/ipc.ts` — the `window.flixa` API (`AppApi`) and its channel names. Add a
  method there, in `src/main/ipc.ts` (with input checks), and it is exposed automatically.
- `src/shared/reducer.ts` — `applyRunEvent`, used by both the main process (saved thread)
  and the renderer (live view). Change run events here first.
- A tool call's row, opened, shows all of the call: `ToolPart.input` (what it was given
  in full where the title shortens it: a whole command, a sub-agent's task; from
  `tool_started`'s `input`, `providers/tool-input.ts`), `ToolPart.transcript`, and its
  output. `transcript` is a sub-agent's own conversation, in the call that started it: a
  provider sends the sub-agent's `text_delta`, `reasoning_delta` and `tool_started` with
  `parentCallId` (that call's id), and the reducer puts them there. Every other event
  finds a call by its `callId` wherever it is, so approvals and questions of a
  sub-agent's call work as in the reply, and its row opens by itself while one waits
  (`toolAwaitsUser`). Claude Code's come from the messages with `parent_tool_use_id`,
  Flixa's from core's `onSubagentEvent`, the API-key providers' from `runSubagent`.
  Codex and ACP agents give a command as `input` and have no sub-agent conversation.
- Context size: providers report it in `usage` events (`MessageUsage.contextTokens`, and
  `contextWindow` when they know the limit; Flixa gives its compaction threshold). Nothing
  else is stored: `threadContext` (`src/renderer/lib/context.ts`) reads the latest reply
  and the model list, and `components/ContextMeter.tsx` shows it under the message box.
- What a context is made of: `MessageUsage.contextParts`, sent in a `usage` event at the
  end of a turn. `providers/context-parts.ts` makes them: estimates from the saved
  conversation for Flixa and the API-key providers (`contextPartsEstimated`; the renderer
  scales them to `contextTokens`), Claude Code's `getContextUsage` as its turn ends, the
  kinds of token of Codex's last request. `ContextMeter` shows them in its panel.
- Side by side: `App.tsx` keeps a second thread (`splitId`, `splitThread`) and renders it
  in a second `ThreadView` (`onCloseSplit`, a `secondary` `TopBar`). Thread events go to
  both. `SplitHandle` between them sets the side pane's share of the width (`flex-grow`,
  kept in `localStorage`). The pane gets a `GitContext` without status and with `turnChanges: false`: git
  state, the changes panel and per-turn changes belong to the main pane.
- Flixa's usage by product: `FlixaUsage.products`, from `pool.products` of
  `GET /v1/deni/usage` (`apps/backend` `splitPoolUsage`; absent from older servers).
- Plan usage of agents: `Provider.planUsage` (`AgentUsage`, IPC `agentUsage`), shown by
  `AgentUsageMeter` beside Flixa's `UsageMeter`. Codex answers from
  `account/rateLimits/read` and its `account/rateLimits/updated` notices; Claude Code from
  the `rate_limit_event` messages of its turns (`unifiedWindows` is not in the SDK's types)
  and from the SDK's experimental usage call (`readPlanUsage`, `claudePlanUsage`): only
  that has `model_scoped`, the weekly limit of a model with its own (Fable), which becomes
  a `UsageWindow` with a `label`. `providers/usage.ts` reads both shapes. The call is
  made at the end of each turn and when the user clicks a meter (`agentUsage` with
  `refresh`; the hooks' `UsageRead.refresh`, which reads Flixa's and Codex's again too).
  It needs a process of its own, with no prompt and with `claudeUsageEnv`: under
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, which every other process the app starts
  has, Claude Code does not ask Anthropic and answers with no limits. That process keeps
  the switches the one stands for by their own names; never give a thread's process, or
  any process that gets a prompt, that environment.
- Compaction: a provider reports one with `compaction` events (same `id` from `running` to
  `done` or `failed`), which become a `CompactionPart` in the reply. Flixa's come from
  core's `compaction_started` / `compacted` / `compaction_failed`, at
  `flixaCompactThreshold(Settings.flixaCompactAt, the model's window)`; Codex's from its
  `contextCompaction` item, Claude Code's from `status: compacting` and `compact_boundary`,
  an ACP agent's from `compaction_update` (the app advertises `session.compaction`). The
  API-key providers do not compact.
- "Always allow" in a thread: a provider passes `RunContext.requestApproval` a key
  (`providers/approval-key.ts`: the exact shell command, or the tool for anything else);
  `runs.ts` keeps the keys the user allowed per thread, in memory only, and resolves a
  later request with one of them without asking. `approval_requested` says whether the
  call offers it (`ToolPart.canRemember`). A provider that cannot tell one call from the
  next passes no key. Never widen a key (a command prefix, "every command") without the
  user choosing that in so many words.
- `src/main/runs.ts` — one run per thread, approvals, throttled saves, the in-memory queue
  of follow-ups (`queue_changed` events; `Thread.queued` is filled in by `ipc.ts` and never
  saved; a completed run sends the whole queue as one message, `sendQueue`), and the notices `index.ts` turns into system notifications. A completed run's says what
  the reply ended with (`replySummary` in `src/shared/reducer.ts`, also `summary` of
  `run_finished` for a paired device's notification).
- Steering: `sendQueued` on a running thread calls `Provider.steer`; the message stays
  queued with `steering` until the provider calls `RunContext.steered`, which puts a
  `steer` part into the reply (`steered` event). A message the agent did not take is sent
  as the next turn. Flixa and the API-key providers take steers between steps
  (`SteerInbox`; `pendingInput` of core's `runAgentLoop`), Codex through `turn/steer`,
  Claude Code through its message stream. A provider without `steer` (ACP) only queues.
- Background tasks: providers report them through `ProviderHost` (`connect`), outside of
  runs too; `Thread.backgroundTasks` is in memory only, like the queue. `ThreadShells`
  keeps the `Bash run_in_background` commands of Flixa and the API-key providers per
  thread. Claude Code's process stays alive after a turn while it has tasks; when one ends
  and Claude Code begins a turn itself, the provider calls `ProviderHost.wake` and gets a
  `run` with `RunContext.wake` (an assistant message with no user message before it).
- Threads without a project belong to the built-in project `NO_PROJECT_ID`
  (`src/shared/types.ts`). It is not in `projects.json`; `Store.getProject` resolves it to
  the `scratch` folder in the app data folder, so look projects up through it, not through
  `listProjects`. The renderer lists it ahead of the saved projects (`sidebarProjects`).
- A project's additional folders are `Project.extraPaths` (`projectFolders` gives all of
  them, the main one first). Each provider passes them on in its own way: `additionalRoots`
  of the tool host (Flixa, API keys), `additionalDirectories` (Claude Code), the sandbox's
  `writableRoots` (Codex), the file guard's roots (ACP). `path` stays the working directory.
  `setProjectFolders` reorders them; a new main folder goes through `moveStoredThread`
  (agents' threads restart there, snapshots of the old folder are dropped).
- Languages: English and Japanese (`src/shared/i18n.ts`: `Locale`, `Settings.language`,
  `resolveLocale`). Every text a person reads goes through a message set, never a string
  in a component:
  - A set is `defineMessages({ en: {…}, ja: {…} })` in `src/renderer/messages/<area>.ts`
    (one file per view or area; `src/main/messages.ts` for the main process). Its type
    makes both languages carry every key. Keys are camelCase names of what the text is
    (`commitAll`, `noUncommitted`), not of where it is.
  - In a component: `const t = useMessages(diffMessages)`, then `t("key")`,
    `t("turn", { number })` for `{number}` placeholders, `t.plural("files", count)` for
    the pair `files_one` / `files_other` (Japanese gives both alike), and
    `t.rich("pushes", { branch: <span>…</span> })` when a placeholder is an element.
    Never build a sentence by joining translated pieces or with `count === 1 ? … : …`:
    word order differs, so the whole sentence is one message.
  - Outside of a component (a `lib/` function that formats text): `messagesFor(set)`.
    A table of labels at module level holds keys, not texts, and is translated where it
    is shown. A helper that needs a component's translator takes it as an argument
    (`Translator<keyof typeof set.en>`).
  - Not translated: product and provider names (Deni AI Flixa, Codex, Claude Code),
    names of tools and commands (`Bash`, `/compact`), branch names, paths, key names
    (`Ctrl`), what an agent or the main process writes itself (tool output, an error's
    own text), and `keywords` of palette items (add Japanese ones beside the English).
  - Length: a hint or a notice is a line or two. What takes more to say (what a
    process sends where, how to turn it off) goes to the help center, in both languages
    (a page of `content/docs/flixa/app/` in `apps/support` of the deni-ai repository,
    with its `.ja.mdx` beside it), and the app links to it with `helpUrl` (`src/renderer/lib/help.ts`).
  - Dates and numbers: `toLocaleDateString(t.locale, …)`, never `undefined` (the
    system's language can differ from the app's).
  - Japanese: plain polite form (です・ます) for sentences, noun phrases for buttons and
    labels (「スレッドを削除」), no space between Japanese and a placeholder unless the
    value is Latin text or a number, full-width punctuation in sentences, `…` kept as is.
    The terms: thread スレッド, project プロジェクト, provider プロバイダー, approval 承認,
    worktree ワークツリー, pull request プルリクエスト, run 実行, turn ターン, rewind 巻き戻し,
    settings 設定, sign in サインイン, queue キュー, steer (send now) 今すぐ送信.
- The message box's settings: `components/RunSettings.tsx` is one button and one menu for
  the provider and model (`ProviderModelPicker`), with the reasoning effort
  (`EffortTrack`), the approval mode and, in a new thread, the workspace (project folder
  or worktree) in the menu's `footer`. Picking a model leaves the menu open unless
  `Settings.closeModelMenuOnPick`. A thread's worktree, fixed once it is made, is the
  branch icon in its top bar. Settings keeps the separate `ModelSelect`, `EffortSelect`
  and `ApprovalSelect`.
- Tooltips: give a DOM element `data-tooltip="…"`, never `title` (the system's tooltip).
  `TooltipLayer` (`components/Tooltip.tsx`, rendered once in `main.tsx`) shows it on hover
  and on keyboard focus; `\n` starts a new line. An icon-only button still needs its
  `aria-label`: the tooltip is its description, not its name.
- Context menus: `useContextMenu()` (`components/ContextMenu.tsx`) opens the window's one
  menu at the pointer from `onContextMenu`. A menu repeats what the row's buttons do; it is
  never the only way to do something that cannot be found otherwise.
- Slash commands: `src/renderer/lib/slash.ts` finds a `/name` typed as a message's first
  word and matches commands; `useSlashCommands` (`lib/slash-commands.ts`) gives a message
  box the app's own (`APP_COMMANDS`: a name and the `KeyActionId` it runs through
  `ActionContext`, which `App` provides) and the agent's (`Provider.listCommands`, IPC
  `listCommands`). An agent's command has no `run`: it is written into the box and sent as
  the message. Claude Code's come from `supportedCommands()` of a process that gets no
  prompt (`claudeCommands` leaves out the ones of its terminal interface). Flixa's and
  the API-key providers' are the shared ones of `@deniai/flixa-core` (`commands.ts`,
  `node/commands.ts`; see the root guide): the provider asks `resolveAgentCommand` in
  `turn`, sends a prompt command's prompt in the message's place, and runs `/compact`
  and `/context` itself, without a model turn. To add an app
  command, add it to `APP_COMMANDS`; for another agent, implement `listCommands`.
- Keyboard shortcuts: `src/shared/keybindings.ts` lists the actions (`KEY_ACTIONS`) with
  their defaults and reads a key press as a binding (`Mod+Shift+N`). `Settings.keybindings`
  holds only the user's changes. To add a shortcut, add it to `KEY_ACTIONS` and to
  `runAction` in `App.tsx`; show it with `useShortcut`, never a hard-coded key.
- `src/main/titles.ts` — thread titles: `runs.ts` asks `Provider.generateTitle` (the
  provider's light model; `pickLightModel` finds it in a model list) beside the first turn
  and sends `title_changed`. ACP agents call `RunContext.suggestTitle` with their session's
  title instead. Flixa's light models (`FLIXA_LIGHT_MODELS` in `providers/flixa.ts`) also
  run its safety review.
- `src/main/git.ts` — everything that runs `git` (no shell; the one network command is
  `gitPushBranch`, for a pull request the user creates): status, branches, checkout,
  commit, worktrees, and `snapshotTree`, which writes the working folder as a tree
  through a temporary index. `runs.ts` takes one snapshot before and after each turn
  (`checkpoint` events → `AssistantMessage.checkpoint`). The renderer parses diffs in
  `src/renderer/lib/diff.ts` and shows them in `components/DiffPanel.tsx`; git state reaches
  components through `GitContext` (`components/GitControls.tsx`).
- `src/main/github.ts` — pull requests, through the user's GitHub CLI (`gh pr list |
  view | diff | create`, no shell, no token of the app's own; `gh`'s update check is turned
  off). It runs only when the user opens the pull requests or creates one: `DiffPanel`
  shows the list or one pull request (`components/PullRequests.tsx`, `DiffSource` kind
  `pr`) and has the form behind `createPullRequest` (IPC: `gitPushBranch`, then `gh pr
  create`). Everything else there only reads; keep it so.
- Worktrees of threads: `Thread.worktree` (`ThreadWorktree`), made by `createThread` with
  `CreateThreadInput.worktree` (`src/main/worktrees.ts`: a `git worktree` under
  `<app data>/worktrees` on a branch `flixa/…`) and deleted with the thread or its project.
  A thread with one works there: `runs.ts` gives the provider `projectForRun` (the project
  with the worktree as its `path`; the snapshots follow), and the IPC methods that take a
  `threadId` after a `projectId` (`gitStatus`, `gitDiff`, `gitCommit`, `searchFiles`, …)
  resolve the folder through `workFolder` in `ipc.ts`. A new method about "the project's
  folder" on behalf of a thread must do the same. In the renderer, `GitUi.threadId` is the
  thread in view when it has a worktree, and `threadProject` (`src/shared/types.ts`) gives
  the project with that folder for the terminal and **Open in**; `openProjectIn` and
  `openTerminal` accept a worktree of one of the project's threads as `folder`.
- `src/main/rewind.ts` — rewinding a thread to a user message: cuts the transcript and the
  provider state (`TurnCheckpoint.stateMark` for Flixa items and API messages; agents drop
  their session and get `ProviderState.carryOver`, which `runs.ts` sends ahead of the next
  message). Files go back through `restoreSnapshot` in `git.ts`.
  `stateForNewProvider` there does the same when a thread changes provider (`updateThread`
  with `provider`): text history for Flixa and API keys, `carryOver` for agents.
- `src/main/attachments.ts` — images attached to messages: checks, files under
  `attachments/<threadId>/`, and `ImageRefs`, which keeps image data out of saved provider
  state (`flixa-attachment:<thread>/<image>` references on disk, inline data only while a
  run is in progress). Providers get `RunContext.images` and `RunContext.imageRefs`; each
  one passes images in its own format (Responses `input_image`, AI SDK `image` parts,
  Claude Code image blocks in a streamed user message, Codex `localImage`, ACP `image`).
- `src/main/files.ts` — the file list and ranking behind `@` mentions
  (`src/renderer/lib/mentions.ts` finds and replaces the mention in the text box).
- `src/main/editors.ts` — "Open in": the file manager, the system's terminal
  (`terminalLaunch`; the folder is its working directory, never an argument on Windows),
  and the editors found on PATH. `openProjectIn` takes any folder of the project; the
  renderer remembers the one picked per project (`openFolderOf` in
  `components/OpenInMenu.tsx`, `localStorage`).
- Terminal panel: `src/main/terminals.ts` (`TerminalManager`) runs the user's shell in a
  pseudoterminal per tab, through `@lydell/node-pty`: node-pty with a prebuilt binary per
  platform as optional packages and no install script, so nothing is compiled with
  node-gyp. It stays external in `scripts/build-electron.mjs`, is unpacked from the asar
  (`electron-builder.yml`, with `npmRebuild: false`), and is imported when the first
  terminal opens, so a build without the binary of its platform still starts. Output goes
  to the window in batches (`terminalEvent`, each with its `offset`); the manager keeps the
  end of it, which a window reads (`readTerminal`) before it follows the events. The
  renderer keeps one xterm.js screen per terminal outside of React
  (`src/renderer/lib/terminals.ts`) and `components/TerminalPanel.tsx` shows the ones of
  the project in view; it draws in an element React must not reuse (keyed). Which key
  presses stay the app's while a terminal has the keyboard is `setTerminalAppKeys`.
- `src/main/providers/` — one class per provider behind the `Provider` interface, looked
  up through `registry.ts` (built-ins plus the ACP agents in Settings, ids `acp:<id>`):
  - `flixa.ts` — `runAgentLoop` from `@deniai/flixa-core`.
  - `api.ts` — the API-key providers (Anthropic, OpenAI, Google, OpenRouter,
    OpenAI-compatible): an AI SDK loop over the same core tools and `needsApproval`. Add a
    provider by adding a spec there and its id to `API_PROVIDER_IDS`.
  - `codex.ts` — one shared `codex app-server` process (JSON-RPC over stdio, `jsonrpc.ts`);
    `thread/start|resume`, `turn/start|interrupt`, and the `*/requestApproval` requests.
    Regenerate protocol types with `codex app-server generate-ts --out <dir>` when
    updating.
  - `claude-code.ts` — Claude Agent SDK `query()` with `canUseTool`, fed a message stream;
    one process per thread (`LiveSession`) for a turn, or longer while it has background
    tasks (`BackgroundTaskList` follows its `task_*` messages).
  - `claude-flixa-tools.ts` — Flixa's tools for a Claude Code session
    (`Settings.claudeCodeHarness: "flixa"`): an in-process MCP server (`mcpServers`, with
    `tools: []` and `strictMcpConfig`) that offers core's `CORE_TOOLS` with their JSON
    Schema, and `callFlixaTool`, the only place they run: `needsApproval` decides there
    and asks the user, on the row of Claude Code's own tool call (its id comes in the
    request's `_meta["claudecode/toolUseId"]`). `canUseTool` lets these calls through, so
    no permission setting of Claude Code's can skip the rules. The session gets
    `buildAgentInstructions` as its system prompt and only the user's settings.
    `flixaToolName` shows `mcp__flixa__Read` as `Read`.
  - `acp.ts` — Agent Client Protocol client (`@agentclientprotocol/sdk`), one agent process
    per thread, file access limited to the project with core's `resolveGuardedPath`. An
    `AcpAgentSpec` says how the agent is started (`configuredAgent` for the ones in
    Settings). The model menu comes from a session's config options (`modelsFromConfig`:
    the `model` selector, and the `thought_level` selector as efforts with
    `ModelOption.effortLabels`); `choose` sets the thread's with
    `session/set_config_option` before each prompt. A saved session is reopened with
    `session/resume`, else `session/load`.
  - `antigravity.ts` — Google Antigravity: an `AcpProvider` on `agy acp
    --disable-telemetry`. Its spec has `probe`, so the provider starts the agent once
    outside of any thread (a `session/new` that gets no prompt) for its models and its
    sign-in (`auth_required` gives `signed_out`), and `signIn` (IPC `startAgentLogin`)
    runs the agent's own `authenticate`. Only use stable protocol methods. Antigravity
    gets a person's messages and nothing else: no `carryOver` (`carriesConversation` in
    `src/shared/types.ts`), no text of the app's own before or after a message, and no
    turn the user did not send. Google suspends accounts whose sign-in drives `agy acp`
    from a harness.
  - `acp-agents.ts` — OpenCode, Grok Build and Pi (`AcpPresetId` in
    `src/shared/types.ts`): each an `AcpProvider` on the agent's own ACP server
    (`opencode acp`, `grok agent stdio`, and for Pi the adapter `pi-acp`), with `probe`
    like Antigravity. `ACP_PRESETS` has the command, the environment that turns off what
    the agent sends about its use, and the status lines; add such an agent there, to
    `ACP_PRESET_IDS`, to `ACP_PRESET_COPY` in `SettingsView.tsx` and to
    `ProviderLogo.tsx`. Their paths are `Settings.agentPaths`.
- Use Flixa in other tools: `FlixaProvider.externalTools` / `connectTool` /
  `disconnectTool` (IPC `externalTools`, `connectExternalTool`,
  `disconnectExternalTool`; `ExternalToolsSection` in `SettingsView.tsx`). The edits of
  the tools' files are core's (`node/tool-setup.ts`, which the CLI's commands use too);
  the key goes from the provider into those files and nowhere else. `ipc.ts` restarts the
  app's own providers of the tool afterwards (`restartProvidersOf`), and asks the
  installed opencode for its version (`src/main/tool-setup.ts`) to pick the config shape.
- Provider names: `Settings.providerNames` (built-in providers), `ExtraProvider.name`, and
  `AcpAgentConfig.name`. `providerLabelOf` (`src/shared/types.ts`) gives the current one;
  the registry sets it as `Provider.label` (a rename does not rebuild a provider), and the
  renderer shows it through `useProviderLabel`, not the `providerLabel` saved in threads
  and replies, which is only for a provider that was removed.
- Providers added again: `Settings.extraProviders` (`ExtraProvider`, ids `<built-in>:<n>`
  such as `claude-code:2`; at most `MAX_EXTRA_PROVIDERS` of each, never Flixa). `index.ts`
  makes each one from the built-in's class with its own id, label, path or URL
  (`createExtra`); the registry rebuilds it when its entry changes. Compare providers
  through `baseProviderId` / `isApiProvider` (`src/shared/types.ts`), not with a built-in
  id, wherever an added one must behave like the one it repeats. An added API-key provider
  has its own key (`apiKey:<id>`) and ignores the key in the app's environment.
- Environment variables of agents (Codex, Claude Code, Antigravity, OpenCode, Grok Build, Pi, ACP; `getProviderEnv` /
  `setProviderEnv`): validated in `src/main/provider-settings.ts`, saved as the secret
  `env:<provider id>`, and read through an `EnvSource` each time a process starts. Merge
  them with `mergeEnv` (Windows variable names ignore case), the user's under whatever
  the app itself must set. A change calls `Provider.restart`. `ipc.ts` deletes the key
  and variables of a provider removed in Settings (`forgetProviders`).
- `src/main/executables.ts` — finds CLIs on PATH; npm `.cmd` shims on Windows run their
  JavaScript entry with Electron as Node.js (`ELECTRON_RUN_AS_NODE`).
- Settings: add a field to `Settings` and `DEFAULT_SETTINGS` in `src/shared/types.ts`
  (saved files without it get the default), validate it in `updateSettings` in
  `src/main/ipc.ts`, and put its control on a tab in `components/SettingsView.tsx` (tab
  ids are in `src/renderer/lib/settings.ts`). Renderer components read settings through
  `SettingsContext`; the main process reads them from the store when it needs them.
- Licenses: `scripts/licenses.mjs` writes `dist/licenses.json` during `build` from the
  files esbuild and Vite bundled, plus Electron, Tailwind, and the Claude Agent SDK with
  its dependencies. `src/main/licenses.ts` reads it for the Licenses tab
  (`components/LicensesPanel.tsx`). A package shipped some other way must be added to the
  script by hand.
- Updates (**Settings → Updates**, `components/UpdatesPanel.tsx`; the sidebar's
  `UpdateIndicator.tsx`). One state, `UpdatesState`, pushed as `updatesChanged`; none of it is
  open to remote devices.
  - `src/main/updates.ts` — the app's check: one anonymous request for the repository's
    release list (`app-v*` tags), and which of a release's files this computer takes. Send
    nothing about the installation with it.
  - `src/main/app-update.ts` — `AppUpdater`: downloads that file, holds it to the size and
    SHA-256 GitHub lists, and replaces this copy (the NSIS installer in silent mode, a swap
    of the Mac bundle, or of the AppImage). `installTarget` says whether it can. The file
    names come from `artifactName` in `electron-builder.yml`: change both together, and
    remember that released versions look for the old names.
  - `src/main/agent-updates.ts` — `AgentUpdates`: the installed agents (`AGENT_SPECS`), their
    newest versions, and their updates, through the package manager that installed them
    (`packageOf`) or the agent's own command. A provider's processes are ended first and none
    starts until the update is done (`settledProvider`, `assertNotUpdating` in `ipc.ts`).
  - `src/main/update-service.ts` — the app's own checks, at startup and once a day, each only
    while its setting is on (`autoCheckAppUpdates`, `autoCheckAgentUpdates`, both off by
    default). Never check otherwise without a click, and never install without one.
- `src/main/store.ts` / `secrets.ts` — JSON files and `safeStorage`-encrypted keys in the
  app data folder.
- Remote access (`Settings.remoteAccess`, off by default): a browser on a paired device
  uses the app over HTTPS, or over HTTP where the network encrypts.
  - `src/shared/remote.ts` — its settings and state, and the two lists every method of
    `INVOKE_METHODS` must be in: `REMOTE_METHODS` (what a device may call) or
    `LOCAL_ONLY_METHODS`. `remote.test.ts` fails for a method in neither. **A new IPC
    method goes into `LOCAL_ONLY_METHODS`** unless a phone needs it and it is safe to call
    from the network; never add keys, sign-ins, settings, files, terminals or anything
    that opens something on the computer. `settingsForRemote` is what a device gets of the
    settings: blank a new setting there when it names a path, a command or an address.
  - `src/main/remote/` — `server.ts` (`node:http` only: the page from `dist/renderer`,
    `POST /api/pair`, `POST /api/invoke/<method>`, events as server-sent events on
    `GET /api/events`; the `Host`, `Origin`, header and size checks), `auth.ts` (the
    pairing secret and the sessions, saved as the secret `remoteAccess`), `policy.ts`
    (`cleanRemoteSettings`, the addresses to pick from, and `remoteCall`, the rules of one
    call: the approval cap, no pull requests), `service.ts` (`RemoteAccess`: follows the
    settings, gives Settings its state). `registerIpc` returns the function that runs a
    handler for it, so a device's call goes through the same input checks as the window's.
    `index.ts` passes it the window's push events (`broadcast`); only the channels in
    `REMOTE_PUSH_CHANNELS` go out.
  - The page: `src/renderer/remote.html` → `remote.tsx` (a second Vite entry) pairs, then
    sets `window.flixa` to `createRemoteApi()` (`lib/remote-api.ts`: fetch and
    `EventSource`) and renders the same `App`. `IS_REMOTE` (`lib/platform.ts`) and the
    class `remote-hidden` leave out what a device cannot do; the server refuses it in any
    case, so hiding is for the interface only. `AppApi.onResync` fires when the connection
    came back, and `App` reads the open threads again. The phone layout is CSS at the end
    of `styles.css` (`max-width: 640px`; the window is never that narrow).
    `public/remote-sw.js` only shows notifications: it must never fetch or cache.
  - Settings UI: `components/RemoteAccessPanel.tsx` (the QR code is drawn by `lib/qr.ts`,
    no package), `RemoteIndicator.tsx` in the sidebar, and on a device
    `RemoteDevicePage.tsx` in place of Settings.

## Rules

- **Remote access stays opt-in and local.** Nothing listens until the user turns it on;
  it listens on one address the user picked (never `0.0.0.0`), calls no service (no relay,
  no push service, no tunnel), and a device reaches only `REMOTE_METHODS`.
- **No plain HTTP on a network that does not encrypt.** `needsCertificate`
  (`src/shared/remote.ts`) says which kinds of address are served over HTTPS only (a
  network's own); `RemoteAccess.sync` refuses to listen on one without a certificate.
  The certificate is in `RemoteSettings.certFile` / `keyFile` (read by
  `src/main/remote/tls.ts`): Tailscale's (`tailscale cert`, the recommended way), the
  user's own files, or one the app makes on the user's click (`src/main/remote/local-cert.ts`):
  self-signed, or signed by the app's own authority. That authority must stay held to its
  use: name constraints (critical) for the private networks' addresses and no DNS name,
  extended key usage for TLS servers, path length 0, its key only in the encrypted secret
  store (`remoteAuthority`). Never widen those, never make one without the user's click,
  and never serve with a certificate that is expired or does not match its key.
  The one plain HTTP there is beside it is the authority's setup page
  (`RemoteServer.setup`, `src/main/remote/setup-page.ts`): the page and the authority,
  nothing else. Never give it a script, a cookie, the API, or anything of pairing.
- **No telemetry.** Never add analytics, crash/error reporting, or "phone home" code or
  packages, nor an updater that acts without the user (see Updates above); `scripts/check-no-telemetry.mjs` (part of `pnpm test`) enforces
  the obvious cases. New network calls must be ones the user asked for, and must be listed
  in the README privacy table. Agents the app starts get their documented telemetry
  switches turned off (`CODEX_PRIVACY_CONFIG`, `CLAUDE_CODE_PRIVACY_ENV`,
  `ANTIGRAVITY_ARGS`, `ACP_PRESETS[…].env`), and every one gets `AGENT_PRIVACY_ENV`
  (`DO_NOT_TRACK=1`, under the user's own variables). The one
  exception is the user's own opt-in to Claude Code's telemetry (`claudeCodeTelemetry`,
  off by default); never turn an agent's telemetry on without such a setting.
- Agent providers never read, store, or forward the agent's own credentials; sign-in runs
  through the agent's own flow.
- Keep the renderer sandboxed: no Node.js in `src/renderer`, everything through
  `window.flixa`. Validate every IPC argument in `src/main/ipc.ts`.
- No dependency that compiles on install (node-gyp). A native module must come prebuilt
  for every platform the app is built for, stay external in the build, and be listed in
  `asarUnpack` and in `SHIPPED_UNBUNDLED` of `scripts/licenses.mjs`.
- Flixa base URLs and client headers come from `@deniai/flixa-api-client`
  (`createClientHeaders({ kind: "app" })`); do not hand-write them.
- Keep `@anthropic-ai/claude-agent-sdk` external in `scripts/build-electron.mjs`. The app
  ships no Claude Code: the SDK's own copy (`claude-agent-sdk-<platform>`, about 390 MB) is
  left out of the installers in `electron-builder.yml`, and the provider always passes
  `pathToClaudeCodeExecutable` (`findClaude`: Settings, PATH, `~/.local/bin`, the npm
  package behind a Windows shim), so a run from the source tree does not use that copy
  either. Without one the provider is `unavailable` (`CLAUDE_NOT_FOUND`) with
  `install`, the command of Anthropic's installer, and `components/InstallAgent.tsx`
  offers to run it (`installAgent` → `ClaudeCodeProvider.install`, `src/main/install.ts`:
  a fixed command, started only by the user's click, never at startup). Everything else
  is bundled (devDependencies), except the terminal's `@lydell/node-pty`.

## Checks

`pnpm --filter @deniai/flixa-app run typecheck | lint | test | build`. For UI or
provider changes, also run the app (`dev`, or `build` then `start`) and exercise a thread.
