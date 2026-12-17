import prisma from "../../../config/prisma";
import { ServiceError } from "../errors";
import {
    AUTH_CODE_TTL_SECONDS,
    AUTH_REQUEST_TTL_SECONDS,
    FRONTEND_CONSENT_URL,
    MCP_RESOURCE_URL,
    OAUTH_ISSUER,
} from "./config";
import { findClient } from "./client.service";
import { hashToken, isValidCodeChallenge, randomToken } from "./crypto";
import { describeScopes, parseScopeParam } from "./scopes";

/*
 * The authorization endpoint: GET /oauth/authorize checks the request and
 * sends the browser to the consent page, which reads the request and posts
 * the user's decision. Approval issues a single-use, 60-second code.
 */

const MAX_STATE_LENGTH = 1024;

export type AuthorizeOutcome =
    // The request can't be trusted to redirect anywhere: show this message.
    | { kind: "error_page"; message: string }
    | { kind: "redirect"; url: string };

const sameResource = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** redirectUri with OAuth response parameters added (and RFC 9207's iss). */
function withParams(redirectUri: string, params: Record<string, string | null | undefined>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) url.searchParams.set(key, value);
    }
    url.searchParams.set("iss", OAUTH_ISSUER);
    return url.toString();
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

export async function startAuthorization(query: Record<string, unknown>): Promise<AuthorizeOutcome> {
    const client = await findClient(query.client_id);
    if (!client) {
        return { kind: "error_page", message: "This app isn't registered with EzzzDM. Remove the connector and add it again." };
    }

    // Exact match only. Without redirect_uri, a client with a single one uses it.
    const requested = str(query.redirect_uri);
    const redirectUri = requested ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
        return { kind: "error_page", message: "The app sent a redirect address it didn't register, so EzzzDM can't send you back to it." };
    }

    // From here on errors go back to the client.
    const state = str(query.state);
    const fail = (error: string, description: string): AuthorizeOutcome => ({
        kind: "redirect",
        url: withParams(redirectUri, { error, error_description: description, state }),
    });

    if (query.response_type !== "code") return fail("unsupported_response_type", "response_type must be code.");
    if (query.code_challenge_method !== "S256") {
        return fail("invalid_request", "PKCE is required with code_challenge_method=S256.");
    }
    if (!isValidCodeChallenge(query.code_challenge)) {
        return fail("invalid_request", "code_challenge must be a base64url SHA-256 (43 characters).");
    }
    if (state !== undefined && state.length > MAX_STATE_LENGTH) return fail("invalid_request", "state is too long.");
    const scopes = parseScopeParam(query.scope);
    if (!scopes) return fail("invalid_scope", "The request names a scope EzzzDM doesn't have.");
    const resource = str(query.resource);
    if (resource !== undefined && !sameResource(resource, MCP_RESOURCE_URL)) {
        return fail("invalid_target", `resource must be ${MCP_RESOURCE_URL}.`);
    }

    const request = await prisma.oAuthAuthorizationRequest.create({
        data: {
            id: randomToken(24),
            clientId: client.id,
            redirectUri,
            codeChallenge: query.code_challenge as string,
            scopes,
            resource: MCP_RESOURCE_URL,
            state: state ?? null,
            expiresAt: new Date(Date.now() + AUTH_REQUEST_TTL_SECONDS * 1000),
        },
    });

    const consent = new URL(FRONTEND_CONSENT_URL);
    consent.searchParams.set("request_id", request.id);
    return { kind: "redirect", url: consent.toString() };
}

const REQUEST_NOT_FOUND = () =>
    new ServiceError(404, {
        error: "This connection request isn't valid. Start connecting again from your assistant.",
        code: "REQUEST_NOT_FOUND",
    });
const REQUEST_EXPIRED = () =>
    new ServiceError(410, {
        error: "This connection request has expired. Start connecting again from your assistant.",
        code: "REQUEST_EXPIRED",
    });

/** What the consent page shows for a pending request. */
export async function getAuthorizationRequest(id: unknown) {
    if (typeof id !== "string" || !id) throw REQUEST_NOT_FOUND();
    const request = await prisma.oAuthAuthorizationRequest.findUnique({ where: { id } });
    if (!request) throw REQUEST_NOT_FOUND();
    if (request.expiresAt.getTime() <= Date.now()) throw REQUEST_EXPIRED();
    const client = await prisma.oAuthClient.findUnique({ where: { id: request.clientId } });
    if (!client) throw REQUEST_NOT_FOUND();

    return {
        requestId: request.id,
        client: { name: client.name, clientUri: client.clientUri, logoUri: client.logoUri },
        scopes: describeScopes(request.scopes),
        redirectHost: new URL(request.redirectUri).host || new URL(request.redirectUri).protocol.replace(/:$/, ""),
        expiresAt: request.expiresAt,
    };
}

/**
 * The user approved or denied a pending request. The request is used up
 * either way. Returns where to send the browser.
 */
export async function decideAuthorization(userId: string, id: unknown, approve: boolean) {
    if (typeof id !== "string" || !id) throw REQUEST_NOT_FOUND();
    // Deleting claims the request, so two decisions can't both issue a code.
    const request = await prisma.oAuthAuthorizationRequest
        .delete({ where: { id } })
        .catch(() => null);
    if (!request) throw REQUEST_NOT_FOUND();
    if (request.expiresAt.getTime() <= Date.now()) throw REQUEST_EXPIRED();

    if (!approve) {
        return {
            redirect_url: withParams(request.redirectUri, {
                error: "access_denied",
                error_description: "The user denied access.",
                state: request.state,
            }),
        };
    }

    const code = randomToken(32);
    await prisma.oAuthAuthorizationCode.create({
        data: {
            codeHash: hashToken(code),
            userId,
            clientId: request.clientId,
            redirectUri: request.redirectUri,
            codeChallenge: request.codeChallenge,
            scopes: request.scopes,
            resource: request.resource,
            expiresAt: new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000),
        },
    });
    return { redirect_url: withParams(request.redirectUri, { code, state: request.state }) };
}
