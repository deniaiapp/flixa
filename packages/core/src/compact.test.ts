import { describe, expect, it } from "vitest";
import { compactConversation, compactOnRequest, estimateTokens } from "./compact";

describe("estimateTokens", () => {
  it("counts about four characters per token", () => {
    expect(estimateTokens("a".repeat(400))).toBe(100);
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens([{ role: "user", content: "hi" }])).toBeGreaterThan(0);
  });

  it("counts an inline image as a fixed amount, not by its base64 length", () => {
    const text = [{ role: "user", content: [{ type: "input_text", text: "look" }] }];
    const image = (bytes: number) => [
      {
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: `data:image/png;base64,${"A".repeat(bytes)}` },
        ],
      },
    ];
    const small = estimateTokens(image(1_000));
    const large = estimateTokens(image(4_000_000));
    expect(large).toBe(small);
    expect(small).toBeGreaterThan(estimateTokens(text) + 1000);
    expect(small).toBeLessThan(estimateTokens(text) + 2000);
  });

  it("leaves other base64 text alone", () => {
    const plain = `data:text/plain;base64,${"A".repeat(4000)}`;
    expect(estimateTokens(plain)).toBe(Math.ceil(plain.length / 4));
  });
});

describe("compacting a conversation", () => {
  const items = [
    { role: "user", content: "Add a login page. ".repeat(200) },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] },
    { role: "user", content: "Now add tests." },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Added." }] },
  ];
  const summarizer = () => {
    const prompts: string[] = [];
    const generate = async (_system: string, prompt: string) => {
      prompts.push(prompt);
      return "A login page and its tests exist.";
    };
    return { prompts, generate };
  };

  it("keeps the latest request as it is while a turn works on it", async () => {
    const { prompts, generate } = summarizer();
    const result = await compactConversation({ items, generate });
    const kept = JSON.stringify(result.items);
    expect(kept).toContain("A login page and its tests exist.");
    expect(kept).toContain("Now add tests.");
    expect(prompts[0]).not.toContain("Now add tests.");
    expect(result.summary).toBe("A login page and its tests exist.");
    expect(result.tokensAfter).toBeLessThan(result.tokensBefore);
  });

  it("summarizes the whole conversation on request, with what the user asks to keep", async () => {
    const { prompts, generate } = summarizer();
    const result = await compactOnRequest({
      items,
      generate,
      instructions: " keep the test names ",
    });
    expect(JSON.stringify(result.items)).not.toContain("Now add tests.");
    expect(prompts[0]).toContain("Now add tests.");
    expect(prompts[0]).toContain("Extra focus from the user: keep the test names");
    const plain = await compactOnRequest({ items, generate });
    expect(prompts[1]).not.toContain("Extra focus");
    expect(plain.items.length).toBeLessThan(items.length);
  });

  it("refuses a conversation with nothing to summarize", async () => {
    const { generate } = summarizer();
    await expect(compactOnRequest({ items: items.slice(0, 1), generate })).rejects.toThrow(
      "Nothing to compact yet.",
    );
  });
});
