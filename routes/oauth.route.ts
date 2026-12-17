import express, { NextFunction, Request, Response } from "express";
import verifyFirebaseToken from "../middlewares/user.middleware";
import { clientIp } from "../lib/http/client-ip";
import { ServiceError, sendServiceError } from "../lib/services/errors";
import { OAuthError } from "../lib/services/oauth/errors";
import { registerClient } from "../lib/services/oauth/client.service";
import {
    decideAuthorization,
    getAuthorizationRequest,
    startAuthorization,
} from "../lib/services/oauth/authorize.service";
import { exchangeAuthorizationCode, refreshTokens, revokeToken } from "../lib/services/oauth/token.service";
import { hitBucket } from "../lib/services/rate-limit/bucket.service";

const router = express.Router();

// Registrations per IP per hour, and token requests per IP per minute.
const REGISTER_LIMIT_PER_HOUR = 20;
const TOKEN_LIMIT_PER_MINUTE = 60;

/** Sends OAuth errors as RFC 6749 JSON; anything else is a 500 without details. */
function sendOAuthError(res: Response, label: string, err: unknown) {
    if (err instanceof OAuthError) {
        if (err.status === 401) res.setHeader("WWW-Authenticate", 'Basic realm="oauth"');
        return res.status(err.status).json(err.toJSON());
    }
    console.error(`[oauth] ${label} failed:`, (err as Error)?.message || err);
    return res.status(500).json({ error: "server_error", error_description: "Something went wrong. Try again." });
}

function rateLimit(name: string, limit: number, windowSeconds: number) {
    return async (req: Request, res: Response, next: NextFunction) => {
        const result = await hitBucket(name, clientIp(req), limit, windowSeconds);
        if (result.allowed) return next();
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        return res.status(429).json({ error: "slow_down", error_description: "Too many requests. Try again later." });
    };
}

const noStore = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");
    next();
};

const escapeHtml = (text: string) =>
    text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function errorPage(message: string) {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Can't connect to EzzzDM</title>
<style>body{font-family:system-ui,sans-serif;background:#f4f5f8;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0}
main{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:32px;max-width:420px}h1{font-size:20px;margin:0 0 8px}p{color:#475569;line-height:1.5;margin:0}</style>
</head><body><main><h1>Can't connect to EzzzDM</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

// RFC 7591 Dynamic Client Registration (public clients only).
router.post("/register", rateLimit("oauth-register", REGISTER_LIMIT_PER_HOUR, 3600), noStore, async (req, res) => {
    try {
        res.status(201).json(await registerClient(req.body));
    } catch (err) {
        sendOAuthError(res, "register", err);
    }
});

// Authorization endpoint: checks the request, then sends the browser to the consent page.
router.get("/authorize", noStore, async (req, res) => {
    try {
        const outcome = await startAuthorization(req.query as Record<string, unknown>);
        if (outcome.kind === "error_page") return res.status(400).type("html").send(errorPage(outcome.message));
        return res.redirect(302, outcome.url);
    } catch (err) {
        console.error("[oauth] authorize failed:", (err as Error)?.message || err);
        return res.status(500).type("html").send(errorPage("Something went wrong. Try connecting again."));
    }
});

// For the consent page: what is being asked, by whom.
router.get("/authorize/request/:id", verifyFirebaseToken, noStore, async (req, res) => {
    try {
        res.json(await getAuthorizationRequest(req.params.id));
    } catch (err) {
        if (err instanceof ServiceError) return sendServiceError(res, err);
        console.error("[oauth] request lookup failed:", (err as Error)?.message || err);
        res.status(500).json({ error: "Internal server error" });
    }
});

// The consent page's Allow / Deny.
router.post("/authorize/decision", verifyFirebaseToken, noStore, async (req, res) => {
    try {
        if (typeof req.body?.approve !== "boolean") {
            return res.status(400).json({ error: "approve must be true or false" });
        }
        res.json(await decideAuthorization((req as any).user.id, req.body?.request_id, req.body.approve));
    } catch (err) {
        if (err instanceof ServiceError) return sendServiceError(res, err);
        console.error("[oauth] decision failed:", (err as Error)?.message || err);
        res.status(500).json({ error: "Internal server error" });
    }
});

// Token endpoint: form-encoded or JSON.
router.post("/token", rateLimit("oauth-token", TOKEN_LIMIT_PER_MINUTE, 60), noStore, async (req, res) => {
    const params = (req.body ?? {}) as Record<string, unknown>;
    try {
        switch (params.grant_type) {
            case "authorization_code":
                return res.json(await exchangeAuthorizationCode(params));
            case "refresh_token":
                return res.json(await refreshTokens(params));
            default:
                throw new OAuthError(
                    params.grant_type ? "unsupported_grant_type" : "invalid_request",
                    "grant_type must be authorization_code or refresh_token."
                );
        }
    } catch (err) {
        sendOAuthError(res, "token", err);
    }
});

// RFC 7009: always 200, whether or not the token was known.
router.post("/revoke", rateLimit("oauth-token", TOKEN_LIMIT_PER_MINUTE, 60), noStore, async (req, res) => {
    try {
        await revokeToken((req.body ?? {}) as Record<string, unknown>);
    } catch (err) {
        console.error("[oauth] revoke failed:", (err as Error)?.message || err);
    }
    res.status(200).end();
});

export default router;
