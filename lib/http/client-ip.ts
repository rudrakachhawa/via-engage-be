import type { Request } from "express";

/**
 * The caller's IP. Production runs behind a Cloudflare tunnel, which sets
 * CF-Connecting-IP; otherwise the socket address is used. X-Forwarded-For is
 * not trusted: any client can set it.
 */
export function clientIp(req: Request): string {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf) return cf;
    return req.socket.remoteAddress || "unknown";
}
