import type { Automation } from "@prisma/client";
import { z } from "zod";
import { instaTokenExpired, loadOwnedInstaAccount } from "../../services/instagram/account-access.service";
import { fetchFeedMedia, fetchStories } from "../../services/instagram/media.service";
import { getAutomation, listAutomations } from "../../services/automations/automation.service";
import { ANY_STORY } from "../../services/webhook/automation.service";
import { accountArg, defineTool, iso, LINKS, McpContext, resolveAccount, resolveAccounts, ToolError, usernameOf } from "../toolkit";

// ── Media ───────────────────────────────

const mediaShape = z.object({
    id: z.string().describe("Pass this as target_media_id when creating an automation"),
    type: z.enum(["POST", "REEL", "STORY"]),
    caption: z.string().nullable().describe("First 140 characters of the caption"),
    permalink: z.string().nullable(),
    thumbnailUrl: z.string().nullable(),
    timestamp: z.string().nullable(),
});

const excerpt = (text: string | null | undefined, max = 140) =>
    text ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : null;

export const listInstagramMedia = defineTool({
    name: "list_instagram_media",
    title: "List Instagram posts and reels",
    description:
        "Lists the account's own Instagram posts and reels (newest first), or its current stories, read live from Instagram. Use it to find the post, reel or story an automation should watch.",
    scope: "automations:read",
    input: {
        account: accountArg,
        kind: z
            .enum(["FEED", "STORY"])
            .optional()
            .describe("FEED (posts and reels, the default) or STORY (stories live in the last 24 hours)"),
        limit: z.number().int().min(1).max(50).optional().describe("How many to return, 1 to 50 (default 20). FEED only."),
        cursor: z.string().max(500).optional().describe("nextCursor from the previous page. FEED only."),
    },
    output: { account: z.string(), media: z.array(mediaShape), nextCursor: z.string().nullable() },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async ({ account, kind, limit, cursor }, ctx) => {
        const target = resolveAccount(ctx, account);
        const lookup = await loadOwnedInstaAccount(ctx.userId, target.igUserId);
        if (!lookup.ok) throw new ToolError(`@${target.userName} is not connected any more. Reconnect it at ${LINKS.igAccounts}.`);
        const { instaOauth } = lookup.igData;
        if (instaTokenExpired(instaOauth)) {
            throw new ToolError(`Instagram access for @${target.userName} expired. Reconnect it at ${LINKS.igAccounts}.`, "INSTA_TOKEN_EXPIRED");
        }

        const page =
            kind === "STORY"
                ? { media: await fetchStories(instaOauth.accessToken), nextCursor: null }
                : await fetchFeedMedia(instaOauth.accessToken, { after: cursor, limit: limit ?? 20 });
        return {
            account: target.userName,
            media: page.media.map((item) => ({
                id: String(item.id),
                type: item.type as "POST" | "REEL" | "STORY",
                caption: excerpt(item.caption),
                permalink: item.permalink ?? null,
                thumbnailUrl: item.thumbnailUrl ?? null,
                timestamp: item.timestamp ?? null,
            })),
            nextCursor: page.nextCursor,
        };
    },
});

// ── Automations ─────────────────────────

const buttonShape = z.object({ title: z.string(), url: z.string().nullable() });

export const automationShape = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.enum(["live", "paused"]),
    account: z.string().nullable().describe("Instagram username, or null when none is chosen yet"),
    trigger: z.enum(["COMMENT", "DM", "STORY_REPLY"]).nullable(),
    keywords: z.array(z.string()),
    target: z
        .object({
            mediaId: z.string().describe(`A media id, or ${ANY_STORY} for replies to any story`),
            type: z.string().nullable(),
            url: z.string().nullable(),
            thumbnailUrl: z.string().nullable(),
        })
        .nullable()
        .describe("The post, reel or story watched (COMMENT and STORY_REPLY)"),
    publicReplies: z.array(z.string()).describe("COMMENT: one is picked at random as the public reply"),
    welcomeMessage: z
        .object({ message: z.string(), buttonText: z.string() })
        .nullable()
        .describe("COMMENT: first DM, with one button that sends the main DM"),
    followGate: z
        .object({ enabled: z.boolean(), message: z.string().nullable(), buttons: z.array(z.string()) })
        .describe("COMMENT: ask people to follow before sending the main DM (Pro and Growth)"),
    dm: z
        .object({ text: z.string(), buttons: z.array(buttonShape) })
        .nullable()
        .describe("The main DM: text with up to 3 link buttons"),
    triggerCount: z.number().optional().describe("Times it was triggered, all time"),
    createdAt: z.string(),
    updatedAt: z.string(),
    editUrl: z.string(),
});

