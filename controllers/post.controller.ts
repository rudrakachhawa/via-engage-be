import { Request, Response, NextFunction } from 'express';
import type { Post, PostType } from '@prisma/client';
import prisma from '../config/prisma';
import { BillingError, sendBillingError } from '../lib/services/billing/errors';
import {
    assertCanPublishPost,
    assertCanSchedulePost,
    scheduleTimeProblem,
} from '../lib/services/billing/limits.service';
import { publishPostJob } from '../queues/outbound.queue';
import {
    deleteMediaFiles,
    itemsOf,
    mediaFilesExist,
    publicMediaUrl,
    type PostItem,
} from '../lib/services/publishing/media-storage';
import { MAX_FILES, MAX_IMAGE_BYTES, MAX_THUMBNAIL_BYTES } from '../middlewares/upload.middleware';

const CAPTION_MAX = 2200;
const HASHTAGS_MAX = 30;
const MENTIONS_MAX = 20;
const POST_TYPES: PostType[] = ['IMAGE', 'CAROUSEL', 'REEL'];

/** What the app gets for a post. */
function toApi(post: Post) {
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

/**
 * The time to schedule at, from `?scheduledFor=<ISO>` (sent in the query
 * string so it is checked before the upload). Null: publish right away.
 */
function requestedSchedule(req: Request): Date | null {
    const raw = req.query.scheduledFor;
    return typeof raw === 'string' && raw ? new Date(raw) : null;
}

function tokenExpired(oauth: { expiresAt: Date | null }) {
    return !!oauth.expiresAt && oauth.expiresAt.getTime() < Date.now();
}

const TOKEN_EXPIRED = {
    error: 'Instagram access token has expired. Please reconnect your Instagram account.',
    code: 'INSTA_TOKEN_EXPIRED',
};

/** Checks the caption against Instagram's limits; returns the problem, or null. */
function captionProblem(caption: string): string | null {
    if (caption.length > CAPTION_MAX) return `The caption can be up to ${CAPTION_MAX} characters.`;
    if ((caption.match(/#[\p{L}\p{N}_]+/gu) || []).length > HASHTAGS_MAX) {
        return `Instagram allows up to ${HASHTAGS_MAX} hashtags in a caption.`;
    }
    if ((caption.match(/@[A-Za-z0-9._]+/g) || []).length > MENTIONS_MAX) {
        return `Instagram allows up to ${MENTIONS_MAX} @mentions in a caption.`;
    }
    return null;
}

/** Checks the files against the post type; returns the problem, or null. */
function filesProblem(type: PostType, files: Express.Multer.File[]): string | null {
    const isVideo = (file: Express.Multer.File) => file.mimetype.startsWith('video/');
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
 * Before the upload: the account's token is still valid and the user has
 * posts left this month, so a refused post doesn't upload 100 MB first.
 * Runs after mediaMiddleware.
 */
export async function checkCanPost(req: Request, res: Response, next: NextFunction) {
    try {
        const { instaOauth } = (req as any).user.igData;
        if (tokenExpired(instaOauth)) return res.status(400).json(TOKEN_EXPIRED);
        const userId = (req as any).user.id;
        const scheduledFor = requestedSchedule(req);
        if (scheduledFor) {
            const problem = scheduleTimeProblem(scheduledFor);
            if (problem) return res.status(400).json({ error: problem });
            await assertCanSchedulePost(userId, scheduledFor);
        }
        await assertCanPublishPost(userId);
        next();
    } catch (err) {
        if (err instanceof BillingError) return sendBillingError(res, err);
        console.error('checkCanPost error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// POST /posts?igUserId=&scheduledFor=  (multipart: type, caption, shareToFeed, files[], thumbnail)
// Without scheduledFor the post is published right away.
export async function createPost(req: Request, res: Response) {
    const uploaded = (req.files || {}) as Record<string, Express.Multer.File[]>;
    const files = uploaded.files || [];
    const thumbnail = uploaded.thumbnail?.[0];
    const discardUploads = () => deleteMediaFiles([...files, thumbnail].map((file) => file?.filename));

    try {
        const userId = (req as any).user.id;
        const { instaAccount } = (req as any).user.igData;
        const type = String(req.body?.type || '').toUpperCase() as PostType;
        const caption = String(req.body?.caption || '').trim();
        const shareToFeed = req.body?.shareToFeed !== 'false';
        // Checked in checkCanPost before the upload.
        const scheduledFor = requestedSchedule(req);

        const problem = !POST_TYPES.includes(type)
            ? 'Choose an image post, a carousel or a reel.'
            : filesProblem(type, files) || captionProblem(caption);
        if (problem) {
            await discardUploads();
            return res.status(400).json({ error: problem });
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
                igUserId: instaAccount.igUserId,
                type,
                caption: caption || null,
                items,
                thumbnailFile,
                shareToFeed,
                ...(scheduledFor ? { status: 'SCHEDULED' as const, scheduledFor } : {}),
            },
        });
        // A scheduled post is queued by the scheduler when it is due.
        if (scheduledFor) return res.status(201).json({ post: toApi(post) });

        try {
            publishPostJob(post.id);
        } catch (err) {
            // Queue down: the post is kept as failed so it can be retried.
            console.error('Could not queue post', post.id, err);
            post = await prisma.post.update({
                where: { id: post.id },
                data: { status: 'FAILED', errorLog: 'The post could not be queued. Retry in a minute.' },
            });
        }

        return res.status(201).json({ post: toApi(post) });
    } catch (err) {
        console.error('createPost error:', err);
        await discardUploads();
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// GET /posts?igUserId=  (igUserId optional: all the user's accounts without it)
export async function listPosts(req: Request, res: Response) {
    try {
        const userId = (req as any).user.id;
        const igUserId = typeof req.query.igUserId === 'string' && req.query.igUserId ? req.query.igUserId : undefined;
        const posts = await prisma.post.findMany({
            where: { userId, ...(igUserId ? { igUserId } : {}) },
            orderBy: { createdAt: 'desc' },
            take: 100,
        });
        return res.json({ posts: posts.map(toApi) });
    } catch (err) {
        console.error('listPosts error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

async function findOwnPost(req: Request) {
    const post = await prisma.post.findUnique({ where: { id: String(req.params.id) } });
    return post && post.userId === (req as any).user.id ? post : null;
}

// GET /posts/:id
export async function getPost(req: Request, res: Response) {
    try {
        const post = await findOwnPost(req);
        if (!post) return res.status(404).json({ error: 'Post not found' });
        return res.json({ post: toApi(post) });
    } catch (err) {
        console.error('getPost error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// POST /posts/:id/retry: publish a failed post again.
export async function retryPost(req: Request, res: Response) {
    try {
        const post = await findOwnPost(req);
        if (!post) return res.status(404).json({ error: 'Post not found' });
        if (post.status !== 'FAILED') return res.status(409).json({ error: 'Only a failed post can be retried.' });

        if (!(await mediaFilesExist(itemsOf(post.items).map((item) => item.file)))) {
            return res.status(409).json({
                error: 'The media of this post was removed from the server. Create the post again.',
                code: 'MEDIA_GONE',
            });
        }
        const oauth = await prisma.instaAccountOauth.findUnique({ where: { igUserId: post.igUserId } });
        if (!oauth) return res.status(409).json({ error: 'This Instagram account is no longer connected.' });
        if (tokenExpired(oauth)) return res.status(400).json(TOKEN_EXPIRED);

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
                data: { status: 'FAILED', errorLog: 'The post could not be queued. Retry in a minute.' },
            });
            return res.status(503).json({ error: failed.errorLog, post: toApi(failed) });
        }
        return res.json({ post: toApi(updated) });
    } catch (err) {
        if (err instanceof BillingError) return sendBillingError(res, err);
        console.error('retryPost error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// DELETE /posts/:id: remove a post from ezzzDM. Nothing is deleted on Instagram.
export async function deletePost(req: Request, res: Response) {
    try {
        const post = await findOwnPost(req);
        if (!post) return res.status(404).json({ error: 'Post not found' });
        // Published posts stay: they count toward the monthly quota.
        if (post.status === 'PROCESSING') {
            return res.status(409).json({ error: 'This post is being published right now.' });
        }
        if (post.status === 'PUBLISHED') {
            return res.status(409).json({ error: 'A published post can only be deleted on Instagram.' });
        }
        await prisma.post.delete({ where: { id: post.id } });
        await deleteMediaFiles([...itemsOf(post.items).map((item) => item.file), post.thumbnailFile]);
        return res.json({ ok: true });
    } catch (err) {
        console.error('deletePost error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// PATCH /posts/:id { scheduledFor?, caption? }: change a post that is still scheduled.
export async function updateScheduledPost(req: Request, res: Response) {
    try {
        const post = await findOwnPost(req);
        if (!post) return res.status(404).json({ error: 'Post not found' });
        if (post.status !== 'SCHEDULED') {
            return res.status(409).json({ error: 'Only a scheduled post that hasn\'t started publishing can be changed.' });
        }

        const data: { scheduledFor?: Date; caption?: string | null } = {};
        if (req.body?.scheduledFor !== undefined) {
            const scheduledFor = new Date(String(req.body.scheduledFor));
            const problem = scheduleTimeProblem(scheduledFor);
            if (problem) return res.status(400).json({ error: problem });
            await assertCanSchedulePost(post.userId, scheduledFor, post.id);
            data.scheduledFor = scheduledFor;
        }
        if (req.body?.caption !== undefined) {
            const caption = String(req.body.caption ?? '').trim();
            const problem = captionProblem(caption);
            if (problem) return res.status(400).json({ error: problem });
            data.caption = caption || null;
        }

        // Only while still scheduled: the scheduler may have just claimed it.
        const { count } = await prisma.post.updateMany({ where: { id: post.id, status: 'SCHEDULED' }, data });
        if (count === 0) return res.status(409).json({ error: 'This post has just started publishing.' });
        const updated = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
        return res.json({ post: toApi(updated) });
    } catch (err) {
        if (err instanceof BillingError) return sendBillingError(res, err);
        console.error('updateScheduledPost error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

// POST /posts/:id/publish-now: publish a scheduled post right away.
export async function publishScheduledNow(req: Request, res: Response) {
    try {
        const post = await findOwnPost(req);
        if (!post) return res.status(404).json({ error: 'Post not found' });

        const { count } = await prisma.post.updateMany({
            where: { id: post.id, status: 'SCHEDULED' },
            data: { status: 'PENDING', scheduledFor: new Date() },
        });
        if (count === 0) return res.status(409).json({ error: 'This post is no longer scheduled.' });

        try {
            publishPostJob(post.id);
        } catch (err) {
            // Queue down: back to scheduled, due now, so the scheduler sends it.
            console.error('Could not queue post', post.id, err);
            await prisma.post.update({ where: { id: post.id }, data: { status: 'SCHEDULED' } });
        }
        const updated = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
        return res.json({ post: toApi(updated) });
    } catch (err) {
        console.error('publishScheduledNow error:', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}
