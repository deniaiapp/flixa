import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import { hostname } from "node:os";
import { isIPv4 } from "node:net";

/**
 * Certificates the app makes itself, for remote access on a Wi-Fi or wired address, where
 * no certificate a browser already trusts can be had (Tailscale's is for its own address):
 *
 * - its own authority, which each device installs once. It is held to this computer's kind
 *   of address: its name constraints let it sign for the private networks' addresses alone
 *   and for no DNS name, and its extended key usage for TLS servers alone. Even in other
 *   hands it cannot vouch for a website.
 * - a server certificate, signed by that authority or by itself (self-signed: browsers warn
 *   on every visit, but it encrypts all the same).
 *
 * ECDSA P-256 with SHA-256, which every browser takes. The X.509 structures are written here
 * in DER, so no library is needed; `node:crypto` makes the keys and the signatures.
 */

/** A certificate and its private key, as PEM. */
export interface CertificatePair {
  cert: string;
  key: string;
}

/** How long the authority lasts: installed once on each device, it should not run out. */
const AUTHORITY_DAYS = 3650;
/** How long a server certificate lasts: within what Apple and Chrome take (825 and 398). */
export const SERVER_DAYS = 397;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The private networks: the only addresses the authority can sign for. */
const PRIVATE_NETWORKS: ReadonlyArray<{ base: number[]; mask: number[] }> = [
  { base: [10, 0, 0, 0], mask: [255, 0, 0, 0] },
  { base: [172, 16, 0, 0], mask: [255, 240, 0, 0] },
  { base: [192, 168, 0, 0], mask: [255, 255, 0, 0] },
  // Link-local: two devices joined by a cable with no router between them.
  { base: [169, 254, 0, 0], mask: [255, 255, 0, 0] },
];

/** Whether an IPv4 address is on a private network, which the app's certificates are for. */
export function isPrivateAddress(address: string): boolean {
  if (!isIPv4(address)) {
    return false;
  }
  const bytes = address.split(".").map(Number);
  return PRIVATE_NETWORKS.some(({ base, mask }) =>
    bytes.every((byte, index) => (byte & mask[index]!) === base[index]),
  );
}

// --- DER -------------------------------------------------------------------------------

function derLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  }
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

const sequence = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const octetString = (content: Buffer) => tlv(0x04, content);
const utf8String = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
const TRUE = tlv(0x01, Buffer.from([0xff]));
/** `[n]` around an element (EXPLICIT tagging). */
const explicit = (n: number, content: Buffer) => tlv(0xa0 | n, content);

/** A non-negative INTEGER from its big-endian bytes. */
function integer(bytes: Buffer): Buffer {
  let value = bytes;
  while (value.length > 1 && value[0] === 0 && !(value[1]! & 0x80)) {
    value = value.subarray(1);
  }
  return tlv(0x02, value[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value);
}

function objectId(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const chunk = [part % 128];
    for (let value = Math.floor(part / 128); value > 0; value = Math.floor(value / 128)) {
      chunk.unshift((value % 128) | 0x80);
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** A BIT STRING of whole bytes, `unused` low bits of the last one not counted. */
function bitString(bytes: Buffer, unused = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unused]), bytes]));
}

