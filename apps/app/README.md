# Deni AI Flixa App

Flixa App is an open-source desktop app for coding agents. Open a project folder, start
threads, and let an agent read, edit, and run commands in it, with every risky step shown
for approval.

[INSTALL.md](INSTALL.md) has the downloads and how to open them: the
builds are not signed with a paid certificate, so Windows and macOS ask first.

Each thread uses one provider:

| Kind                   | Provider                                     | Sign-in                                             | Who runs the tools                     |
| ---------------------- | -------------------------------------------- | --------------------------------------------------- | -------------------------------------- |
| Deni AI                | **Deni AI Flixa**                            | Deni AI account (device login)                      | Flixa (`@deniai/flixa-core`)           |
| Agents on the computer | **Codex** (`codex app-server`)               | Codex's own: ChatGPT plan or OpenAI API key         | Codex, in its sandbox                  |
|                        | **Claude Code** (Claude Agent SDK)           | Claude Code's own (`claude /login`)                 | Claude Code                            |
|                        | **Antigravity** (`agy acp`)                  | Antigravity's own: Google account or Gemini API key | Antigravity                            |
|                        | **OpenCode** (`opencode acp`)                | OpenCode's own (`opencode auth login`)              | OpenCode                               |
|                        | **Grok Build** (`grok agent stdio`)          | Grok Build's own: Grok account or xAI API key       | Grok Build                             |
|                        | **Pi** (`pi-acp`, its ACP adapter)           | Pi's own (`/login` in Pi, or a provider's key)      | Pi, without asking                     |
|                        | **ACP agents** you add (e.g. Gemini CLI)     | The agent's own                                     | The agent                              |
| API keys               | Anthropic, OpenAI, Google Gemini, OpenRouter | Your API key                                        | Flixa's tools, model called via AI SDK |
|                        | OpenAI-compatible (Ollama, LM Studio, …)     | Server URL, optional key                            | Flixa's tools                          |

MIT licensed. No telemetry.

## Privacy: no telemetry

The app collects nothing. There is no analytics, usage tracking, crash reporting, error
reporting, or auto-update ping, and `pnpm test` fails if such a package or call is added
(`scripts/check-no-telemetry.mjs`). The app does not update itself and does not look for
updates by itself: **Settings → About → Check for updates** asks GitHub when you click it,
and links to the release page when there is a newer version.

Network traffic is limited to what you ask for:

| When                                 | Goes to                                                                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Flixa sign-in, models, usage, runs   | `deniai.app` (device login), `flixa-api.deniai.app`                                                                                |
| API-key threads and models           | That provider only (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, or your server)   |
| Codex, Claude Code, Antigravity, ACP | Whatever that agent itself calls (OpenCode, Grok Build and Pi are such agents)                                                     |
| You open the pull requests           | GitHub, through your own GitHub CLI (`gh`) and its sign-in; the app holds no GitHub token                                          |
| You click **Install Claude Code**    | `claude.ai` and `downloads.claude.ai`: Anthropic's own installer, which downloads Claude Code and checks it; the app sends nothing |
| You click **Check for updates**      | `api.github.com`: one anonymous read of the repository's public release list; no version, identifier, or token is sent             |
| You click a link                     | Your default browser                                                                                                               |

Details:

- A new thread is named from your first message by the provider's light model. Each
  request goes where the message itself goes: Flixa asks GPT-6 Luna (Claude Haiku 5.5 when
  that fails) at `flixa-api.deniai.app`; Claude Code runs one short session on its `haiku`
  model; Codex runs one read-only turn on its Luna model in a thread it does not keep; an
  API-key provider is asked once on its light model (Claude Haiku, GPT Luna/nano/mini,
  Gemini Flash-Lite), or on the thread's model when it has none (OpenRouter, your server).
  Antigravity and ACP agents get no extra request: the thread takes the title the agent
  gives its session.
  Settings → General → "Write thread titles" turns all of this off.
