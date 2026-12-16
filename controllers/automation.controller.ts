import { Request, Response } from 'express';
import prisma from '../config/prisma';
import {
    subscribeInstaAccount,
    unsubscribeIfNoActiveAutomations,
    WebhookSubscriptionError
} from '../lib/services/instagram/subscription.service';
import { BillingError, sendBillingError } from '../lib/services/billing/errors';
import {
    assertCanActivateAutomation,
    assertCanUseConvertToFollower
} from '../lib/services/billing/limits.service';

// Helper: Ensure id param is always a string
const getId = (id: string | string[]) => (Array.isArray(id) ? id[0] : id);

// Fields a client may change through PUT /automation/:id.
const UPDATABLE_FIELDS = [
    'name', 'description', 'triggerType', 'targetContentId',
    'targetContentType', 'targetContentUrl', 'targetThumbnailUrl', 'keywords',
    'commentReplies', 'igUserId', 'conversationStarter', 'convertToFollower', 'convertToFollowerMessage', 'responseFlow'
];

const REQUIRED_BY_TRIGGER: Record<string, string[]> = {
    DM: ['igUserId', 'name', 'triggerType', 'keywords'],
    // The trigger enum value is STORY_REPLY; keying this on 'STORY' let story
    // automations go live without an account or a story.
    STORY_REPLY: ['igUserId', 'name', 'triggerType', 'keywords', 'targetContentId'],
    COMMENT: [
        'igUserId', 'name', 'triggerType', 'keywords', 'targetContentId',
        'commentReplies', 'conversationStarter'
    ]
};
// Missing or unknown trigger type: still block activation.
const REQUIRED_FALLBACK = ['name', 'triggerType', 'keywords'];

function isEmptyValue(value: any): boolean {
    return (
        value === undefined ||
        value === null ||
        (Array.isArray(value) && value.length === 0) ||
        (typeof value === "string" && value.trim() === "")
    );
}

/**
 * Fields an automation still lacks before it may go live.
 * `effective` is the automation as it will be after the change.
 */
function findMissingActivationFields(effective: Record<string, any>): string[] {
    const missing = new Set<string>();

    if (effective.triggerType === 'COMMENT') {
        const starter = effective.conversationStarter;
        if (!starter || typeof starter !== 'object' || !starter.buttonText || !starter.message) {
            missing.add('conversationStarter');
        }
    }

    const required = REQUIRED_BY_TRIGGER[effective.triggerType] ?? REQUIRED_FALLBACK;
    for (const field of required) {
        if (isEmptyValue(effective[field])) missing.add(field);
    }

    if (effective.triggerType === 'COMMENT' && effective.convertToFollower) {
        // convertToFollowerMessage must have a message and buttons
        const followMessage = effective.convertToFollowerMessage;
        if (
            !followMessage ||
            typeof followMessage !== 'object' ||
            !followMessage.message ||
            !Array.isArray(followMessage.buttons) ||
            followMessage.buttons.length === 0
        ) {
            missing.add('convertToFollowerMessage');
        }
    }

    return [...missing];
}

function sendMissingFields(res: Response, missing: string[]) {
    return res.status(400).json({
        error: 'Some required fields are missing',
        missingFields: missing
    });
}

// Helper: send a webhook subscription failure back to the client
function sendSubscriptionError(res: Response, err: WebhookSubscriptionError) {
    return res.status(err.status).json({
        error: err.message,
        code: err.code
    });
}

