import {
  defineMessages,
  resolveLocale,
  translate,
  type Language,
  type Locale,
  type MessageParams,
} from "../shared/i18n";

/**
 * What the main process itself says to the user: the state of providers, system
 * notifications, the titles of system dialogs. Errors thrown at a caller stay in English
 * (they are also what logs and bug reports quote).
 */
export const mainMessages = defineMessages({
  en: {
    newThread: "New thread",
    image: "Image",
    notifyApproval: "Needs approval: {note}",
    notifyFinished: "The run finished.",
    notifyFailed: "The run failed.",
    agentHasQuestion: "The agent has a question",
    openProjectFolder: "Open a project folder",
    addFoldersTo: "Add folders to {name}",
    flixaSignIn: "Sign in with your Deni AI account.",
    codexNotFound: "Codex was not found. Install it with npm i -g @openai/codex, or set its path.",
    codexSignIn: "Sign in with ChatGPT or an OpenAI API key.",
    codexReady: "Signed in with {who}. Using {program}.",
    codexApiKey: "OpenAI API key",
    codexDidNotStart: "Codex did not start: {error}",
    claudeNotFoundAt: "Claude Code was not found at {path}.",
    claudeNotFound:
      "Claude Code was not found. Install it (npm i -g @anthropic-ai/claude-code, or the installer at claude.com/claude-code) or set its path in Settings.",
    claudeReady:
      'Using {path}. If you have not signed in, run "claude" in a terminal and use /login.',
    server: "Server: {url}",
    anthropicSetup: "Add an Anthropic API key in Settings.",
    openaiSetup: "Add an OpenAI API key in Settings.",
    googleSetup: "Add a Google Gemini API key in Settings.",
    openrouterSetup: "Add an OpenRouter API key in Settings.",
    compatibleSetup: "Set the server URL in Settings.",
    usingProgram: "Using {program}.",
    commandIs: "Command: {command}",
    commandNotFound: "{command} was not found.",
    agentSignInHint: "Sign in with the agent's own command in a terminal, then try again.",
    antigravityNotFound:
      "The Antigravity CLI (agy) was not found. Install it from antigravity.google, or set its path below.",
    antigravitySignIn:
      'Sign in under Settings → Providers → Antigravity, or run "agy acp --login" in a terminal.',
    opencodeNotFound:
      "OpenCode (opencode) was not found. Install it from opencode.ai, or set its path below.",
    opencodeSignIn: 'Run "opencode auth login" in a terminal, or use one of its free models.',
    grokNotFound:
      "Grok Build (grok) was not found. Install it from x.ai/cli, or set its path below.",
    grokSignIn:
      'Sign in under Settings → Providers → Grok Build, or run "grok login" in a terminal.',
    piNotFound:
      "Pi's ACP adapter (pi-acp) was not found. Install both with: npm install -g @earendil-works/pi-coding-agent pi-acp, or set the adapter's path below.",
    piSignIn: 'Run "pi" in a terminal and use /login, or set a provider\'s API key below.',
  },
  ja: {
    newThread: "新しいスレッド",
    image: "画像",
    notifyApproval: "承認が必要です: {note}",
    notifyFinished: "実行が完了しました。",
    notifyFailed: "実行に失敗しました。",
    agentHasQuestion: "エージェントから質問があります",
    openProjectFolder: "プロジェクトのフォルダーを開く",
    addFoldersTo: "{name} にフォルダーを追加",
    flixaSignIn: "Deni AI アカウントでサインインしてください。",
    codexNotFound:
      "Codex が見つかりません。npm i -g @openai/codex でインストールするか、パスを設定してください。",
    codexSignIn: "ChatGPT または OpenAI API キーでサインインしてください。",
    codexReady: "{who} でサインイン済み。{program} を使用します。",
    codexApiKey: "OpenAI API キー",
    codexDidNotStart: "Codex を起動できませんでした: {error}",
    claudeNotFoundAt: "{path} に Claude Code が見つかりません。",
    claudeNotFound:
      "Claude Code が見つかりません。インストールする (npm i -g @anthropic-ai/claude-code、または claude.com/claude-code のインストーラー) か、設定でパスを指定してください。",
    claudeReady:
      "{path} を使用します。サインインしていない場合は、ターミナルで「claude」を実行して /login を使ってください。",
    server: "サーバー: {url}",
    anthropicSetup: "設定で Anthropic API キーを追加してください。",
    openaiSetup: "設定で OpenAI API キーを追加してください。",
    googleSetup: "設定で Google Gemini API キーを追加してください。",
    openrouterSetup: "設定で OpenRouter API キーを追加してください。",
    compatibleSetup: "設定でサーバーの URL を指定してください。",
    usingProgram: "{program} を使用します。",
    commandIs: "コマンド: {command}",
    commandNotFound: "{command} が見つかりません。",
    agentSignInHint:
      "ターミナルでエージェント自身のコマンドからサインインし、もう一度お試しください。",
    antigravityNotFound:
      "Antigravity CLI (agy) が見つかりません。antigravity.google からインストールするか、下でパスを設定してください。",
    antigravitySignIn:
      "「設定 → プロバイダー → Antigravity」でサインインするか、ターミナルで「agy acp --login」を実行してください。",
    opencodeNotFound:
      "OpenCode (opencode) が見つかりません。opencode.ai からインストールするか、下でパスを設定してください。",
    opencodeSignIn: "ターミナルで「opencode auth login」を実行するか、無料モデルを使ってください。",
    grokNotFound:
      "Grok Build (grok) が見つかりません。x.ai/cli からインストールするか、下でパスを設定してください。",
    grokSignIn:
      "「設定 → プロバイダー → Grok Build」でサインインするか、ターミナルで「grok login」を実行してください。",
    piNotFound:
      "Pi の ACP アダプター (pi-acp) が見つかりません。npm install -g @earendil-works/pi-coding-agent pi-acp で両方をインストールするか、下でアダプターのパスを設定してください。",
    piSignIn:
      "ターミナルで「pi」を実行して /login を使うか、下でプロバイダーの API キーを設定してください。",
  },
});

export type MainMessageKey = keyof typeof mainMessages.en;

/** English until the settings are read at startup, and in tests. */
let locale: Locale = "en";

/** Follow the language setting; `systemLanguages` are what the system prefers, best first. */
export function setMainLocale(language: Language, systemLanguages: readonly string[]): void {
  locale = resolveLocale(language, systemLanguages);
}

export function mainLocale(): Locale {
  return locale;
}

/** A message of the main process in the app's language. */
export function tm(key: MainMessageKey, params?: MessageParams): string {
  return translate(mainMessages, locale, key, params);
}
