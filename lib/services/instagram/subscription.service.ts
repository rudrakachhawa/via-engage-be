import axios from 'axios';
import prisma from '../../../config/prisma';

/**
 * Instagram webhook subscription for an IG professional account
 * (Instagram API with Instagram Login).
 *
 * Meta only sends webhooks for an account after the app calls
 *   POST https://graph.instagram.com/<ver>/me/subscribed_apps?subscribed_fields=...
 * with that account's user access token, and stops after
 *   DELETE https://graph.instagram.com/<ver>/me/subscribed_apps
 *
 * Rule used here: an account is subscribed while it has at least one active
 * automation, and unsubscribed when its last active automation is paused,
 * moved to another account or deleted.
 */

const GRAPH_VERSION = process.env.INSTA_GRAPH_VERSION || 'v25.0';
const GRAPH_BASE = `https://graph.instagram.com/${GRAPH_VERSION}`;

// comments -> comment automations, messages -> DM + story replies,
// messaging_postbacks -> conversation-starter button taps.
const DEFAULT_FIELDS = ['comments', 'messages', 'messaging_postbacks'];

export function getSubscribedFields(): string[] {
    const fromEnv = process.env.INSTA_WEBHOOK_FIELDS;
    if (!fromEnv) return DEFAULT_FIELDS;
    return fromEnv.split(',').map(f => f.trim()).filter(Boolean);
}

export class WebhookSubscriptionError extends Error {
    status: number;
    code: string;
    details?: any;

    constructor(message: string, status: number, code: string, details?: any) {
        super(message);
        this.name = 'WebhookSubscriptionError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

async function getAccessToken(igUserId: string): Promise<string> {
    const oauth = await prisma.instaAccountOauth.findUnique({ where: { igUserId } });
    if (!oauth?.accessToken) {
        throw new WebhookSubscriptionError(
            'Instagram account is not connected. Please reconnect your Instagram account.',
            400,
            'INSTA_NOT_CONNECTED'
        );
    }
    if (oauth.expiresAt && oauth.expiresAt.getTime() <= Date.now()) {
        throw new WebhookSubscriptionError(
            'Instagram access token has expired. Please reconnect your Instagram account.',
            400, // not 401: the frontend signs the user out on any 401
            'INSTA_TOKEN_EXPIRED'
        );
    }
    return oauth.accessToken;
}

function toSubscriptionError(err: any, action: 'subscribe' | 'unsubscribe'): WebhookSubscriptionError {
    if (err instanceof WebhookSubscriptionError) return err;

    if (axios.isAxiosError(err)) {
        const igError = (err.response?.data as any)?.error;
        // 190 = invalid / expired OAuth token
        if (igError?.code === 190) {
            return new WebhookSubscriptionError(
                'Instagram access token is invalid or expired. Please reconnect your Instagram account.',
                400,
                'INSTA_TOKEN_EXPIRED',
                igError
            );
        }
        return new WebhookSubscriptionError(
            `Failed to ${action} Instagram webhooks: ${igError?.message || err.message}`,
            502,
            'INSTA_SUBSCRIPTION_FAILED',
            igError || err.message
        );
    }

    return new WebhookSubscriptionError(
        `Failed to ${action} Instagram webhooks: ${err?.message || err}`,
        500,
        'INSTA_SUBSCRIPTION_FAILED'
    );
}

/** Subscribe the app to webhooks for this IG account. Safe to call repeatedly. */
export async function subscribeInstaAccount(igUserId: string): Promise<void> {
    try {
        const accessToken = await getAccessToken(igUserId);
        const { data } = await axios.post(`${GRAPH_BASE}/me/subscribed_apps`, null, {
            params: {
                subscribed_fields: getSubscribedFields().join(','),
                access_token: accessToken
            },
            timeout: 10000
        });
        if (data?.success !== true) {
            throw new Error(`unexpected response ${JSON.stringify(data)}`);
        }
        console.log(`[webhook-sub] subscribed igUserId=${igUserId}`);
    } catch (err: any) {
        throw toSubscriptionError(err, 'subscribe');
    }
}

/** Remove the app's webhook subscription for this IG account. */
export async function unsubscribeInstaAccount(igUserId: string): Promise<void> {
    try {
        const accessToken = await getAccessToken(igUserId);
        const { data } = await axios.delete(`${GRAPH_BASE}/me/subscribed_apps`, {
            params: { access_token: accessToken },
            timeout: 10000
        });
        if (data?.success !== true) {
            throw new Error(`unexpected response ${JSON.stringify(data)}`);
        }
        console.log(`[webhook-sub] unsubscribed igUserId=${igUserId}`);
    } catch (err: any) {
        throw toSubscriptionError(err, 'unsubscribe');
    }
}

/**
 * Call after an automation stopped being active for `igUserId` (paused, moved
 * to another account, or deleted). Unsubscribes only when no active automation
 * is left on that account. Never throws: a failed unsubscribe just means Meta
 * keeps sending events, which are ignored because nothing is active.
 */
export async function unsubscribeIfNoActiveAutomations(igUserId: string | null | undefined): Promise<void> {
    if (!igUserId) return;
    try {
        const activeCount = await prisma.automation.count({
            where: { igUserId, isActive: true }
        });
        if (activeCount > 0) return;
        await unsubscribeInstaAccount(igUserId);
    } catch (err: any) {
        console.error(
            `[webhook-sub] unsubscribe failed for igUserId=${igUserId}:`,
            err?.message || err,
            err?.details ?? ''
        );
    }
}
