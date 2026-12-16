import axios from 'axios';
import prisma from '../../../config/prisma';

/**
 * Keeps Instagram long-lived access tokens alive.
 *
 * A long-lived token (Instagram API with Instagram Login) lasts 60 days.
 * It can be exchanged for a new 60-day token with
 *   GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token
 * once it is at least 24 hours old and while it is still valid. An expired
 * token can't be refreshed: the account then has to be reconnected.
 *
 * Tokens are refreshed once fewer than REFRESH_WHEN_DAYS_LEFT days remain,
 * by a job that runs every JOB_INTERVAL_MS and at sign-in.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// A fresh token has 60 days; refreshing at 50 days left means it is ~10 days
// old (well past the 24-hour minimum) and leaves many chances to retry.
const REFRESH_WHEN_DAYS_LEFT = 50;
const JOB_INTERVAL_MS = 12 * 60 * 60 * 1000;
const JOB_FIRST_RUN_DELAY_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 10000;

/** When a token with `expiresInSeconds` left from now will expire. */
export function tokenExpiresAt(expiresInSeconds: number | undefined | null): Date | null {
    if (!expiresInSeconds || !Number.isFinite(Number(expiresInSeconds))) return null;
    return new Date(Date.now() + Number(expiresInSeconds) * 1000);
}

/**
 * Tokens due for a refresh: expiring within REFRESH_WHEN_DAYS_LEFT days, or
 * with no expiry recorded (tokens saved before expiresAt was set).
 * Already-expired tokens are skipped, since Instagram would refuse them.
 */
function dueFilter(now: Date) {
    return {
        OR: [
            { expiresAt: null },
            {
                expiresAt: {
                    gt: now,
                    lt: new Date(now.getTime() + REFRESH_WHEN_DAYS_LEFT * DAY_MS)
                }
            }
        ]
    };
}

/** Refresh one token and save it. Returns true when it was refreshed. */
async function refreshOne(oauth: { igUserId: string; accessToken: string }): Promise<boolean> {
    try {
        const { data } = await axios.get('https://graph.instagram.com/refresh_access_token', {
            params: { grant_type: 'ig_refresh_token', access_token: oauth.accessToken },
            timeout: REQUEST_TIMEOUT_MS
        });
        if (!data?.access_token) {
            throw new Error(`unexpected response ${JSON.stringify(data)}`);
        }

        await prisma.instaAccountOauth.update({
            where: { igUserId: oauth.igUserId },
            data: {
                accessToken: data.access_token,
                expires_in: Number(data.expires_in) || 0,
                expiresAt: tokenExpiresAt(data.expires_in)
            }
        });
        console.log(`[insta-token] refreshed igUserId=${oauth.igUserId}`);
        return true;
    } catch (err: any) {
        const metaError = err?.response?.data?.error;
        // 190: the token is invalid or already expired; only reconnecting helps.
        const hint = metaError?.code === 190 ? ' (token invalid or expired: the account must be reconnected)' : '';
        console.error(
            `[insta-token] refresh failed for igUserId=${oauth.igUserId}${hint}:`,
            metaError?.message || err?.message || err
        );
        return false;
    }
}

/**
 * Refresh every token that is due, or only those of `igUserIds` when given.
 * Runs one at a time to stay gentle on Instagram's rate limits. Never throws.
 */
export async function refreshDueInstaTokens(igUserIds?: string[]): Promise<void> {
    try {
        const now = new Date();
        const due = await prisma.instaAccountOauth.findMany({
            where: {
                ...dueFilter(now),
                ...(igUserIds ? { igUserId: { in: igUserIds } } : {})
            },
            select: { igUserId: true, accessToken: true }
        });

        for (const oauth of due) {
            await refreshOne(oauth);
        }
    } catch (err: any) {
        console.error('[insta-token] refresh run failed:', err?.message || err);
    }
}

let jobStarted = false;

/** Start the periodic refresh in this process. Safe to call more than once. */
export function startTokenRefreshJob(): void {
    if (jobStarted) return;
    jobStarted = true;

    let running = false;
    const run = async () => {
        if (running) return; // a slow run must not overlap the next one
        running = true;
        try {
            await refreshDueInstaTokens();
        } finally {
            running = false;
        }
    };

    // unref: the timers alone must not keep the process alive.
    setTimeout(run, JOB_FIRST_RUN_DELAY_MS).unref();
    setInterval(run, JOB_INTERVAL_MS).unref();
    console.log('[insta-token] refresh job scheduled');
}
