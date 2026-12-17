import { Request, Response, NextFunction } from "express";
import prisma from "../config/prisma";
import { RESOURCE_METADATA_URL } from "../lib/services/oauth/config";
import { verifyAccessToken } from "../lib/services/oauth/token.service";
import type { McpContext } from "../lib/mcp/toolkit";

/*
 * Bearer auth for /mcp: an EzzzDM-issued access token for the MCP resource.
 * Without one, 401 with the WWW-Authenticate header that points MCP clients
 * at the OAuth metadata, which starts their sign-in flow.
 */

function unauthorized(res: Response, error?: "invalid_token", description?: string) {
    const params = [`resource_metadata="${RESOURCE_METADATA_URL}"`];
    if (error) params.push(`error="${error}"`, `error_description="${description}"`);
    res.setHeader("WWW-Authenticate", `Bearer ${params.join(", ")}`);
    return res.status(401).json({
        error: error ?? "unauthorized",
        error_description: description ?? "Sign in to EzzzDM to use this connector.",
    });
}

export default async function mcpAuth(req: Request, res: Response, next: NextFunction) {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return unauthorized(res);

    try {
        const access = await verifyAccessToken(token);
        if (!access) return unauthorized(res, "invalid_token", "The access token is invalid, expired or revoked.");

        // Loaded the way user.middleware.ts loads it.
        const user = await prisma.user.findUnique({
            where: { id: access.userId },
            include: { instaAccounts: true },
        });
        if (!user) return unauthorized(res, "invalid_token", "The account no longer exists.");

        const ctx: McpContext = {
            userId: user.id,
            email: user.email,
            instaAccounts: user.instaAccounts,
            clientName: access.clientName,
            scopes: access.scopes,
        };
        (req as any).mcp = ctx;
        next();
    } catch (err) {
        console.error("[mcp] auth failed:", (err as Error)?.message || err);
        return res.status(500).json({ error: "server_error" });
    }
}
