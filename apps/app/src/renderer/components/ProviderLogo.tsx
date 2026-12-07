import { useId } from "react";
import { PlugIcon } from "./Icons";

/**
 * Brand marks, 24x24, filled with the text color. OpenAI's is the one Deni AI's web app
 * uses; Gemini's, Antigravity's, OpenCode's, Grok's and Pi's are from Lobe Icons (MIT,
 * https://github.com/lobehub/lobe-icons); the others are from Simple Icons (CC0,
 * https://simpleicons.org).
 */
const MARKS: Record<string, string> = {
  openai:
    "M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zm-9.02 12.61a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.49zm-9.66-4.13a4.47 4.47 0 0 1-.53-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65zM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.87zm16.6 3.86L13.1 8.36 15.12 7.2a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.41-.67zm2.01-3.02l-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.79.79 0 0 0-.39.68zm1.1-2.37l2.6-1.5 2.61 1.5v3l-2.6 1.5-2.61-1.5Z",
  anthropic:
    "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z",
  claude:
    "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  gemini:
    "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z",
  antigravity:
    "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
  opencode: "M16 6H8v12h8V6zm4 16H4V2h16v20z",
  grok: "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815",
  pi: "M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5zM17.5 12H23v11h-5.5V12z",
  openrouter:
    "M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z",
};

/** Marks drawn with their holes cut out: a shape inside another is not filled. */
const EVEN_ODD: ReadonlySet<string> = new Set(["opencode", "grok", "pi"]);

/**
 * Each mark in its brand's color, wherever it is shown: OpenAI's, Anthropic's,
 * OpenRouter's, OpenCode's, Grok's and Pi's are black on a light background and white on a
 * dark one, Claude's is its orange. Gemini's colors are drawn by `GeminiMark`, Antigravity's colors by
 * `AntigravityMark`.
 */
const MARK_COLORS: Readonly<Record<string, string>> = {
  openai: "text-black dark:text-white",
  anthropic: "text-black dark:text-white",
  openrouter: "text-black dark:text-white",
  opencode: "text-black dark:text-white",
  grok: "text-black dark:text-white",
  pi: "text-black dark:text-white",
  claude: "text-[#d97757]",
};

/** The mark of each provider id, and of each model vendor (`modelVendor`). */
const MARK_OF: Record<string, keyof typeof MARKS> = {
  codex: "openai",
  openai: "openai",
  "claude-code": "claude",
  antigravity: "antigravity",
  opencode: "opencode",
  grok: "grok",
  pi: "pi",
  anthropic: "anthropic",
  google: "gemini",
  openrouter: "openrouter",
};

/** A provider added again (`claude-code:2`) has the mark of the one it repeats. */
function markOf(id: string): keyof typeof MARKS | undefined {
  const colon = id.indexOf(":");
  return MARK_OF[id] ?? (colon > 0 ? MARK_OF[id.slice(0, colon)] : undefined);
}

/**
 * The backgrounds of providers that share a logo: a light tint, so every brand's mark stays
 * clear on it. Only the background differs; the mark itself is never recolored.
 */
const TILES = [
  "fill-sky-500/25",
  "fill-violet-500/25",
  "fill-emerald-500/25",
  "fill-amber-500/25",
  "fill-rose-500/25",
] as const;

/**
 * The background that tells a provider from the others with its logo: one added again
 * (`claude-code:2`) by its number, an ACP agent (they all get the plug) by the first letter
 * of its id. Null for a provider that has its logo to itself.
 */
export function providerTile(id: string): string | null {
  const colon = id.indexOf(":");
  const key = colon > 0 ? id.slice(colon + 1, colon + 2).toUpperCase() : "";
  return key ? (TILES[key.charCodeAt(0) % TILES.length] ?? TILES[0]) : null;
}

/**
 * The logo of a provider or model vendor. Flixa has its own mark; providers without a
 * brand of their own (ACP agents, OpenAI-compatible servers) get a plug. A brand's mark is
 * in the brand's own color (`MARK_COLORS`). A provider that shares its logo with another
 * (one added again, an ACP agent) has it on a tinted tile of its own color.
 */
export function ProviderLogo({ id, className }: { id: string; className?: string }) {
  const tile = providerTile(id);
  if (!tile) {
    return <LogoMark id={id} className={className} />;
  }
  return (
    // The tile takes no room of its own, so the logo sits exactly where one without a tile
    // does, in line with the others in a list. It is drawn as a shape in the logo's own box
    // and coordinates, reaching out a sixth of the logo on every side: padding in CSS pixels
    // would be rounded to whole device pixels on a scaled display (125%, 150%), each side
    // on its own, and leave the logo off the tile's center.
    <span className="relative isolate inline-flex shrink-0">
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full overflow-visible"
      >
        <rect x="-4" y="-4" width="32" height="32" rx="7" className={tile} />
      </svg>
      <LogoMark id={id} className={className} />
    </span>
  );
}

