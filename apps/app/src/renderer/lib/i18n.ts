import {
  createElement,
  Fragment,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  resolveLocale,
  splitMessage,
  translate,
  translatePlural,
  type Language,
  type Locale,
  type MessageParams,
  type Messages,
  type PluralKey,
} from "../../shared/i18n";

/**
 * The language the window shows. `App` sets it from the settings (`useAppLocale`);
 * components read it through `useMessages`, and code outside of React (formatting a time,
 * naming a key) through `messagesFor`.
 */
let current: Locale = "en";
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The language for a setting, by what the browser says the system prefers. */
export function localeFor(language: Language | undefined): Locale {
  return resolveLocale(language ?? "system", navigator.languages ?? [navigator.language]);
}

/**
 * Make `language` the window's language. Called by the component at the top of the tree,
 * before it draws anything: what it renders below reads the new language in the same
 * pass, and components that pass skipped hear of it right after.
 */
export function useAppLocale(language: Language | undefined): Locale {
  const locale = localeFor(language);
  if (current !== locale) {
    current = locale;
    document.documentElement.lang = locale;
  }
  useEffect(() => {
    for (const listener of listeners) {
      listener();
    }
  }, [locale]);
  return locale;
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale);
}

/** Looks messages of one set up in the language in use. */
export interface Translator<K extends string> {
  /** The message, with its `{name}` placeholders filled in. */
  (key: K, params?: MessageParams): string;
  /** `<key>_one` or `<key>_other` by `count`, which also fills `{count}`. */
  plural(key: PluralKey<K>, count: number, params?: MessageParams): string;
  /** The message with elements for its placeholders: `rich("by", { name: <b>…</b> })`. */
  rich(key: K, values: Readonly<Record<string, ReactNode>>): ReactNode;
  locale: Locale;
}

function translator<K extends string>(messages: Messages<K>, locale: Locale): Translator<K> {
  const t = ((key: K, params?: MessageParams) =>
    translate(messages, locale, key, params)) as Translator<K>;
  t.plural = (key, count, params) => translatePlural(messages, locale, key, count, params);
  t.rich = (key, values) =>
    splitMessage(translate(messages, locale, key), values).map((part, index) =>
      createElement(Fragment, { key: index }, part),
    );
  t.locale = locale;
  return t;
}

/** A component's messages in the window's language. */
export function useMessages<K extends string>(messages: Messages<K>): Translator<K> {
  const locale = useLocale();
  return useMemo(() => translator(messages, locale), [messages, locale]);
}

/** Messages outside of a component, in the language the window shows now. */
export function messagesFor<K extends string>(messages: Messages<K>): Translator<K> {
  return translator(messages, current);
}
