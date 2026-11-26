import { describe, expect, it } from "vitest";
import { diffTotals, parseDiff } from "./diff";

const SAMPLE = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@ export function a() {
 const one = 1;
-const two = 2;
+const two = 22;
+const three = 3;
 return one;
\\ No newline at end of file
@@ -20,2 +21,2 @@
 keep
--- not a header
+++ also not a header
diff --git a/new file.txt b/new file.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new file.txt
@@ -0,0 +1 @@
+hello
diff --git a/old.txt b/old.txt
deleted file mode 100644
index 4444444..0000000
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/before.md b/after.md
similarity index 100%
rename from before.md
rename to after.md
diff --git a/logo.png b/logo.png
index 5555555..6666666 100644
Binary files a/logo.png and b/logo.png differ
`;

describe("parseDiff", () => {
  const files = parseDiff(SAMPLE);

  it("finds each file with its status", () => {
    expect(files.map((file) => [file.path, file.status])).toEqual([
      ["src/a.ts", "modified"],
      ["new file.txt", "added"],
      ["old.txt", "deleted"],
      ["after.md", "renamed"],
      ["logo.png", "modified"],
    ]);
    expect(files[3]?.oldPath).toBe("before.md");
    expect(files[4]?.binary).toBe(true);
  });

  it("numbers lines and counts additions and deletions", () => {
    const first = files[0]!;
    expect(first.hunks).toHaveLength(2);
    expect(first.hunks[0]?.lines).toEqual([
      { kind: "context", text: "const one = 1;", oldNumber: 1, newNumber: 1 },
      { kind: "del", text: "const two = 2;", oldNumber: 2 },
      { kind: "add", text: "const two = 22;", newNumber: 2 },
      { kind: "add", text: "const three = 3;", newNumber: 3 },
      { kind: "context", text: "return one;", oldNumber: 3, newNumber: 4 },
    ]);
    expect([first.additions, first.deletions]).toEqual([3, 2]);
  });

  it("treats lines that look like file headers inside a hunk as content", () => {
    expect(files[0]?.hunks[1]?.lines.slice(1)).toEqual([
      { kind: "del", text: "-- not a header", oldNumber: 21 },
      { kind: "add", text: "++ also not a header", newNumber: 22 },
    ]);
    expect(files[0]?.path).toBe("src/a.ts");
  });

  it("totals the whole diff", () => {
    expect(diffTotals(files)).toEqual({ additions: 4, deletions: 3 });
    expect(parseDiff("")).toEqual([]);
  });
});