export type AutomationOutput = z.infer<typeof automationShape>;

const asObject = (value: unknown): Record<string, any> | null =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : null;

/** The main DM as the editor stores it: responseFlow[0], a button template. */
function mainDm(responseFlow: unknown) {
    const first = Array.isArray(responseFlow) ? asObject(responseFlow[0]) : null;
    const payload = asObject(first?.attachment?.payload);
    if (!payload) return null;
    const buttons = Array.isArray(payload.buttons) ? payload.buttons : [];
    return {
        text: String(payload.text ?? ""),
        buttons: buttons.map((button: any) => ({ title: String(button?.title ?? ""), url: button?.url ? String(button.url) : null })),
    };
}

/** An automation as the MCP tools describe it. */
export function describeAutomation(
    automation: Automation & { _count?: { events: number } },
    ctx: McpContext
): AutomationOutput {
    const starter = asObject(automation.conversationStarter);
    const follow = asObject(automation.convertToFollowerMessage);
    const trigger = automation.triggerType;
    return {
        id: automation.id,
        name: automation.name,
        description: automation.description,
        status: automation.isActive ? "live" : "paused",
        account: usernameOf(ctx, automation.igUserId),
        trigger: trigger === "COMMENT" || trigger === "DM" || trigger === "STORY_REPLY" ? trigger : null,
        keywords: automation.keywords,
        target: automation.targetContentId
            ? {
                  mediaId: automation.targetContentId,
                  type: automation.targetContentType,
                  url: automation.targetContentUrl,
                  thumbnailUrl: automation.targetThumbnailUrl,
              }
            : null,
        publicReplies: Array.isArray(automation.commentReplies) ? automation.commentReplies.map(String) : [],
        welcomeMessage: starter ? { message: String(starter.message ?? ""), buttonText: String(starter.buttonText ?? "") } : null,
        followGate: {
            enabled: Boolean(automation.convertToFollower),
            message: follow?.message ? String(follow.message) : null,
            buttons: Array.isArray(follow?.buttons) ? follow.buttons.map((button: any) => String(button?.text ?? "")) : [],
        },
        dm: mainDm(automation.responseFlow),
        ...(automation._count ? { triggerCount: automation._count.events } : {}),
        createdAt: automation.createdAt.toISOString(),
        updatedAt: automation.updatedAt.toISOString(),
        editUrl: `${LINKS.automations}/${automation.id}`,
    };
}

export const automationIdArg = z.string().min(1).max(64).describe("The automation's id, from list_automations");

export const listAutomationsTool = defineTool({
    name: "list_automations",
    title: "List automations",
    description:
        "Lists the user's automations, newest first: name, status, trigger, keywords and account. Without account, lists every account's automations.",
    scope: "automations:read",
    input: {
        account: accountArg,
        status: z.enum(["live", "paused"]).optional().describe("Only live or only paused automations"),
    },
    output: {
        automations: z.array(
            z.object({
                id: z.string(),
                name: z.string(),
                status: z.enum(["live", "paused"]),
                account: z.string().nullable(),
                trigger: z.string().nullable(),
                keywords: z.array(z.string()),
                targetMediaId: z.string().nullable(),
                createdAt: z.string(),
            })
        ),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ account, status }, ctx) => {
        const accounts = account ? resolveAccounts(ctx, account) : null;
        const rows = await listAutomations(ctx.userId, {
            ...(accounts ? { igUserId: accounts[0].igUserId } : {}),
            ...(status ? { isActive: status === "live" } : {}),
        });
        return {
            automations: rows.map((row) => ({
                id: row.id,
                name: row.name,
                status: row.isActive ? ("live" as const) : ("paused" as const),
                account: row.instaAccount?.userName ?? null,
                trigger: row.triggerType,
                keywords: row.keywords,
                targetMediaId: row.targetContentId,
                createdAt: row.createdAt.toISOString(),
            })),
        };
    },
});

export const getAutomationTool = defineTool({
    name: "get_automation",
    title: "Get automation",
    description:
        "Returns one automation's full setup: trigger, keywords, watched post, public replies, welcome message, follow gate and the DM it sends.",
    scope: "automations:read",
    input: { automation_id: automationIdArg },
    output: automationShape.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ automation_id }, ctx) => describeAutomation(await getAutomation(ctx.userId, automation_id), ctx),
});

