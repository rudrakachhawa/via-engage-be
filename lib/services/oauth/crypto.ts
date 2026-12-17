import { createHash, randomBytes, timingSafeEqual } from "crypto";

/** A new random credential: 32 bytes, base64url. */
export function randomToken(bytes = 32): string {
    return randomBytes(bytes).toString("base64url");
}

/** How a credential is stored: its SHA-256, hex. */
export function hashToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
}

// RFC 7636: 43 to 128 characters of [A-Z a-z 0-9 - . _ ~].
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
// An S256 challenge is a base64url SHA-256: 43 characters.
const CHALLENGE_PATTERN = /^[A-Za-z0-9\-_]{43}$/;

export function isValidCodeChallenge(challenge: unknown): challenge is string {
    return typeof challenge === "string" && CHALLENGE_PATTERN.test(challenge);
}

/** True when `verifier` is the PKCE S256 verifier of `challenge`. */
export function verifyPkceS256(verifier: unknown, challenge: string): boolean {
    if (typeof verifier !== "string" || !VERIFIER_PATTERN.test(verifier)) return false;
    const computed = Buffer.from(createHash("sha256").update(verifier, "ascii").digest("base64url"));
    const expected = Buffer.from(challenge);
    return computed.length === expected.length && timingSafeEqual(computed, expected);
}