/** UTCTime up to 2049, GeneralizedTime from 2050 (RFC 5280, 4.1.2.5). */
function time(date: Date): Buffer {
  const iso = date.toISOString();
  const digits =
    iso.slice(0, 4) +
    iso.slice(5, 7) +
    iso.slice(8, 10) +
    iso.slice(11, 13) +
    iso.slice(14, 16) +
    iso.slice(17, 19);
  return date.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`, "ascii"))
    : tlv(0x18, Buffer.from(`${digits}Z`, "ascii"));
}

/** One element of a DER structure: where its content starts and where it ends. */
function readElement(der: Buffer, offset: number): { start: number; end: number } {
  let position = offset + 1;
  const first = der[position++]!;
  let length = first;
  if (first & 0x80) {
    length = 0;
    for (let count = first & 0x7f; count > 0; count--) {
      length = length * 256 + der[position++]!;
    }
  }
  return { start: position, end: position + length };
}

/** The elements inside a constructed element, as whole slices. */
function children(der: Buffer): Buffer[] {
  const { start, end } = readElement(der, 0);
  const items: Buffer[] = [];
  for (let offset = start; offset < end;) {
    const element = readElement(der, offset);
    items.push(der.subarray(offset, element.end));
    offset = element.end;
  }
  return items;
}

// --- X.509 -----------------------------------------------------------------------------

const OID = {
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  organization: "2.5.4.10",
  subjectKeyId: "2.5.29.14",
  keyUsage: "2.5.29.15",
  subjectAltName: "2.5.29.17",
  basicConstraints: "2.5.29.19",
  nameConstraints: "2.5.29.30",
  authorityKeyId: "2.5.29.35",
  extKeyUsage: "2.5.29.37",
  serverAuth: "1.3.6.1.5.5.7.3.1",
} as const;

const SIGNATURE_ALGORITHM = sequence(objectId(OID.ecdsaWithSha256));

function distinguishedName(commonName: string): Buffer {
  return sequence(
    set(sequence(objectId(OID.organization), utf8String("Flixa App"))),
    set(sequence(objectId(OID.commonName), utf8String(commonName))),
  );
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(objectId(id), ...(critical ? [TRUE] : []), octetString(value));
}

/** A key's identifier: a hash of its SubjectPublicKeyInfo (RFC 7093, method 1's length). */
function keyId(publicKey: KeyObject): Buffer {
  const spki = publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest().subarray(0, 20);
}

function ipv4(address: string): Buffer {
  return Buffer.from(address.split(".").map(Number));
}

function toPem(der: Buffer): string {
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

function newKeyPair(): { publicKey: KeyObject; privateKey: KeyObject } {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

function keyPem(privateKey: KeyObject): string {
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

/** A serial number: 16 random bytes, positive. */
function serialNumber(): Buffer {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  return serial;
}

function signCertificate(options: {
  issuer: Buffer;
  subject: Buffer;
  notBefore: Date;
  notAfter: Date;
  publicKey: KeyObject;
  signingKey: KeyObject;
  extensions: Buffer[];
}): string {
  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(serialNumber()),
    SIGNATURE_ALGORITHM,
    options.issuer,
    sequence(time(options.notBefore), time(options.notAfter)),
    options.subject,
    options.publicKey.export({ type: "spki", format: "der" }),
    explicit(3, sequence(...options.extensions)),
  );
  const signature = sign("sha256", tbs, options.signingKey);
  return toPem(sequence(tbs, SIGNATURE_ALGORITHM, bitString(signature)));
}

/**
 * The app's own authority for this computer. It may sign for private addresses only (name
 * constraints, critical), for TLS servers only (extended key usage), and no authority under
 * it (path length 0).
 */
export function createAuthority(now: Date = new Date()): CertificatePair {
  const { publicKey, privateKey } = newKeyPair();
  const name = distinguishedName(`Flixa App local authority (${hostname()})`);
  const permitted = Buffer.concat([
    ...PRIVATE_NETWORKS.map(({ base, mask }) =>
      sequence(tlv(0x87, Buffer.from([...base, ...mask]))),
    ),
    // A name that never resolves (RFC 2606): with a DNS subtree listed, every other DNS name
    // is outside it, so the authority vouches for none.
    sequence(tlv(0x82, Buffer.from("invalid", "ascii"))),
  ]);
  const cert = signCertificate({
    issuer: name,
    subject: name,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter: new Date(now.getTime() + AUTHORITY_DAYS * DAY_MS),
    publicKey,
    signingKey: privateKey,
    extensions: [
      extension(OID.basicConstraints, true, sequence(TRUE, integer(Buffer.from([0])))),
      // keyCertSign and cRLSign.
      extension(OID.keyUsage, true, bitString(Buffer.from([0x06]), 1)),
      extension(OID.extKeyUsage, false, sequence(objectId(OID.serverAuth))),
      extension(OID.nameConstraints, true, sequence(tlv(0xa0, permitted))),
      extension(OID.subjectKeyId, false, octetString(keyId(publicKey))),
    ],
  });
  return { cert, key: keyPem(privateKey) };
}

/**
 * A server certificate for addresses of this computer: signed by `authority`, or by itself
 * when there is none. Only private addresses, unless a test asks for another
 * (`anyAddress`), to see that the authority's constraints hold.
 */
export function issueServerCertificate(
  addresses: readonly string[],
  authority: CertificatePair | null,
  now: Date = new Date(),
  anyAddress = false,
): CertificatePair {
  const listed = [...new Set(addresses)];
  if (listed.length === 0 || !listed.every((address) => anyAddress || isPrivateAddress(address))) {
    throw new Error("A certificate of the app's own is for private network addresses only.");
  }
  const { publicKey, privateKey } = newKeyPair();
  const subject = distinguishedName(`Flixa App (${listed[0]})`);
  let issuer = subject;
  let signingKey = privateKey;
  let issuerKeyId = keyId(publicKey);
  if (authority) {
    const der = new X509Certificate(authority.cert).raw;
    // TBSCertificate: version, serial, signature algorithm, issuer, validity, subject.
    issuer = children(children(der)[0]!)[5]!;
    signingKey = createPrivateKey(authority.key);
    issuerKeyId = keyId(createPublicKey(signingKey));
  }
  const cert = signCertificate({
    issuer,
    subject,
    notBefore: new Date(now.getTime() - DAY_MS),
    notAfter: new Date(now.getTime() + SERVER_DAYS * DAY_MS),
    publicKey,
    signingKey,
    extensions: [
      extension(OID.basicConstraints, true, sequence()),
      // digitalSignature.
      extension(OID.keyUsage, true, bitString(Buffer.from([0x80]), 7)),
      extension(OID.extKeyUsage, false, sequence(objectId(OID.serverAuth))),
      extension(
        OID.subjectAltName,
        false,
        sequence(...listed.map((address) => tlv(0x87, ipv4(address)))),
      ),
      extension(OID.subjectKeyId, false, octetString(keyId(publicKey))),
      extension(OID.authorityKeyId, false, sequence(tlv(0x80, issuerKeyId))),
    ],
  });
  return { cert, key: keyPem(privateKey) };
}

/** The IP addresses in a certificate's `subjectAltName` (`IP Address:192.168.1.5`). */
export function certificateAddresses(subjectAltName: string | undefined): string[] {
  return (subjectAltName ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("IP Address:"))
    .map((entry) => entry.slice("IP Address:".length).trim());
}

/** Whether a private key belongs to a certificate. */
export function pairMatches(pair: CertificatePair): boolean {
  try {
    return new X509Certificate(pair.cert).checkPrivateKey(createPrivateKey(pair.key));
  } catch {
    return false;
  }
}
