import { Request, Response } from 'express';
import { WebhookSubscriptionError } from '../lib/services/instagram/subscription.service';
import { BillingError, sendBillingError } from '../lib/services/billing/errors';
import { ServiceError, sendServiceError } from '../lib/services/errors';
import * as automations from '../lib/services/automations/automation.service';

// Helper: Ensure id param is always a string
const getId = (id: string | string[]) => (Array.isArray(id) ? id[0] : id);

/** Sends the response for an error a service threw, or a 500. */
function sendError(res: Response, label: string, err: unknown) {
    if (err instanceof ServiceError) return sendServiceError(res, err);
    if (err instanceof WebhookSubscriptionError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
    }
    if (err instanceof BillingError) return sendBillingError(res, err);
    console.error(`${label} error:`, err);
    return res.status(500).json({ error: 'Internal server error' });
}

// ── CREATE ──────────────────────────────
async function createAutomation(req: Request, res: Response) {
    try {
        const automation = await automations.createDraft((req as any).user.id);
        return res.status(201).json({ automation });
    } catch (err) {
        return sendError(res, 'createAutomation', err);
    }
}

// ── GET ALL ─────────────────────────────
async function getAutomations(req: Request, res: Response) {
    try {
        const list = await automations.listAutomations((req as any).user.id);
        return res.status(200).json({ automations: list });
    } catch (err) {
        return sendError(res, 'getAutomations', err);
    }
}

// ── GET ONE ─────────────────────────────
async function getAutomation(req: Request, res: Response) {
    try {
        const automation = await automations.getAutomation((req as any).user.id, getId(req.params.id));
        return res.status(200).json({ automation });
    } catch (err) {
        return sendError(res, 'getAutomation', err);
    }
}

// ── UPDATE ──────────────────────────────
async function updateAutomation(req: Request, res: Response) {
    try {
        const automation = await automations.updateAutomation(
            (req as any).user.id,
            getId(req.params.id),
            req.body ?? {}
        );
        return res.status(200).json({ automation });
    } catch (err) {
        return sendError(res, 'updateAutomation', err);
    }
}

// ── DELETE ──────────────────────────────
async function deleteAutomation(req: Request, res: Response) {
    try {
        await automations.deleteAutomation((req as any).user.id, getId(req.params.id));
        return res.status(200).json({ message: 'Automation deleted' });
    } catch (err) {
        return sendError(res, 'deleteAutomation', err);
    }
}

// ── TOGGLE (pause / resume) ─────────────
async function toggleAutomation(req: Request, res: Response) {
    try {
        const result = await automations.toggleAutomation((req as any).user.id, getId(req.params.id));
        return res.status(200).json(result);
    } catch (err) {
        return sendError(res, 'toggleAutomation', err);
    }
}

export {
    createAutomation,
    getAutomations,
    getAutomation,
    updateAutomation,
    deleteAutomation,
    toggleAutomation
};