- Codex is started with `-c analytics.enabled=false -c feedback.enabled=false`.
- Claude Code sessions get `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`,
  `DISABLE_BUG_COMMAND=1`, and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
  Settings → Providers → "Allow Claude Code telemetry" (off by default) leaves out
  `DISABLE_TELEMETRY` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`: Claude Code lists
  its older models only without them. That data goes from Claude Code to Anthropic, not
  to this app.
- Antigravity is started as `agy acp --disable-telemetry`. To list its models and to see
  whether it is signed in, the app starts it once and opens a session that gets no message.
- Grok Build is started with `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1` and
  `GROK_TELEMETRY_ENABLED=false` (its usage metrics, crash reports and product analytics),
  and Pi's adapter with `PI_TELEMETRY=0` and `PI_SKIP_VERSION_CHECK=1` (Pi's install ping
  and its look for a newer version). OpenCode collects no usage data to turn off. Like
  Antigravity, each of the three is started once without a message, to list its models and
  see whether it is signed in.
- ACP agents are separate programs; check their own telemetry settings.
- Chromium spellcheck is off, because it downloads dictionaries from Google.
- The renderer is sandboxed (context isolation, no Node.js), gets no browser permissions,
  and cannot navigate away from the app.
- A project can have more than one folder. Pick several in the folder dialog, or use **Add
  folder** on a project's new-thread screen. Agents start in the main folder and may read
  and change the others as well; git, `@` mentions, and snapshots use the main folder only.
  The **Open in** menu of such a project lists its folders: pick the one it opens (kept per
  project on this computer). Removing a folder from a project does not touch the folder. Right-click a
  folder there to move it or to make it the main folder; with a new main folder, agents'
  threads of the project start a new session in it (carrying the conversation as text;
  Antigravity starts one without it) and
  the changes of earlier turns can no longer be shown or restored.
- Right-click a thread in the sidebar to rename, pin, archive or delete it, and a project
  to start a thread, rename it, add folders, open it in the editor or the terminal, or
  remove it. Double-click a project to rename it; its folders keep their names.
- A thread needs no project: "No project" in the sidebar starts one without picking a
  folder. Those threads share a `scratch` folder in the app data folder as their working
  folder, so files an agent writes there are seen by the next such thread.
- Threads, projects, and settings are JSON files in the app data folder. API keys and the
  environment variables you set for agents are encrypted with the OS keychain through
  Electron `safeStorage` (a user-only file where no keychain exists).
- Flixa requests identify the client as `flixa-app/<version> (<platform>)`, the same kind
  of client headers the other Flixa clients send.

## Working with threads

- **Search and commands**: `Ctrl/Cmd+K` opens a palette over threads (archived ones too)
  and actions. `Ctrl/Cmd+Shift+[` and `]` move to the previous and next thread,
  `Ctrl/Cmd+N` starts a thread, `Ctrl/Cmd+B` toggles the sidebar. These are the defaults;
  Settings → Keyboard changes any of them.
- **Rename, pin, archive**: double-click a thread's title to rename it; hover a thread in
  the sidebar to pin it to the top of its project or move it to **Archived**.
- **Follow-ups while a run is in progress** are queued and sent when the run completes:
  all of them together, as one message with a blank line between them, so the agent
  answers them in one turn. (A message whose images would take the combined one past 8
  waits for the turn after.) After a stopped or failed run they wait until you send or
  remove them; **Send now** then sends that one alone. The queue is kept in memory only.
- **Steering**: **Send now** on a queued message adds it to the turn in progress instead.
  The agent reads it after the step it is in (Flixa, the API-key providers, Codex, Claude
  Code) and the message shows in the reply at that point. A message that arrives as the
  turn ends is answered right after it. Antigravity and ACP agents take a message only
  between turns, so theirs stay queued.
- **Background tasks**: commands an agent starts in the background (a dev server, a long
  test run) and Claude Code's background agents are listed above the message box, each
  with a stop button, for as long as they run. Flixa and the API-key providers read and
  stop theirs with `BashOutput` and `KillShell`. When one of Claude Code's tasks ends,
  Claude Code goes on by itself and the thread shows that turn without a message of
  yours. Background tasks end when the app quits, when their thread is deleted or rewound,
  and, for Claude Code, when you stop a run or send a message after changing the thread's
  model, effort, or approval level.
- **Context**: the ring under the message box shows how full the model's context is, once
  the provider has reported it; hover it for the token counts, and click it for what the
  context is made of. Claude Code counts that itself at the end of each turn (tool
  definitions, skills, memory files, messages, and the room it keeps free for
  summarizing). For Flixa and the API-key providers the app estimates the shares from the
  conversation's text (system prompt, tool definitions, your messages, replies, reasoning,
  tool calls and results, images). Codex only says how much of its last request was read
  from its cache, was new, and was written; ACP agents give no breakdown. Flixa summarizes the earlier
  conversation by itself at 200K tokens, so its ring fills toward that size; Settings →
  Providers → Deni AI Flixa → **Summarize at** changes it (100K to 800K; a model with a
  smaller context window is summarized at 80% of it). Codex, Claude Code, and ACP agents
  manage their own context (an ACP agent shows a ring only if it reports its usage). The
  API-key providers summarize nothing: a thread that fills its model's window fails, so
  start a new one before that. Where a provider's model list gives no window (OpenAI,
  OpenAI-compatible servers), the token count is shown alone.
- **Side by side**: right-click a thread in the sidebar and choose **Open to the side**, or
  click it with `Ctrl/Cmd` held, to show it beside the thread (or new thread) in view. Both
  run and take messages on their own. The changes panel and the git controls follow the
  left pane; selecting the right pane's thread in the sidebar moves it there. Drag
  the border between the panes to change their widths (or focus it and use the arrow
  keys; a double-click makes them equal again); the widths are remembered. The pane
  closes with its **×**, and is not kept across restarts.
- **Deni AI usage**: with a Flixa thread open, the top bar's meter shows the plan's pool
  with one color per product (Flixa, Deni AI chat, Deni Run); hover it for each one's
  amount. Settings → Providers → Deni AI Flixa lists them under the bar. A server that
  does not report the split shows the total alone.
- **Plan usage**: with a Codex or Claude Code thread open, the top bar shows how much of
  the plan's limits the account has used (the 5-hour and the weekly one, and for Claude
  Code the weekly limit of a model that has one of its own, such as Fable); hover it for
  when each resets. Codex reads it from OpenAI with its own ChatGPT sign-in when the
  thread is shown and when a run starts or ends. Claude Code sends it with its replies, and
  at the end of each turn the app asks it for the data behind its `/usage` (Claude Code
  reads that from Anthropic with its own sign-in), so it appears after the first turn since
  the app started. An
  account on an API key has no plan limits, and shows none.
- **Compaction**: when Flixa, Codex, Claude Code, or an ACP agent summarizes the earlier
  conversation, a line across the reply shows where, with the context's size before and
  after when the provider reports them. Flixa's line (and an ACP agent's, if it sends one)
  opens to show the summary. The messages above the line stay in the transcript; the model
  works from the summary from there on.
- **Drafts and history**: unsent text is kept per thread and per project. In an empty box,
  Up and Down step through the thread's earlier prompts.
- **Files**: type `@` in the message box to search the project's files (git's list when the
  project is a repository, so ignored files stay out) and insert a path such as
  `@src/main/index.ts`. Up, Down, Enter, or Tab pick a file; Escape closes the list.
- **Images**: attach PNG, JPEG, GIF, or WebP images with the paperclip, by pasting, or by
  dropping them on the box (up to 8 per message, 10 MB each). They are saved in the app
  data folder (`attachments/`), sent only to the thread's provider, and deleted with the
  thread. ACP agents get them only if they report image support.
- **Copy**: replies, your own messages, and code blocks have a copy button.
- **Open in editor**: the top-bar button opens the project folder in the file manager, the
  terminal, or an editor found on `PATH` (VS Code, Cursor, Windsurf, Zed, VSCodium);
  `Ctrl/Cmd+O` opens the one used last.
- **Your agent setup**: Flixa's own agent reads what the Flixa CLI reads, from `.flixa`
  and `.claude` folders in your home folder and the project: instruction files
  (`AGENTS.md`, `CLAUDE.md`, of every folder down to the project's, and `~/.flixa/AGENTS.md`),
  skills (`skills/<name>/SKILL.md`), permission rules (`settings.json`: `allow`, `ask`,
  `deny`) and hooks (`settings.json`: `PreToolUse`, `PostToolUse`, `UserPromptSubmit`,
  `Stop`, and `SessionStart`, `SessionEnd`, `PreCompact`, `SubagentStop`, `Notification`;
  the Flixa CLI's README says when each runs. Here a session is a thread: it starts with
  the thread's first message after the app opened, and ends when the app quits). A deny rule or a `PreToolUse` hook stops a tool call in every approval mode; an
  allow rule skips the question. **Hooks you set up for Claude Code in
  `~/.claude/settings.json` run here too**, as they do in the Flixa CLI. A project's own
  allow rules and hooks are ignored unless you start the app with
  `FLIXA_TRUST_PROJECT_SETTINGS=1` / `FLIXA_TRUST_PROJECT_HOOKS=1`. This goes for the
  Flixa provider and the API-key providers. Both also have sub-agents: the
  agent hands a self-contained task to one (`Task`), built in or your own
  (`agents/<name>.md` in the same folders), and gets back only its report; its tool calls
  show in the thread. A one-line message that begins with `#` is saved as a note to the
  project's `AGENTS.md` instead of being sent, and `/memory` shows or adds notes.
  Flixa's own agent can search the web (`WebSearch`): it asks first unless the thread
  allows everything or an allow rule names `WebSearch`, and a search is paid from your
  usage at what it costs (about 24,000 units for five pages). The API-key providers have
  no search. The agent can also ask you instead of guessing: its questions show as a card under the
  tool call, with the options to choose from and a field for your own answer.
  **MCP servers** work for both as well: the ones in `~/.flixa/mcp.json`, the ones you
  added to Claude Code (`~/.claude.json`), and a project's `.mcp.json` once you approved
  them with `/mcp approve <server>` (`/mcp` lists them and their tools). A server's tool
  asks before it runs in every approval mode but the one that asks nothing, unless an
  allow rule names it (`mcp__<server>` or `mcp__<server>__<tool>`). The format and the
  limits are the Flixa CLI's (see its README).
