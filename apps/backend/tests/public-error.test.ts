import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { publicErrorBody, publicUpstreamErrorResponse } from "../utils/agent/publicError";

describe("public upstream errors", () => {
  test("a refusal by the content filter keeps its code and says what to do", async () => {
    const response = publicUpstreamErrorResponse(
      400,
      JSON.stringify({
        error: {
          message: "upstream wording that must not reach the client",
          type: "invalid_request_error",
          param: null,
          code: "content_blocked",
        },
      }),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: {
        message:
          "The request was blocked by the model provider's content filter. Change the content and try again.",
        type: "invalid_request_error",
        param: null,
        code: "content_blocked",
      },
    });
  });

  test("other codes get the message of their status", () => {
    assert.equal(
      publicErrorBody(400, { code: "invalid_parameter" }).error.message,
      "Invalid request",
    );
    assert.equal(
      publicErrorBody(502, { code: "upstream_error" }).error.message,
      "Internal server error",
    );
    // Not a code: an own property name of objects must not select a message.
    assert.equal(publicErrorBody(400, { code: "constructor" }).error.message, "Invalid request");
  });
});
