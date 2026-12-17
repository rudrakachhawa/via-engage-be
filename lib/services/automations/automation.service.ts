import type { Automation } from '@prisma/client';
import prisma from '../../../config/prisma';
import { ServiceError } from '../errors';
import {
    subscribeInstaAccount,
    unsubscribeIfNoActiveAutomations,
} from '../instagram/subscription.service';
import {
    assertCanActivateAutomation,
    assertCanUseConvertToFollower,
} from '../billing/limits.service';

/*
 * Automations: create, read, change, turn on and off, delete. Used by the
 * REST controller and the MCP tools. Errors are thrown as ServiceError (with
 * the REST status and body), BillingError or WebhookSubscriptionError.
 */

// Fields a client may change through PUT /automation/:id.
export const UPDATABLE_FIELDS = [
    'name', 'description', 'triggerType', 'targetContentId',
    'targetContentType', 'targetContentUrl', 'targetThumbnailUrl', 'keywords',
    'commentReplies', 'igUserId', 'conversationStarter', 'convertToFollower', 'convertToFollowerMessage', 'responseFlow'
] as const;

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

const AUTOMATION_NOT_FOUND = () => new ServiceError(404, { error: 'Automation not found' });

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
export function findMissingActivationFields(effective: Record<string, any>): string[] {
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

function missingFieldsError(missing: string[]) {
    return new ServiceError(400, {
        error: 'Some required fields are missing',
        missingFields: missing
    });
}

const isRecordNotFound = (err: any) => err?.code === 'P2025';

/** A new, empty draft automation. */
export function createDraft(userId: string) {
    return prisma.automation.create({
        data: {
            userId,
            name: 'Untitled',
            isActive: false
        }
    });
}

/** The user's automations, newest first, optionally of one account or state. */
export function listAutomations(userId: string, filter: { igUserId?: string; isActive?: boolean } = {}) {
    return prisma.automation.findMany({
        where: {
            userId,
            ...(filter.igUserId !== undefined ? { igUserId: filter.igUserId } : {}),
            ...(filter.isActive !== undefined ? { isActive: filter.isActive } : {}),
        },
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
}

/** One of the user's automations, with its account and event count. Throws 404. */
export async function getAutomation(userId: string, id: string) {
    const automation = await prisma.automation.findUnique({
        where: { id, userId },
        include: {
            instaAccount: true,
            _count: { select: { events: true } }
        }
    });
    if (!automation) throw AUTOMATION_NOT_FOUND();
    return automation;
}

/**
 * Change an automation. `changes` holds any of UPDATABLE_FIELDS and isActive;
 * undefined fields are left as they are. When the automation is or will be
 * live, it must have every field its trigger needs and fit the plan.
 */
export async function updateAutomation(userId: string, id: string, changes: Record<string, any>) {
    const { isActive } = changes;

    // Only include present fields
    const updateData: Record<string, any> = {};
    for (const field of UPDATABLE_FIELDS) {
        if (changes[field] !== undefined) {
            if ((field === 'keywords' || field === 'commentReplies') && !Array.isArray(changes[field])) {
                throw new ServiceError(400, { error: `${field} must be an array` });
            }
            updateData[field] = changes[field];
        }
    }
    if (isActive !== undefined) updateData.isActive = isActive;

    // An automation can only be moved to one of the user's own accounts.
    if (typeof updateData.igUserId === 'string') {
        const owned = await prisma.instaAccount.findFirst({
            where: { igUserId: updateData.igUserId, userId },
            select: { id: true },
        });
        if (!owned) throw new ServiceError(404, { error: 'Instagram account not found' });
    }

    try {
        // Fetch current
        const existing = await prisma.automation.findUnique({
            where: { id, userId }
        });
        if (!existing) throw AUTOMATION_NOT_FOUND();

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
            if (missing.length > 0) throw missingFieldsError(missing);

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

        return automation;
    } catch (err) {
        if (isRecordNotFound(err)) throw AUTOMATION_NOT_FOUND();
        throw err;
    }
}

/** Delete one of the user's automations. Throws 404. */
export async function deleteAutomation(userId: string, id: string): Promise<Automation> {
    try {
        const existing = await prisma.automation.findUnique({ where: { id, userId } });
        if (!existing) throw AUTOMATION_NOT_FOUND();
        await prisma.automation.delete({ where: { id, userId } });

        if (existing.isActive) {
            await unsubscribeIfNoActiveAutomations(existing.igUserId);
        }
        return existing;
    } catch (err) {
        if (isRecordNotFound(err)) throw AUTOMATION_NOT_FOUND();
        throw err;
    }
}

/** Turn an automation on or off, checking what going live needs. */
async function applyActive(userId: string, current: Automation, willBeActive: boolean) {
    const id = current.id;
    if (willBeActive) {
        const missing = findMissingActivationFields(current);
        if (missing.length > 0) throw missingFieldsError(missing);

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

    return {
        automation,
        message: automation.isActive ? 'Automation resumed' : 'Automation paused'
    };
}

/** Pause a live automation or resume a paused one. Throws 404. */
export async function toggleAutomation(userId: string, id: string) {
    const current = await prisma.automation.findUnique({ where: { id, userId } });
    if (!current) throw AUTOMATION_NOT_FOUND();
    return applyActive(userId, current, !current.isActive);
}

/** Turn an automation on or off; nothing changes when it already is. Throws 404. */
export async function setAutomationEnabled(userId: string, id: string, enabled: boolean) {
    const current = await prisma.automation.findUnique({ where: { id, userId } });
    if (!current) throw AUTOMATION_NOT_FOUND();
    if (current.isActive === enabled) {
        return { automation: current, message: enabled ? 'Automation is already live' : 'Automation is already paused' };
    }
    return applyActive(userId, current, enabled);
}
