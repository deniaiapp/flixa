import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Responses `input` accepts a string or a flat array of input items. Some
 * Codex turns can leave a batch of items nested as an array element while a
 * long tool transcript is being replayed. Flatten only the input-item
 * container; content arrays inside individual items must remain untouched.
 */
export function flattenResponsesInputItems(input: unknown): unknown {
  if (!Array.isArray(input)) {
    return input;
  }

  if (!input.some(Array.isArray)) {
    return input;
  }

  // Single depth-first pass with an explicit stack: linear in the number of
  // elements regardless of nesting depth, and no recursion to overflow.
  const flattened: unknown[] = [];
  const stack: Array<{ items: unknown[]; index: number }> = [{ items: input, index: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.items.length) {
      stack.pop();
      continue;
    }

    const index = frame.index++;
    if (!(index in frame.items)) {
      continue;
    }

    const item = frame.items[index];
    if (Array.isArray(item)) {
      stack.push({ items: item, index: 0 });
    } else {
      flattened.push(item);
    }
  }

  return flattened;
}

function stringifyResponsesToolOutput(output: unknown): string {
  if (typeof output === "string") {
    return output;
  }

  if (output === undefined) {
    return "";
  }

  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

/**
 * Normalize Codex-local tool transcript items before sending them upstream.
 * Codex app tools can emit `function_call_output` items without a call_id;
 * those are not valid Responses items, but their textual result is still
 * useful context for the next model turn.
 */
export function normalizeResponsesInputItems(input: unknown): unknown {
  const flattened = flattenResponsesInputItems(input);
  if (!Array.isArray(flattened)) {
    return flattened;
  }

  return flattened.flatMap((item) => {
    if (!isRecord(item)) {
      return [item];
    }

    const type = item.type;
    const isFunctionCallOutput =
      type === "function_call_output" ||
      type === "functionCallOutput" ||
      type === "FunctionCallOutput";
    if (!isFunctionCallOutput) {
      return [item];
    }

    const output = stringifyResponsesToolOutput(item.output);
    if (typeof item.call_id !== "string" || item.call_id.length === 0) {
      return [
        {
          type: "message",
          role: "user",
          content: output,
        },
      ];
    }

    return [
      {
        type: "function_call_output",
        call_id: item.call_id,
        output,
      },
    ];
  });
}

function chatContentToResponsesInputContent(content: unknown): unknown {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return "";
  }

  return content
    .map((part) => {
      if (!isRecord(part)) {
        return null;
      }

      if (part.type === "text" && typeof part.text === "string") {
        return { type: "input_text", text: part.text };
      }

      const imageUrl = part.image_url;
      if (part.type === "image_url" && imageUrl) {
        if (typeof imageUrl === "string") {
          return { type: "input_image", image_url: imageUrl, detail: "auto" };
        }

        if (isRecord(imageUrl) && typeof imageUrl.url === "string") {
          return {
            type: "input_image",
            image_url: imageUrl.url,
            detail: typeof imageUrl.detail === "string" ? imageUrl.detail : "auto",
          };
        }
      }

      return null;
    })
    .filter((part) => part !== null);
}

function chatContentToResponsesOutputContent(content: unknown): unknown[] {
  if (typeof content === "string") {
    return content ? [{ type: "output_text", text: content }] : [];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  return content
    .map((part) => {
      if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
        return { type: "output_text", text: part.text };
      }

      return null;
    })
    .filter((part) => part !== null);
}

function chatContentToResponsesToolOutput(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
          return part.text;
        }

        return null;
      })
      .filter((part): part is string => part !== null)
      .join("\n");

    return text || JSON.stringify(content);
  }

  return content === undefined ? "" : JSON.stringify(content);
}

export function convertMessagesToResponsesInput(messages: ChatCompletionMessageParam[]): unknown[] {
  const input: unknown[] = [];

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "developer" || msg.role === "user") {
      input.push({
        role: msg.role,
        content: chatContentToResponsesInputContent(msg.content),
      });
      continue;
    }

    if (msg.role === "assistant") {
      const outputContent = chatContentToResponsesOutputContent(msg.content);
      if (outputContent.length > 0) {
        input.push({
          type: "message",
          role: "assistant",
          status: "completed",
          content: outputContent,
        });
      }

      for (const toolCall of msg.tool_calls ?? []) {
        if (toolCall.type !== "function") {
          continue;
        }

        input.push({
          type: "function_call",
          call_id: toolCall.id,
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
          status: "completed",
        });
      }
      continue;
    }

    if (msg.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: msg.tool_call_id,
        output: chatContentToResponsesToolOutput(msg.content),
      });
    }
  }

  return input;
}
