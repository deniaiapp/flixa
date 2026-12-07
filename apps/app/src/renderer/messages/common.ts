import { defineMessages } from "../../shared/i18n";

/**
 * Small pieces many views share: the copy button (`components/CopyButton.tsx`), ages and
 * durations (`lib/time.ts`), and what a run is doing (`lib/run-status.ts`).
 */
export const commonMessages = defineMessages({
  en: {
    copy: "Copy",
    copied: "Copied",
    ageNow: "now",
    ageMinutes: "{count}m",
    ageHours: "{count}h",
    ageDays: "{count}d",
    elapsedSeconds: "{seconds}s",
    elapsedMinutes: "{minutes}m {seconds}s",
    elapsedHours: "{hours}h {minutes}m",
    working: "Working…",
    thinking: "Thinking…",
    writing: "Writing…",
    compacting: "Compacting the conversation…",
    waitingForApproval: "Waiting for your approval…",
    runningTool: "Running {name}…",
  },
  ja: {
    copy: "コピー",
    copied: "コピーしました",
    ageNow: "今",
    ageMinutes: "{count}分前",
    ageHours: "{count}時間前",
    ageDays: "{count}日前",
    elapsedSeconds: "{seconds}秒",
    elapsedMinutes: "{minutes}分{seconds}秒",
    elapsedHours: "{hours}時間{minutes}分",
    working: "作業中…",
    thinking: "考え中…",
    writing: "回答を作成中…",
    compacting: "会話を圧縮中…",
    waitingForApproval: "承認を待っています…",
    runningTool: "{name} を実行中…",
  },
});
