import { z } from "zod";
import { getPost, listPosts, type ApiPost } from "../../services/posts/post.service";
import { accountArg, defineTool, iso, LINKS, McpContext, resolveAccount, usernameOf } from "../toolkit";

export const postShape = z.object({
    id: z.string(),
    account: z.string().nullable(),
    type: z.enum(["IMAGE", "CAROUSEL", "REEL"]),
    status: z
        .enum(["SCHEDULED", "PENDING", "PROCESSING", "PUBLISHED", "FAILED"])
        .describe("SCHEDULED waits for its time; PENDING and PROCESSING are being published"),
    caption: z.string().nullable(),
    itemCount: z.number(),
    scheduledFor: z.string().nullable(),
    publishedAt: z.string().nullable(),
    permalink: z.string().nullable().describe("Link on Instagram once published"),
    error: z.string().nullable().describe("Why publishing failed"),
    thumbnailUrl: z.string().nullable(),
    createdAt: z.string(),
    url: z.string(),
});

export type PostOutput = z.infer<typeof postShape>;

export function describePost(post: ApiPost, ctx: McpContext): PostOutput {
    return {
        id: post.id,
        account: usernameOf(ctx, post.igUserId),
        type: post.type,
        status: post.status,
        caption: post.caption,
        itemCount: post.itemCount,
        scheduledFor: iso(post.scheduledFor),
        publishedAt: iso(post.publishedAt),
        permalink: post.permalink,
        error: post.error,
        thumbnailUrl: post.thumbnailUrl,
        createdAt: post.createdAt.toISOString(),
        url: `${LINKS.posts}/${post.id}`,
    };
}

export const postIdArg = z.string().min(1).max(64).describe("The post's id, from list_posts or create_post");

export const listPostsTool = defineTool({
    name: "list_posts",
    title: "List posts",
    description:
        "Lists posts created through EzzzDM, newest first, with status, scheduled time, failure reason and Instagram link. Without account, lists every account's posts.",
    scope: "posts:read",
    input: {
        account: accountArg,
        status: z
            .enum(["SCHEDULED", "PENDING", "PROCESSING", "PUBLISHED", "FAILED"])
            .optional()
            .describe("Only posts with this status"),
        limit: z.number().int().min(1).max(100).optional().describe("How many to return, 1 to 100 (default 20)"),
    },
    output: { posts: z.array(postShape) },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ account, status, limit }, ctx) => {
        const igUserId = account ? resolveAccount(ctx, account).igUserId : undefined;
        const posts = await listPosts(ctx.userId, { igUserId, status, take: limit ?? 20 });
        return { posts: posts.map((post) => describePost(post, ctx)) };
    },
});

export const getPostTool = defineTool({
    name: "get_post",
    title: "Get post",
    description: "Returns one post: status, scheduled time, failure reason, and the Instagram link once published.",
    scope: "posts:read",
    input: { post_id: postIdArg },
    output: postShape.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ post_id }, ctx) => describePost(await getPost(ctx.userId, post_id), ctx),
});
