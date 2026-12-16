import axios from 'axios';
import { Request, Response } from 'express';
import prisma from '../config/prisma';
import { tokenExpiresAt } from '../lib/services/instagram/token.service';
import { BillingError, sendBillingError } from '../lib/services/billing/errors';
import { assertCanConnectInstaAccount } from '../lib/services/billing/limits.service';

const exchangeInstaOauthCode = async (req: Request & { user?: any }, res: Response) => {
    try {
        const code: string | undefined = req.body?.code;
        if (!code) {
            return res.status(400).json({ message: 'code is required in request body' });
        }

        const clientId = process.env.INSTA_APP_CLIENT_ID;
        const clientSecret = process.env.INSTA_APP_CLIENT_SECRET;
        const redirectUri = process.env.INSTA_APP_REDIRECT_URI;

        if (!clientId || !clientSecret || !redirectUri) {
            return res.status(500).json({
                message: 'INSTA_APP_CLIENT_ID, INSTA_APP_CLIENT_SECRET, INSTA_APP_REDIRECT_URI must be set'
            });
        }

        // Step 1: Exchange code for short-lived access token
        const tokenResponse = await axios.post(
            'https://api.instagram.com/oauth/access_token',
            `client_id=${encodeURIComponent(clientId)}` +
            `&client_secret=${encodeURIComponent(clientSecret)}` +
            `&grant_type=authorization_code` +
            `&redirect_uri=${encodeURIComponent(redirectUri)}` +
            `&code=${encodeURIComponent(code)}`,
            {
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                maxBodyLength: Infinity
            }
        );
        const { access_token: shortLivedAccessToken, permissions = [] } = tokenResponse.data;

        // Step 2: Exchange for long-lived token
        const { data: longLived } = await axios.get(
            `https://graph.instagram.com/access_token?grant_type=ig_exchange_token` +
            `&client_secret=${encodeURIComponent(clientSecret)}` +
            `&access_token=${encodeURIComponent(shortLivedAccessToken)}`
        );

        // Step 3: Fetch IG user info
        const { data: igUser } = await axios.get(
            `https://graph.instagram.com/me?fields=user_id,username,name,profile_picture_url` +
            `&access_token=${encodeURIComponent(longLived.access_token)}`
        );

        const scope = Array.isArray(permissions) ? permissions.join(',') : '';

        // Defensive: Ensure req.user exists and has id
        const userId = req.user?.id;
        if (!userId) {
            return res.status(401).json({ message: 'User not authenticated' });
        }

        // Plan limit on connected accounts. Reconnecting an existing account is fine.
        await assertCanConnectInstaAccount(userId, String(igUser.user_id));

        const igUserData = {
            igUserId: igUser.user_id,
            scope,
            userName: igUser.username,
            name: igUser.name,
            avatar: igUser.profile_picture_url || ""
        };

        await prisma.instaAccount.upsert({
            where: { userId, igUserId: igUser.user_id },
            // The profile was just fetched, so it counts as synced.
            update: { ...igUserData, profileSyncedAt: new Date() },
            create: { userId, ...igUserData, profileSyncedAt: new Date() }
        });

        // Upsert InstaOauth
        const oauthData = {
            igUserId: igUser.user_id,
            accessToken: longLived.access_token,
            expires_in: longLived.expires_in,
            // Needed to refresh the token before it expires (lib/services/instagram/token.service.ts).
            expiresAt: tokenExpiresAt(longLived.expires_in)
        };
        await prisma.instaAccountOauth.upsert({
            where: { userId, igUserId: igUser.user_id },
            update: oauthData,
            create: { userId, ...oauthData }
        });

        // Structured final response
        return res.status(200).json({
            ...req.user,
            igData: {
                userId,
                ...igUserData
            }
        });

    } catch (error: any) {
        if (error instanceof BillingError) {
            return sendBillingError(res, error);
        }
        const status = axios.isAxiosError(error) ? (error.response?.status ?? 500) : 500;
        return res.status(status).json({
            message: 'Instagram OAuth exchange failed',
            error: error?.message || error
        });
    }
};

export default exchangeInstaOauthCode;