- **Progress**: while an agent works, the line under its reply shows a spinner, what it
  is doing (thinking, writing, running a tool, waiting for your approval, compacting), and
  how long the turn has been going.
- **Slash commands**: type `/` at the start of a message. The app's own run at once:
  `/new`, `/terminal`, `/diff`, `/open`, `/search`, `/settings`. In a Claude Code thread
  the list goes on with Claude Code's commands and skills for that project, your own
  included (`.claude/commands`, plugins): pick one, add its arguments, and send it; it is
  Claude Code that runs it. Those that only make sense in Claude Code's terminal, or that
  the app has a control for (`/model`, `/clear`, `/config` and the like), are left out.
  Flixa's own agent (the Flixa provider and the API-key providers) has `/compact [what to
  keep]` (Flixa only: summarize the conversation now), `/context` (what the context holds;
  nothing is sent), `/init` (create or improve `AGENTS.md`), `/review` (review the
  uncommitted changes), and your own: a Markdown file `name.md` in `.flixa/commands` or
  `.claude/commands`, in the project or in your home folder, is `/name`. Its text is the
  prompt; `$ARGUMENTS` and `$1` to `$9` stand for what you type after the name, and a
  `description` and `argument-hint` between `---` lines at its top show in the menu. Codex
  and ACP agents have none. Up and Down move, Enter or Tab picks, Escape closes the menu.
- **Terminal**: `Ctrl/Cmd+J` (or the top-bar button) shows a terminal under the thread:
  your own shell (PowerShell or Command Prompt on Windows, `$SHELL` elsewhere, a login
  shell on macOS) in the project's folder. **+** adds another, in the folder you pick when
  the project has several; each is a tab. Hiding the panel or looking at another project
  leaves the shells running; closing a tab, typing `exit`, removing the project, or
  quitting the app ends them. While the keyboard is in the terminal, `Ctrl` keys go to the
  shell (only the shortcut that hides the panel stays the app's); `Ctrl+C` copies when
  text is selected, `Ctrl+Shift+C` always copies, `Ctrl+V` pastes. Agents do not see or
  use these terminals.
- **System terminal**: `Ctrl/Cmd+T` (or the **Open in** menu) opens the system's terminal
  in the project folder instead: Windows Terminal, else PowerShell or Command Prompt;
  Terminal on macOS; the first terminal found on `PATH` on Linux.
- **Notifications**: a system notification when a run finishes, fails, or asks for approval
  while the window is in the background (Settings → Notifications). It is shown locally;
  nothing is sent anywhere.

## Settings

Settings (`Ctrl/Cmd+,`) has eight tabs:

- **General**: theme, interface scale, the approval mode for new threads, whether deleting
  a thread asks first, where projects open, and notifications.
- **Chat**: the key that sends a message (Enter or `Ctrl/Cmd+Enter`), the width of the
  transcript, folding finished tool calls into one line, and whether reasoning and token
  counts are shown.
- **Keyboard**: the app's shortcuts. Click one and press the new keys; a combination another
  action had moves over. A shortcut needs Ctrl/Cmd or Alt, or is a function key, and the
  text-editing combinations (copy, paste, undo, select all) cannot be taken.
- **Git**: per-turn snapshots (turn them off and new turns have no **Changes** and cannot
  restore files on rewind), and ignoring whitespace in the changes panel.
- **Providers**: Deni AI Flixa, Codex, Claude Code, Antigravity, OpenCode, Grok Build, Pi, and ACP agents. Each provider can be
  given a name of your own (**Name** on its page, **Rename** on an ACP agent): the model
  menu, threads, and replies then show it, earlier threads included. Renaming changes
  nothing else and ends nothing the provider has running; **Reset** brings a built-in
  provider's own name back.
- **API keys**: Anthropic, OpenAI, Google Gemini, OpenRouter, and OpenAI-compatible servers.
- **Licenses**: the app's MIT license, and every open-source package shipped with it with
  its license text. The list is written when the app is built (`dist/licenses.json`), from
  what the bundlers actually included. Chromium's notices open from Electron's own file.
- **About**: privacy, the data folder, and version details.

## Git and changes

When the project folder is a git repository, the top bar shows its branch and a changes
button (`Ctrl/Cmd+D`) that opens a side panel:

- **Uncommitted changes**: everything that differs from the last commit, untracked files
  included, as a diff per file.
- **Per-turn changes**: the app snapshots the folder before and after each turn, so
  **Changes** under a reply (or the panel's menu) shows what that turn changed.
- **Commit all** stages every change and commits it with your message. The `+` button
  creates a branch from the current commit; the branch menu in the top bar switches
  branches (not while a run is in progress in that project).

### Pull requests

The pull-request button in the top bar (and in the panel's header) lists the open pull
requests of the project's GitHub repository, the one of the checked-out branch first. Pick
one to read it in the panel: its state, branches, review decision, checks, description,
comments and reviews, and its diff. **Open on GitHub** and the check links open in your
browser.

This needs the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`); the app
runs `gh pr list`, `gh pr view`, and `gh pr diff` for you and only reads. GitHub is
contacted when you open the list or a pull request, or refresh the panel while one is
shown, never in the background. Comments on lines of the diff and images in descriptions
are not shown.

