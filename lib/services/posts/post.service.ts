import type { InstaAccountOauth, Post, PostStatus, PostType } from '@prisma/client';
import prisma from '../../../config/prisma';
import { ServiceError } from '../errors';
import {
    assertCanPublishPost,
    assertCanSchedulePost,
    scheduleTimeProblem,
} from '../billing/limits.service';
import { publishPostJob } from '../../../queues/outbound.queue';
import {
    deleteMediaFiles,
    itemsOf,
    mediaFilesExist,
    publicMediaUrl,
    type PostItem,
} from '../publishing/media-storage';
import { instaTokenExpired } from '../instagram/account-access.service';

/*
 * Posts published to Instagram from ezzzDM: create (now or scheduled), list,
 * change while scheduled, publish now, retry, delete. Used by the REST
 * controller and the MCP tools. Refusals are thrown as ServiceError (with the
 * REST status and body) or BillingError.
 */

import { MAX_FILES, MAX_IMAGE_BYTES, MAX_THUMBNAIL_BYTES } from './media-limits';

const CAPTION_MAX = 2200;
const HASHTAGS_MAX = 30;
const MENTIONS_MAX = 20;
export const POST_TYPES: PostType[] = ['IMAGE', 'CAROUSEL', 'REEL'];

/** What the app gets for a post. */
export function toApi(post: Post) {
    const items = itemsOf(post.items);
    let thumbnailUrl: string | null = null;
    try {
        thumbnailUrl = post.thumbnailFile ? publicMediaUrl(post.thumbnailFile) : null;
    } catch {
        // PUBLIC_MEDIA_BASE_URL not set: no thumbnail.
    }
    return {
        id: post.id,
        igUserId: post.igUserId,
        type: post.type,
        caption: post.caption,
        itemCount: items.length,
        hasVideo: items.some((item) => item.kind === 'VIDEO'),
        shareToFeed: post.shareToFeed,
        status: post.status,
        permalink: post.permalink,
        error: post.errorLog,
        thumbnailUrl,
        scheduledFor: post.scheduledFor,
        createdAt: post.createdAt,
        publishedAt: post.publishedAt,
    };
}

export type ApiPost = ReturnType<typeof toApi>;

export const TOKEN_EXPIRED = {
    error: 'Instagram access token has expired. Please reconnect your Instagram account.',
    code: 'INSTA_TOKEN_EXPIRED',
};

const POST_NOT_FOUND = () => new ServiceError(404, { error: 'Post not found' });
const QUEUE_FAILED = 'The post could not be queued. Retry in a minute.';

