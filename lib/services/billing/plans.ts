import type { PlanTier } from "@prisma/client";
import prisma from "../../../config/prisma";

export type PlanLimits = {
    /** Completed automation runs per month; null = unlimited. */
    runsPerMonth: number | null;
    /** Connected Instagram accounts; null = unlimited. */
    igAccounts: number | null;
    /** Automations live at the same time; null = unlimited. */
    activeAutomations: number | null;
    /** "Ask them to follow first" (Automation.convertToFollower). */
    convertToFollower: boolean;
    /** Posts published to Instagram from ezzzDM per month; null = unlimited. */
    postsPerMonth: number | null;
    /** How many days ahead a post can be scheduled; 0 = no scheduling. */
    scheduleDaysAhead: number;
    /** Scheduled posts waiting at the same time; null = unlimited. */
    scheduledPostsMax: number | null;
    /** Add a "Sent via ezzzDM" line to the first DM of a run. */
    branding: boolean;
    /** Price in INR per month, for display. */
    priceInr: number;
};

export const PLANS: Record<PlanTier, PlanLimits> = {
    FREE: {
        postsPerMonth: 15,
        scheduleDaysAhead: 2,
        scheduledPostsMax: 3,
        runsPerMonth: 1000,
        igAccounts: 1,
        activeAutomations: 3,
        convertToFollower: false,
        branding: true,
        priceInr: 0,
    },
    PRO: {
        postsPerMonth: 150,
        scheduleDaysAhead: 7,
        scheduledPostsMax: 30,
        runsPerMonth: 25000,
        igAccounts: 1,
        activeAutomations: null,
        convertToFollower: true,
        branding: false,
        priceInr: 199,
    },
    GROWTH: {
        postsPerMonth: null,
        scheduleDaysAhead: 7,
        scheduledPostsMax: null,
        runsPerMonth: null,
        igAccounts: 3,
        activeAutomations: null,
        convertToFollower: true,
        branding: false,
        priceInr: 499,
    },
};

/** Runs keep going this far past the limit before they stop (10%). */
export const SOFT_BUFFER = 0.1;

const PLAN_RANK: Record<PlanTier, number> = { FREE: 0, PRO: 1, GROWTH: 2 };

export function planRank(plan: PlanTier): number {
    return PLAN_RANK[plan];
}

/** The run count at which runs stop; null = never. */
export function hardCap(plan: PlanTier): number | null {
    const limit = PLANS[plan].runsPerMonth;
    return limit === null ? null : Math.floor(limit * (1 + SOFT_BUFFER));
}

export type UserPlan = {
    plan: PlanTier;
    limits: PlanLimits;
    source: "MANUAL" | "COUPON" | "RAZORPAY" | null;
    /** When the paid plan ends; null for FREE or a grant with no end. */
    periodEnd: Date | null;
};

const FREE_PLAN: UserPlan = { plan: "FREE", limits: PLANS.FREE, source: null, periodEnd: null };

/**
 * The plan a user is on right now. A subscription whose period has ended
 * counts as FREE, so expiry needs no background job.
 */
export async function getUserPlan(userId: string | null | undefined): Promise<UserPlan> {
    if (!userId) return FREE_PLAN;
    const sub = await prisma.subscription.findUnique({ where: { userId } });
    if (!sub || sub.plan === "FREE") return FREE_PLAN;
    if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() <= Date.now()) return FREE_PLAN;
    return {
        plan: sub.plan,
        limits: PLANS[sub.plan],
        source: sub.source,
        periodEnd: sub.currentPeriodEnd,
    };
}
