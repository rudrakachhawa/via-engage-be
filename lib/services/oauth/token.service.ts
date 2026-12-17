import type { OAuthGrant } from "@prisma/client";
import prisma from "../../../config/prisma";
import { ACCESS_TTL_SECONDS, MCP_RESOURCE_URL, REFRESH_TTL_SECONDS } from "./config";
import { hashToken, randomToken, verifyPkceS256 } from "./crypto";
import { OAuthError } from "./errors";

/*
 * The token endpoint (authorization_code and refresh_token grants),
 * revocation (RFC 7009) and access-token checks for the MCP endpoint.
 *
 * Access and refresh tokens are opaque random values; only their SHA-256 is
 * stored. Every refresh rotates the refresh token. A code or refresh token
 * that comes back after use means it leaked: everything issued from it is
 * revoked.
 */

export type TokenResponse = {
    access_token: string;
    token_type: "Bearer";
    expires_in: number;
    refresh_token: string;
    scope: string;
};

const invalidGrant = (description: string) => new OAuthError("invalid_grant", description);
const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const sameResource = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** Revoke a grant and every token in it. */
export async function revokeGrant(grantId: string): Promise<void> {
    const now = new Date();
    await prisma.$transaction([
        prisma.oAuthGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: now } }),
        prisma.oAuthToken.updateMany({ where: { grantId, revokedAt: null }, data: { revokedAt: now } }),
    ]);
}

/** A new access and refresh token in `grant`. */
async function issueTokens(grant: OAuthGrant): Promise<TokenResponse> {
    const access = randomToken(32);
    const refresh = randomToken(32);
    const now = Date.now();
    await prisma.oAuthToken.createMany({
        data: [
            {
                tokenHash: hashToken(access),
                type: "ACCESS",
                grantId: grant.id,
                expiresAt: new Date(now + ACCESS_TTL_SECONDS * 1000),
            },
            {
                tokenHash: hashToken(refresh),
                type: "REFRESH",
                grantId: grant.id,
                expiresAt: new Date(now + REFRESH_TTL_SECONDS * 1000),
            },
        ],
    });
    return {
        access_token: access,
        token_type: "Bearer",
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: refresh,
        scope: grant.scopes.join(" "),
    };
}

async function requireClient(clientId: string | undefined) {
    if (!clientId) throw new OAuthError("invalid_request", "client_id is required.");
    const client = await prisma.oAuthClient.findUnique({ where: { id: clientId } });
    if (!client) throw new OAuthError("invalid_client", "Unknown client_id.", 401);
    return client;
}

/** grant_type=authorization_code */
export async function exchangeAuthorizationCode(params: Record<string, unknown>): Promise<TokenResponse> {
    const code = str(params.code);
    const verifier = params.code_verifier;
    const redirectUri = str(params.redirect_uri);
    const resource = str(params.resource);
    if (!code) throw new OAuthError("invalid_request", "code is required.");
    if (!verifier) throw new OAuthError("invalid_request", "code_verifier is required.");
    const client = await requireClient(str(params.client_id));

    const codeHash = hashToken(code);
    const row = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash } });
    if (!row) throw invalidGrant("The authorization code is not valid.");

    if (row.usedAt) {
        // A used code came back: whoever has it may have the tokens too.
        if (row.grantId) await revokeGrant(row.grantId);
        throw invalidGrant("The authorization code was already used.");
    }
    if (row.expiresAt.getTime() <= Date.now()) throw invalidGrant("The authorization code has expired.");
    if (row.clientId !== client.id) throw invalidGrant("The authorization code was issued to another client.");
    // The redirect URI is always bound to the code; a client that sends it
    // must send the same one.
    if (redirectUri !== undefined && redirectUri !== row.redirectUri) {
        throw invalidGrant("redirect_uri doesn't match the authorization request.");
    }
    if (resource !== undefined && !sameResource(resource, row.resource)) {
        throw new OAuthError("invalid_target", `resource must be ${row.resource}.`);
    }
    if (!verifyPkceS256(verifier, row.codeChallenge)) throw invalidGrant("PKCE verification failed.");

    // Claim the code and create its grant together, so a used code always
    // names the grant to revoke if it comes back.
    const grant = await prisma.$transaction(async (tx) => {
        const claimed = await tx.oAuthAuthorizationCode.updateMany({
            where: { codeHash, usedAt: null },
            data: { usedAt: new Date() },
        });
        if (claimed.count !== 1) return null;
        const created = await tx.oAuthGrant.create({
            data: { userId: row.userId, clientId: row.clientId, scopes: row.scopes, resource: row.resource },
        });
        await tx.oAuthAuthorizationCode.update({ where: { codeHash }, data: { grantId: created.id } });
        return created;
    });
    if (!grant) {
        // A concurrent exchange of the same code won: revoke what it got.
        const winner = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash } });
        if (winner?.grantId) await revokeGrant(winner.grantId);
        throw invalidGrant("The authorization code was already used.");
    }
    return issueTokens(grant);
}

