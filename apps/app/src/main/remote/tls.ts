import { execFile } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { findOnPath } from "../executables";
import { certificateAddresses } from "./local-cert";

/**
 * HTTPS for remote access: reading the certificate in use, and getting Tailscale's. A
 * certificate the device's browser accepts (Tailscale's for the computer's `ts.net` name,
 * one from the app's own authority or mkcert's installed on the device) is what makes the
 * connection safe on a network that does not encrypt. The app's own are in `local-cert.ts`.
 */
export interface LoadedCertificate {
  /** PEM, as the files hold them. */
  cert: Buffer;
  key: Buffer;
  /** The DNS names the certificate is for, without wildcard ones. */
  names: string[];
  /** The IP addresses it is for (the app's own certificates have these, not names). */
  addresses: string[];
  /** ISO time it stops being valid. */
  validTo: string;
}

/** The DNS names in a certificate's `subjectAltName` (`DNS:a.example, IP Address:…`). */
export function certificateNames(subjectAltName: string | undefined): string[] {
  return (subjectAltName ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("DNS:"))
    .map((entry) => entry.slice(4).trim().toLowerCase())
    .filter((name) => name && !name.includes("*"));
}

/**
 * Read a certificate and its private key. Throws, in words for Settings, when a file
 * cannot be read, they do not belong together, or the certificate is not valid now.
 */
export async function loadCertificate(
  certFile: string,
  keyFile: string,
  now: Date = new Date(),
): Promise<LoadedCertificate> {
  const read = async (path: string, what: string) => {
    try {
      return await readFile(path);
    } catch {
      throw new Error(`The ${what} file cannot be read: ${path}`);
    }
  };
  const cert = await read(certFile, "certificate");
  const key = await read(keyFile, "private key");
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(cert);
  } catch {
    throw new Error("The certificate file does not hold a certificate (PEM).");
  }
  let matches: boolean;
  try {
    matches = certificate.checkPrivateKey(createPrivateKey(key));
  } catch {
    throw new Error("The private key file does not hold a private key (PEM, without a password).");
  }
  if (!matches) {
    throw new Error("The private key does not belong to the certificate.");
  }
  if (new Date(certificate.validFrom) > now) {
    throw new Error("The certificate is not valid yet.");
  }
  if (new Date(certificate.validTo) <= now) {
    throw new Error(
      `The certificate expired on ${new Date(certificate.validTo).toISOString().slice(0, 10)}. Get a new one.`,
    );
  }
  return {
    cert,
    key,
    names: certificateNames(certificate.subjectAltName),
    addresses: certificateAddresses(certificate.subjectAltName),
    validTo: new Date(certificate.validTo).toISOString(),
  };
}

/** What `tailscale status --json` says about this computer. */
export interface TailscaleSelf {
  /** The name Tailscale issues a certificate for: `my-pc.example.ts.net`. */
  name: string;
  /** This computer's IPv4 address in the tailnet, when it has one. */
  address: string | null;
}

/** Parse `tailscale status --json`. Throws when the tailnet gives out no certificates. */
export function parseTailscaleStatus(output: string): TailscaleSelf {
  let status: unknown;
  try {
    status = JSON.parse(output);
  } catch {
    throw new Error("Tailscale answered with something that is not JSON.");
  }
  const record = (status ?? {}) as Record<string, unknown>;
  if (record["BackendState"] !== undefined && record["BackendState"] !== "Running") {
    throw new Error("Tailscale is not connected. Sign in to Tailscale and try again.");
  }
  const domains = Array.isArray(record["CertDomains"])
    ? record["CertDomains"].filter((entry): entry is string => typeof entry === "string")
    : [];
  const self = (record["Self"] ?? {}) as Record<string, unknown>;
  const dnsName = typeof self["DNSName"] === "string" ? self["DNSName"].replace(/\.$/, "") : "";
  const name = (domains.find((domain) => domain === dnsName) ?? domains[0] ?? "").toLowerCase();
  if (!name) {
    throw new Error(
      "This tailnet gives out no HTTPS certificates. Turn on MagicDNS and HTTPS certificates in the Tailscale admin console (DNS), then try again.",
    );
  }
  const addresses = Array.isArray(self["TailscaleIPs"]) ? self["TailscaleIPs"] : [];
  const address = addresses.find(
    (entry): entry is string => typeof entry === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(entry),
  );
  return { name, address: address ?? null };
}

/** The Tailscale command-line program: on PATH, or where its installers put it. */
export function findTailscale(): string | null {
  const found = findOnPath(process.platform === "win32" ? ["tailscale.exe"] : ["tailscale"]);
  if (found) {
    return found;
  }
  const usual =
    process.platform === "win32"
      ? [join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]
      : process.platform === "darwin"
        ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale"]
        : ["/usr/bin/tailscale", "/usr/sbin/tailscale"];
  return usual.find((path) => existsSync(path)) ?? null;
}

function run(program: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      program,
      args,
      { timeout: 90_000, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || stdout.trim() || error.message));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

export interface TailscaleCertificate extends TailscaleSelf {
  certFile: string;
  keyFile: string;
}

/**
 * Have Tailscale get a certificate for this computer's `ts.net` name (from Let's Encrypt,
 * through Tailscale) and write it and its key into `dir`. Only on the user's click: it
 * is Tailscale that goes to the network, with its own sign-in.
 */
export async function fetchTailscaleCertificate(dir: string): Promise<TailscaleCertificate> {
  const program = findTailscale();
  if (!program) {
    throw new Error("Tailscale was not found on this computer. Install it from tailscale.com.");
  }
  const self = parseTailscaleStatus(await run(program, ["status", "--json"]));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const certFile = join(dir, `${self.name}.crt`);
  const keyFile = join(dir, `${self.name}.key`);
  await run(program, ["cert", `--cert-file=${certFile}`, `--key-file=${keyFile}`, self.name]);
  return { ...self, certFile, keyFile };
}
