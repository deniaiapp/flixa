import { defineMessages } from "../../shared/i18n";

/**
 * A new thread before its first message (`components/DraftView.tsx`): the heading, the
 * project's folders, and where the thread works.
 */
export const draftMessages = defineMessages({
  en: {
    changeMainTitle: "Change the main folder?",
    changeMainConfirm: "Change main folder",
    changeMainDetail:
      "Agents start in this folder from now on, and git and @ mentions use it. In this project's existing threads, Codex, Claude Code and ACP agents start a new session there and get the conversation as text (Antigravity starts one without it), and the changes of earlier turns can no longer be shown or restored. No files are touched.",
    newThread: "New thread",
    headingNoProject: "What can I help with?",
    headingProject: "What should we build in {project}?",
    noProjectFolder:
      "No project folder. Files the agent writes go to a scratch folder shared by these threads.",
    folders: "Folders of this project",
    mainFolderHint: "{path}\nThe main folder: agents start here, and git and @ mentions use it.",
    makeMainFolder: "Make main folder",
    moveEarlier: "Move earlier",
    moveLater: "Move later",
    removeFromProject: "Remove from project",
    extraFolderHint:
      "{path}\nAgents may read and change this folder too. Right-click to make it the main folder or move it.",
    removeFolder: "Remove {path} from this project",
    removeFolderHint: "Remove from this project (the folder itself is not touched)",
    addFolderHint: "Let this project's agents work in more folders",
    addFolder: "Add folder",
    providerNotReady: "{provider} is not ready.",
    openSettings: "Open settings",
    describeTask: "Describe a task for {provider}…",
    workspace: "Where the thread works",
    workspaceProject: "Project folder",
    workspaceProjectDetail:
      "The agent works in the project folder, like your editor and your terminal.",
    workspaceWorktree: "New worktree",
    workspaceWorktreeDetail:
      "A copy of the repository on a new branch, for this thread alone: it can run beside other threads without their changes meeting. Files git ignores (installed packages, .env) are not in it.",
  },
  ja: {
    changeMainTitle: "メインフォルダーを変更しますか?",
    changeMainConfirm: "メインフォルダーを変更",
    changeMainDetail:
      "今後、エージェントはこのフォルダーで開始し、git と @ メンションもこのフォルダーを使います。このプロジェクトの既存のスレッドでは、Codex、Claude Code、ACP エージェントはこのフォルダーで新しいセッションを開始し、会話をテキストとして受け取ります (Antigravity は会話を受け取らずに開始します)。また、以前のターンの変更は表示も復元もできなくなります。ファイルは一切変更されません。",
    newThread: "新しいスレッド",
    headingNoProject: "何をお手伝いしましょうか?",
    headingProject: "{project} で何を作りましょうか?",
    noProjectFolder:
      "プロジェクトのフォルダーはありません。エージェントが書き出すファイルは、プロジェクトなしのスレッドが共有する作業用フォルダーに保存されます。",
    folders: "このプロジェクトのフォルダー",
    mainFolderHint:
      "{path}\nメインフォルダー: エージェントはここで開始し、git と @ メンションもここを使います。",
    makeMainFolder: "メインフォルダーにする",
    moveEarlier: "前に移動",
    moveLater: "後ろに移動",
    removeFromProject: "プロジェクトから外す",
    extraFolderHint:
      "{path}\nエージェントはこのフォルダーも読み取り、変更できます。右クリックでメインフォルダーにしたり、順番を変えたりできます。",
    removeFolder: "{path} をこのプロジェクトから外す",
    removeFolderHint: "このプロジェクトから外す (フォルダー自体は変更されません)",
    addFolderHint: "このプロジェクトのエージェントが作業できるフォルダーを増やす",
    addFolder: "フォルダーを追加",
    providerNotReady: "{provider} の準備ができていません。",
    openSettings: "設定を開く",
    describeTask: "{provider} に頼むタスクを入力…",
    workspace: "スレッドの作業場所",
    workspaceProject: "プロジェクトフォルダー",
    workspaceProjectDetail:
      "エージェントは、エディターやターミナルと同じプロジェクトフォルダーで作業します。",
    workspaceWorktree: "新しいワークツリー",
    workspaceWorktreeDetail:
      "このスレッド専用に、新しいブランチでリポジトリのコピーを作成します。変更がほかのスレッドと混ざらないので、並行して実行できます。git が無視するファイル (インストール済みのパッケージや .env) は含まれません。",
  },
});
