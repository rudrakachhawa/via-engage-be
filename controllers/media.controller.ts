import { Request, Response } from 'express';
import axios from 'axios';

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
        if (oauth.expiresAt && new Date() > oauth.expiresAt) {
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
        const { data } = await axios.get('https://graph.instagram.com/me/media', {
            params: {
                fields: 'id,media_type,media_product_type,thumbnail_url,media_url,permalink,caption,timestamp',
                limit: 30,
                after,
                access_token: oauth.accessToken
            }
        });

        if (data.error) {
            return res.status(400).json({ error: data.error.message });
        }

        const media = Array.isArray(data.data)
            ? data.data
                .map((item: any) => ({
                    id: item.id,
                    type: normalizeType(item.media_type, item.media_product_type),
                    thumbnailUrl: item.thumbnail_url ?? item.media_url ?? null,
                    permalink: item.permalink,
                    caption: item.caption ?? null,
                    timestamp: item.timestamp,
                }))
                .filter((item: { type: string }) => item.type === 'REEL' || item.type === 'POST')
            : [];

        const nextCursor = data.paging?.next ? data.paging?.cursors?.after ?? null : null;
        return res.status(200).json({ media, nextCursor });
    } catch (err) {
        console.error('getUserMedia error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// stories are on a different Meta endpoint
async function fetchStories(accessToken: string): Promise<
    Array<{
        id: string;
        type: string;
        thumbnailUrl: string | null;
        permalink: string | null;
        caption: null;
        timestamp: string;
    }>
> {
    try {
        const { data } = await axios.get('https://graph.instagram.com/me/stories', {
            params: {
                fields: 'id,media_type,media_url,thumbnail_url,permalink,timestamp',
                access_token: accessToken
            }
        });

        if (data.error || !Array.isArray(data.data)) return [];

        return data.data.map((item: any) => ({
            id: item.id,
            type: 'STORY',
            thumbnailUrl: item.thumbnail_url ?? item.media_url ?? null,
            permalink: item.permalink ?? null,
            caption: null,
            timestamp: item.timestamp,
        }));
    } catch {
        return []; // stories failing shouldn't break the whole request
    }
}

// Meta returns IMAGE/VIDEO + media_product_type to determine post vs reel
function normalizeType(mediaType: string, mediaProductType: string): string {
    if (mediaProductType === 'REELS') return 'REEL';
    if (mediaProductType === 'STORY') return 'STORY';
    return 'POST'; // IMAGE or VIDEO on FEED
}