/** Checks the caption against Instagram's limits; returns the problem, or null. */
export function captionProblem(caption: string): string | null {
    if (caption.length > CAPTION_MAX) return `The caption can be up to ${CAPTION_MAX} characters.`;
    if ((caption.match(/#[\p{L}\p{N}_]+/gu) || []).length > HASHTAGS_MAX) {
        return `Instagram allows up to ${HASHTAGS_MAX} hashtags in a caption.`;
    }
    if ((caption.match(/@[A-Za-z0-9._]+/g) || []).length > MENTIONS_MAX) {
        return `Instagram allows up to ${MENTIONS_MAX} @mentions in a caption.`;
    }
    return null;
}

/** A media file already saved in MEDIA_DIR. */
export type StoredFile = { filename: string; mimetype: string; size: number };

/** Checks the files against the post type; returns the problem, or null. */
export function filesProblem(type: PostType, files: StoredFile[]): string | null {
    const isVideo = (file: StoredFile) => file.mimetype.startsWith('video/');
    if (files.some((file) => !isVideo(file) && file.size > MAX_IMAGE_BYTES)) {
        return 'Images can be up to 8 MB.';
    }
    switch (type) {
        case 'IMAGE':
            return files.length === 1 && !isVideo(files[0]) ? null : 'An image post needs exactly one image.';
        case 'REEL':
            return files.length === 1 && isVideo(files[0]) ? null : 'A reel needs exactly one video.';
        case 'CAROUSEL':
            return files.length >= 2 && files.length <= MAX_FILES
                ? null
                : `A carousel needs 2 to ${MAX_FILES} images or videos.`;
    }
}

/**
 * Checks done before any media is stored: the account's token is still
 * valid, the schedule time is allowed and the user has posts left this month.
 * `scheduledFor` null means publish right away.
 */
export async function assertCanCreatePost(
    userId: string,
    instaOauth: Pick<InstaAccountOauth, 'expiresAt'>,
    scheduledFor: Date | null
) {
    if (instaTokenExpired(instaOauth)) throw new ServiceError(400, TOKEN_EXPIRED);
    if (scheduledFor) {
        const problem = scheduleTimeProblem(scheduledFor);
        if (problem) throw new ServiceError(400, { error: problem });
        await assertCanSchedulePost(userId, scheduledFor);
    }
    await assertCanPublishPost(userId);
}

export type CreatePostInput = {
    igUserId: string;
    /** Not yet checked: anything other than a PostType is refused. */
    type: string;
    caption: string;
    shareToFeed: boolean;
    /** Null: publish right away. Checked by assertCanCreatePost beforehand. */
    scheduledFor: Date | null;
    files: StoredFile[];
    thumbnail?: StoredFile;
};

/**
 * Create a post from media already stored in MEDIA_DIR, and queue it unless
 * it is scheduled. The stored files are deleted when the post is refused or
 * creating it fails. Call assertCanCreatePost first.
 */
export async function createPost(userId: string, input: CreatePostInput): Promise<ApiPost> {
    const { files, thumbnail } = input;
    const discardUploads = () => deleteMediaFiles([...files, thumbnail].map((file) => file?.filename));

    try {
        const type = input.type.toUpperCase() as PostType;
        const caption = input.caption.trim();

        const problem = !POST_TYPES.includes(type)
            ? 'Choose an image post, a carousel or a reel.'
            : filesProblem(type, files) || captionProblem(caption);
        if (problem) {
            await discardUploads();
            throw new ServiceError(400, { error: problem });
        }

        // A thumbnail is only a picture for the post list: an oversized one is dropped.
        let thumbnailFile: string | null = thumbnail?.filename ?? null;
        if (thumbnail && thumbnail.size > MAX_THUMBNAIL_BYTES) {
            await deleteMediaFiles([thumbnail.filename]);
            thumbnailFile = null;
        }

        const items: PostItem[] = files.map((file) => ({
            kind: file.mimetype.startsWith('video/') ? 'VIDEO' : 'IMAGE',
            file: file.filename,
        }));

        let post = await prisma.post.create({
            data: {
                userId,
                igUserId: input.igUserId,
                type,
                caption: caption || null,
                items,
                thumbnailFile,
                shareToFeed: input.shareToFeed,
                ...(input.scheduledFor ? { status: 'SCHEDULED' as const, scheduledFor: input.scheduledFor } : {}),
            },
        });
        // A scheduled post is queued by the scheduler when it is due.
        if (input.scheduledFor) return toApi(post);

        try {
            publishPostJob(post.id);
        } catch (err) {
            // Queue down: the post is kept as failed so it can be retried.
            console.error('Could not queue post', post.id, err);
            post = await prisma.post.update({
                where: { id: post.id },
                data: { status: 'FAILED', errorLog: QUEUE_FAILED },
            });
        }
        return toApi(post);
    } catch (err) {
        if (!(err instanceof ServiceError)) await discardUploads();
        throw err;
    }
}

/** The user's posts, newest first (at most `take`, default 100). */
export async function listPosts(
    userId: string,
    filter: { igUserId?: string; status?: PostStatus; take?: number } = {}
): Promise<ApiPost[]> {
    const posts = await prisma.post.findMany({
        where: {
            userId,
            ...(filter.igUserId ? { igUserId: filter.igUserId } : {}),
            ...(filter.status ? { status: filter.status } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: filter.take ?? 100,
    });
    return posts.map(toApi);
}

/** One of the user's posts, or null. */
export async function findOwnPost(userId: string, id: string): Promise<Post | null> {
    const post = await prisma.post.findUnique({ where: { id } });
    return post && post.userId === userId ? post : null;
}

async function getOwnPostOrThrow(userId: string, id: string): Promise<Post> {
    const post = await findOwnPost(userId, id);
    if (!post) throw POST_NOT_FOUND();
    return post;
}

/** One of the user's posts. Throws 404. */
export async function getPost(userId: string, id: string): Promise<ApiPost> {
    return toApi(await getOwnPostOrThrow(userId, id));
}

/** Publish a failed post again. */
export async function retryPost(userId: string, id: string): Promise<ApiPost> {
    const post = await getOwnPostOrThrow(userId, id);
    if (post.status !== 'FAILED') throw new ServiceError(409, { error: 'Only a failed post can be retried.' });

    if (!(await mediaFilesExist(itemsOf(post.items).map((item) => item.file)))) {
        throw new ServiceError(409, {
            error: 'The media of this post was removed from the server. Create the post again.',
            code: 'MEDIA_GONE',
        });
    }
    const oauth = await prisma.instaAccountOauth.findUnique({ where: { igUserId: post.igUserId } });
    if (!oauth) throw new ServiceError(409, { error: 'This Instagram account is no longer connected.' });
    if (instaTokenExpired(oauth)) throw new ServiceError(400, TOKEN_EXPIRED);

    // Retrying a failed post makes it count toward the quota again.
    await assertCanPublishPost(post.userId);

    // containerId is kept: the worker reuses it if Instagram still has it.
    const updated = await prisma.post.update({
        where: { id: post.id },
        data: { status: 'PENDING', errorLog: null },
    });
    try {
        publishPostJob(post.id);
    } catch (err) {
        console.error('Could not queue post', post.id, err);
        const failed = await prisma.post.update({
            where: { id: post.id },
            data: { status: 'FAILED', errorLog: QUEUE_FAILED },
        });
        throw new ServiceError(503, { error: QUEUE_FAILED, post: toApi(failed) });
    }
    return toApi(updated);
}

/** Remove a post from ezzzDM before it is published. Nothing is deleted on Instagram. */
export async function deletePost(userId: string, id: string): Promise<Post> {
    const post = await getOwnPostOrThrow(userId, id);
    // Published posts stay: they count toward the monthly quota.
    if (post.status === 'PROCESSING') {
        throw new ServiceError(409, { error: 'This post is being published right now.' });
    }
    if (post.status === 'PUBLISHED') {
        throw new ServiceError(409, { error: 'A published post can only be deleted on Instagram.' });
    }
    await prisma.post.delete({ where: { id: post.id } });
    await deleteMediaFiles([...itemsOf(post.items).map((item) => item.file), post.thumbnailFile]);
    return post;
}

/**
 * Change a post that is still scheduled. `scheduledFor` and `caption` are
 * applied when not undefined; they are converted with String() as received.
 */
export async function updateScheduledPost(
    userId: string,
    id: string,
    changes: { scheduledFor?: unknown; caption?: unknown }
): Promise<ApiPost> {
    const post = await getOwnPostOrThrow(userId, id);
    if (post.status !== 'SCHEDULED') {
        throw new ServiceError(409, { error: 'Only a scheduled post that hasn\'t started publishing can be changed.' });
    }

    const data: { scheduledFor?: Date; caption?: string | null } = {};
    if (changes.scheduledFor !== undefined) {
        const scheduledFor = new Date(String(changes.scheduledFor));
        const problem = scheduleTimeProblem(scheduledFor);
        if (problem) throw new ServiceError(400, { error: problem });
        await assertCanSchedulePost(post.userId, scheduledFor, post.id);
        data.scheduledFor = scheduledFor;
    }
    if (changes.caption !== undefined) {
        const caption = String(changes.caption ?? '').trim();
        const problem = captionProblem(caption);
        if (problem) throw new ServiceError(400, { error: problem });
        data.caption = caption || null;
    }

    // Only while still scheduled: the scheduler may have just claimed it.
    const { count } = await prisma.post.updateMany({ where: { id: post.id, status: 'SCHEDULED' }, data });
    if (count === 0) throw new ServiceError(409, { error: 'This post has just started publishing.' });
    const updated = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    return toApi(updated);
}

/** Publish a scheduled post right away. */
export async function publishScheduledNow(userId: string, id: string): Promise<ApiPost> {
    const post = await getOwnPostOrThrow(userId, id);

    const { count } = await prisma.post.updateMany({
        where: { id: post.id, status: 'SCHEDULED' },
        data: { status: 'PENDING', scheduledFor: new Date() },
    });
    if (count === 0) throw new ServiceError(409, { error: 'This post is no longer scheduled.' });

    try {
        publishPostJob(post.id);
    } catch (err) {
        // Queue down: back to scheduled, due now, so the scheduler sends it.
        console.error('Could not queue post', post.id, err);
        await prisma.post.update({ where: { id: post.id }, data: { status: 'SCHEDULED' } });
    }
    const updated = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    return toApi(updated);
}
