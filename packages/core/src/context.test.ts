import { describe, expect, it } from "vitest";
import { modelMessagesContextParts, responsesContextParts } from "./context";

const labels = (parts: Array<{ label: string }>) => parts.map((part) => part.label);

describe("responsesContextParts", () => {
  it("tells apart what a Flixa conversation is made of", () => {
    const parts = responsesContextParts({
      instructions: "You are a coding agent.",
      tools: [{ type: "function", name: "Read", description: "Read a file." }],
      items: [
        {
          role: "user",
          content:
            "This session continues from an earlier conversation that was compacted.\nDone so far: …",
        },
        { role: "assistant", content: "Understood." },
        {
          role: "user",
          content: [
            { type: "input_text", text: "What is in this picture?" },
            { type: "input_image", image_url: `data:image/png;base64,${"A".repeat(40_000)}` },
          ],
        },
        { type: "reasoning", summary: [{ type: "summary_text", text: "Look at the file first." }] },
        { type: "function_call", call_id: "c1", name: "Read", arguments: '{"path":"a.ts"}' },
        { type: "function_call_output", call_id: "c1", output: "x".repeat(4_000) },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "A cat." }] },
      ],
    });
    expect(labels(parts)).toEqual([
      "System prompt",
      "Tool definitions",
      "Summary of earlier conversation",
      "Your messages",
      "Images",
      "Replies",
      "Reasoning",
      "Tool calls",
      "Tool results",
    ]);
    const tokens = Object.fromEntries(parts.map((part) => [part.label, part.tokens]));
    expect(tokens["Tool results"]).toBe(1_000);
    // An image counts as an image, not as the length of its data.
    expect(tokens["Images"]).toBe(1_500);
  });

  it("leaves out what the conversation has none of", () => {
    const parts = responsesContextParts({
      instructions: "",
      tools: [],
      items: [{ role: "user", content: "Hello" }],
    });
    expect(labels(parts)).toEqual(["Tool definitions", "Your messages"]);
  });
});

describe("modelMessagesContextParts", () => {
  it("tells apart what an API-key conversation is made of", () => {
    const parts = modelMessagesContextParts({
      system: "You are a coding agent.",
      tools: [{ name: "Read" }],
      messages: [
        { role: "user", content: "Read a.ts" },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "The user wants the file." },
            { type: "text", text: "Reading it." },
            { type: "tool-call", toolCallId: "c1", toolName: "Read", input: { path: "a.ts" } },
          ],
        },
        {
          role: "tool",
          content: [
            { type: "tool-result", toolCallId: "c1", output: { type: "text", value: "…" } },
          ],
        },
      ],
    });
    expect(labels(parts)).toEqual([
      "System prompt",
      "Tool definitions",
      "Your messages",
      "Replies",
      "Reasoning",
      "Tool calls",
      "Tool results",
    ]);
  });
});
