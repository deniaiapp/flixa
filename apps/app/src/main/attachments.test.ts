import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Attachments, toDataUrl } from "./attachments";
import { rankFiles } from "./files";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64");
const dir = mkdtempSync(join(tmpdir(), "flixa-attachments-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Attachments", () => {
  const attachments = new Attachments(dir);

  it("saves images and reads them back", async () => {
    const [saved] = await attachments.save("thread-1", [
      { name: "  shot.png ", mediaType: "image/png", dataBase64: PNG },
    ]);
    expect(saved).toMatchObject({ name: "shot.png", mediaType: "image/png", size: 8 });
    const read = await attachments.read("thread-1", saved!.id);
    expect(read?.base64).toBe(PNG);
    expect(read?.path.endsWith(`${saved!.id}.png`)).toBe(true);
    expect(await attachments.load("thread-1", [saved!])).toHaveLength(1);
    // Another thread cannot read it, and unsafe ids find nothing.
    expect(await attachments.read("thread-2", saved!.id)).toBeNull();
    expect(await attachments.read("..", saved!.id)).toBeNull();
  });

  it("refuses other file types, bad data, and too many images", async () => {
    const image = { name: "a", mediaType: "image/png", dataBase64: PNG };
    await expect(
      attachments.save("thread-1", [{ ...image, mediaType: "image/svg+xml" }]),
    ).rejects.toThrow(/PNG, JPEG/);
    await expect(
      attachments.save("thread-1", [{ ...image, dataBase64: "not base64!" }]),
    ).rejects.toThrow(/could not be read/);
    await expect(attachments.save("thread-1", Array(9).fill(image))).rejects.toThrow(/up to 8/);
    await expect(attachments.save("../x", [image])).rejects.toThrow(/Thread not found/);
    expect(await attachments.save("thread-1", undefined)).toEqual([]);
  });

  it("keeps image data out of saved state and puts it back for the next run", async () => {
    const [saved] = await attachments.save("thread-3", [
      { name: "a.png", mediaType: "image/png", dataBase64: PNG },
    ]);
    const [image] = await attachments.load("thread-3", [saved!]);
    const refs = attachments.refs("thread-3");
    refs.add([image!]);

    const sent = [
      { role: "user", content: [{ type: "input_image", image_url: toDataUrl(image!) }] },
      { role: "user", content: [{ type: "image", image: PNG, mediaType: "image/png" }] },
      { role: "assistant", content: "ok" },
    ];
    const stored = refs.dehydrate(sent);
    const ref = `flixa-attachment:thread-3/${saved!.id}`;
    expect(JSON.stringify(stored)).not.toContain(PNG);
    expect(stored[0]?.content).toEqual([{ type: "input_image", image_url: ref }]);
    expect(stored[2]).toEqual(sent[2]);

    const next = attachments.refs("thread-3");
    expect(await next.hydrate([stored[0]], "dataUrl")).toEqual([sent[0]]);
    expect(await next.hydrate([stored[1]], "base64")).toEqual([sent[1]]);
    // What was hydrated is recognized again when the run ends.
    expect(next.dehydrate([sent[0], sent[1]])).toEqual([stored[0], stored[1]]);
  });

  it("substitutes a placeholder for an attachment whose file is gone", async () => {
    await attachments.removeThread("thread-3");
    const refs = attachments.refs("thread-3");
    const [item] = await refs.hydrate([{ image_url: "flixa-attachment:thread-3/gone" }], "dataUrl");
    expect(item?.image_url.startsWith("data:image/png;base64,")).toBe(true);
  });
});

describe("rankFiles", () => {
  const files = [
    "src/renderer/components/CommandPalette.tsx",
    "src/main/index.ts",
    "README.md",
    "src/renderer/index.html",
    "docs/readme-notes.md",
    "package.json",
  ];

  it("lists the shallowest files when nothing is typed", () => {
    expect(rankFiles(files, "", 2)).toEqual(["package.json", "README.md"]);
  });

  it("prefers file names over folder names, and exact starts over the rest", () => {
    expect(rankFiles(files, "index")).toEqual(["src/main/index.ts", "src/renderer/index.html"]);
    expect(rankFiles(files, "readme")).toEqual(["README.md", "docs/readme-notes.md"]);
    expect(rankFiles(files, "renderer")[0]).toBe("src/renderer/index.html");
  });

  it("matches letters in order and Windows separators", () => {
    expect(rankFiles(files, "cmdpal")).toEqual(["src/renderer/components/CommandPalette.tsx"]);
    expect(rankFiles(files, "main\\index")).toEqual(["src/main/index.ts"]);
    expect(rankFiles(files, "zzz")).toEqual([]);
  });
});
