import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";

/**
 * How replies are parsed:
 *
 * - GitHub-flavored Markdown: tables, task lists, strikethrough, and bare links.
 * - CJK-friendly emphasis. CommonMark decides whether `**` opens or closes by the
 *   characters around it, a rule made for languages with spaces between words. Without
 *   this, `**利用倍率（usage tier）**です` stays literal: the closing `**` sits between a
 *   bracket and a letter, which the rule reads as "not a closer".
 * - The same fix for strikethrough (`~~月額（税込）~~でした`), which follows the same rule.
 */
export const MARKDOWN_PLUGINS = [remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough];