/** grant_type=refresh_token. The presented refresh token is rotated. */
export async function refreshTokens(params: Record<string, unknown>): Promise<TokenResponse> {
    const refresh = str(params.refresh_token);
    if (!refresh) throw new OAuthError("invalid_request", "refresh_token is required.");
    const client = await requireClient(str(params.client_id));

    const tokenHash = hashToken(refresh);
    const token = await prisma.oAuthToken.findUnique({ where: { tokenHash }, include: { grant: true } });
    if (!token || token.type !== "REFRESH") throw invalidGrant("The refresh token is not valid.");
    if (token.grant.clientId !== client.id) throw invalidGrant("The refresh token was issued to another client.");
    if (token.grant.revokedAt || token.revokedAt) throw invalidGrant("Access was revoked. Connect again.");

    if (token.rotatedAt) {
        // A refresh token that was already exchanged: revoke the whole family.
        await revokeGrant(token.grantId);
        throw invalidGrant("The refresh token was already used. Access was revoked; connect again.");
    }
    if (token.expiresAt.getTime() <= Date.now()) throw invalidGrant("The refresh token has expired. Connect again.");

    const rotated = await prisma.oAuthToken.updateMany({
        where: { tokenHash, rotatedAt: null, revokedAt: null },
        data: { rotatedAt: new Date() },
    });
    if (rotated.count !== 1) {
        // Two refreshes with the same token at once: treat as reuse.
        await revokeGrant(token.grantId);
        throw invalidGrant("The refresh token was already used. Access was revoked; connect again.");
    }
    return issueTokens(token.grant);
}

/**
 * RFC 7009. Revoking a refresh token revokes its whole grant; revoking an
 * access token revokes only that token. Unknown tokens are ignored.
 */
export async function revokeToken(params: Record<string, unknown>): Promise<void> {
    const raw = str(params.token);
    if (!raw) return;
    const token = await prisma.oAuthToken.findUnique({ where: { tokenHash: hashToken(raw) } });
    if (!token) return;
    // A client may only revoke its own tokens; others are silently ignored.
    const clientId = str(params.client_id);
    if (clientId) {
        const grant = await prisma.oAuthGrant.findUnique({ where: { id: token.grantId }, select: { clientId: true } });
        if (grant?.clientId !== clientId) return;
    }
    if (token.type === "REFRESH") {
        await revokeGrant(token.grantId);
    } else {
        await prisma.oAuthToken.updateMany({ where: { id: token.id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
}

export type AccessContext = {
    userId: string;
    clientId: string;
    clientName: string;
    grantId: string;
    scopes: string[];
};

// lastUsedAt is written at most this often per grant.
const LAST_USED_INTERVAL_MS = 60 * 1000;

/**
 * The grant behind a bearer token, when it is a live access token for the
 * MCP resource. Null for anything else.
 */
export async function verifyAccessToken(raw: string): Promise<AccessContext | null> {
    if (!raw || raw.length > 200) return null;
    const token = await prisma.oAuthToken.findUnique({
        where: { tokenHash: hashToken(raw) },
        include: { grant: { include: { client: { select: { name: true } } } } },
    });
    if (!token || token.type !== "ACCESS" || token.revokedAt) return null;
    if (token.expiresAt.getTime() <= Date.now()) return null;
    const { grant } = token;
    if (grant.revokedAt || !sameResource(grant.resource, MCP_RESOURCE_URL)) return null;

    if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > LAST_USED_INTERVAL_MS) {
        await prisma.oAuthGrant
            .update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } })
            .catch((err) => console.error("[oauth] lastUsedAt update failed", err?.message || err));
    }
    return {
        userId: grant.userId,
        clientId: grant.clientId,
        clientName: grant.client.name,
        grantId: grant.id,
        scopes: grant.scopes,
    };
}
