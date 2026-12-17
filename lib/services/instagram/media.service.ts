import axios from 'axios';
import { ServiceError } from '../errors';

/*
 * The connected account's own posts, reels and stories, read from Instagram.
 * Automations pick their target media from these.
 */

export type MediaItem = {
    id: string;
    /** POST, REEL or STORY. */
    type: string;
    thumbnailUrl: string | null;
    permalink: string | null;
    caption: string | null;
    timestamp: string;
};

/**
 * One page of posts and reels, newest first. `after` is the cursor of the
 * next page; nextCursor is null on the last one. Throws ServiceError(400)
 * when Instagram returns an error body.
 */
export async function fetchFeedMedia(
    accessToken: string,
    { after, limit = 30 }: { after?: string; limit?: number } = {}
): Promise<{ media: MediaItem[]; nextCursor: string | null }> {
    const { data } = await axios.get('https://graph.instagram.com/me/media', {
        params: {
            fields: 'id,media_type,media_product_type,thumbnail_url,media_url,permalink,caption,timestamp',
            limit,
            after,
            access_token: accessToken
        }
    });

    if (data.error) {
        throw new ServiceError(400, { error: data.error.message });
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
    return { media, nextCursor };
}

// stories are on a different Meta endpoint
export async function fetchStories(accessToken: string): Promise<MediaItem[]> {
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