function LogoMark({ id, className }: { id: string; className?: string }) {
  const size = className ?? "h-3.5 w-3.5";
  if (id === "flixa") {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.35}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={`${size} shrink-0`}
      >
        <path d="M13.25 3.35C12.35 2.05 9.2 1.8 6.85 2.25 4.35 2.72 2.35 4.02 2.75 5.8c.35 1.48 2.02 2.2 3.72 1.7" />
        <path d="M6.8 2.25c1.9.58 4.45 1.2 6.05.82 1.35-.32 1.55-1.13.7-1.6" />
        <path d="M8.15 2.72c-1.08 1.75-1.52 4.15-2.02 6.35-.42 1.83-1.02 3.42-2.25 4.25-1.02.68-2.3.56-2.75-.28-.38-.7.03-1.5.88-2.1" />
        <path d="M4.05 10.75 10.45 9.1" />
      </svg>
    );
  }
  const mark = markOf(id);
  if (!mark) {
    return <PlugIcon className={`${size} shrink-0`} />;
  }
  if (mark === "gemini") {
    return <GeminiMark className={`${size} shrink-0`} />;
  }
  if (mark === "antigravity") {
    return <AntigravityMark className={`${size} shrink-0`} />;
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={`${size} shrink-0 ${MARK_COLORS[mark] ?? ""}`}
    >
      <path d={MARKS[mark]} {...(EVEN_ODD.has(mark) ? { fillRule: "evenodd" as const } : {})} />
    </svg>
  );
}

/**
 * Where Gemini's colors sit on its blue spark: green at the lower left, red at the upper left
 * and yellow at the left, each fading out toward the center.
 */
const GEMINI_GLOWS = [
  { color: "#08B962", x1: 7, y1: 15.5, x2: 11, y2: 12, end: 1 },
  { color: "#F94543", x1: 8, y1: 5.5, x2: 11.5, y2: 11, end: 1 },
  { color: "#FABC12", x1: 3.5, y1: 13.5, x2: 17.5, y2: 12, end: 0.46 },
] as const;

/** Gemini's spark is blue with three colors over it. Each one drawn needs ids of its own. */
function GeminiMark({ className }: { className: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <defs>
        {GEMINI_GLOWS.map((glow, index) => (
          <linearGradient
            key={glow.color}
            id={`${id}-${index}`}
            gradientUnits="userSpaceOnUse"
            x1={glow.x1}
            y1={glow.y1}
            x2={glow.x2}
            y2={glow.y2}
          >
            <stop offset="0" stopColor={glow.color} />
            <stop offset={glow.end} stopColor={glow.color} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>
      <path d={MARKS["gemini"]} fill="#3186FF" />
      {GEMINI_GLOWS.map((glow, index) => (
        <path key={glow.color} d={MARKS["gemini"]} fill={`url(#${id}-${index})`} />
      ))}
    </svg>
  );
}

/** Where Antigravity's colors sit on its mark: each fades out from its center. */
const ANTIGRAVITY_GLOWS = [
  { color: "#34C26B", cx: 5, cy: 7, r: 8, stops: [0.95, 0.7] },
  { color: "#749BFF", cx: 20.5, cy: 13, r: 5.5, stops: [0.9, 0.45] },
  { color: "#FC413D", cx: 17, cy: 3.2, r: 7, stops: [1, 0.8] },
  { color: "#FBBC04", cx: 9.6, cy: 0.6, r: 5.2, stops: [1, 0.8] },
] as const;

/**
 * Antigravity's mark is blue, with green, yellow and red running into each other at its
 * top. The brand's own drawing blurs a dozen shapes behind the mark; here each color is one
 * radial gradient, which looks the same at the size of an icon and costs nothing to draw
 * in a long list. Each one drawn needs ids of its own.
 */
function AntigravityMark({ className }: { className: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <defs>
        <clipPath id={`${id}-shape`}>
          <path d={MARKS["antigravity"]} />
        </clipPath>
        {ANTIGRAVITY_GLOWS.map((glow, index) => (
          <radialGradient
            key={glow.color}
            id={`${id}-${index}`}
            gradientUnits="userSpaceOnUse"
            cx={glow.cx}
            cy={glow.cy}
            r={glow.r}
          >
            <stop offset="0" stopColor={glow.color} stopOpacity={glow.stops[0]} />
            <stop offset="0.4" stopColor={glow.color} stopOpacity={glow.stops[1]} />
            <stop offset="1" stopColor={glow.color} stopOpacity="0" />
          </radialGradient>
        ))}
      </defs>
      <g clipPath={`url(#${id}-shape)`}>
        <rect width="24" height="24" fill="#3186FF" />
        {ANTIGRAVITY_GLOWS.map((glow, index) => (
          <rect key={glow.color} width="24" height="24" fill={`url(#${id}-${index})`} />
        ))}
      </g>
    </svg>
  );
}

/** Whether `ProviderLogo` has a brand mark for the id, rather than the plug. */
export function hasProviderLogo(id: string): boolean {
  return id === "flixa" || markOf(id) !== undefined;
}
