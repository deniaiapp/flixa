import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImageAttachment, NewImage } from "../shared/types";

export const MAX_IMAGES_PER_MESSAGE = 8;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** An attached image as a provider needs it for one run. */
export interface RunImage extends ImageAttachment {
  /** Absolute path of the saved file. */
  path: string;
  base64: string;
}

export function toDataUrl(image: { mediaType: string; base64: string }): string {
  return `data:${image.mediaType};base64,${image.base64}`;
}

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

const REF_PREFIX = "flixa-attachment:";
const REF_PATTERN = /^flixa-attachment:([A-Za-z0-9-]{1,64})\/([A-Za-z0-9-]{1,64})$/;
/** Stands in for an attachment whose file is gone, so saved conversations stay valid. */
const MISSING_IMAGE = {
  mediaType: "image/png",
  base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
};

/** Replace every string in a JSON-like value that `swap` maps to another string. */
function mapStrings(value: unknown, swap: (text: string) => string | undefined): unknown {
  if (typeof value === "string") {
    return swap(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => mapStrings(entry, swap));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, swap)]),
    );
  }
  return value;
}

function collectStrings(value: unknown, test: (text: string) => boolean, found: Set<string>): void {
  if (typeof value === "string") {
    if (test(value)) found.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, test, found);
  } else if (value && typeof value === "object") {
    for (const entry of Object.values(value)) collectStrings(entry, test, found);
  }
}

/**
 * Keeps image data out of saved conversation state. Providers that resend the whole
 * conversation (Flixa, API keys) hold images inline while running; on disk each one is the
 * short reference `flixa-attachment:<thread>/<image>` to the file saved once.
 */
export class ImageRefs {
  /** Inline form (data URL or base64) → reference. */
  private readonly inline = new Map<string, string>();

  constructor(
    private readonly attachments: Attachments,
    private readonly threadId: string,
  ) {}

  /** Remember this run's new images, so `dehydrate` recognizes them. */
  add(images: readonly RunImage[]): void {
    for (const image of images) {
      const ref = `${REF_PREFIX}${this.threadId}/${image.id}`;
      this.inline.set(image.base64, ref);
      this.inline.set(toDataUrl(image), ref);
    }
  }

  /** Saved state → state to send: references become data URLs or bare base64. */
  async hydrate<T>(value: T, form: "dataUrl" | "base64"): Promise<T> {
    const refs = new Set<string>();
    collectStrings(value, (text) => text.startsWith(REF_PREFIX), refs);
    if (refs.size === 0) {
      return value;
    }
    const loaded = new Map<string, string>();
    for (const ref of refs) {
      const match = REF_PATTERN.exec(ref);
      const image =
        (match ? await this.attachments.read(match[1] ?? "", match[2] ?? "") : null) ??
        MISSING_IMAGE;
      const inline = form === "dataUrl" ? toDataUrl(image) : image.base64;
      loaded.set(ref, inline);
      this.inline.set(inline, ref);
    }
    return mapStrings(value, (text) => loaded.get(text)) as T;
  }

  /** State after a run → state to save: inline images become references again. */
  dehydrate<T>(value: T): T {
    if (this.inline.size === 0) {
      return value;
    }
    return mapStrings(value, (text) => this.inline.get(text)) as T;
  }
}

/** Image files attached to messages: `attachments/<threadId>/<imageId>.<ext>` in the data folder. */
export class Attachments {
  private readonly root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, "attachments");
  }

  /** Check and save the images of one message. */
  async save(threadId: string, images: unknown): Promise<ImageAttachment[]> {
    if (images === undefined || images === null) {
      return [];
    }
    if (!isSafeId(threadId)) {
      throw new Error("Thread not found.");
    }
    if (!Array.isArray(images) || images.length > MAX_IMAGES_PER_MESSAGE) {
      throw new Error(`Attach up to ${MAX_IMAGES_PER_MESSAGE} images per message.`);
    }
    const checked = images.map((entry: unknown) => {
      const image = (entry ?? {}) as Partial<NewImage>;
      const extension = typeof image.mediaType === "string" ? EXTENSIONS[image.mediaType] : "";
      if (!extension) {
        throw new Error("Only PNG, JPEG, GIF, and WebP images can be attached.");
      }
      if (typeof image.dataBase64 !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(image.dataBase64)) {
        throw new Error("The image could not be read.");
      }
      const data = Buffer.from(image.dataBase64, "base64");
      if (data.length === 0 || data.length > MAX_IMAGE_BYTES) {
        throw new Error("Each image can be up to 10 MB.");
      }
      const name = typeof image.name === "string" ? image.name.trim().slice(0, 120) : "";
      return { data, extension, mediaType: image.mediaType as string, name: name || "image" };
    });
    if (checked.length === 0) {
      return [];
    }
    const dir = join(this.root, threadId);
    await mkdir(dir, { recursive: true });
    const saved: ImageAttachment[] = [];
    for (const image of checked) {
      const id = randomUUID();
      await writeFile(join(dir, `${id}.${image.extension}`), image.data, { mode: 0o600 });
      saved.push({ id, name: image.name, mediaType: image.mediaType, size: image.data.length });
    }
    return saved;
  }

  private async find(threadId: string, imageId: string): Promise<string | null> {
    if (!isSafeId(threadId) || !isSafeId(imageId)) {
      return null;
    }
    const dir = join(this.root, threadId);
    const files = await readdir(dir).catch(() => [] as string[]);
    const file = files.find((name) => name.startsWith(`${imageId}.`));
    return file ? join(dir, file) : null;
  }

  async read(
    threadId: string,
    imageId: string,
  ): Promise<{ path: string; mediaType: string; base64: string } | null> {
    const path = await this.find(threadId, imageId);
    if (!path) {
      return null;
    }
    const extension = path.slice(path.lastIndexOf(".") + 1);
    const mediaType = Object.entries(EXTENSIONS).find(([, value]) => value === extension)?.[0];
    if (!mediaType) {
      return null;
    }
    try {
      return { path, mediaType, base64: (await readFile(path)).toString("base64") };
    } catch {
      return null;
    }
  }

  /** The files behind a message's attachments, for the run. Missing files are left out. */
  async load(threadId: string, images: readonly ImageAttachment[]): Promise<RunImage[]> {
    const loaded: RunImage[] = [];
    for (const image of images) {
      const file = await this.read(threadId, image.id);
      if (file) {
        loaded.push({ ...image, mediaType: file.mediaType, path: file.path, base64: file.base64 });
      }
    }
    return loaded;
  }

  refs(threadId: string): ImageRefs {
    return new ImageRefs(this, threadId);
  }

  async removeThread(threadId: string): Promise<void> {
    if (isSafeId(threadId)) {
      await rm(join(this.root, threadId), { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
