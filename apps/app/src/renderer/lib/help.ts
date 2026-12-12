import type { Locale } from "../../shared/i18n";

/**
 * An article of the help center (support.deniai.app; `apps/support` of the deni-ai
 * repository), in the app's language. The app says a thing in a line and links here for
 * the rest. `path` is the article's, with the heading's id when it has one:
 * `flixa/app/usage#claude-code-plan-usage`.
 */
export function helpUrl(locale: Locale, path: string): string {
  return `https://support.deniai.app/${locale}/${path}`;
}
