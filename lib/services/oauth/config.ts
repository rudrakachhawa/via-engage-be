/*
 * OAuth and MCP settings, read once from the environment. The defaults suit
 * local development; production must set MCP_RESOURCE_URL, OAUTH_ISSUER and
 * FRONTEND_CONSENT_URL.
 */

const trimSlash = (url: string) => url.replace(/\/+$/, "");

function positiveInt(raw: string | undefined, fallback: number): number {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : fallback;
}

const localBase = `http://localhost:${process.env.PORT || 8000}`;

export const OAUTH_ISSUER = trimSlash(process.env.OAUTH_ISSUER || localBase);
/** The MCP endpoint's URL: the audience every access token is bound to. */
export const MCP_RESOURCE_URL = trimSlash(process.env.MCP_RESOURCE_URL || `${OAUTH_ISSUER}/mcp`);
export const FRONTEND_CONSENT_URL = process.env.FRONTEND_CONSENT_URL || "http://localhost:3000/connect/authorize";

export const ACCESS_TTL_SECONDS = positiveInt(process.env.OAUTH_ACCESS_TTL_SECONDS, 60 * 60);
export const REFRESH_TTL_SECONDS = positiveInt(process.env.OAUTH_REFRESH_TTL_SECONDS, 30 * 24 * 60 * 60);
export const AUTH_REQUEST_TTL_SECONDS = 10 * 60;
export const AUTH_CODE_TTL_SECONDS = 60;

/** Where clients find the protected resource metadata (RFC 9728). */
export const RESOURCE_METADATA_URL = `${new URL(MCP_RESOURCE_URL).origin}/.well-known/oauth-protected-resource`;

/** Public site links used in error messages. */
export const SITE_URL = trimSlash(process.env.PUBLIC_SITE_URL || "https://ezzzdm.org");

if (process.env.NODE_ENV === "production" && (!process.env.MCP_RESOURCE_URL || !process.env.OAUTH_ISSUER || !process.env.FRONTEND_CONSENT_URL)) {
    console.warn("[oauth] MCP_RESOURCE_URL, OAUTH_ISSUER or FRONTEND_CONSENT_URL is not set; using localhost defaults");
}
