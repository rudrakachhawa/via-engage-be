import type { Response } from "express";

/**
 * A request the service refused, with the exact status and JSON body the REST
 * API sends for it. Other callers (the MCP tools) read `status`, `code` and
 * `message` and word the error for themselves.
 */
export class ServiceError extends Error {
    constructor(
        public status: number,
        public body: { error: string; code?: string; [key: string]: unknown }
    ) {
        super(body.error);
        this.name = "ServiceError";
    }

    get code(): string | undefined {
        return this.body.code;
    }
}

export const notFound = (what: string) => new ServiceError(404, { error: `${what} not found` });

export function sendServiceError(res: Response, err: ServiceError) {
    return res.status(err.status).json(err.body);
}
