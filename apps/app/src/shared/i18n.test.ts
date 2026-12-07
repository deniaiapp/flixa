import { describe, expect, it } from "vitest";
import {
  defineMessages,
  formatMessage,
  resolveLocale,
  splitMessage,
  translate,
  translatePlural,
} from "./i18n";

const messages = defineMessages({
  en: {
    hello: "Hello, {name}.",
    files_one: "{count} file",
    files_other: "{count} files",
    by: "Opened by {author} in {repo}",
  },
  ja: {
    hello: "こんにちは、{name} さん。",
    files_one: "{count} 個のファイル",
    files_other: "{count} 個のファイル",
    by: "{repo} で {author} が作成",
  },
});

describe("resolveLocale", () => {
  it("is the language that was set", () => {
    expect(resolveLocale("ja", ["en-US"])).toBe("ja");
    expect(resolveLocale("en", ["ja-JP"])).toBe("en");
  });

  it("follows the system's preferred languages, in their order", () => {
    expect(resolveLocale("system", ["ja-JP", "en-US"])).toBe("ja");
    expect(resolveLocale("system", ["fr-FR", "ja", "en"])).toBe("ja");
    expect(resolveLocale("system", ["JA_jp"])).toBe("ja");
  });

  it("is English when the system has none of the app's languages", () => {
    expect(resolveLocale("system", ["fr-FR", "de"])).toBe("en");
    expect(resolveLocale("system", [])).toBe("en");
  });
});

describe("messages", () => {
  it("fills the placeholders, in each language's own order", () => {
    expect(translate(messages, "en", "hello", { name: "Rai" })).toBe("Hello, Rai.");
    expect(translate(messages, "ja", "by", { author: "rai", repo: "flixa" })).toBe(
      "flixa で rai が作成",
    );
  });

  it("leaves a placeholder without a value as it is written", () => {
    expect(formatMessage("{a} and {b}", { a: 1 })).toBe("1 and {b}");
    expect(formatMessage("{a}")).toBe("{a}");
  });

  it("picks the form for a count", () => {
    expect(translatePlural(messages, "en", "files", 1)).toBe("1 file");
    expect(translatePlural(messages, "en", "files", 0)).toBe("0 files");
    expect(translatePlural(messages, "ja", "files", 3)).toBe("3 個のファイル");
  });

  it("cuts a message at the placeholders that have a value", () => {
    expect(splitMessage("Opened by {author} in {repo}", { author: 1, repo: 2 })).toEqual([
      "Opened by ",
      1,
      " in ",
      2,
    ]);
    expect(splitMessage("{repo} で {author} が作成", { author: 1, repo: 2 })).toEqual([
      2,
      " で ",
      1,
      " が作成",
    ]);
    expect(splitMessage("No {other} here", { author: 1 })).toEqual(["No {other} here"]);
  });
});
