import { defineMessages } from "../../shared/i18n";
import type { BindingProblem, KeyActionId } from "../../shared/keybindings";

/**
 * What each keyboard action is called, by its id. The English texts are the `label`s of
 * `KEY_ACTIONS` (`shared/keybindings.ts`); change them together.
 */
export const keyActionMessages = defineMessages<KeyActionId>({
  en: {
    newThread: "New thread",
    commandPalette: "Search threads and commands",
    toggleSidebar: "Show or hide the sidebar",
    toggleDiff: "Show or hide the changes panel",
    openProject: "Open the project in the editor",
    toggleTerminal: "Show or hide the terminal",
    openTerminal: "Open the system's terminal in the project",
    openSettings: "Open Settings",
    previousThread: "Go to the previous thread",
    nextThread: "Go to the next thread",
  },
  ja: {
    newThread: "新しいスレッド",
    commandPalette: "スレッドとコマンドを検索",
    toggleSidebar: "サイドバーの表示を切り替え",
    toggleDiff: "変更パネルの表示を切り替え",
    openProject: "プロジェクトをエディターで開く",
    toggleTerminal: "ターミナルの表示を切り替え",
    openTerminal: "システムのターミナルでプロジェクトを開く",
    openSettings: "設定を開く",
    previousThread: "前のスレッドに移動",
    nextThread: "次のスレッドに移動",
  },
});

/**
 * Why a key combination cannot be a shortcut, by `bindingProblemKind`. The English texts
 * are those of `bindingProblem` (`shared/keybindings.ts`); change them together.
 */
export const bindingProblemMessages = defineMessages<BindingProblem>({
  en: {
    notCombination: "That is not a key combination.",
    editsText: "That combination edits text (copy, paste, undo, select all).",
    needsModifier: "Add Ctrl, Command, or Alt, so it does not fire while you type.",
    movesAround: "That key moves around the app.",
  },
  ja: {
    notCombination: "キーの組み合わせとして使えません。",
    editsText:
      "この組み合わせはテキスト編集 (コピー、貼り付け、元に戻す、すべて選択) で使われます。",
    needsModifier: "入力中に実行されないように、Ctrl、Command、Alt のいずれかを加えてください。",
    movesAround: "このキーはアプリ内の移動に使われます。",
  },
});

/** The keyboard settings panel (`components/KeybindingsPanel.tsx`). */
export const keyboardMessages = defineMessages({
  en: {
    title: "Keyboard shortcuts",
    resetAll: "Reset all",
    intro:
      "Click a shortcut, then press the keys you want. A shortcut needs Ctrl or Alt (or is a function key). Esc cancels.",
    introMac:
      "Click a shortcut, then press the keys you want. A shortcut needs ⌘, ⌃, or ⌥ (or is a function key). Esc cancels.",
    moved: "{keys} was the shortcut of “{action}”, which now has none.",
    backTo: "Back to {keys}",
    reset: "Reset",
    pressNewShortcut: "Press the new shortcut for {action}",
    changeShortcut: "{action}: {keys}. Change",
    changeNoShortcut: "{action}: no shortcut. Change",
    pressKeys: "Press keys…",
    notSet: "Not set",
    removeShortcutOf: "Remove the shortcut of {action}",
    removeShortcut: "Remove shortcut",
  },
  ja: {
    title: "キーボードショートカット",
    resetAll: "すべてリセット",
    intro:
      "ショートカットをクリックして、割り当てたいキーを押してください。ショートカットには Ctrl か Alt が必要です (ファンクションキーは単独で使えます)。Esc でキャンセルします。",
    introMac:
      "ショートカットをクリックして、割り当てたいキーを押してください。ショートカットには ⌘、⌃、⌥ のいずれかが必要です (ファンクションキーは単独で使えます)。Esc でキャンセルします。",
    moved:
      "{keys} は「{action}」に割り当てられていたため、そちらのショートカットはなくなりました。",
    backTo: "{keys} に戻す",
    reset: "リセット",
    pressNewShortcut: "「{action}」の新しいショートカットを押してください",
    changeShortcut: "{action}: {keys}。変更",
    changeNoShortcut: "{action}: ショートカットなし。変更",
    pressKeys: "キーを押してください…",
    notSet: "未設定",
    removeShortcutOf: "「{action}」のショートカットを削除",
    removeShortcut: "ショートカットを削除",
  },
});
