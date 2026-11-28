import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeStorage } from "electron";
import type { ApiProviderId } from "../shared/types";

export type SecretName = "flixaApiKey" | `apiKey:${ApiProviderId}`;

interface SecretFile {
  /** `safeStorage` ciphertext (base64) when the OS keychain is available, else plain text. */
  values: Partial<Record<SecretName, { encrypted: boolean; value: string }>>;
}

/**
 * API keys, encrypted with the OS keychain through Electron `safeStorage` (Keychain,
 * DPAPI, libsecret). Where no keychain exists (some Linux setups) the key is kept in a
 * file only the user can read, the same as the Flixa CLI's file fallback.
 */
export class Secrets {
  private readonly path: string;

  constructor(root: string) {
    this.path = join(root, "secrets.json");
  }

  /** Whether keys are encrypted with the OS keychain, or kept in the user-only file. */
  encryptionAvailable(): Promise<boolean> {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  async get(name: SecretName): Promise<string | null> {
    const entry = (await this.read()).values[name];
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
    const file = await this.read();
    file.values[name] = entry;
    await this.write(file);
  }

  async delete(name: SecretName): Promise<void> {
    const file = await this.read();
    delete file.values[name];
    await this.write(file);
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