### Rewinding

Hover one of your messages and choose **Rewind to this message** (not while the thread is
running). After a confirmation, that message and everything after it are removed from the
thread and its text goes back into the box to edit and resend. Removing messages cannot be
undone.

- **Files**: when the project is a git repository, the dialog offers to put its files back
  to the snapshot from before that message. That reverts every change since then, your own
  edits included; files ignored by git, the index, and branches are not touched. The app
  snapshots the folder first, so **Undo** in the notice brings the files back.
- **The conversation**: Flixa and API-key threads continue from the remaining messages,
  tool calls included (after a compaction, from their text). Codex, Claude Code, and ACP
  agents cannot go back inside their own session, so the next message starts a new session
  and carries the remaining conversation as text, without earlier tool calls and results.
  Antigravity starts a new session too, but gets no such text (see below).

Everything runs through your local `git`; the app never fetches, pulls, or pushes. Snapshots
are tree objects written to the repository without touching its index, branches, or files.
Nothing refers to them, so `git gc` removes old ones after its grace period (two weeks by
default) and that turn's changes can then no longer be shown.

## Changing the provider

The model menu under the message box also lists the other providers. Picking a model of
another one continues the thread with it (not while the thread is running). No provider can
read another's history, so the new one gets the conversation as text: your messages and the
replies, without the tool calls made so far, their results, reasoning, or attached images.
Changing back later starts that provider anew in the same way. Antigravity is the exception:
it gets none of the conversation, after a change of provider, a rewind, or a new main folder,
and its next message begins a session that knows nothing of the thread. Google allows
`agy acp` with a Google account only where a person's own messages are all the session gets,
and names conversation replayed from elsewhere as outside of that. Files in the project are left
as they are.

