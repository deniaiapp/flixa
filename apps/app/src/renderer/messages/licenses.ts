import { defineMessages } from "../../shared/i18n";

/**
 * The licenses panel and the button that installs an agent
 * (`components/LicensesPanel.tsx`, `lib/licenses.ts`, `InstallAgent.tsx`).
 */
export const licensesMessages = defineMessages({
  en: {
    ownTerms: "Own terms",
    noLicenseFile:
      "This package does not include a license file. It declares its license as {license}.",
    source: "Source",
    reading: "Reading licenses…",
    openSource:
      "Flixa App is open source. You may use, copy, change, and share it under its license.",
    hideLicense: "Hide the license",
    readLicense: "Read the license",
    thirdParty: "Third-party software",
    packagesShipped: "{count} packages from other authors, with their licenses.",
    showEveryPackage: "Show every package",
    showOnly: "Show only {license}",
    searchPlaceholder: "Search packages…",
    searchLabel: "Search packages",
    shownOfTotal: "{shown} of {total}",
    noPackagesMatch: "No packages match.",
    packages: "Packages",
    notInDevelopment:
      "The package list is made when the app is built, so it is not available in development.",
    chromiumTitle: "Chromium and Electron components",
    chromiumText:
      "Notices of Chromium, Node.js, and other components, in one file that opens in your browser.",
    openNotices: "Open the notices",

    installerFailed: "The installer failed.",
    installerHint:
      "Runs the installer of {agent}'s maker:\n{command}\nIt downloads a few hundred megabytes.",
    installing: "Installing…",
    install: "Install {agent}",
    runsCommand: "Runs {command}",
    installingText: "Downloading and installing. This can take a few minutes.",
  },
  ja: {
    ownTerms: "独自の条件",
    noLicenseFile:
      "このパッケージにライセンスファイルは含まれていません。ライセンスは {license} と宣言されています。",
    source: "ソース",
    reading: "ライセンスを読み込んでいます…",
    openSource:
      "Flixa App はオープンソースです。ライセンスの範囲で、自由に使用、複製、変更、共有できます。",
    hideLicense: "ライセンスを隠す",
    readLicense: "ライセンスを読む",
    thirdParty: "サードパーティのソフトウェア",
    packagesShipped: "ほかの作者によるパッケージ {count} 個と、そのライセンスです。",
    showEveryPackage: "すべてのパッケージを表示",
    showOnly: "{license} のみ表示",
    searchPlaceholder: "パッケージを検索…",
    searchLabel: "パッケージを検索",
    shownOfTotal: "{shown} / {total}",
    noPackagesMatch: "一致するパッケージはありません。",
    packages: "パッケージ",
    notInDevelopment: "パッケージの一覧はビルド時に作られるため、開発中は表示できません。",
    chromiumTitle: "Chromium と Electron のコンポーネント",
    chromiumText:
      "Chromium、Node.js などのライセンス表示です。1 つのファイルとしてブラウザーで開きます。",
    openNotices: "ライセンス表示を開く",

    installerFailed: "インストーラーが失敗しました。",
    installerHint:
      "{agent} の提供元のインストーラーを実行します:\n{command}\n数百 MB をダウンロードします。",
    installing: "インストールしています…",
    install: "{agent} をインストール",
    runsCommand: "{command} を実行します",
    installingText: "ダウンロードしてインストールしています。数分かかることがあります。",
  },
});
