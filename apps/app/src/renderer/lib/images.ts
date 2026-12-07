import type { NewImage } from "../../shared/types";
import { composerMessages } from "../messages/composer";
import { messagesFor } from "./i18n";

/** Mirrors the checks in `src/main/attachments.ts`. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGES = 8;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** An image waiting in the composer. */
export interface PendingImage extends NewImage {
  id: string;
  size: number;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/**
 * Read picked, pasted, or dropped files as images. `room` is how many more the message can
 * take. Returns the images and, when some files were left out, why.
 */
export async function readImages(
  files: readonly File[],
  room: number,
): Promise<{ images: PendingImage[]; note: string | null }> {
  const images: PendingImage[] = [];
  const t = messagesFor(composerMessages);
  let note: string | null = null;
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) {
      note = t("imageTypes");
    } else if (file.size > MAX_IMAGE_BYTES) {
      note = t("imageTooLarge");
    } else if (images.length >= room) {
      note = t("tooManyImages", { max: MAX_IMAGES });
    } else {
      images.push({
        id: crypto.randomUUID(),
        name: file.name || "image",
        mediaType: file.type,
        size: file.size,
        dataBase64: toBase64(new Uint8Array(await file.arrayBuffer())),
      });
    }
  }
  return { images, note };
}
