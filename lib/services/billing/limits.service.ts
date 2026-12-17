import prisma from "../../../config/prisma";
import { planLimitError } from "./errors";
import { getUserPlan } from "./plans";
import { periodStartFor } from "./usage.service";

/**
 * Throws PLAN_LIMIT when the user's plan doesn't allow this automation to go
 * live: too many automations already live, or the follow-gate on a plan
 * without it.
 */
export async function assertCanActivateAutomation(
    userId: string,
    automationId: string,
    effective: { convertToFollower?: boolean | null }
) {
    const { plan, limits } = await getUserPlan(userId);

    if (effective.convertToFollower && !limits.convertToFollower) {
        throw planLimitError(
            "convertToFollower",
            "Ask them to follow first is available on Pro and Growth.",
            { plan }
        );
    }

    if (limits.activeAutomations !== null) {
        const active = await prisma.automation.count({
            where: { userId, isActive: true, id: { not: automationId } },
        });
        if (active >= limits.activeAutomations) {
            throw planLimitError(
                "activeAutomations",
                `Your ${plan} plan allows ${limits.activeAutomations} live automations. Pause one or upgrade.`,
                { plan, limit: limits.activeAutomations }
            );
        }
    }
}

/** Throws PLAN_LIMIT when turning on the follow-gate isn't in the user's plan. */
export async function assertCanUseConvertToFollower(userId: string) {
    const { plan, limits } = await getUserPlan(userId);
    if (!limits.convertToFollower) {
        throw planLimitError(
            "convertToFollower",
            "Ask them to follow first is available on Pro and Growth.",
            { plan }
        );
    }
}

/**
 * Throws PLAN_LIMIT when connecting this Instagram account would go over the
 * plan's account limit. Reconnecting an account the user already has is
 * always allowed.
 */
export async function assertCanConnectInstaAccount(userId: string, igUserId: string) {
    const { plan, limits } = await getUserPlan(userId);
    if (limits.igAccounts === null) return;

    const accounts = await prisma.instaAccount.findMany({
        where: { userId },
        select: { igUserId: true },
    });
    if (accounts.some((account) => account.igUserId === igUserId)) return;
    if (accounts.length >= limits.igAccounts) {
        throw planLimitError(
            "igAccounts",
            `Your ${plan} plan allows ${limits.igAccounts} Instagram account${limits.igAccounts === 1 ? "" : "s"}.`,
            { plan, limit: limits.igAccounts }
        );
    }
}

/**
 * Posts that count toward the monthly post quota: every post created this
 * billing month except failed ones.
 */
export function countPostsThisPeriod(userId: string) {
    return prisma.post.count({
        where: { userId, createdAt: { gte: periodStartFor() }, status: { not: "FAILED" } },
    });
}

/** Throws PLAN_LIMIT when the user has used up this month's posts. */
export async function assertCanPublishPost(userId: string) {
    const { plan, limits } = await getUserPlan(userId);
    if (limits.postsPerMonth === null) return;

    const used = await countPostsThisPeriod(userId);
    if (used >= limits.postsPerMonth) {
        throw planLimitError(
            "postsPerMonth",
            `Your ${plan} plan allows ${limits.postsPerMonth} posts a month. Upgrade to post more.`,
            { plan, limit: limits.postsPerMonth }
        );
    }
}
