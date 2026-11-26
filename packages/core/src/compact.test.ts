import { describe, expect, it } from "vitest";
import { estimateTokens } from "./compact";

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
