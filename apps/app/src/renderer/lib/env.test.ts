import { describe, expect, it } from "vitest";
import { formatEnv, parseEnv } from "./env";

describe("parseEnv", () => {
  it("reads one NAME=value per line, skipping blank lines and comments", () => {
    expect(
      parseEnv(
        "# second account\nCLAUDE_CONFIG_DIR = C:\\Users\\me\\.claude work\r\n\nURL=http://x/?a=b\nEMPTY=",
      ),
    ).toEqual({
      env: {
        CLAUDE_CONFIG_DIR: "C:\\Users\\me\\.claude work",
        URL: "http://x/?a=b",
        EMPTY: "",
      },
    });
    expect(parseEnv("")).toEqual({ env: {} });
  });

  it("says which line is wrong", () => {
    expect(parseEnv("A=1\nnot a variable")).toEqual({
      error: "Line 2: write it as NAME=value.",
    });
    expect(parseEnv("1A=x")).toHaveProperty("error");
    expect(parseEnv("MY VAR=x")).toHaveProperty("error");
    expect(parseEnv("A=1\nA=2")).toEqual({ error: "Line 2: A is set twice." });
  });

  it("round-trips through formatEnv", () => {
    const env = { A: "1", PATH_B: "x=y z" };
    expect(parseEnv(formatEnv(env))).toEqual({ env });
  });
});
