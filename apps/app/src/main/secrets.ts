import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";
import type { ApiProviderId, ExtraProviderId, ProviderId } from "../shared/types";

export type SecretName =
  | "flixaApiKey"
  | `apiKey:${ApiProviderId | ExtraProviderId}`
  /** An agent's environment variables, as JSON: they may hold tokens. */
  | `env:${ProviderId}`
  /** Remote access: the pairing secret and the paired devices' sessions, as JSON. */
  | "remoteAccess"
  /** Remote access: the private key of the app's own certificate authority, as PEM. */
  | "remoteAuthority";

interface SecretFile {
  /** `safeStorage` ciphertext (base64) when the OS keychain is available, else plain text. */
  values: Partial<Record<SecretName, { encrypted: boolean; value: string }>>;
}

/**
 * API keys and agents' environment variables, encrypted with the OS keychain through
 * Electron `safeStorage` (Keychain,
 * DPAPI, libsecret). Where no keychain exists (some Linux setups) the key is kept in a
 * file only the user can read, the same as the Flixa CLI's file fallback.
 */
export class Secrets {
  private readonly path: string;
  /** The last read or write of the file; the next one waits for it. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.path = join(root, "secrets.json");
  }

  /** Whether keys are encrypted with the OS keychain, or kept in the user-only file. */
  encryptionAvailable(): Promise<boolean> {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  /**
   * One read or write of the file at a time: Windows refuses to replace a file that is
   * being read, and two changes made together would lose one.
   */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.last.then(task, task);
    this.last = run.catch(() => undefined);
    return run;
  }

  async get(name: SecretName): Promise<string | null> {
    const entry = (await this.exclusive(() => this.read())).values[name];
    if (!entry) {
      return null;
    }
    if (!entry.encrypted) {
      return entry.value;
    }
    try {
      // Also reads what the synchronous `encryptString` of earlier versions wrote.
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(entry.value, "base64"),
      );
      if (shouldReEncrypt) {
        // The keychain's key was rotated: save the value again under the new one.
        await this.set(name, result).catch(() => undefined);
      }
      return result;
    } catch {
      return null;
    }
  }

  async set(name: SecretName, value: string): Promise<void> {
    // Encrypt first: the file is read and written back without a pause in between.
    const entry = (await this.encryptionAvailable())
      ? {
          encrypted: true,
          value: (await safeStorage.encryptStringAsync(value)).toString("base64"),
        }
      : { encrypted: false, value };
    await this.exclusive(async () => {
      const file = await this.read();
      file.values[name] = entry;
      await this.write(file);
    });
  }

  async delete(name: SecretName): Promise<void> {
    await this.exclusive(async () => {
      const file = await this.read();
      if (name in file.values) {
        delete file.values[name];
        await this.write(file);
      }
    });
  }

  private async read(): Promise<SecretFile> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as SecretFile;
      return { values: parsed.values ?? {} };
    } catch {
      return { values: {} };
    }
  }

  private async write(file: SecretFile): Promise<void> {
    const temp = `${this.path}.tmp`;
    await writeFile(temp, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temp, this.path);
  }
}
