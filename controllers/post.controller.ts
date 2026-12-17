import { Request, Response, NextFunction } from 'express';
import { BillingError, sendBillingError } from '../lib/services/billing/errors';
import { ServiceError, sendServiceError } from '../lib/services/errors';
import * as posts from '../lib/services/posts/post.service';

/** Sends the response for an error a service threw, or a 500. */
function sendError(res: Response, label: string, err: unknown) {
    if (err instanceof ServiceError) return sendServiceError(res, err);
    if (err instanceof BillingError) return sendBillingError(res, err);
    console.error(`${label} error:`, err);
    return res.status(500).json({ error: 'Internal server error' });
}

/**
 * The time to schedule at, from `?scheduledFor=<ISO>` (sent in the query
 * string so it is checked before the upload). Null: publish right away.
 */
function requestedSchedule(req: Request): Date | null {
    const raw = req.query.scheduledFor;
    return typeof raw === 'string' && raw ? new Date(raw) : null;
}

/**
 * Before the upload: the account's token is still valid and the user has
 * posts left this month, so a refused post doesn't upload 100 MB first.
 * Runs after mediaMiddleware.
 */
export async function checkCanPost(req: Request, res: Response, next: NextFunction) {
    try {
        const { instaOauth } = (req as any).user.igData;
        await posts.assertCanCreatePost((req as any).user.id, instaOauth, requestedSchedule(req));
        next();
    } catch (err) {
        return sendError(res, 'checkCanPost', err);
    }
}

// POST /posts?igUserId=&scheduledFor=  (multipart: type, caption, shareToFeed, files[], thumbnail)
// Without scheduledFor the post is published right away.
export async function createPost(req: Request, res: Response) {
    const uploaded = (req.files || {}) as Record<string, Express.Multer.File[]>;
    try {
        const post = await posts.createPost((req as any).user.id, {
            igUserId: (req as any).user.igData.instaAccount.igUserId,
            type: String(req.body?.type || ''),
            caption: String(req.body?.caption || ''),
            shareToFeed: req.body?.shareToFeed !== 'false',
            // Checked in checkCanPost before the upload.
            scheduledFor: requestedSchedule(req),
            files: uploaded.files || [],
            thumbnail: uploaded.thumbnail?.[0],
        });
        return res.status(201).json({ post });
    } catch (err) {
        return sendError(res, 'createPost', err);
    }
}

// GET /posts?igUserId=  (igUserId optional: all the user's accounts without it)
export async function listPosts(req: Request, res: Response) {
    try {
        const igUserId = typeof req.query.igUserId === 'string' && req.query.igUserId ? req.query.igUserId : undefined;
        return res.json({ posts: await posts.listPosts((req as any).user.id, { igUserId }) });
    } catch (err) {
        return sendError(res, 'listPosts', err);
    }
}

// GET /posts/:id
export async function getPost(req: Request, res: Response) {
    try {
        return res.json({ post: await posts.getPost((req as any).user.id, String(req.params.id)) });
    } catch (err) {
        return sendError(res, 'getPost', err);
    }
}

// POST /posts/:id/retry: publish a failed post again.
export async function retryPost(req: Request, res: Response) {
    try {
        return res.json({ post: await posts.retryPost((req as any).user.id, String(req.params.id)) });
    } catch (err) {
        return sendError(res, 'retryPost', err);
    }
}

// DELETE /posts/:id: remove a post from ezzzDM. Nothing is deleted on Instagram.
export async function deletePost(req: Request, res: Response) {
    try {
        await posts.deletePost((req as any).user.id, String(req.params.id));
        return res.json({ ok: true });
    } catch (err) {
        return sendError(res, 'deletePost', err);
    }
}

// PATCH /posts/:id { scheduledFor?, caption? }: change a post that is still scheduled.
export async function updateScheduledPost(req: Request, res: Response) {
    try {
        const post = await posts.updateScheduledPost((req as any).user.id, String(req.params.id), {
            scheduledFor: req.body?.scheduledFor,
            caption: req.body?.caption,
        });
        return res.json({ post });
    } catch (err) {
        return sendError(res, 'updateScheduledPost', err);
    }
}

// POST /posts/:id/publish-now: publish a scheduled post right away.
export async function publishScheduledNow(req: Request, res: Response) {
    try {
        return res.json({ post: await posts.publishScheduledNow((req as any).user.id, String(req.params.id)) });
    } catch (err) {
        return sendError(res, 'publishScheduledNow', err);
    }
}
