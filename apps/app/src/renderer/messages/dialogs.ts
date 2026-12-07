import { defineMessages } from "../../shared/i18n";

/**
 * The confirm and rewind dialogs and the command palette (`components/ConfirmDialog.tsx`,
 * `RewindDialog.tsx`, `CommandPalette.tsx`). The context menu (`ContextMenu.tsx`) has no
 * text of its own: its items come from what opens it.
 */
export const dialogMessages = defineMessages({
  en: {
    cancel: "Cancel",
    commandPalette: "Command palette",
    searchPlaceholder: "Search threads and commands…",
    searchLabel: "Search threads and commands",
    noMatches: "No matches.",
    rewindTitle: "Rewind to this message?",
    imagesOnly: "(Images only)",
    rewindRemoves_one:
      "This message and everything after it ({count} message) are removed from the thread. This cannot be undone. The message's text goes back into the box, so you can change it and send it again.",
    rewindRemoves_other:
      "This message and everything after it ({count} messages) are removed from the thread. This cannot be undone. The message's text goes back into the box, so you can change it and send it again.",
    newSessionWithConversation:
      "{provider} cannot go back inside its own session, so the next message starts a new one and brings the remaining conversation along as text. Its earlier tool calls and their results are not carried over.",
    newSessionWithoutConversation:
      "{provider} cannot go back inside its own session, so the next message starts a new one that knows nothing of this thread. The remaining messages stay here for you to read; say what it needs to know in your next message.",
    restoreFiles: "Also put the project's files back to how they were before this message",
    restoreFilesDetail:
      "Every change since then is reverted, your own edits included; files ignored by git are left alone. You can undo this part afterwards.",
    noSnapshot:
      "The project's files are left as they are: there is no snapshot from before this message.",
    rewindAndRestore: "Rewind and restore files",
    rewind: "Rewind",
  },
  ja: {
    cancel: "キャンセル",
    commandPalette: "コマンドパレット",
    searchPlaceholder: "スレッドとコマンドを検索…",
    searchLabel: "スレッドとコマンドを検索",
    noMatches: "一致する項目はありません。",
    rewindTitle: "このメッセージまで巻き戻しますか?",
    imagesOnly: "(画像のみ)",
    rewindRemoves_one:
      "このメッセージ以降の {count} 件のメッセージがスレッドから削除されます。この操作は取り消せません。メッセージの本文は入力欄に戻るので、書き直して送信できます。",
    rewindRemoves_other:
      "このメッセージ以降の {count} 件のメッセージがスレッドから削除されます。この操作は取り消せません。メッセージの本文は入力欄に戻るので、書き直して送信できます。",
    newSessionWithConversation:
      "{provider} は同じセッションの中では過去に戻れないため、次のメッセージから新しいセッションが始まり、残りの会話はテキストとして引き継がれます。以前のツール呼び出しとその結果は引き継がれません。",
    newSessionWithoutConversation:
      "{provider} は同じセッションの中では過去に戻れないため、次のメッセージから新しいセッションが始まります。新しいセッションにこのスレッドの内容は引き継がれません。残りのメッセージはここで読めるので、必要なことは次のメッセージで伝えてください。",
    restoreFiles: "プロジェクトのファイルもこのメッセージの前の状態に戻す",
    restoreFilesDetail:
      "それ以降の変更は、自分で編集した分も含めてすべて元に戻ります。git が無視するファイルは変わりません。ファイルの復元は後から取り消せます。",
    noSnapshot:
      "このメッセージより前のスナップショットがないため、プロジェクトのファイルは今のまま変わりません。",
    rewindAndRestore: "巻き戻してファイルを復元",
    rewind: "巻き戻す",
  },
});
