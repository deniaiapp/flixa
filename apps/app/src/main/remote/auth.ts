import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  MAX_PAIRING_FAILURES,
  MAX_REMOTE_SESSIONS,
  type RemoteSessionInfo,
} from "../../shared/remote";

/** Where the pairing secret and the sessions are kept: the app's `Secrets`, one entry. */
export interface RemoteSecretStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
}

interface SavedSession {
  /** Names the session in Settings. Not a credential. */
  id: string;
  /** SHA-256 of the token the device holds, hex. The token itself is never saved. */
  tokenHash: string;
  device: string;
  createdAt: number;
  lastSeenAt: number;
}

interface SavedState {
  /** The pairing secret, base64url. Null: pairing is locked until a new link is made. */
  secret: string | null;
  failures: number;
  sessions: SavedSession[];
}

/** A session's last use is written to disk at most this often. */
const SEEN_SAVE_INTERVAL_MS = 60_000;
/** A session not used for this long is gone. */
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Equal, in time that does not depend on where two strings differ. */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** `Safari on iPhone`, from a User-Agent; never trusted for anything but the list. */
export function deviceName(userAgent: string | undefined): string {
  const agent = (userAgent ?? "").slice(0, 400);
  const system = /iPhone/.test(agent)
    ? "iPhone"
    : /iPad/.test(agent)
      ? "iPad"
      : /Android/.test(agent)
        ? "Android"
        : /Mac OS X|Macintosh/.test(agent)
          ? "Mac"
          : /Windows/.test(agent)
            ? "Windows"
            : /Linux/.test(agent)
              ? "Linux"
              : "";
  const browser = /Edg(?:e|A|iOS)?\//.test(agent)
    ? "Edge"
    : /Firefox\/|FxiOS\//.test(agent)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "";
  if (browser && system) {
    return `${browser} on ${system}`;
  }
  return browser || system || "Unknown device";
}

export type PairResult =
  | { ok: true; token: string; sessionId: string }
  | { ok: false; reason: "wrong" | "locked" | "full" };

/**
 * Who may use remote access: the pairing secret a new device shows once, and the sessions
 * of the devices that did. A secret pairs one device: it is replaced when it is used, so a
 * link left in a browser's history or a screenshot of the QR code pairs nothing later.
 * After `MAX_PAIRING_FAILURES` wrong secrets in a row there is none until the user makes a
 * new link in Settings; guessing 256 bits five times at a go finds nothing.
 */
export class RemoteAuth {
  private state: SavedState | null = null;
  private lastSeenSave = 0;
  /** Changes are written one after another. */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: RemoteSecretStore,
    private readonly now: () => number = Date.now,
  ) {}

  private async load(): Promise<SavedState> {
    if (this.state) {
      return this.state;
    }
    let saved: Partial<SavedState> = {};
    try {
      saved = JSON.parse((await this.store.get()) ?? "{}") as Partial<SavedState>;
    } catch {
      // An unreadable entry pairs nothing: start over.
    }
    const loaded: SavedState = {
      secret: typeof saved.secret === "string" ? saved.secret : null,
      failures: typeof saved.failures === "number" ? saved.failures : 0,
      sessions: Array.isArray(saved.sessions)
        ? saved.sessions.filter(
            (session) =>
              typeof session?.id === "string" &&
              typeof session.tokenHash === "string" &&
              /^[0-9a-f]{64}$/.test(session.tokenHash),
          )
        : [],
    };
    // Two loads at once must end up with the same object.
    this.state ??= loaded;
    return this.state;
  }

  private save(): Promise<void> {
    const write = this.writes.then(async () => {
      if (this.state) {
        await this.store.set(JSON.stringify(this.state));
      }
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  /** The secret a new device pairs with, made on first use. Null while pairing is locked. */
  async pairingSecret(): Promise<string | null> {
    const state = await this.load();
    if (state.secret === null && state.failures < MAX_PAIRING_FAILURES) {
      state.secret = newSecret();
      await this.save();
    }
    return state.secret;
  }

  async pairingLocked(): Promise<boolean> {
    return (await this.load()).failures >= MAX_PAIRING_FAILURES;
  }

  /** A new secret; the old link stops working, and a lock is lifted. */
  async renewPairingSecret(): Promise<string> {
    const state = await this.load();
    state.secret = newSecret();
    state.failures = 0;
    await this.save();
    return state.secret;
  }

  /** Pair a device that shows the secret. */
  async pair(secret: unknown, userAgent: string | undefined): Promise<PairResult> {
    const state = await this.load();
    if (state.failures >= MAX_PAIRING_FAILURES || state.secret === null) {
      return { ok: false, reason: "locked" };
    }
    if (typeof secret !== "string" || secret.length > 200 || !sameSecret(secret, state.secret)) {
      state.failures += 1;
      if (state.failures >= MAX_PAIRING_FAILURES) {
        state.secret = null;
      }
      await this.save();
      return { ok: false, reason: state.secret === null ? "locked" : "wrong" };
    }
    this.dropIdle(state);
    if (state.sessions.length >= MAX_REMOTE_SESSIONS) {
      return { ok: false, reason: "full" };
    }
    const token = randomBytes(32).toString("base64url");
    const session: SavedSession = {
      id: randomBytes(9).toString("base64url"),
      tokenHash: sha256(token).toString("hex"),
      device: deviceName(userAgent),
      createdAt: this.now(),
      lastSeenAt: this.now(),
    };
    state.sessions.push(session);
    state.failures = 0;
    // The secret paired its one device.
    state.secret = newSecret();
    await this.save();
    return { ok: true, token, sessionId: session.id };
  }

  private dropIdle(state: SavedState): void {
    const oldest = this.now() - SESSION_IDLE_MS;
    state.sessions = state.sessions.filter((session) => session.lastSeenAt >= oldest);
  }

  /** The session a token belongs to; null for an unknown, revoked or long unused one. */
  async check(token: unknown): Promise<string | null> {
    if (typeof token !== "string" || token.length === 0 || token.length > 200) {
      return null;
    }
    const state = await this.load();
    const hash = sha256(token);
    let found: SavedSession | null = null;
    // Every session is compared, whichever matches.
    for (const session of state.sessions) {
      if (timingSafeEqual(hash, Buffer.from(session.tokenHash, "hex"))) {
        found = session;
      }
    }
    if (!found || found.lastSeenAt < this.now() - SESSION_IDLE_MS) {
      return null;
    }
    found.lastSeenAt = this.now();
    if (found.lastSeenAt - this.lastSeenSave > SEEN_SAVE_INTERVAL_MS) {
      this.lastSeenSave = found.lastSeenAt;
      void this.save().catch(() => undefined);
    }
    return found.id;
  }

  /** Unpair one device, or with null every one. Resolves to the ids that were removed. */
  async revoke(sessionId: string | null): Promise<string[]> {
    const state = await this.load();
    const removed = state.sessions
      .filter((session) => sessionId === null || session.id === sessionId)
      .map((session) => session.id);
    if (removed.length > 0) {
      state.sessions = state.sessions.filter((session) => !removed.includes(session.id));
      await this.save();
    }
    return removed;
  }

  async sessions(connected: ReadonlySet<string>): Promise<RemoteSessionInfo[]> {
    const state = await this.load();
    return state.sessions
      .map((session) => ({
        id: session.id,
        device: session.device,
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        connected: connected.has(session.id),
      }))
      .toSorted((a, b) => b.lastSeenAt - a.lastSeenAt);
  }
}
