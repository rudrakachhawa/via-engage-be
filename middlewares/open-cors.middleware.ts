import { Request, Response, NextFunction } from "express";

/*
 * CORS for the OAuth and MCP endpoints, which browser-based MCP clients call
 * from any origin. They use bearer tokens, never cookies, so credentials are
 * not allowed. Every other route keeps the app's own CORS policy.
 */

const OPEN_PATHS = [/^\/\.well-known\//, /^\/oauth\/(register|token|revoke)$/, /^\/mcp$/];

export function isOpenCorsPath(path: string): boolean {
    return OPEN_PATHS.some((pattern) => pattern.test(path));
}

export default function openCors(req: Request, res: Response, next: NextFunction) {
    if (!isOpenCorsPath(req.path)) return next();
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    res.header(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,Accept,Mcp-Session-Id,Mcp-Protocol-Version,Last-Event-ID"
    );
    res.header("Access-Control-Expose-Headers", "WWW-Authenticate,Mcp-Session-Id");
    res.header("Access-Control-Max-Age", "86400");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
}
