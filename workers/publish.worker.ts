import type { Channel, ConsumeMessage } from "amqplib";
import prisma from "../config/prisma";
import { PUBLISH_QUEUE } from "../queues/outbound.queue";
import { describeError, readableMetaError } from "../lib/services/instagram/meta-error";
import {
    deleteMediaFiles,
    itemsOf,
    mediaFilesExist,
    publicMediaUrl,
    type PostItem,
} from "../lib/services/publishing/media-storage";
import {
    createCarouselContainer,
    createImageContainer,
    createVideoContainer,
    getContainerStatus,
    getPublishingLimit,
    publishContainer,
    waitForContainer,
} from "../lib/services/publishing/publish.service";

/** A failure whose message is already written for the user. */
class PublishError extends Error {}

type PostRow = NonNullable<Awaited<ReturnType<typeof prisma.post.findUnique>>>;

/**
 * Take the post for this job. A PENDING post is claimed by moving it to
 * PROCESSING. A PROCESSING post is only taken again when RabbitMQ redelivers
 * the job, meaning the worker that had it stopped before finishing.
 */
async function claim(postId: string, redelivered: boolean): Promise<PostRow | null> {
    const post = await prisma.post.findUnique({ where: { id: postId } });
    if (!post) return null;
    if (post.status === "PROCESSING" && redelivered) return post;
    if (post.status !== "PENDING") return null;
    const { count } = await prisma.post.updateMany({
        where: { id: postId, status: "PENDING" },
        data: { status: "PROCESSING", errorLog: null },
    });
    return count === 1 ? post : null;
}

/**
 * The container saved by an earlier attempt, if Instagram can still use it.
 * "PUBLISHED" means an earlier attempt published it but didn't get to record
 * that, so it must not be published again.
 */
async function reusableContainer(post: PostRow, accessToken: string) {
    if (!post.containerId) return null;
    try {
        const { code } = await getContainerStatus(post.containerId, accessToken);
        if (code === "PUBLISHED") return { id: post.containerId, published: true };
        if (code === "FINISHED" || code === "IN_PROGRESS") return { id: post.containerId, published: false };
    } catch {
        // Container gone or unreadable: make a new one.
    }
    return null;
}

async function createChild(igUserId: string, accessToken: string, item: PostItem) {
    const url = publicMediaUrl(item.file);
    return item.kind === "VIDEO"
        ? createVideoContainer(igUserId, accessToken, url, { isCarouselItem: true })
        : createImageContainer(igUserId, accessToken, url, { isCarouselItem: true });
}

/** Create the post's container on Instagram and return its id. */
async function createPostContainer(post: PostRow, accessToken: string): Promise<string> {
    const items = itemsOf(post.items);
    const { igUserId, caption } = post;

    switch (post.type) {
        case "IMAGE":
            return createImageContainer(igUserId, accessToken, publicMediaUrl(items[0].file), { caption });
        case "REEL":
            return createVideoContainer(igUserId, accessToken, publicMediaUrl(items[0].file), {
                caption,
                shareToFeed: post.shareToFeed,
            });
        case "CAROUSEL": {
            // Children one at a time, so they keep the user's order.
            const childIds: string[] = [];
            for (const item of items) childIds.push(await createChild(igUserId, accessToken, item));
            // Every child must be processed before the carousel can be made.
            await Promise.all(childIds.map((id) => waitForContainer(id, accessToken)));
            return createCarouselContainer(igUserId, accessToken, childIds, caption);
        }
    }
}

async function markPublished(post: PostRow, mediaId: string | null, permalink: string | null) {
    await prisma.post.update({
        where: { id: post.id },
        data: {
            status: "PUBLISHED",
            igMediaId: mediaId,
            permalink,
            errorLog: null,
            publishedAt: new Date(),
        },
    });
    // The media is on Instagram now; the thumbnail stays for the post list.
    await deleteMediaFiles(itemsOf(post.items).map((item) => item.file));
}

async function processPost(postId: string, redelivered: boolean): Promise<void> {
    const post = await claim(postId, redelivered);
    if (!post) return;

    try {
        if (!(await mediaFilesExist(itemsOf(post.items).map((item) => item.file)))) {
            throw new PublishError("The uploaded media is no longer on the server. Create the post again.");
        }

        const oauth = await prisma.instaAccountOauth.findUnique({ where: { igUserId: post.igUserId } });
        if (!oauth) throw new PublishError("This Instagram account is no longer connected.");
        if (oauth.expiresAt && oauth.expiresAt.getTime() < Date.now()) {
            throw new PublishError("The Instagram connection has expired. Reconnect the account and retry.");
        }
        const token = oauth.accessToken;

        let containerId: string;
        const existing = await reusableContainer(post, token);
        if (existing?.published) {
            await markPublished(post, null, null);
            return;
        }
        if (existing) {
            containerId = existing.id;
        } else {
            const limit = await getPublishingLimit(post.igUserId, token);
            if (limit.used >= limit.total) {
                throw new PublishError(
                    `Instagram allows ${limit.total} posts from apps per account every 24 hours, and that limit is reached. Retry later.`
                );
            }
            containerId = await createPostContainer(post, token);
            await prisma.post.update({ where: { id: post.id }, data: { containerId } });
        }

        await waitForContainer(containerId, token);
        const { mediaId, permalink } = await publishContainer(post.igUserId, token, containerId);
        await markPublished(post, mediaId, permalink);
        console.log(`Post published postId=${post.id} mediaId=${mediaId}`);
    } catch (error) {
        console.error("Publish failed", post.id, describeError(error));
        const message = error instanceof PublishError ? error.message : readableMetaError(error);
        await prisma.post
            .update({ where: { id: post.id }, data: { status: "FAILED", errorLog: message } })
            .catch((err) => console.error("Failed to mark post FAILED", post.id, err));
    }
}

export function registerPublishConsumer(channel: Channel) {
    return channel.consume(PUBLISH_QUEUE, async (msg: ConsumeMessage | null) => {
        if (!msg) return;
        let postId: string;
        try {
            ({ postId } = JSON.parse(msg.content.toString()));
        } catch {
            channel.nack(msg, false, false);
            return;
        }
        console.log("Publish job received", postId);
        // processPost records every outcome on the post, so the job is always
        // acked: a failed post is retried by the user, not by the queue.
        try {
            await processPost(postId, msg.fields.redelivered);
        } catch (error) {
            console.error("Publish job crashed", postId, describeError(error));
        }
        channel.ack(msg);
    });
}
