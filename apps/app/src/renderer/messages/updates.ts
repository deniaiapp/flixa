import { defineMessages } from "../../shared/i18n";

/** Settings → Updates (`components/UpdatesPanel.tsx`) and the sidebar's `UpdateIndicator.tsx`. */
export const updatesMessages = defineMessages({
  en: {
    checkForUpdates: "Check for updates",
    checking: "Checking…",
    lastChecked: "Last checked {time}",

    appDescription: "You have version {version}. A check asks GitHub for the list of releases.",
    newestVersion: "You have the newest version.",
    versionAvailable: "Version {version} is available.",
    versionAvailableReleased: "Version {version} is available (released {date}).",
    installAndRestart: "Install and restart",
    openReleasePage: "Open the release page",
    installHint: "Downloads the installer from GitHub, checks it, and restarts the app.",
    installByHand: "This copy of the app can't replace itself. Install the release by hand.",
    downloading: "Downloading… {percent}%",
    installing: "Installing. The app will restart.",
    appBusy:
      "A thread or an agent's update is running, and a restart would end it. Try again when it is done.",
    autoCheckApp: "Check for app updates automatically",
    autoCheckAppHint:
      "Asks GitHub when the app starts and once a day. Nothing is installed without your click.",

    agents: "Coding agents",
    agentsDescription:
      "The agents installed on this computer. An update runs the command shown under the agent's name.",
    lookingForAgents: "Looking for installed agents…",
    noAgents: "No coding agent was found on this computer.",
    unknownVersion: "Unknown version",
    updateTo: "Update to {version}",
    update: "Update",
    updating: "Updating…",
    upToDate: "Up to date",
    latestUnknown: "Couldn't look up the newest version",
    updateByHand: "Update it the way you installed it",
    agentBusy: "A thread that uses {agent} is running. Try again when it is done.",
    agentUnchanged:
      "The update finished, but the version is the same. The package manager may be holding back a recent release.",
    updateAll: "Update all",
    autoCheckAgents: "Check for agent updates automatically",
    autoCheckAgentsHint:
      "Asks the npm registry, Google and xAI for the newest versions when the app starts and once a day. Nothing is installed without your click.",

    indicatorApp: "Version {version} is available",
    indicatorAgents_one: "{count} agent update",
    indicatorAgents_other: "{count} agent updates",
    openUpdates: "Open Updates in Settings",
  },
  ja: {
    checkForUpdates: "アップデートを確認",
    checking: "確認しています…",
    lastChecked: "最終確認: {time}",

    appDescription:
      "現在のバージョンは {version} です。確認すると、GitHub にリリースの一覧を問い合わせます。",
    newestVersion: "最新バージョンです。",
    versionAvailable: "バージョン {version} が利用できます。",
    versionAvailableReleased: "バージョン {version} が利用できます ({date} リリース)。",
    installAndRestart: "インストールして再起動",
    openReleasePage: "リリースページを開く",
    installHint: "GitHub からインストーラーをダウンロードし、検証してからアプリを再起動します。",
    installByHand:
      "このアプリは自身を置き換えられない場所にあります。リリースを手動でインストールしてください。",
    downloading: "ダウンロードしています… {percent}%",
    installing: "インストールしています。アプリは自動で再起動します。",
    appBusy:
      "スレッドかエージェントの更新が実行中で、再起動すると中断されます。完了してからもう一度お試しください。",
    autoCheckApp: "アプリのアップデートを自動で確認",
    autoCheckAppHint:
      "起動時と 1 日 1 回、GitHub に問い合わせます。クリックするまでインストールはしません。",

    agents: "コーディングエージェント",
    agentsDescription:
      "このコンピューターにインストールされているエージェントです。更新すると、名前の下のコマンドを実行します。",
    lookingForAgents: "インストール済みのエージェントを探しています…",
    noAgents: "このコンピューターにコーディングエージェントは見つかりませんでした。",
    unknownVersion: "バージョン不明",
    updateTo: "{version} に更新",
    update: "更新",
    updating: "更新しています…",
    upToDate: "最新です",
    latestUnknown: "最新バージョンを確認できませんでした",
    updateByHand: "インストールしたときの方法で更新してください",
    agentBusy: "{agent} を使うスレッドが実行中です。完了してからもう一度お試しください。",
    agentUnchanged:
      "更新は完了しましたが、バージョンは変わっていません。パッケージマネージャーが公開直後のリリースを保留している可能性があります。",
    updateAll: "すべて更新",
    autoCheckAgents: "エージェントのアップデートを自動で確認",
    autoCheckAgentsHint:
      "起動時と 1 日 1 回、npm レジストリ、Google、xAI に最新バージョンを問い合わせます。クリックするまでインストールはしません。",

    indicatorApp: "バージョン {version} が利用できます",
    indicatorAgents_one: "エージェントの更新 {count} 件",
    indicatorAgents_other: "エージェントの更新 {count} 件",
    openUpdates: "設定のアップデートを開く",
  },
});
