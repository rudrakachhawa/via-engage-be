import axios from 'axios';
import type { InstaAccount } from '@prisma/client';
import prisma from '../../../config/prisma';

/**
 * Keeps each connected Instagram account's username, name and profile picture
 * current. Instagram profile picture URLs are signed CDN links that expire
 * after a few days, so the avatar saved at connect time stops loading unless
 * it is fetched again.
 */

// Without an explicit sign-in, refresh an account at most this often.
// /user/login is also the frontend's user query, so it runs on page loads.
const PROFILE_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

function needsSync(account: InstaAccount, force: boolean): boolean {
    if (force || !account.profileSyncedAt) return true;
    return Date.now() - account.profileSyncedAt.getTime() > PROFILE_TTL_MS;
}

async function syncOne(account: InstaAccount, accessToken: string | undefined): Promise<InstaAccount> {
    const syncedAt = new Date();
    try {
        if (!accessToken) throw new Error('no access token stored');

        const { data } = await axios.get('https://graph.instagram.com/me', {
            params: {
                fields: 'user_id,username,name,profile_picture_url',
                access_token: accessToken
            },
            timeout: REQUEST_TIMEOUT_MS
        });

        // The token must belong to this account; never copy another profile in.
        if (String(data?.user_id) !== account.igUserId) {
            throw new Error(`token belongs to user_id=${data?.user_id}`);
        }

        return await prisma.instaAccount.update({
            where: { igUserId: account.igUserId },
            data: {
                userName: data.username ?? account.userName,
                name: data.name ?? account.name,
                avatar: data.profile_picture_url || '',
                profileSyncedAt: syncedAt
            }
        });
    } catch (err: any) {
        const metaError = err?.response?.data?.error;
        console.error(
            `[insta-profile] sync failed for igUserId=${account.igUserId}:`,
            metaError?.message || err?.message || err
        );
        // Keep the saved profile, and record the attempt so a broken token
        // isn't retried on every page load. An explicit sign-in retries.
        await prisma.instaAccount
            .update({ where: { igUserId: account.igUserId }, data: { profileSyncedAt: syncedAt } })
            .catch(() => undefined);
        return account;
    }
}

/**
 * Re-fetch profiles that are due (or all of them with `force`, used at sign-in)
 * and return the accounts in the same order, updated where the fetch worked.
 * Never throws: a failed refresh leaves that account as it was.
 */
export async function syncInstaProfiles(
    accounts: InstaAccount[],
    { force = false }: { force?: boolean } = {}
): Promise<InstaAccount[]> {
    const due = accounts.filter(account => needsSync(account, force));
    if (due.length === 0) return accounts;

    try {
        const oauths = await prisma.instaAccountOauth.findMany({
            where: { igUserId: { in: due.map(account => account.igUserId) } },
            select: { igUserId: true, accessToken: true }
        });
        const tokenFor = new Map(oauths.map(oauth => [oauth.igUserId, oauth.accessToken]));

        const synced = await Promise.all(
            due.map(account => syncOne(account, tokenFor.get(account.igUserId)))
        );
        const byId = new Map(synced.map(account => [account.igUserId, account]));
        return accounts.map(account => byId.get(account.igUserId) ?? account);
    } catch (err: any) {
        console.error('[insta-profile] sync failed:', err?.message || err);
        return accounts;
    }
}
