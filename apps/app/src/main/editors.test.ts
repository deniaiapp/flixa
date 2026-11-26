import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

const { editorCommand } = await import("./editors");

describe("editorCommand", () => {
  it("starts an executable directly with the folder as its argument", () => {
    expect(editorCommand("/usr/bin/zed", "/home/me/my project")).toEqual({
      command: "/usr/bin/zed",
      args: ["/home/me/my project"],
      verbatim: false,
    });
  });

  it("runs a .cmd launcher through cmd.exe with both paths quoted", () => {
    const launch = editorCommand("C:\\Tools\\bin\\code.cmd", "D:\\work\\a & b");
    expect(launch?.verbatim).toBe(true);
    expect(launch?.args).toEqual([
      "/d",
      "/s",
      "/c",
      '""C:\\Tools\\bin\\code.cmd" "D:\\work\\a & b""',
    ]);
  });

  it("refuses a .cmd launch when a path cannot be quoted for cmd.exe", () => {
    expect(editorCommand("C:\\bin\\code.cmd", "D:\\work\\100%done")).toBeNull();
    expect(editorCommand("C:\\bin\\code.cmd", 'D:\\work\\a"b')).toBeNull();
  });
});
