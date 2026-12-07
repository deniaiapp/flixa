import { describe, expect, it } from "vitest";
import { MAX_PAIRING_FAILURES, MAX_REMOTE_SESSIONS } from "../../shared/remote";
import { deviceName, RemoteAuth, SESSION_IDLE_MS, type RemoteSecretStore } from "./auth";

function memoryStore(): RemoteSecretStore & { value: string | null } {
  return {
    value: null,
    async get() {
      return this.value;
    },
    async set(value) {
      this.value = value;
    },
  };
}

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";

describe("RemoteAuth", () => {
  it("pairs a device that shows the secret, and knows its token afterwards", async () => {
    const store = memoryStore();
    const auth = new RemoteAuth(store);
    const secret = await auth.pairingSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const paired = await auth.pair(secret, IPHONE);
    if (!paired.ok) throw new Error("not paired");
    expect(await auth.check(paired.token)).toBe(paired.sessionId);
    expect(await auth.check("x".repeat(43))).toBeNull();
    expect(await auth.check("")).toBeNull();
    expect(await auth.check(undefined)).toBeNull();

    const sessions = await auth.sessions(new Set([paired.sessionId]));
    expect(sessions).toMatchObject([{ device: "Safari on iPhone", connected: true }]);
    // The token is not what is saved, and not what Settings lists.
    expect(store.value).not.toContain(paired.token);
    expect(JSON.stringify(sessions)).not.toContain(paired.token);
  });

  it("uses a pairing secret once", async () => {
    const auth = new RemoteAuth(memoryStore());
    const secret = await auth.pairingSecret();
    expect((await auth.pair(secret, IPHONE)).ok).toBe(true);
    expect(await auth.pair(secret, IPHONE)).toEqual({ ok: false, reason: "wrong" });
    const next = await auth.pairingSecret();
    expect(next).not.toBe(secret);
    expect((await auth.pair(next, IPHONE)).ok).toBe(true);
  });

  it("locks pairing after wrong secrets, until a new link is made", async () => {
    const auth = new RemoteAuth(memoryStore());
    const secret = await auth.pairingSecret();
    for (let attempt = 1; attempt < MAX_PAIRING_FAILURES; attempt += 1) {
      expect(await auth.pair(`wrong-${attempt}`, IPHONE)).toEqual({ ok: false, reason: "wrong" });
    }
    expect(await auth.pair("wrong-last", IPHONE)).toEqual({ ok: false, reason: "locked" });
    expect(await auth.pairingLocked()).toBe(true);
    // Not even the right secret pairs now, and none is handed out.
    expect(await auth.pair(secret, IPHONE)).toEqual({ ok: false, reason: "locked" });
    expect(await auth.pairingSecret()).toBeNull();

    const renewed = await auth.renewPairingSecret();
    expect(await auth.pairingLocked()).toBe(false);
    expect((await auth.pair(renewed, IPHONE)).ok).toBe(true);
  });

  it("forgets the failures after a device paired", async () => {
    const auth = new RemoteAuth(memoryStore());
    for (let round = 0; round < 3; round += 1) {
      for (let attempt = 1; attempt < MAX_PAIRING_FAILURES; attempt += 1) {
        await auth.pair("wrong", IPHONE);
      }
      expect((await auth.pair(await auth.pairingSecret(), IPHONE)).ok).toBe(true);
    }
    expect(await auth.pairingLocked()).toBe(false);
  });

  it("does not take a secret that is not a short string", async () => {
    const auth = new RemoteAuth(memoryStore());
    await auth.pairingSecret();
    expect((await auth.pair(undefined, IPHONE)).ok).toBe(false);
    expect((await auth.pair({ length: 43 }, IPHONE)).ok).toBe(false);
    expect((await auth.pair("a".repeat(5000), IPHONE)).ok).toBe(false);
  });

  it("revokes one device or all of them", async () => {
    const auth = new RemoteAuth(memoryStore());
    const pair = async () => {
      const result = await auth.pair(await auth.pairingSecret(), IPHONE);
      if (!result.ok) throw new Error("not paired");
      return result;
    };
    const first = await pair();
    const second = await pair();
    const third = await pair();
    expect(await auth.revoke(second.sessionId)).toEqual([second.sessionId]);
    expect(await auth.check(second.token)).toBeNull();
    expect(await auth.check(first.token)).toBe(first.sessionId);
    expect(await auth.revoke("no-such-session")).toEqual([]);
    expect((await auth.revoke(null)).toSorted()).toEqual(
      [first.sessionId, third.sessionId].toSorted(),
    );
    expect(await auth.check(first.token)).toBeNull();
    expect(await auth.sessions(new Set())).toEqual([]);
  });

  it("keeps sessions across a restart, and drops the ones long unused", async () => {
    const store = memoryStore();
    let now = 1_000_000;
    const auth = new RemoteAuth(store, () => now);
    const paired = await auth.pair(await auth.pairingSecret(), IPHONE);
    if (!paired.ok) throw new Error("not paired");

    const restarted = new RemoteAuth(store, () => now);
    expect(await restarted.check(paired.token)).toBe(paired.sessionId);
    now += SESSION_IDLE_MS + 1;
    expect(await restarted.check(paired.token)).toBeNull();
  });

  it("pairs a limited number of devices", async () => {
    const auth = new RemoteAuth(memoryStore());
    for (let device = 0; device < MAX_REMOTE_SESSIONS; device += 1) {
      expect((await auth.pair(await auth.pairingSecret(), IPHONE)).ok).toBe(true);
    }
    expect(await auth.pair(await auth.pairingSecret(), IPHONE)).toEqual({
      ok: false,
      reason: "full",
    });
  });

  it("starts over from a saved entry it cannot read", async () => {
    const store = memoryStore();
    store.value = "{not json";
    const auth = new RemoteAuth(store);
    expect(await auth.sessions(new Set())).toEqual([]);
    expect(await auth.pairingSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("deviceName", () => {
  it("names the browser and the system", () => {
    expect(deviceName(IPHONE)).toBe("Safari on iPhone");
    expect(
      deviceName(
        "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe("Chrome on Android");
    expect(
      deviceName(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
      ),
    ).toBe("Firefox on Windows");
    expect(deviceName(undefined)).toBe("Unknown device");
    expect(deviceName("curl/8.0")).toBe("Unknown device");
  });
});