// ── CREATE ──────────────────────────────
async function createAutomation(req: Request, res: Response) {
    try {
        const automation = await prisma.automation.create({
            data: {
                userId: (req as any).user.id,
                name: 'Untitled',
                isActive: false
            }
        });
        return res.status(201).json({ automation });
    } catch (err: any) {
        console.error('createAutomation error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// ── GET ALL ─────────────────────────────
async function getAutomations(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const automations = await prisma.automation.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                instaAccount: true,
                name: true,
                description: true,
                triggerType: true,
                isActive: true,
                createdAt: true,
                // The editor warns when two automations on one post share a keyword.
                igUserId: true,
                keywords: true,
                targetContentId: true
            }
        });
        return res.status(200).json({ automations });
    } catch (err: any) {
        console.error('getAutomations error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// ── GET ONE ─────────────────────────────
async function getAutomation(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const id = getId(req.params.id);
        const automation = await prisma.automation.findUnique({
            where: { id, userId },
            include: {
                instaAccount: true,
                _count: { select: { events: true } }
            }
        });
        if (!automation) {
            return res.status(404).json({ error: 'Automation not found' });
        }
        return res.status(200).json({ automation });
    } catch (err: any) {
        console.error('getAutomation error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// ── UPDATE ──────────────────────────────
async function updateAutomation(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const id = getId(req.params.id);
        const { isActive } = req.body;

        // Only include present fields
        const updateData: any = {};
        for (const field of UPDATABLE_FIELDS) {
            if (req.body[field] !== undefined) {
                if ((field === 'keywords' || field === 'commentReplies') && !Array.isArray(req.body[field])) {
                    return res.status(400).json({ error: `${field} must be an array` });
                }
                updateData[field] = req.body[field];
            }
        }
        if (isActive !== undefined) updateData.isActive = isActive;

        // Fetch current
        const existing = await prisma.automation.findUnique({
            where: { id, userId }
        });
        if (!existing) {
            return res.status(404).json({ error: 'Automation not found' });
        }

        // Turning on the follow-gate needs a plan that has it, even on a draft.
        if (updateData.convertToFollower === true && !existing.convertToFollower) {
            await assertCanUseConvertToFollower(userId);
        }

        // Check for required fields if automation will be active
        const willBeActive = isActive === true || (isActive === undefined && existing.isActive === true);
        if (willBeActive) {
            // Incoming values overwrite existing ones
            const effective: Record<string, any> = { ...existing, ...updateData };

            const missing = findMissingActivationFields(effective);
            if (missing.length > 0) {
                return sendMissingFields(res, missing);
            }

            // Plan limits are checked when an automation goes live. One that
            // is already live keeps running if the plan later shrinks.
            if (!existing.isActive) {
                await assertCanActivateAutomation(userId, id, effective);
            }

            // Make sure Instagram sends webhooks for this account before the
            // automation goes live. Subscribing is idempotent.
            if (effective.igUserId) {
                await subscribeInstaAccount(effective.igUserId);
            }
        }

        const automation = await prisma.automation.update({
            where: { id, userId },
            data: updateData,
            include: { _count: { select: { events: true } } }
        });

        // If this automation was active on an account and no longer is
        // (paused, or moved to another IG account), drop that account's
        // subscription when nothing else is active on it.
        if (existing.isActive && existing.igUserId &&
            (!automation.isActive || automation.igUserId !== existing.igUserId)) {
            await unsubscribeIfNoActiveAutomations(existing.igUserId);
        }

        return res.status(200).json({ automation });
    } catch (err: any) {
        if (err instanceof WebhookSubscriptionError) {
            return sendSubscriptionError(res, err);
        }
        if (err instanceof BillingError) {
            return sendBillingError(res, err);
        }
        if (err.code === 'P2025') {
            return res.status(404).json({ error: 'Automation not found' });
        }
        console.error('updateAutomation error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// ── DELETE ──────────────────────────────
async function deleteAutomation(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const id = getId(req.params.id);
        const existing = await prisma.automation.findUnique({ where: { id, userId } });
        if (!existing) {
            return res.status(404).json({ error: 'Automation not found' });
        }
        await prisma.automation.delete({ where: { id, userId } });

        if (existing.isActive) {
            await unsubscribeIfNoActiveAutomations(existing.igUserId);
        }

        return res.status(200).json({ message: 'Automation deleted' });
    } catch (err: any) {
        if (err.code === 'P2025') {
            return res.status(404).json({ error: 'Automation not found' });
        }
        console.error('deleteAutomation error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// ── TOGGLE (pause / resume) ─────────────
async function toggleAutomation(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const id = getId(req.params.id);

        const current = await prisma.automation.findUnique({ where: { id, userId } });
        if (!current) {
            return res.status(404).json({ error: 'Automation not found' });
        }

        const willBeActive = !current.isActive;
        if (willBeActive) {
            const missing = findMissingActivationFields(current);
            if (missing.length > 0) {
                return sendMissingFields(res, missing);
            }

            await assertCanActivateAutomation(userId, id, current);

            // Subscribe before activating, so an "active" automation is never
            // left without webhooks.
            if (current.igUserId) {
                await subscribeInstaAccount(current.igUserId);
            }
        }

        const automation = await prisma.automation.update({
            where: { id, userId },
            data: { isActive: willBeActive }
        });

        if (!automation.isActive) {
            await unsubscribeIfNoActiveAutomations(automation.igUserId);
        }

        return res.status(200).json({
            automation,
            message: automation.isActive ? 'Automation resumed' : 'Automation paused'
        });
    } catch (err: any) {
        if (err instanceof WebhookSubscriptionError) {
            return sendSubscriptionError(res, err);
        }
        if (err instanceof BillingError) {
            return sendBillingError(res, err);
        }
        console.error('toggleAutomation error:', err);
        return res.status(500).json({ error: 'Internal server error' });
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