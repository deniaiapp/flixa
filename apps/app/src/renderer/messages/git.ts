import { defineMessages } from "../../shared/i18n";

/**
 * The git controls of the top bar (`components/GitControls.tsx`). The pull requests'
 * button uses the texts of the changes panel (`diff.ts`).
 */
export const gitMessages = defineMessages({
  en: {
    branch: "Branch",
    detachedHead: "Detached HEAD",
    showChanges: "Show changes",
    hideChanges: "Hide changes",
  },
  ja: {
    branch: "ブランチ",
    detachedHead: "切り離された HEAD",
    showChanges: "変更を表示",
    hideChanges: "変更を隠す",
  },
});
