import { defineMessages } from "../../shared/i18n";

/**
 * The window's frame: the top bar and the border between two panes (`components/TopBar.tsx`,
 * `SplitHandle.tsx`), and the app's own slash commands (`lib/slash-commands.ts`). The
 * tooltip layer (`Tooltip.tsx`) has no text of its own: it shows what `data-tooltip` says.
 */
export const chromeMessages = defineMessages({
  en: {
    showSidebar: "Show sidebar",
    hideSidebar: "Hide sidebar",
    splitWidth: "Width of the pane to the side",
    splitHint: "Drag to resize; double-click for equal widths",
    slashNew: "Start a new thread",
    slashTerminal: "Show or hide the terminal",
    slashDiff: "Show or hide the changes",
    slashOpen: "Open the project in the editor",
    slashSearch: "Search threads and commands",
    slashSettings: "Open Settings",
  },
  ja: {
    showSidebar: "サイドバーを表示",
    hideSidebar: "サイドバーを隠す",
    splitWidth: "横のペインの幅",
    splitHint: "ドラッグで幅を変更、ダブルクリックで等幅に戻す",
    slashNew: "新しいスレッドを開始",
    slashTerminal: "ターミナルの表示を切り替え",
    slashDiff: "変更の表示を切り替え",
    slashOpen: "プロジェクトをエディターで開く",
    slashSearch: "スレッドとコマンドを検索",
    slashSettings: "設定を開く",
  },
});
