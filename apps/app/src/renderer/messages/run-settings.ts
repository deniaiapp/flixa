import { defineMessages } from "../../shared/i18n";

/**
 * The message box's one menu for the model, reasoning effort, approval mode and where a
 * new thread works (`components/RunSettings.tsx`).
 */
export const runSettingsMessages = defineMessages({
  en: {
    settings: "Model and run settings",
    effort: "Reasoning",
    approval: "Approval",
    workspace: "Work in",
    approvalManualShort: "Always ask",
    approvalSafeShort: "Commands",
    approvalAutoShort: "Auto",
    approvalFullShort: "Full access",
    workspaceProjectShort: "Project folder",
    workspaceWorktreeShort: "New worktree",
    useModelDefault: "Back to the model's default",
    effortLine: "Reasoning effort: {level}",
    approvalLine: "Approval mode: {mode}",
    workspaceLine: "Works in: {place}",
  },
  ja: {
    settings: "モデルと実行の設定",
    effort: "推論",
    approval: "承認",
    workspace: "作業場所",
    approvalManualShort: "毎回確認",
    approvalSafeShort: "コマンド確認",
    approvalAutoShort: "自動",
    approvalFullShort: "フルアクセス",
    workspaceProjectShort: "プロジェクトフォルダー",
    workspaceWorktreeShort: "新しいワークツリー",
    useModelDefault: "モデルのデフォルトに戻す",
    effortLine: "推論の強度: {level}",
    approvalLine: "承認モード: {mode}",
    workspaceLine: "作業場所: {place}",
  },
});
