import { defineMessages } from "../../shared/i18n";

/** What `parseEnv` (`lib/env.ts`) says about a line it cannot read. */
export const envMessages = defineMessages({
  en: {
    notAssignment: "Line {line}: write it as NAME=value.",
    badName:
      "Line {line}: a name has letters, digits, and underscores, and does not start with a digit.",
    setTwice: "Line {line}: {name} is set twice.",
    valueTooLong: "Line {line}: the value of {name} is too long.",
    tooMany: "At most {max} variables can be set.",
  },
  ja: {
    notAssignment: "{line} 行目: NAME=value の形式で入力してください。",
    badName: "{line} 行目: 名前に使えるのは英数字とアンダースコアで、先頭に数字は使えません。",
    setTwice: "{line} 行目: {name} が 2 回設定されています。",
    valueTooLong: "{line} 行目: {name} の値が長すぎます。",
    tooMany: "設定できる変数は {max} 個までです。",
  },
});
