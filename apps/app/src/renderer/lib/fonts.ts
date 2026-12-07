import { useCallback, useEffect, useState } from "react";
import { isFontName } from "../../shared/types";

export type FontKind = "sans" | "mono";

/** The first of the app's own fonts, by language: what "Default" stands for. */
export function defaultFontName(kind: FontKind, locale: string): string {
  if (kind === "mono") {
    return "JetBrains Mono";
  }
  return locale === "ja" ? "Gen Interface JP" : "Inter";
}

/**
 * The CSS font list of a font setting: the families chosen, first choice first, then the
 * app's own fonts for the characters they all lack. None chosen: the app's own alone.
 */
export function fontStack(names: readonly string[], kind: FontKind): string {
  // The main process refuses other names; this keeps a stray one out of the CSS all the same.
  const families = names.map((name) => name.trim()).filter((name) => name && isFontName(name));
  return [...families.map((name) => `"${name}"`), `var(--default-font-${kind})`].join(", ");
}

/** Put the font settings on the root element, where `styles.css` reads them. */
export function applyFonts(uiFonts: readonly string[], codeFonts: readonly string[]): void {
  const root = document.documentElement.style;
  root.setProperty("--app-font-sans", fontStack(uiFonts, "sans"));
  root.setProperty("--app-font-mono", fontStack(codeFonts, "mono"));
}

const NONE: readonly string[] = [];

/** Keep the root element's fonts on the settings (none yet: the app's own). */
export function useFonts(uiFonts = NONE, codeFonts = NONE): void {
  // By content: the settings object is new after every save.
  const ui = JSON.stringify(uiFonts);
  const code = JSON.stringify(codeFonts);
  useEffect(() => applyFonts(JSON.parse(ui), JSON.parse(code)), [ui, code]);
}

/**
 * Keep the root element's text sizes on the settings: the chat's and code's in CSS pixels,
 * and the scale of the rest of the interface's text, in percent.
 */
export function useTextSizes(chat = 14, code = 12.5, scale = 100): void {
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--chat-font-size", `${chat}px`);
    root.setProperty("--code-font-size", `${code}px`);
    root.setProperty("--text-scale", String(scale / 100));
  }, [chat, code, scale]);
}

/** What `queryLocalFonts` gives for each font face (the Local Font Access API). */
interface LocalFontData {
  family: string;
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

let installed: Promise<string[]> | null = null;

/**
 * The families of the fonts installed on this computer, sorted, once per run. Empty where the
 * browser cannot list them (a remote device's browser, or the permission refused).
 */
function loadInstalledFonts(): Promise<string[]> {
  installed ??= (async () => {
    try {
      const faces = (await window.queryLocalFonts?.()) ?? [];
      const families = new Set(faces.map((face) => face.family).filter(isFontName));
      return [...families].sort((a, b) => a.localeCompare(b));
    } catch {
      // Refused, perhaps for want of a click: the next try asks again.
      installed = null;
      return [];
    }
  })();
  return installed;
}

/**
 * The installed font families, for the font pickers. They are asked for on the first
 * `load()` (when a picker opens), not when the settings open.
 */
export function useInstalledFonts(): {
  fonts: readonly string[];
  loading: boolean;
  load: () => void;
} {
  const [fonts, setFonts] = useState<readonly string[]>(NONE);
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    setLoading(true);
    void loadInstalledFonts().then((list) => {
      setFonts(list);
      setLoading(false);
    });
  }, []);
  return { fonts, loading, load };
}