## Approval modes

| Mode             | Flixa / API keys                                                   | Codex                          | Claude Code                                           | Antigravity, ACP agents              |
| ---------------- | ------------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------- | ------------------------------------ |
| Ask every time   | Every tool call asks                                               | `untrusted`, read-only sandbox | `default` (asks unless your Claude settings allow it) | Every permission request asks        |
| Ask for commands | Reads and edits run; shell and network ask                         | `untrusted`, workspace-write   | `acceptEdits`                                         | Read/search/edit allowed; others ask |
| Auto (AI review) | Shell commands get Flixa's AI safety review (API keys ask instead) | `on-request`, workspace-write  | `auto` (Claude Code's classifier)                     | Same as "Ask for commands"           |
| Full access      | Everything runs                                                    | `never`, full access           | `bypassPermissions`                                   | Everything allowed                   |

Flixa's blocked-command rules apply in every mode for the Flixa and API-key providers.
Flixa's AI safety review runs on GPT-6 Luna, then Claude Haiku 5.5, then the thread's own
model when a request fails; Claude Code picks its classifier's model itself.

## Agents on this computer

- **Codex**: install with `npm i -g @openai/codex` (or set the path in Settings), then use
  **Sign in with ChatGPT** in Settings. This runs Codex's own sign-in; the app never sees
  the token. OpenAI allows ChatGPT plan usage in open-source apps that run locally. Codex is
  Apache-2.0.
