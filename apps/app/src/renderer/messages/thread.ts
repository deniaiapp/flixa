import { defineMessages } from "../../shared/i18n";

/**
 * An open thread (`components/ThreadView.tsx`): its top bar, and what stands above the
 * message box (notices, background tasks, queued messages).
 */
export const threadMessages = defineMessages({
  en: {
    closePane: "Close this pane",
    renameHint: "Double-click to rename",
    rename: "Rename",
    threadTitle: "Thread title",
    projectRemoved: "Project removed",
    noProject: "No project",
    worktree: "Worktree",
    worktreeHint:
      "This thread works in a worktree of its own, on a branch made for it ({branch}). The project folder is not touched.\n{path}",
    worktreeHintFrom:
      "This thread works in a worktree of its own, on a branch made for it ({branch}, from {base}). The project folder is not touched.\n{path}",
    sendToStart: "Send a message to start.",
    continuingWithConversation:
      "Continuing with {provider}. It gets this conversation as text, without the tool calls made so far or attached images.",
    continuingNewSession:
      "Continuing with {provider}. It starts a new session and gets none of this conversation: say what it needs to know in your next message.",
    dismiss: "Dismiss",
    filesAlreadyMatched: "The project's files already matched that point.",
    filesRestored_one: "Put {count} file back to how it was before the message.",
    filesRestored_other: "Put {count} files back to how they were before the message.",
    undo: "Undo",
    backgroundTasks: "Background tasks",
    backgroundCommand: "Background command",
    backgroundAgent: "Background agent",
    backgroundTask: "Background task",
    stopBackgroundTask: "Stop background task",
    queuedMessages: "Queued messages",
    images_one: "{count} image",
    images_other: "{count} images",
    moreImages_one: "+{count} image",
    moreImages_other: "+{count} images",
    sending: "Sending…",
    queued: "Queued",
    waiting: "Waiting",
    sendNow: "Send now",
    sendNowIntoTurn: "Send now, into this turn",
    sendNowHint: "Send now: the agent reads it after its current step",
    removeFromQueue: "Remove from queue",
    queueFollowUp: "Queue a follow-up…",
    askFollowUp: "Ask for a follow-up…",
    imageTitle: "Image",
  },
  ja: {
    closePane: "このペインを閉じる",
    renameHint: "ダブルクリックで名前を変更",
    rename: "名前を変更",
    threadTitle: "スレッドのタイトル",
    projectRemoved: "削除されたプロジェクト",
    noProject: "プロジェクトなし",
    worktree: "ワークツリー",
    worktreeHint:
      "このスレッドは専用のワークツリーで、このスレッド用に作成したブランチ ({branch}) を使って作業します。プロジェクトのフォルダーは変更されません。\n{path}",
    worktreeHintFrom:
      "このスレッドは専用のワークツリーで、このスレッド用に {base} から作成したブランチ ({branch}) を使って作業します。プロジェクトのフォルダーは変更されません。\n{path}",
    sendToStart: "メッセージを送信すると始まります。",
    continuingWithConversation:
      "{provider} で続けます。この会話はテキストとして渡されますが、これまでのツール呼び出しと添付画像は含まれません。",
    continuingNewSession:
      "{provider} で続けます。新しいセッションが始まり、この会話は一切引き継がれません。必要なことは次のメッセージで伝えてください。",
    dismiss: "閉じる",
    filesAlreadyMatched: "プロジェクトのファイルは、すでにその時点と同じ状態でした。",
    filesRestored_one: "{count} 個のファイルを、メッセージの前の状態に戻しました。",
    filesRestored_other: "{count} 個のファイルを、メッセージの前の状態に戻しました。",
    undo: "取り消す",
    backgroundTasks: "バックグラウンドタスク",
    backgroundCommand: "バックグラウンドコマンド",
    backgroundAgent: "バックグラウンドエージェント",
    backgroundTask: "バックグラウンドタスク",
    stopBackgroundTask: "バックグラウンドタスクを停止",
    queuedMessages: "キューにあるメッセージ",
    images_one: "画像 {count} 枚",
    images_other: "画像 {count} 枚",
    moreImages_one: "+画像 {count} 枚",
    moreImages_other: "+画像 {count} 枚",
    sending: "送信中…",
    queued: "キューに追加済み",
    waiting: "待機中",
    sendNow: "今すぐ送信",
    sendNowIntoTurn: "今すぐ送信 (このターンに追加)",
    sendNowHint: "今すぐ送信: エージェントは現在のステップを終えてから読みます",
    removeFromQueue: "キューから削除",
    queueFollowUp: "続きの依頼をキューに追加…",
    askFollowUp: "続きを依頼…",
    imageTitle: "画像",
  },
});
