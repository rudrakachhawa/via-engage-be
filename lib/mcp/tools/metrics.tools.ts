import { z } from "zod";
import prisma from "../../../config/prisma";
import { getAccountMetrics } from "../../services/instagram/metrics.service";
import { accountArg, defineTool, parseDateArg, resolveAccounts, ToolError, usernameOf } from "../toolkit";

export const getMetrics = defineTool({
    name: "get_metrics",
    title: "Get automation metrics",
    description:
        "Automation results per Instagram account: completed runs (comments, DMs and story replies answered) and followers gained through the follow gate, in total and per automation. All time unless from/to are given. Without account, covers every account.",
    scope: "metrics:read",
    input: {
        account: accountArg,
        from: z.string().max(40).optional().describe("Start of the period, ISO-8601 (inclusive), e.g. 2026-12-01T00:00:00+05:30"),
        to: z.string().max(40).optional().describe("End of the period, ISO-8601 (exclusive)"),
    },
    output: {
        period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
        accounts: z.array(
            z.object({
                account: z.string().nullable(),
                runs: z.number(),
                followersGained: z.number(),
                followersGainedLast30Days: z.number(),
                automations: z.array(
                    z.object({
                        id: z.string(),
                        name: z.string(),
                        status: z.enum(["live", "paused"]),
                        trigger: z.string().nullable(),
                        runs: z.number(),
                        followersGained: z.number(),
                    })
                ),
            })
        ),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ account, from, to }, ctx) => {
        const range = { from: parseDateArg(from, "from"), to: parseDateArg(to, "to") };
        if (range.from && range.to && range.from >= range.to) throw new ToolError("from must be before to.");
        const accounts = resolveAccounts(ctx, account);
        const metrics = await getAccountMetrics(ctx.userId, accounts.map((a) => a.igUserId), range);
        return {
            period: { from: range.from?.toISOString() ?? null, to: range.to?.toISOString() ?? null },
            accounts: metrics.map((row) => ({
                account: usernameOf(ctx, row.igUserId),
                runs: row.runs,
                followersGained: row.followersGained,
                followersGainedLast30Days: row.followersGainedLast30Days,
                automations: row.automations.map((automation) => ({
                    id: automation.id,
                    name: automation.name,
                    status: automation.isActive ? ("live" as const) : ("paused" as const),
                    trigger: automation.triggerType,
                    runs: automation.runs,
                    followersGained: automation.followersGained,
                })),
            })),
        };
    },
});

// What an event's status means, without any message text.
const OUTCOMES: Record<string, string> = {
    PENDING: "queued",
    PROCESSING: "sending",
    DM_SENT: "sent",
    COMMENT_REPLIED: "sent",
    COMPLETED: "sent",
    FAILED: "failed",
    EXPIRED: "expired",
    QUOTA_EXCEEDED: "skipped: monthly run limit reached",
};

const TRIGGERS: Record<string, string> = {
    COMMENT: "comment",
    DM: "dm",
    STORY_REPLY: "story_reply",
    POSTBACK_MESSAGE: "button_tap",
    LIVE_COMMENT: "live_comment",
    MENTION: "mention",
};

export const getRecentActivity = defineTool({
    name: "get_recent_activity",
    title: "Get recent automation activity",
    description:
        "The most recent automation triggers, newest first: what triggered it, which automation answered, the outcome, the person's username and when. Message text is never included.",
    scope: "metrics:read",
    input: {
        account: accountArg,
        limit: z.number().int().min(1).max(50).optional().describe("How many events, 1 to 50 (default 20)"),
    },
    output: {
        events: z.array(
            z.object({
                at: z.string(),
                account: z.string().nullable(),
                trigger: z.string(),
                automationId: z.string(),
                automation: z.string(),
                outcome: z.string(),
                username: z.string().nullable(),
            })
        ),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async ({ account, limit }, ctx) => {
        const accounts = resolveAccounts(ctx, account);
        if (accounts.length === 0) return { events: [] };
        const events = await prisma.metaEvents.findMany({
            where: { igUserId: { in: accounts.map((a) => a.igUserId) } },
            orderBy: { createdAt: "desc" },
            take: limit ?? 20,
            // Only these columns: commentText and rawPayload hold message text.
            select: {
                createdAt: true,
                igUserId: true,
                triggerType: true,
                status: true,
                recipientUsername: true,
                automation: { select: { id: true, name: true } },
            },
        });
        return {
            events: events.map((event) => ({
                at: event.createdAt.toISOString(),
                account: usernameOf(ctx, event.igUserId),
                trigger: TRIGGERS[event.triggerType] ?? event.triggerType.toLowerCase(),
                automationId: event.automation.id,
                automation: event.automation.name,
                outcome: OUTCOMES[event.status] ?? event.status.toLowerCase(),
                username: event.recipientUsername,
            })),
        };
    },
});