- **Claude Code**: the app ships none. When it finds none, **Install Claude Code** (in
  Settings and on the new-thread screen) runs Anthropic's own installer, the command shown
  beside the button, which puts it in `~/.local/bin`; or install it yourself
  (`npm i -g @anthropic-ai/claude-code`, or the installer at claude.com/claude-code). It uses the path set in
  Settings, else `claude` on `PATH`, else the one in `~/.local/bin` (where Claude Code's
  installer puts it) or, on macOS, in Homebrew's folders. Sign in with `claude` then
  `/login` in a terminal. The app talks to it through the Claude Agent SDK, which is
  © Anthropic under its own license (see its README), not MIT.
  **Settings → Providers → Claude Code → Tools and rules** picks whose tools a session
  runs with. _Claude Code's_ (the default) is Claude Code as it is: its tools, skills,
  subagents and settings. _Flixa's_ keeps Claude Code's sign-in, models and loop and gives
  it the tools, instructions and approval rules of Flixa's own agent instead (Read, Write,
  Edit, Delete, Grep, Glob, LS, Bash; blocked commands never run, and the approval mode
  means what it means for Flixa). Claude Code's own tools, the project's Claude settings,
  and other MCP servers are then left out, and commands cannot run in the background.
  **Turning on _Flixa's_ may get your Claude account restricted or suspended**, and the
  app says so before it does: Anthropic's terms do not let other apps offer Claude
  subscription sign-in or its usage limits for agents of their own, including ones built
  on the Claude Agent SDK, and Flixa App has no approval for it. An Anthropic API key
  (the Anthropic provider) runs Claude models with Flixa's tools without that risk.
- **Antigravity**: install the Antigravity CLI (`agy`, from antigravity.google) or set its
  path in Settings, then use **Sign in with Google** there (or run `agy acp --login` in a
  terminal). This runs Antigravity's own sign-in; the app never sees the token. A
  `GEMINI_API_KEY` among its environment variables signs it in with a key instead. The app
  talks to `agy acp`, Antigravity's Agent Client Protocol server, and sets the thread's
  model and thinking level among the options Antigravity lists for the account. Antigravity
  shows its models from other vendors only in the editors Google names, so here it lists
  its Gemini models.
- **Antigravity and your Google account**: Google can suspend a Google account whose
  Antigravity sign-in is used from software other than its own, and Settings says so on
  Antigravity's page. Google staff have said that `agy acp` may be used from an app where a
  person drives the session; its terms do not say so. The app sends Antigravity your
  messages as you wrote them and nothing of its own, but it cannot promise how Google
  treats an account. A Gemini API key signs Antigravity in without the Google account.
