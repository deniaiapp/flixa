import { defineMessages } from "../../shared/i18n";

/**
 * The window itself (`App.tsx`): the start screen, the command palette's items, the
 * dialogs that ask before a thread or a project goes, and the error notice. Texts the
 * sidebar shows too are in `sidebar.ts`.
 */
export const appMessages = defineMessages({
  en: {
    welcome: "Welcome to Flixa App",
    pickUp: "Pick up where you left off",
    tagline:
      "An open-source home for coding agents: Flixa, Codex, Claude Code, ACP agents, and your own API keys. No telemetry.",
    addProjectFolder: "Add a project folder",
    addAnotherProject: "Add another project",
    dismiss: "Dismiss",
    groupActions: "Actions",
    groupThreads: "Threads",
    groupArchivedThreads: "Archived threads",
    addFoldersTo: "Add folders to {name}",
    openProjectInEditor: "Open project in editor",
    renameProject: "Rename {name}",
    closeSplit: "Close the pane to the side",
    threadToTheSide: "{title}, to the side",
    keywordsNoProject: "chat scratch",
    keywordsAddFolders: "multiple directories workspace",
    keywordsOpenProject: "file manager explorer finder vscode cursor zed",
    keywordsTerminalPanel: "shell console powershell command prompt bash zsh panel",
    keywordsNewTerminal: "shell console powershell command prompt bash zsh tab",
    keywordsSystemTerminal: "shell console external window",
    keywordsRenameProject: "project name",
    keywordsChanges: "git diff commit branch",
    keywordsSettings: "preferences providers api keys theme",
    deleteThreadTitle: "Delete “{title}”?",
    dontAskAgain: "Don't ask again",
    deleteThreadBody:
      "The thread's messages are deleted. This cannot be undone. Files in the project are not touched.",
    deleteRunningThreadBody:
      "The thread is still running. It is stopped, and its messages are deleted. This cannot be undone. Files in the project are not touched.",
    deleteWorktreeThreadBody:
      "The thread's messages are deleted. This cannot be undone. Its worktree folder is deleted too, with every change in it that is not committed. The branch and its commits stay in the repository.",
    deleteRunningWorktreeThreadBody:
      "The thread is still running. It is stopped, and its messages are deleted. This cannot be undone. Its worktree folder is deleted too, with every change in it that is not committed. The branch and its commits stay in the repository.",
    removeProjectTitle: "Remove {name}?",
    removeProjectBody:
      "The project and all of its threads are removed from Flixa App. This cannot be undone. Files on disk are not touched.",
  },
  ja: {
    welcome: "Flixa App へようこそ",
    pickUp: "続きから始めましょう",
    tagline:
      "コーディングエージェントのためのオープンソースアプリです。Flixa、Codex、Claude Code、ACP エージェント、自分の API キーを使えます。テレメトリはありません。",
    addProjectFolder: "プロジェクトフォルダーを追加",
    addAnotherProject: "別のプロジェクトを追加",
    dismiss: "閉じる",
    groupActions: "アクション",
    groupThreads: "スレッド",
    groupArchivedThreads: "アーカイブ済みのスレッド",
    addFoldersTo: "{name} にフォルダーを追加",
    openProjectInEditor: "プロジェクトをエディターで開く",
    renameProject: "{name} の名前を変更",
    closeSplit: "横のペインを閉じる",
    threadToTheSide: "{title} (横のペイン)",
    keywordsNoProject: "chat scratch チャット スクラッチ 下書き",
    keywordsAddFolders: "multiple directories workspace 複数 ディレクトリ ワークスペース",
    keywordsOpenProject:
      "file manager explorer finder vscode cursor zed ファイルマネージャー エクスプローラー ファインダー",
    keywordsTerminalPanel:
      "shell console powershell command prompt bash zsh panel シェル コンソール コマンドプロンプト パネル",
    keywordsNewTerminal:
      "shell console powershell command prompt bash zsh tab シェル コンソール コマンドプロンプト タブ",
    keywordsSystemTerminal: "shell console external window シェル コンソール 外部 ウィンドウ",
    keywordsRenameProject: "project name プロジェクト 名前 リネーム",
    keywordsChanges: "git diff commit branch 差分 コミット ブランチ",
    keywordsSettings: "preferences providers api keys theme 環境設定 プロバイダー API キー テーマ",
    deleteThreadTitle: "「{title}」を削除しますか?",
    dontAskAgain: "今後は確認しない",
    deleteThreadBody:
      "スレッドのメッセージが削除されます。この操作は取り消せません。プロジェクトのファイルは変更されません。",
    deleteRunningThreadBody:
      "このスレッドはまだ実行中です。実行を停止し、メッセージを削除します。この操作は取り消せません。プロジェクトのファイルは変更されません。",
    deleteWorktreeThreadBody:
      "スレッドのメッセージが削除されます。この操作は取り消せません。ワークツリーのフォルダーも削除され、その中のコミットされていない変更はすべて失われます。ブランチとそのコミットはリポジトリに残ります。",
    deleteRunningWorktreeThreadBody:
      "このスレッドはまだ実行中です。実行を停止し、メッセージを削除します。この操作は取り消せません。ワークツリーのフォルダーも削除され、その中のコミットされていない変更はすべて失われます。ブランチとそのコミットはリポジトリに残ります。",
    removeProjectTitle: "{name} を削除しますか?",
    removeProjectBody:
      "プロジェクトとそのすべてのスレッドが Flixa App から削除されます。この操作は取り消せません。ディスク上のファイルは変更されません。",
  },
});
