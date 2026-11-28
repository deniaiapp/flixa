import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { describe, expect, it } from "vitest";
import { MARKDOWN_PLUGINS } from "./markdown";

const render = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { remarkPlugins: MARKDOWN_PLUGINS }, text));

describe("reply Markdown", () => {
  it("makes text bold when Japanese brackets sit inside the markers", () => {
    const html = render(
      "GPT-6 Luna と GPT-6.1 Terra の違いは、モデルの API 価格と、それに基づく**利用倍率（usage tier）**です。",
    );
    expect(html).toContain("<strong>利用倍率（usage tier）</strong>です。");
    expect(html).not.toContain("**");
  });

  it("handles the other CJK cases the plain rule misses", () => {
    expect(render("これは**「重要」**です")).toContain("<strong>「重要」</strong>");
    expect(render("**注意：**必ず確認してください")).toContain("<strong>注意：</strong>必ず");
    expect(render("이것은 **중요(important)**합니다")).toContain(
      "<strong>중요(important)</strong>",
    );
    expect(render("値は*約10％*です")).toContain("<em>約10％</em>");
  });

  it("strikes text through when Japanese brackets sit inside the markers", () => {
    expect(render("旧価格は~~月額（税込）~~でした")).toContain("<del>月額（税込）</del>でした");
    expect(render("これは~~「古い」~~情報です")).toContain("<del>「古い」</del>情報");
    expect(render("~~削除~~です")).toContain("<del>削除</del>です");
    expect(render("a ~~gone~~ b")).toContain("a <del>gone</del> b");
    expect(render("`~~not struck~~`")).toContain("<code>~~not struck~~</code>");
  });

  it("leaves ordinary emphasis and literal asterisks as they were", () => {
    expect(render("a **bold** word and *em*")).toContain(
      "a <strong>bold</strong> word and <em>em</em>",
    );
    expect(render("2 * 3 * 4 = 24")).toContain("2 * 3 * 4 = 24");
    expect(render("snake_case_name stays")).toContain("snake_case_name stays");
    expect(render("`**not bold**` in code")).toContain("<code>**not bold**</code>");
  });

  it("still parses GitHub-flavored Markdown", () => {
    expect(render("~~gone~~")).toContain("<del>gone</del>");
    const table = ["| a |", "| - |", "| b |"].join(String.fromCharCode(10));
    expect(render(table)).toContain("<table>");
  });
});
