import { randomUUID } from "crypto";
import prisma from "../../../config/prisma";
import { getUserPlan, hardCap, type UserPlan } from "./plans";

/*
 * A "run" is one automation run that completed: a comment, DM or story reply
 * that triggered an automation and was answered. The follow-up events of the
 * same run (button taps, "I'm following") are not counted again.
 *
 * Counting is reserve-then-confirm: a run reserves a slot before it sends
 * anything, keeps it when it completes, and gives it back when it fails. The
 * reservation is one atomic statement, so concurrent workers can't pass the cap.
 */

// India has no daylight saving, so the offset is fixed.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** Start of the billing month (calendar month in Asia/Kolkata) containing `date`. */
export function periodStartFor(date: Date = new Date()): Date {
    const ist = new Date(date.getTime() + IST_OFFSET_MS);
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS);
}

/** Start of the month after the one containing `date`. */
export function nextPeriodStart(date: Date = new Date()): Date {
    const ist = new Date(date.getTime() + IST_OFFSET_MS);
    return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1) - IST_OFFSET_MS);
}

export type RunReservation =
    | { allowed: true; userId: string; periodStart: Date; runs: number }
    | { allowed: false; userId: string; periodStart: Date };

/**
 * Take one run from the user's monthly quota. Not allowed when the quota,
 * including its soft buffer, is used up.
 */
export async function reserveRun(userId: string, plan?: UserPlan): Promise<RunReservation> {
    const { plan: tier } = plan ?? (await getUserPlan(userId));
    const cap = hardCap(tier);
    const periodStart = periodStartFor();

    // Insert the month's row with runs = 1, or add one to it while under the cap.
    // When the cap is reached the WHERE fails and no row comes back.
    const rows = await prisma.$queryRaw<{ runs: number }[]>`
        INSERT INTO "UsagePeriod" ("id", "userId", "periodStart", "runs", "blockedRuns", "updatedAt")
        VALUES (${randomUUID()}, ${userId}, ${periodStart}, 1, 0, NOW())
        ON CONFLICT ("userId", "periodStart") DO UPDATE
            SET "runs" = "UsagePeriod"."runs" + 1, "updatedAt" = NOW()
            WHERE ${cap}::int IS NULL OR "UsagePeriod"."runs" < ${cap}::int
        RETURNING "runs"`;

    if (rows.length === 0) return { allowed: false, userId, periodStart };
    return { allowed: true, userId, periodStart, runs: Number(rows[0].runs) };
}

/** Give back a reserved run whose automation did not complete. */
export async function releaseRun(userId: string, periodStart: Date): Promise<void> {
    await prisma.$executeRaw`
        UPDATE "UsagePeriod"
        SET "runs" = GREATEST("runs" - 1, 0), "updatedAt" = NOW()
        WHERE "userId" = ${userId} AND "periodStart" = ${periodStart}`;
}

/** Count a run that was not sent because the quota was used up. */
export async function recordBlockedRun(userId: string, periodStart: Date): Promise<void> {
    await prisma.$executeRaw`
        INSERT INTO "UsagePeriod" ("id", "userId", "periodStart", "runs", "blockedRuns", "updatedAt")
        VALUES (${randomUUID()}, ${userId}, ${periodStart}, 0, 1, NOW())
        ON CONFLICT ("userId", "periodStart") DO UPDATE
            SET "blockedRuns" = "UsagePeriod"."blockedRuns" + 1, "updatedAt" = NOW()`;
}

export type Usage = {
    runs: number;
    blockedRuns: number;
    /** The plan's monthly runs; null = unlimited. */
    limit: number | null;
    /** Where runs actually stop (limit + soft buffer); null = never. */
    hardCap: number | null;
    periodStart: Date;
    periodEnd: Date;
    /** Posts published (or in progress) this month, and the plan's limit; null = unlimited. */
    posts: { used: number; limit: number | null };
    /** Scheduled posts waiting now, and the plan's limit; null = unlimited. */
    scheduled: { used: number; limit: number | null; daysAhead: number };
};

export async function getUsage(userId: string, plan?: UserPlan): Promise<Usage> {
    const userPlan = plan ?? (await getUserPlan(userId));
    const periodStart = periodStartFor();
    const [row, postsUsed, scheduledWaiting] = await Promise.all([
        prisma.usagePeriod.findUnique({
            where: { userId_periodStart: { userId, periodStart } },
        }),
        prisma.post.count({
            where: { userId, createdAt: { gte: periodStart }, status: { not: "FAILED" } },
        }),
        prisma.post.count({ where: { userId, status: "SCHEDULED" } }),
    ]);
    return {
        runs: row?.runs ?? 0,
        blockedRuns: row?.blockedRuns ?? 0,
        limit: userPlan.limits.runsPerMonth,
        hardCap: hardCap(userPlan.plan),
        periodStart,
        periodEnd: nextPeriodStart(),
        posts: { used: postsUsed, limit: userPlan.limits.postsPerMonth },
        scheduled: {
            used: scheduledWaiting,
            limit: userPlan.limits.scheduledPostsMax,
            daysAhead: userPlan.limits.scheduleDaysAhead,
        },
    };
}

/** The user's plan, its limits and this month's usage (GET /billing/me). */
export async function getBillingSummary(userId: string) {
    const plan = await getUserPlan(userId);
    const usage = await getUsage(userId, plan);
    return {
        plan: plan.plan,
        source: plan.source,
        periodEnd: plan.periodEnd,
        limits: plan.limits,
        usage,
    };
}
