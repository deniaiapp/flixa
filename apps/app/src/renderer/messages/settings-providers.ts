import { defineMessages } from "../../shared/i18n";

/**
 * Settings → Providers (`components/SettingsView.tsx`): the list of providers, what a new
 * thread starts with, a provider's name, Flixa's page, the API-key providers and ACP agents.
 * The pages of the agents on this computer are in `settingsAgentsMessages` below.
 */
export const settingsProvidersMessages = defineMessages({
  en: {
    groupDeniAi: "Deni AI",
    groupLocalAgents: "Agents on this computer",
    groupApiKeys: "API keys",
    addProvider: "Add provider",
    acpAgent: "ACP agent",
    anotherAccount: "Another account or setup",
    anotherProvider: "Another {name}",
    showInModelMenu: "Show in the model menu",
    showInModelMenuDefaultHint: "The provider new threads start with is always shown.",
    showInModelMenuHint:
      "Off, new threads leave it out of the model menu. Threads that use it keep working.",
    newThreads: "New threads",
    providerOff: "This provider is turned off for new threads.",
    newThreadsDescription:
      "What a new thread starts with. You can change each before the first message.",
    startWith: "Start new threads with {name}",
    startWithHint: "New threads open with this provider.",
    isDefault: "Default",
    makeDefault: "Make default",
    modelHint: "The model picked when a new thread opens.",
    takesEffort: "{model} takes a reasoning effort",
    takesEffortHint: "Turn on for a model that reasons, off if the model rejects an effort.",
    effort: "Effort",
    effortHint: "From faster to smarter.",
    thisProvider: "This provider",
    addedBeside: "Set up separately from {name}.",
    addedBesideFirst: "Set up separately from the first one.",
    removeThisProvider: "Remove this provider",
    removeThisProviderHint: "Deletes its key and environment variables. Its threads stay.",
    nameDescription: "Shown in the model menu, in threads, and under replies.",
    callItAgain: "Call it {name} again",
    flixaDescription:
      "Sign in with your Deni AI account. Requests count toward your Deni AI usage.",
    usagePoolNote:
      "Shared with Deni AI chat and Deni Run. Each model's tier and multiplier are in the model list.",
    loginCode: "Code: {code}",
    openSignInPage: "Open sign-in page",
    cancel: "Cancel",
    signOut: "Sign out",
    signIn: "Sign in",
    context: "Context",
    contextDescription:
      "Long threads are summarized to fit the model's context. The transcript shows where.",
    summarizeAt: "Summarize at",
    summarizeAtHint:
      "Tokens in the conversation. Larger keeps more detail, but each request uses more of your usage.",
    externalTools: "Use Flixa in other tools",
    externalToolsDescription:
      "Point Claude Code, Codex or OpenCode at Flixa to use your Deni AI plan in a terminal too. Replaced settings files are kept as .bak copies.",
    toolConnected: "Set up: it sends its requests to Flixa. {files}",
    toolNotConnected: "Not set up. {files}",
    setUp: "Set up",
    settingUp: "Setting up…",
    signInForTools: "Sign in above to set a tool up.",
    apiNote:
      "Runs Flixa's own tools and approval rules with the model you pick. Keys are encrypted with your system keychain.",
    apiAnthropic: "Claude models with your Anthropic API key. Sent only to api.anthropic.com.",
    apiOpenai: "OpenAI models with your API key (not ChatGPT). Sent only to api.openai.com.",
    apiGoogle:
      "Gemini models with your Google AI Studio key. Sent only to generativelanguage.googleapis.com.",
    apiOpenrouter: "Hundreds of models through one OpenRouter key. Sent only to openrouter.ai.",
    apiOpenaiCompatible:
      "Any OpenAI-compatible server, such as Ollama, LM Studio, or vLLM. The key is optional.",
    replaceKey: "Replace key",
    apiKeyOptional: "API key (optional)",
    apiKey: "API key",
    removeKey: "Remove key",
    acpAgents: "ACP agents",
    acpDescription:
      "Any agent that speaks the Agent Client Protocol over stdio, such as Gemini CLI. Files it reads or writes through the app stay inside the project.",
    environment: "Environment",
    agentName: "Agent name",
    agentNamePlaceholder: "Name (e.g. Gemini CLI)",
    agentCommand: "Agent command",
    agentCommandPlaceholder: "Command (e.g. gemini)",
    agentArguments: "Agent arguments",
    agentArgumentsPlaceholder: "Arguments",
    addAgent: "Add agent",
  },
  ja: {
    groupDeniAi: "Deni AI",
    groupLocalAgents: "このコンピューターのエージェント",
    groupApiKeys: "API キー",
    addProvider: "プロバイダーを追加",
    acpAgent: "ACP エージェント",
    anotherAccount: "別のアカウントや構成",
    anotherProvider: "{name} をもう 1 つ",
    showInModelMenu: "モデルメニューに表示",
    showInModelMenuDefaultHint: "新しいスレッドが使うプロバイダーは常に表示されます。",
    showInModelMenuHint:
      "オフにすると、新しいスレッドのモデルメニューに表示されません。使用中のスレッドはそのまま使えます。",
    newThreads: "新しいスレッド",
    providerOff: "このプロバイダーは、新しいスレッドではオフになっています。",
    newThreadsDescription: "新しいスレッドの初期設定です。最初のメッセージを送る前に変更できます。",
    startWith: "新しいスレッドを {name} で開始",
    startWithHint: "新しいスレッドはこのプロバイダーで開きます。",
    isDefault: "デフォルト",
    makeDefault: "デフォルトにする",
    modelHint: "新しいスレッドを開いたときに選ばれるモデルです。",
    takesEffort: "{model} で推論の強度を指定する",
    takesEffortHint: "推論するモデルではオン、強度の指定を拒否するモデルではオフにしてください。",
    effort: "推論の強度",
    effortHint: "速さ重視から賢さ重視までを選びます。",
    thisProvider: "このプロバイダー",
    addedBeside: "{name} とは別に設定されます。",
    addedBesideFirst: "最初のプロバイダーとは別に設定されます。",
    removeThisProvider: "このプロバイダーを削除",
    removeThisProviderHint: "キーと環境変数を削除します。スレッドは残ります。",
    nameDescription: "モデルメニュー、スレッド、返信の下に表示される名前です。",
    callItAgain: "名前を {name} に戻す",
    flixaDescription: "Deni AI アカウントでサインインします。Deni AI の使用量に加算されます。",
    usagePoolNote:
      "Deni AI のチャット、Deni Run と共通です。モデルごとのティアと倍率はモデル一覧で確認できます。",
    loginCode: "コード: {code}",
    openSignInPage: "サインインページを開く",
    cancel: "キャンセル",
    signOut: "サインアウト",
    signIn: "サインイン",
    context: "コンテキスト",
    contextDescription:
      "長いスレッドは、モデルのコンテキストに収まるよう要約されます。要約した位置は会話に表示されます。",
    summarizeAt: "要約を始めるサイズ",
    summarizeAtHint:
      "会話のトークン数です。大きくすると詳細が長く残りますが、リクエストごとの使用量が増えます。",
    externalTools: "ほかのツールで Flixa を使う",
    externalToolsDescription:
      "Claude Code、Codex、OpenCode の接続先を Flixa にして、ターミナルでも Deni AI のプランで使えます。置き換えた設定ファイルは .bak として残ります。",
    toolConnected: "設定済みです。リクエストは Flixa に送信されます。{files}",
    toolNotConnected: "未設定です。{files}",
    setUp: "セットアップ",
    settingUp: "セットアップ中…",
    signInForTools: "ツールをセットアップするには、上でサインインしてください。",
    apiNote:
      "選んだモデルで Flixa のツールと承認ルールを使います。キーはシステムのキーチェーンで暗号化されます。",
    apiAnthropic:
      "Anthropic API キーで Claude モデルを使います。送信先は api.anthropic.com だけです。",
    apiOpenai:
      "API キーで OpenAI のモデルを使います (ChatGPT とは別)。送信先は api.openai.com だけです。",
    apiGoogle:
      "Google AI Studio のキーで Gemini モデルを使います。送信先は generativelanguage.googleapis.com だけです。",
    apiOpenrouter:
      "OpenRouter のキー 1 つで数百のモデルを使えます。送信先は openrouter.ai だけです。",
    apiOpenaiCompatible:
      "Ollama、LM Studio、vLLM など、OpenAI 互換のサーバーを使えます。キーは省略できます。",
    replaceKey: "キーを置き換え",
    apiKeyOptional: "API キー (省略可)",
    apiKey: "API キー",
    removeKey: "キーを削除",
    acpAgents: "ACP エージェント",
    acpDescription:
      "stdio で Agent Client Protocol を話すエージェント (Gemini CLI など) を追加できます。アプリ経由のファイルの読み書きはプロジェクト内に限られます。",
    environment: "環境変数",
    agentName: "エージェントの名前",
    agentNamePlaceholder: "名前 (例: Gemini CLI)",
    agentCommand: "エージェントのコマンド",
    agentCommandPlaceholder: "コマンド (例: gemini)",
    agentArguments: "エージェントの引数",
    agentArgumentsPlaceholder: "引数",
    addAgent: "エージェントを追加",
  },
});

