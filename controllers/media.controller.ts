import { Request, Response } from 'express';
import { ServiceError, sendServiceError } from '../lib/services/errors';
import { instaTokenExpired } from '../lib/services/instagram/account-access.service';
import { fetchFeedMedia, fetchStories } from '../lib/services/instagram/media.service';

// type can be STORY or FEED. FEED means both REEL and POST.

export async function getUserMedia(req: Request, res: Response) {
    try {
        const oauth = (req as any).user?.igData?.instaOauth
        // type is an optional filter — STORY or FEED. Default type is FEED.
        const type = ((req.query.type as string | undefined) || 'FEED').toUpperCase();

        // Reject an unknown type before calling Meta.
        if (type !== 'STORY' && type !== 'FEED') {
            return res.status(400).json({ error: 'Invalid media type. Allowed: STORY or FEED.' });
        }

        // check token not expired
        // 400, not 401: the frontend signs the user out on any 401, but here
        // only the Instagram connection expired, not the app session.
        if (instaTokenExpired(oauth)) {
            return res.status(400).json({
                error: 'Instagram access token has expired. Please reconnect your Instagram account.',
                code: 'INSTA_TOKEN_EXPIRED'
            });
        }

        // STORY: only stories (a separate Meta endpoint).
        // FEED: posts and reels. Only the endpoint that is needed is called.
        if (type === 'STORY') {
            return res.status(200).json({ media: await fetchStories(oauth.accessToken) });
        }

        // Paged: ?after=<cursor> fetches the next page; nextCursor is null on the last one.
        const after = typeof req.query.after === 'string' && req.query.after ? req.query.after : undefined;
        return res.status(200).json(await fetchFeedMedia(oauth.accessToken, { after }));
    } catch (err) {
        if (err instanceof ServiceError) return sendServiceError(res, err);
        console.error('getUserMedia error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}
