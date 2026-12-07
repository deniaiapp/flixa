/**
 * The app's languages and how a message is looked up. No library: a message is a string
 * with `{name}` placeholders, kept per language beside the code that shows it.
 *
 * English is the source. A set of messages is made with `defineMessages`, whose type has
 * every language carry every key, so a text added in one language and not the other does
 * not compile.
 */

export type Locale = "en" | "ja";

export const LOCALES: readonly Locale[] = ["en", "ja"];

/** What each language calls itself, for the menu that picks one. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  en: "English",
  ja: "日本語",
};

/** The language setting: one of the app's, or the system's when the app has it. */
export type Language = "system" | Locale;

export const LANGUAGES: readonly Language[] = ["system", ...LOCALES];

export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.includes(value as Language);
}

/**
 * The language the app shows: the one set, or the first of the system's preferred
 * languages (BCP 47 tags such as `ja-JP`) that the app has. English when it has none.
 */
export function resolveLocale(language: Language, systemLanguages: readonly string[]): Locale {
  if (language !== "system") {
    return language;
  }
  for (const tag of systemLanguages) {
    const primary = tag.toLowerCase().split(/[-_]/)[0];
    const match = LOCALES.find((locale) => locale === primary);
    if (match) {
      return match;
    }
  }
  return "en";
}

/** Values for a message's placeholders. */
export type MessageParams = Readonly<Record<string, string | number>>;

/** The same keys in every language. */
export type Messages<K extends string> = Readonly<Record<Locale, Readonly<Record<K, string>>>>;

/**
 * A set of messages. Keys that end in `_one` and `_other` are the two forms of a text
 * with a count (`translatePlural`); a language that makes no difference gives both alike.
 */
export function defineMessages<K extends string>(messages: Messages<K>): Messages<K> {
  return messages;
}

/** `template` with each `{name}` replaced by its value; an unknown name stays as written. */
export function formatMessage(template: string, params?: MessageParams): string {
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in params ? String(params[name]) : placeholder,
  );
}

/**
 * `template` cut at its placeholders: the text between them, and for each `{name}` the
 * value given for it. For messages whose values are not text (a link, a styled name).
 */
export function splitMessage<T>(
  template: string,
  values: Readonly<Record<string, T>>,
): Array<string | T> {
  const parts: Array<string | T> = [];
  let last = 0;
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    const name = match[1] ?? "";
    if (!(name in values)) {
      continue;
    }
    if (match.index > last) {
      parts.push(template.slice(last, match.index));
    }
    parts.push(values[name] as T);
    last = match.index + match[0].length;
  }
  if (last < template.length) {
    parts.push(template.slice(last));
  }
  return parts;
}

export function translate<K extends string>(
  messages: Messages<K>,
  locale: Locale,
  key: K,
  params?: MessageParams,
): string {
  return formatMessage(messages[locale][key] ?? messages.en[key] ?? key, params);
}

/** The base names of the keys that come as `<base>_one` and `<base>_other`. */
export type PluralKey<K extends string, All extends string = K> = K extends `${infer Base}_one`
  ? `${Base}_other` extends All
    ? Base
    : never
  : never;

/**
 * A text with a count: `<key>_one` for exactly one, `<key>_other` for the rest. `{count}`
 * is the count unless `params` gives another value for it.
 */
export function translatePlural<K extends string>(
  messages: Messages<K>,
  locale: Locale,
  key: PluralKey<K>,
  count: number,
  params?: MessageParams,
): string {
  const form = `${key}_${count === 1 ? "one" : "other"}` as K;
  return translate(messages, locale, form, { count, ...params });
}
