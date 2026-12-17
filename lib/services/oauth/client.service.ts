import type { OAuthClient } from "@prisma/client";
import prisma from "../../../config/prisma";
import { randomToken } from "./crypto";
import { OAuthError } from "./errors";

/*
 * Dynamic Client Registration (RFC 7591). Only public clients are accepted:
 * no client secret, PKCE protects the code exchange.
 */

const MAX_REDIRECT_URIS = 10;
const MAX_URI_LENGTH = 2000;
const MAX_NAME_LENGTH = 200;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// A native app's private-use scheme (RFC 8252 7.1) is a reverse domain name,
// so it contains a period: cursor://..., com.example.app:/... This excludes
// javascript:, data: and the like.
const PRIVATE_USE_SCHEME = /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/;

const badMetadata = (description: string) => new OAuthError("invalid_client_metadata", description);
const badRedirect = (description: string) => new OAuthError("invalid_redirect_uri", description);

/**
 * True when a redirect URI may be registered: https, http on a loopback host
 * (any port, used by desktop clients), or a native app's private-use scheme.
 * No fragment.
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
    if (typeof raw !== "string" || raw.length > MAX_URI_LENGTH) return false;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return false;
    }
    if (url.hash) return false;
    if (url.protocol === "https:") return Boolean(url.hostname);
    if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
    return PRIVATE_USE_SCHEME.test(url.protocol);
}

function optionalHttpsUri(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw !== "string" || raw.length > MAX_URI_LENGTH) throw badMetadata(`${field} must be an https URL.`);
    try {
        if (new URL(raw).protocol === "https:") return raw;
    } catch {
        // falls through
    }
    throw badMetadata(`${field} must be an https URL.`);
}

function checkList(raw: unknown, field: string, allowed: string[]) {
    if (raw === undefined) return;
    if (!Array.isArray(raw) || !raw.every((value) => typeof value === "string" && allowed.includes(value))) {
        throw badMetadata(`${field} may only contain ${allowed.join(", ")}.`);
    }
}

export async function registerClient(body: any) {
    if (!body || typeof body !== "object") throw badMetadata("The request body must be a JSON object.");

    const authMethod = body.token_endpoint_auth_method ?? "none";
    if (authMethod !== "none") {
        throw badMetadata('Only public clients are supported: token_endpoint_auth_method must be "none".');
    }
    checkList(body.grant_types, "grant_types", ["authorization_code", "refresh_token"]);
    checkList(body.response_types, "response_types", ["code"]);

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0) {
        throw badRedirect("redirect_uris must list at least one URI.");
    }
    if (redirectUris.length > MAX_REDIRECT_URIS) throw badRedirect(`At most ${MAX_REDIRECT_URIS} redirect_uris.`);
    const invalid = redirectUris.find((uri: unknown) => !isAllowedRedirectUri(uri));
    if (invalid !== undefined) {
        throw badRedirect(
            "Redirect URIs must be https, http on localhost or 127.0.0.1, or a native app scheme, with no fragment."
        );
    }

    const rawName = typeof body.client_name === "string" ? body.client_name.trim() : "";
    const client = await prisma.oAuthClient.create({
        data: {
            id: `mcp_${randomToken(18)}`,
            name: rawName.slice(0, MAX_NAME_LENGTH) || "Unnamed app",
            redirectUris: [...new Set(redirectUris as string[])],
            clientUri: optionalHttpsUri(body.client_uri, "client_uri"),
            logoUri: optionalHttpsUri(body.logo_uri, "logo_uri"),
        },
    });
    return clientMetadata(client);
}

export function clientMetadata(client: OAuthClient) {
    return {
        client_id: client.id,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(client.clientUri ? { client_uri: client.clientUri } : {}),
        ...(client.logoUri ? { logo_uri: client.logoUri } : {}),
    };
}

export function findClient(clientId: unknown): Promise<OAuthClient | null> {
    if (typeof clientId !== "string" || !clientId || clientId.length > 100) return Promise.resolve(null);
    return prisma.oAuthClient.findUnique({ where: { id: clientId } });
}
