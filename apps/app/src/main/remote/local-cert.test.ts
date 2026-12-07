import { createPublicKey, X509Certificate } from "node:crypto";
import { connect, createServer, type TLSSocket } from "node:tls";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  certificateAddresses,
  createAuthority,
  isPrivateAddress,
  issueServerCertificate,
  pairMatches,
  type CertificatePair,
} from "./local-cert";

/**
 * Serve TLS on 127.0.0.1 with `server` and connect as a browser at `address` would, trusting
 * `trusted` alone. The socket only listens on loopback; `address` is the name checked.
 */
async function handshake(
  server: CertificatePair,
  trusted: string,
  address: string,
): Promise<{ authorized: boolean; error: string | null }> {
  const tlsServer = createServer({ cert: server.cert, key: server.key }, (socket) => socket.end());
  await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
  const { port } = tlsServer.address() as AddressInfo;
  try {
    return await new Promise((resolve) => {
      const socket: TLSSocket = connect({
        host: "127.0.0.1",
        port,
        ca: trusted,
        rejectUnauthorized: false,
        // Check the certificate against the address the device would have used.
        checkServerIdentity: () => undefined,
      });
      socket.once("secureConnect", () => {
        const error = socket.authorizationError ? String(socket.authorizationError) : null;
        const cert = new X509Certificate(server.cert);
        const identity = cert.checkIP(address) ? null : "IP mismatch";
        resolve({ authorized: socket.authorized && !identity, error: error ?? identity });
        socket.destroy();
      });
      socket.once("error", (error) => resolve({ authorized: false, error: error.message }));
    });
  } finally {
    tlsServer.close();
  }
}

describe("isPrivateAddress", () => {
  it("takes the private networks' addresses and nothing else", () => {
    for (const address of [
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.5",
      "169.254.9.9",
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    for (const address of ["172.32.0.1", "8.8.8.8", "100.101.102.103", "127.0.0.1", "::1", "x"]) {
      expect(isPrivateAddress(address)).toBe(false);
    }
  });
});

describe("the app's own authority", () => {
  const authority = createAuthority();
  const ca = new X509Certificate(authority.cert);

  it("is an authority held to private addresses and TLS servers", () => {
    expect(ca.ca).toBe(true);
    expect(pairMatches(authority)).toBe(true);
    expect(ca.verify(ca.publicKey)).toBe(true);
    const days = (Date.parse(ca.validTo) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(3600);
  });

  it("signs a server certificate a browser that trusts it accepts", async () => {
    const server = issueServerCertificate(["192.168.1.5", "10.0.0.7"], authority);
    const leaf = new X509Certificate(server.cert);
    expect(leaf.ca).toBe(false);
    expect(leaf.checkIssued(ca)).toBe(true);
    expect(leaf.verify(createPublicKey(authority.key))).toBe(true);
    expect(certificateAddresses(leaf.subjectAltName)).toEqual(["192.168.1.5", "10.0.0.7"]);
    expect(pairMatches(server)).toBe(true);
    expect(await handshake(server, authority.cert, "192.168.1.5")).toEqual({
      authorized: true,
      error: null,
    });
    // Another address than the certificate's is refused.
    expect((await handshake(server, authority.cert, "192.168.1.6")).authorized).toBe(false);
  });

  it("vouches for no address outside the private networks, even when it signs one", async () => {
    const outside = issueServerCertificate(["8.8.8.8"], authority, new Date(), true);
    // OpenSSL refuses it for its name constraints ("permitted subtree violation"), which
    // Node reports as UNSPECIFIED; the same authority's private address passes above.
    const result = await handshake(outside, authority.cert, "8.8.8.8");
    expect(result.authorized).toBe(false);
    expect(result.error).not.toBeNull();
  });

  it("refuses to sign for an address that is not private", () => {
    expect(() => issueServerCertificate(["8.8.8.8"], authority)).toThrow(/private/);
    expect(() => issueServerCertificate([], authority)).toThrow(/private/);
  });

  it("is not trusted by a device without it", async () => {
    const server = issueServerCertificate(["192.168.1.5"], authority);
    const other = createAuthority();
    expect((await handshake(server, other.cert, "192.168.1.5")).authorized).toBe(false);
  });
});

describe("a self-signed certificate", () => {
  it("encrypts, and is trusted only where it is itself trusted", async () => {
    const server = issueServerCertificate(["192.168.1.5"], null);
    const cert = new X509Certificate(server.cert);
    expect(cert.ca).toBe(false);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect((await handshake(server, createAuthority().cert, "192.168.1.5")).authorized).toBe(false);
  });
});
