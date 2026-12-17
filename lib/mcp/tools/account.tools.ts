import { z } from "zod";
import prisma from "../../../config/prisma";
import { getBillingSummary } from "../../services/billing/usage.service";
import { defineTool, iso, LINKS } from "../toolkit";

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRING_DAYS = 7;

const accountShape = z.object({
    username: z.string(),
    igUserId: z.string(),
    name: z.string().nullable(),
    profilePictureUrl: z.string().nullable(),
    health: z
        .enum(["ok", "expiring_soon", "expired", "not_connected"])
        .describe("Connection health: expired or not_connected means the user must reconnect the account"),
    tokenExpiresAt: z.string().nullable(),
    reconnectUrl: z.string().nullable(),
});

export const listInstagramAccounts = defineTool({
    name: "list_instagram_accounts",
    title: "List Instagram accounts",
    description:
        "Lists the Instagram accounts connected to the user's EzzzDM account, with each connection's health. Call this first when the user may have more than one account.",
    scope: "account:read",
    input: {},
    output: { accounts: z.array(accountShape) },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_args, ctx) => {
        const oauths = await prisma.instaAccountOauth.findMany({
            where: { igUserId: { in: ctx.instaAccounts.map((account) => account.igUserId) } },
            select: { igUserId: true, expiresAt: true },
        });
        const now = Date.now();
        return {
            accounts: ctx.instaAccounts.map((account) => {
                const oauth = oauths.find((row) => row.igUserId === account.igUserId);
                const expiresAt = oauth?.expiresAt ?? null;
                const health = !oauth
                    ? "not_connected"
                    : expiresAt && expiresAt.getTime() <= now
                      ? "expired"
                      : expiresAt && expiresAt.getTime() - now < EXPIRING_DAYS * DAY_MS
                        ? "expiring_soon"
                        : "ok";
                return {
                    username: account.userName,
                    igUserId: account.igUserId,
                    name: account.name || null,
                    profilePictureUrl: account.avatar || null,
                    health,
                    tokenExpiresAt: iso(expiresAt),
                    reconnectUrl: health === "expired" || health === "not_connected" ? LINKS.igAccounts : null,
                } as const;
            }),
        };
    },
});

const limit = z.number().nullable().describe("null means unlimited");

export const getPlanAndUsage = defineTool({
    name: "get_plan_and_usage",
    title: "Get plan and usage",
    description:
        "Returns the user's EzzzDM plan, its limits, and this month's usage: automation runs, posts, scheduled posts, connected accounts and live automations against their limits.",
    scope: "account:read",
    input: {},
    output: {
        plan: z.enum(["FREE", "PRO", "GROWTH"]),
        planEndsAt: z.string().nullable(),
        billingPeriod: z.object({ start: z.string(), end: z.string() }),
        limits: z.object({
            runsPerMonth: limit,
            igAccounts: limit,
            activeAutomations: limit,
            postsPerMonth: limit,
            scheduledPostsMax: limit,
            scheduleDaysAhead: z.number(),
            followGate: z.boolean().describe('"Ask them to follow first" in comment automations'),
        }),
        usage: z.object({
            runs: z.number(),
            runsBlocked: z.number().describe("Runs not sent because the monthly limit was reached"),
            posts: z.number(),
            scheduledPostsWaiting: z.number(),
            igAccounts: z.number(),
            liveAutomations: z.number(),
        }),
        upgradeUrl: z.string(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (_args, ctx) => {
        const [billing, liveAutomations] = await Promise.all([
            getBillingSummary(ctx.userId),
            prisma.automation.count({ where: { userId: ctx.userId, isActive: true } }),
        ]);
        const { limits, usage } = billing;
        return {
            plan: billing.plan,
            planEndsAt: iso(billing.periodEnd),
            billingPeriod: { start: usage.periodStart.toISOString(), end: usage.periodEnd.toISOString() },
            limits: {
                runsPerMonth: limits.runsPerMonth,
                igAccounts: limits.igAccounts,
                activeAutomations: limits.activeAutomations,
                postsPerMonth: limits.postsPerMonth,
                scheduledPostsMax: limits.scheduledPostsMax,
                scheduleDaysAhead: limits.scheduleDaysAhead,
                followGate: limits.convertToFollower,
            },
            usage: {
                runs: usage.runs,
                runsBlocked: usage.blockedRuns,
                posts: usage.posts.used,
                scheduledPostsWaiting: usage.scheduled.used,
                igAccounts: ctx.instaAccounts.length,
                liveAutomations,
            },
            upgradeUrl: LINKS.billing,
        };
    },
});
