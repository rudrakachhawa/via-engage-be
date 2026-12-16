import type { Response } from "express";

/** A billing rule refused the request. Sent to the client as { error, code, ... }. */
export class BillingError extends Error {
    constructor(
        public status: number,
        public code: string,
        message: string,
        public details: Record<string, unknown> = {}
    ) {
        super(message);
    }
}

/** The user's plan doesn't allow this. The frontend shows an upgrade prompt for this code. */
export function planLimitError(feature: string, message: string, details: Record<string, unknown> = {}) {
    return new BillingError(403, "PLAN_LIMIT", message, { feature, ...details });
}

export function sendBillingError(res: Response, err: BillingError) {
    return res.status(err.status).json({ error: err.message, code: err.code, ...err.details });
}
