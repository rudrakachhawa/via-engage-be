import express, { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import mcpAuth from "../middlewares/mcp-auth.middleware";
import { createMcpServer } from "../lib/mcp/server";
import { TOOL_SCOPES, type McpContext } from "../lib/mcp/toolkit";
import { RESOURCE_METADATA_URL } from "../lib/services/oauth/config";
import { hitBucket } from "../lib/services/rate-limit/bucket.service";

/*
 * The MCP endpoint (Streamable HTTP, stateless): every POST gets its own
 * server and transport, bound to the caller. No sessions, so GET (server
 * stream) and DELETE (end session) are not supported.
 */

const router = express.Router();

// MCP requests per user per minute.
const MCP_LIMIT_PER_MINUTE = 120;

/** The first tool call in the body whose scope the grant lacks. */
function missingScope(body: unknown, scopes: string[]): string | null {
    const messages = Array.isArray(body) ? body : [body];
    for (const message of messages) {
        if (message?.method !== "tools/call") continue;
        const required = TOOL_SCOPES.get(String(message?.params?.name));
        if (required && !scopes.includes(required)) return required;
    }
    return null;
}

router.post("/", mcpAuth, async (req: Request, res: Response) => {
    const ctx: McpContext = (req as any).mcp;

    const limit = await hitBucket("mcp", ctx.userId, MCP_LIMIT_PER_MINUTE, 60);
    if (!limit.allowed) {
        res.setHeader("Retry-After", String(limit.retryAfterSeconds));
        return res.status(429).json({
            jsonrpc: "2.0",
            error: { code: -32000, message: `Too many requests. Try again in ${limit.retryAfterSeconds} seconds.` },
            id: null,
        });
    }

    // A tool outside the grant's scopes: ask the client to step up (MCP authorization spec).
    const scope = missingScope(req.body, ctx.scopes);
    if (scope) {
        res.setHeader(
            "WWW-Authenticate",
            `Bearer error="insufficient_scope", scope="${[...new Set([...ctx.scopes, scope])].join(" ")}", resource_metadata="${RESOURCE_METADATA_URL}"`
        );
        return res.status(403).json({
            error: "insufficient_scope",
            error_description: `This tool needs the ${scope} permission. Reconnect EzzzDM and allow it.`,
        });
    }

    const server = createMcpServer(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
        transport.close().catch(() => undefined);
        server.close().catch(() => undefined);
    });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (err) {
        console.error("[mcp] request failed:", (err as Error)?.message || err);
        if (!res.headersSent) {
            res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
        }
    }
});

const methodNotAllowed = (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed: this server is stateless, use POST." },
        id: null,
    });
};
router.get("/", methodNotAllowed);
router.delete("/", methodNotAllowed);

export default router;