/**
 * The pages of the agents on this computer (Codex, Claude Code, Antigravity, OpenCode, Grok
 * Build, Pi), and what they share: the path of the program and the environment variables.
 */
export const settingsAgentsMessages = defineMessages({
  en: {
    pathPlaceholder: "Path to {program} (empty = auto-detect)",
    waitingForBrowser: "Waiting for the browser…",
    envTitle: "Environment variables",
    envHint:
      "One NAME=value per line. Encrypted with your system keychain. Saving ends this provider's running sessions.",
    envHintNote: "{hint} {note}",
    codexDescription:
      "Runs OpenAI's Codex CLI with your ChatGPT plan or an OpenAI API key. Codex's analytics and feedback uploads are turned off.",
    signOutCodex: "Sign out of Codex",
    signInChatGpt: "Sign in with ChatGPT",
    codexEnvNote: "CODEX_HOME sets another folder for Codex's sign-in and configuration.",
    antigravityDescription:
      "Runs Google Antigravity (agy acp) with your Google account or a Gemini API key. Its telemetry is turned off.",
    antigravityWarning:
      "Google may suspend a Google account whose Antigravity sign-in is used outside Google's own software, and Flixa App cannot promise how Google treats yours. A Gemini API key (GEMINI_API_KEY below) leaves your Google account out of it.",
    signInGoogle: "Sign in with Google",
    antigravityEnvNote:
      "GEMINI_API_KEY signs in with a Gemini API key instead of a Google account.",
    opencodeDescription: "Runs OpenCode (opencode acp) with the providers you set up in OpenCode.",
    opencodeEnvNote: "OpenCode also reads providers' API keys from its environment.",
    grokDescription:
      "Runs xAI's Grok Build (grok agent stdio) with your Grok account or an xAI API key. Its analytics and crash reports are turned off.",
    grokEnvNote: "XAI_API_KEY signs in with an xAI API key instead of a Grok account.",
    signInGrok: "Sign in with Grok",
    piDescription:
      "Runs Pi through pi-acp with the providers you set up in Pi. Pi runs tools without asking, so approval modes do not apply. Its install ping and version check are turned off.",
    piEnvNote: "PI_ACP_PI_COMMAND tells the adapter where Pi is when it is not on PATH.",
    claudeDescription:
      "Runs Claude Code with its own sign-in. Its telemetry and error reporting are turned off unless you allow telemetry below.",
    claudeEnvNote: "CLAUDE_CONFIG_DIR sets another folder for Claude Code's sign-in and settings.",
    toolsAndRules: "Tools and rules",
    toolsAndRulesHint:
      "Claude Code's own tools, or Flixa's tools on your Claude Code sign-in. Flixa's may put your Claude account at risk.",
    harnessClaudeCode: "Claude Code's",
    harnessFlixa: "Flixa's",
    harnessWarningTitle: "Use Flixa's tools with Claude Code?",
    harnessConfirm: "Use Flixa's tools",
    harnessWarningAccount:
      "Your Claude account may be restricted or suspended. Anthropic does not let other apps use Claude subscription sign-ins for their own agents, and may enforce this without notice.",
    harnessWarningApproval:
      "Flixa App is not approved by Anthropic for this. To avoid the risk, add an Anthropic API key under Providers instead.",
    allowClaudeTelemetry: "Allow Claude Code telemetry",
    allowClaudeTelemetryHint:
      "For every Claude Code provider. On, Claude Code may send usage data to Anthropic and lists older models too. Flixa App itself collects nothing.",
    claudeUsageNotice:
      "Plan usage is read from Anthropic by a Claude Code that runs with fewer limits on its traffic.",
    learnMore: "Learn more",
  },
  ja: {
    pathPlaceholder: "{program} のパス (空欄 = 自動検出)",
    waitingForBrowser: "ブラウザーでの操作を待っています…",
    envTitle: "環境変数",
    envHint:
      "1 行に 1 つ、NAME=value の形式で書きます。キーチェーンで暗号化されます。保存すると、実行中のセッションは終了します。",
    envHintNote: "{hint}{note}",
    codexDescription:
      "OpenAI の Codex CLI を、ChatGPT プランまたは OpenAI API キーで実行します。Codex の分析とフィードバック送信はオフになります。",
    signOutCodex: "Codex からサインアウト",
    signInChatGpt: "ChatGPT でサインイン",
    codexEnvNote: "CODEX_HOME で、Codex のサインインと設定のフォルダーを変えられます。",
    antigravityDescription:
      "Google Antigravity (agy acp) を、Google アカウントまたは Gemini API キーで実行します。テレメトリはオフになります。",
    antigravityWarning:
      "Antigravity のサインインを Google 製以外のソフトウェアで使うと、Google アカウントが停止される場合があり、Flixa App はその扱いを保証できません。Gemini API キー (下の GEMINI_API_KEY) なら Google アカウントを使いません。",
    signInGoogle: "Google でサインイン",
    antigravityEnvNote:
      "GEMINI_API_KEY で、Google アカウントの代わりに Gemini API キーでサインインします。",
    opencodeDescription:
      "OpenCode (opencode acp) を、OpenCode で設定したプロバイダーで実行します。",
    opencodeEnvNote: "OpenCode は環境変数からもプロバイダーの API キーを読み取ります。",
    grokDescription:
      "xAI の Grok Build (grok agent stdio) を、Grok アカウントまたは xAI API キーで実行します。分析とクラッシュレポートはオフになります。",
    grokEnvNote: "XAI_API_KEY で、Grok アカウントの代わりに xAI API キーでサインインします。",
    signInGrok: "Grok でサインイン",
    piDescription:
      "Pi を pi-acp 経由で、Pi で設定したプロバイダーで実行します。Pi は確認なしでツールを実行するため、承認モードは適用されません。インストール通知とバージョン確認はオフになります。",
    piEnvNote: "Pi が PATH にない場合は、PI_ACP_PI_COMMAND で場所を指定します。",
    claudeDescription:
      "Claude Code を、Claude Code 自身のサインインで実行します。下で許可しない限り、テレメトリとエラーレポートはオフになります。",
    claudeEnvNote:
      "CLAUDE_CONFIG_DIR で、Claude Code のサインインと設定のフォルダーを変えられます。",
    toolsAndRules: "ツールとルール",
    toolsAndRulesHint:
      "Claude Code 自身のツールか、Claude Code のサインインで Flixa のツールを使うかを選びます。Flixa のツールは Claude アカウントにリスクがあります。",
    harnessClaudeCode: "Claude Code",
    harnessFlixa: "Flixa",
    harnessWarningTitle: "Claude Code で Flixa のツールを使いますか?",
    harnessConfirm: "Flixa のツールを使う",
    harnessWarningAccount:
      "Claude アカウントが制限・停止される可能性があります。Anthropic は、ほかのアプリが自前のエージェントに Claude サブスクリプションのサインインを使うことを認めておらず、予告なく対応する場合があります。",
    harnessWarningApproval:
      "Flixa App はこれについて Anthropic の承認を得ていません。リスクを避けるには、「プロバイダー」で Anthropic API キーを追加してください。",
    allowClaudeTelemetry: "Claude Code のテレメトリを許可",
    allowClaudeTelemetryHint:
      "すべての Claude Code プロバイダーに共通です。オンにすると、Claude Code が利用データを Anthropic に送信することがあり、古いモデルも表示されます。Flixa App 自体は何も収集しません。",
    claudeUsageNotice:
      "プラン使用量は、通信の制限をゆるめた Claude Code が Anthropic から読み込みます。",
    learnMore: "詳しく見る",
  },
});

export type SettingsAgentsMessageKey = keyof typeof settingsAgentsMessages.en;
