import { AUTHORITY_PATH } from "../../shared/remote";

/**
 * The page a device opens over plain HTTP, on a port of its own beside the app's, while remote
 * access uses the app's own authority: it is there to install that authority, so that the
 * device then trusts the HTTPS page it pairs over. It holds nothing private and does
 * nothing: no script, no cookie, no API, no pairing (a pairing secret over plain HTTP could
 * be read on the network). What it shows could be changed on the way by someone on the
 * network, so it asks to compare the fingerprint with the one Settings shows.
 */

/** The page allows its own inline styles and nothing else: no script, no request. */
export const SETUP_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const TEXT = {
  en: {
    title: "Flixa App: set up this device",
    intro:
      "This page only installs Flixa App's certificate authority on this device. It is plain HTTP and sends nothing private; pairing happens over HTTPS afterwards.",
    step1: "1. Download the authority",
    download: "Download the authority",
    step2: "2. Install it and trust it",
    iosLabel: "iPhone and iPad:",
    ios: "in Safari, allow the download. Install the profile in Settings → General → VPN & Device Management, then turn on “Flixa App local authority” in Settings → General → About → Certificate Trust Settings.",
    androidLabel: "Android:",
    android:
      "open the downloaded file, or go to Settings → Security → More security settings → Encryption & credentials → Install a certificate → CA certificate and pick it.",
    fingerprint:
      "Before you trust it, check that its SHA-256 fingerprint is the one Settings shows on the computer:",
    step3: "3. Pair",
    pair: "Then scan the pairing code in Settings on the computer. This page opens with no warning once the authority is trusted:",
    open: "Open the secure page",
  },
  ja: {
    title: "Flixa App: このデバイスの準備",
    intro:
      "このページは、Flixa App の認証局をこのデバイスにインストールするためだけのものです。HTTP ですが、秘密の情報は送りません。ペアリングはこのあと HTTPS で行います。",
    step1: "1. 認証局をダウンロード",
    download: "認証局をダウンロード",
    step2: "2. インストールして信頼する",
    iosLabel: "iPhone・iPad:",
    ios: "Safari でダウンロードを許可します。設定 → 一般 → VPN とデバイス管理 でプロファイルをインストールし、設定 → 一般 → 情報 → 証明書信頼設定 で「Flixa App local authority」をオンにします。",
    androidLabel: "Android:",
    android:
      "ダウンロードしたファイルを開くか、設定 → セキュリティ → その他のセキュリティ設定 → 暗号化と認証情報 → 証明書のインストール → CA 証明書 で選びます。",
    fingerprint:
      "信頼する前に、SHA-256 フィンガープリントがコンピューターの設定に表示されているものと同じか確認してください:",
    step3: "3. ペアリング",
    pair: "次に、コンピューターの設定にあるペアリング用の QR コードを読み取ってください。認証局を信頼すると、このページは警告なしで開きます:",
    open: "安全なページを開く",
  },
} as const;

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

/** Japanese where the browser asks for it first, English otherwise. */
export function setupLanguage(acceptLanguage: string | undefined): keyof typeof TEXT {
  return /^\s*ja\b/i.test(acceptLanguage ?? "") ? "ja" : "en";
}

/** The setup page; `secureUrl` is the app over HTTPS, where the device pairs afterwards. */
export function setupPage(options: {
  secureUrl: string;
  fingerprint: string;
  language: keyof typeof TEXT;
}): string {
  const text = TEXT[options.language];
  const secure = options.secureUrl;
  return `<!doctype html>
<html lang="${options.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(text.title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #18181b; --dim: #52525b; --line: #e4e4e7; --bg: #fff; --raised: #f4f4f5; --accent: #f04d1a; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f4f4f5; --dim: #a1a1aa; --line: #3f3f46; --bg: #18181b; --raised: #27272a; } }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.6 system-ui, -apple-system, "Hiragino Sans", "Yu Gothic UI", sans-serif; }
  main { max-width: 34rem; margin: 0 auto; padding: 2rem 1.25rem 3rem; }
  h1 { font-size: 1.3rem; margin: 0 0 .5rem; }
  h2 { font-size: 1rem; margin: 1.75rem 0 .5rem; }
  p { margin: .5rem 0; color: var(--dim); }
  strong { color: var(--fg); }
  .button { display: inline-block; margin-top: .25rem; padding: .7rem 1.1rem; border-radius: .7rem; background: var(--accent); color: #fff; font-weight: 600; text-decoration: none; }
  .link { color: var(--accent); font-weight: 600; }
  code { display: block; margin-top: .4rem; padding: .6rem .75rem; border: 1px solid var(--line); border-radius: .6rem; background: var(--raised); color: var(--fg); font: 12px/1.5 ui-monospace, Menlo, monospace; word-break: break-all; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(text.title)}</h1>
<p>${escapeHtml(text.intro)}</p>
<h2>${escapeHtml(text.step1)}</h2>
<a class="button" href="${AUTHORITY_PATH}">${escapeHtml(text.download)}</a>
<h2>${escapeHtml(text.step2)}</h2>
<p><strong>${escapeHtml(text.iosLabel)}</strong> ${escapeHtml(text.ios)}</p>
<p><strong>${escapeHtml(text.androidLabel)}</strong> ${escapeHtml(text.android)}</p>
<p>${escapeHtml(text.fingerprint)}<code>${escapeHtml(options.fingerprint)}</code></p>
<h2>${escapeHtml(text.step3)}</h2>
<p>${escapeHtml(text.pair)}</p>
<p><a class="link" href="${escapeHtml(secure)}">${escapeHtml(text.open)}</a></p>
</main>
</body>
</html>
`;
}