- **OpenCode, Grok Build, Pi**: each runs through its Agent Client Protocol server, like
  Antigravity, and has its page under Settings → Providers (**Add provider** while it is
  not set up). OpenCode is `opencode acp`, with the providers and sign-ins you set up in
  OpenCode. Grok Build is `grok agent stdio`: use **Sign in with Grok** on its page (or
  `grok login` in a terminal), or put `XAI_API_KEY` among its environment variables. Pi
  has no ACP server of its own, so the app starts `pi-acp`, the adapter the ACP registry
  lists: install both with `npm install -g @earendil-works/pi-coding-agent pi-acp` and sign
  in inside Pi (`/login`). Pi does not ask before it runs a tool, so the approval mode of
  a thread does not apply to it, and it sends no separate stream of its thinking.
- **Use Flixa in other tools**: Settings → Providers → Deni AI Flixa lists Claude Code,
  Codex and OpenCode with **Set up** and **Remove**. Setting one up does what
  `flixa claude-code`, `flixa codex` and `flixa opencode` do in a terminal: Flixa's
  address and this sign-in's key go into the tool's own settings (`~/.claude.json` and
  `~/.claude/settings.json`; `~/.codex/config.toml`; `~/.config/opencode/opencode.json`
  and `~/.flixa/opencode-api-key`), in place of the provider the tool uses now, and each
  file that is replaced is kept beside it as `*.bak`. The tool then runs on your Deni AI
  plan in a terminal too, and its provider in this app with it. **Remove** takes out only
  what was written; a key or provider of your own stays. A settings file with comments
  (opencode accepts them) is left alone, with a message saying so.
- **ACP agents**: add a name, command, and arguments in Settings. The app speaks the Agent
  Client Protocol over stdio, answers permission requests, and serves `fs/read_text_file` /
  `fs/write_text_file` inside the project only. One agent process runs per thread. An agent
  that lists models or thinking levels as session options has them in the model menu from
  its first thread on; a saved session is resumed (or loaded) where the agent can.
- **Environment variables**: Codex, Claude Code, Antigravity, OpenCode, Grok Build, Pi, and each ACP agent take `NAME=value`
  lines in Settings, set for the processes the app starts for them over the app's own
  environment (a `PATH` set there is also where the program is looked for). The app's
  privacy switches for Claude Code stay over them.
- **Another account or setup**: Settings → Providers → Add provider → "Another …" adds a
  provider again, up to two more of each: Codex, Claude Code, Antigravity, OpenCode, Grok Build, Pi, and every API-key provider,
  but not Deni AI Flixa. Each has its own name, executable path, environment variables,
  sign-in or key, and defaults, and is picked like any other provider. A second Claude
  Code account is `CLAUDE_CONFIG_DIR` set to another folder, a second Codex account
  `CODEX_HOME`; an added API-key provider uses only the key saved for it, never the one in
  the app's environment. Removing one deletes its key and variables.

## Development

Requires Node.js 26+ and pnpm (run commands from the repository root or with
`pnpm --filter @deniai/flixa-app`).

```sh
pnpm install
pnpm --filter @deniai/flixa-app dev        # Vite + Electron with reload
pnpm --filter @deniai/flixa-app build      # dist/ (renderer, main, preload)
pnpm --filter @deniai/flixa-app start      # run the built app
pnpm --filter @deniai/flixa-app package    # installers in release/ (not signed)
```

A run from the source tree (`dev`, `start`) keeps its settings, threads, and sign-ins in a
data folder of its own, the installed app's with ` Dev` after its name (on Windows
`%APPDATA%\Deni AI Flixa App Dev`), so it runs beside an installed build without either
changing the other's data. Sign-ins and keys are not shared: set the development copy up
once. `FLIXA_APP_DATA_DIR=<folder>` names the data folder outright, for one more copy
beside those (it works in an installed build too).

Environment overrides, as in the CLI: `FLIXA_BASE_URL`, `FLIXA_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`.

### Releasing

`.github/workflows/release-app.yml` builds the installers on Windows, macOS and Linux
runners. Run it by hand to try a build (the installers are artifacts of the run). To
release, set the version in `package.json`, commit, and push the tag `app-v<version>`: the
workflow then opens a **draft** release with the installers, `SHA256SUMS.txt` and a link
to the install guide (a pre-release when the version has a suffix such as `-beta.1`).
Publish the draft on GitHub when it has been tried.

There is no signing certificate: the macOS build is ad-hoc signed (`identity: "-"` in
`electron-builder.yml`) and the Windows installer is unsigned. The app icon is
`resources/icon.png`.
