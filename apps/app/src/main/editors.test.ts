import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

const { editorCommand, installedEditor, terminalLaunch } = await import("./editors");

describe("installedEditor", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
  const lumen = "C:\\Users\\me\\AppData\\Local\\Programs\\Lumen\\Lumen.exe";

  it("finds an editor its Windows installer left off PATH", () => {
    const exists = (path: string) => path === lumen;
    expect(installedEditor("Programs/Lumen/Lumen.exe", "win32", env, exists)).toBe(lumen);
  });

  it("finds nothing when it is not installed, has no such place, or off Windows", () => {
    expect(installedEditor("Programs/Lumen/Lumen.exe", "win32", env, () => false)).toBeNull();
    expect(installedEditor("Programs/Lumen/Lumen.exe", "win32", {}, () => true)).toBeNull();
    expect(installedEditor(undefined, "win32", env, () => true)).toBeNull();
    expect(installedEditor("Programs/Lumen/Lumen.exe", "linux", env, () => true)).toBeNull();
  });
});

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

  it("opens Windows Terminal in its working directory, never with the path as an argument", () => {
    const launch = terminalLaunch("D:\\work\\a; b", "win32", (name) =>
      name === "wt.exe" ? "C:\\Apps\\wt.exe" : null,
    );
    expect(launch).toEqual({
      label: "Windows Terminal",
      command: "C:\\Apps\\wt.exe",
      args: ["-d", "."],
    });
  });

  it("gives a Windows shell a console of its own when there is no Windows Terminal", () => {
    const env = { ComSpec: "C:\\Windows\\System32\\cmd.exe" };
    const find = (name: string) => (name === "powershell.exe" ? `C:\\ps\\${name}` : null);
    expect(terminalLaunch("D:\\work", "win32", find, env)).toEqual({
      label: "PowerShell",
      command: env.ComSpec,
      args: ["/d", "/c", "start", "", "powershell.exe"],
    });
    expect(terminalLaunch("D:\\work", "win32", () => null, env)).toEqual({
      label: "Command Prompt",
      command: env.ComSpec,
      args: ["/d", "/c", "start", "", "cmd.exe"],
    });
  });

  it("uses Terminal on macOS and the first terminal on PATH elsewhere", () => {
    expect(terminalLaunch("/Users/me/app", "darwin", () => null)).toEqual({
      label: "Terminal",
      command: "/usr/bin/open",
      args: ["-a", "Terminal", "/Users/me/app"],
    });
    const find = (name: string) => (name === "konsole" ? "/usr/bin/konsole" : null);
    expect(terminalLaunch("/home/me/app", "linux", find)).toEqual({
      label: "Terminal",
      command: "/usr/bin/konsole",
      args: [],
    });
    expect(terminalLaunch("/home/me/app", "linux", () => null)).toBeNull();
  });

  it("refuses a .cmd launch when a path cannot be quoted for cmd.exe", () => {
    expect(editorCommand("C:\\bin\\code.cmd", "D:\\work\\100%done")).toBeNull();
    expect(editorCommand("C:\\bin\\code.cmd", 'D:\\work\\a"b')).toBeNull();
  });
});
