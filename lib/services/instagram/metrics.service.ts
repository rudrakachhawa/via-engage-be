import prisma from "../../../config/prisma";
import { getFollowerGainStats } from "./follower-gain.service";

/**
 * Events that mean an automation ran: someone commented, DMed or replied to a
 * story with a keyword and the automation answered. Postbacks (button taps
 * inside a conversation an automation already started) are not counted again.
 */
const RUN_TRIGGERS = ["COMMENT", "DM", "STORY_REPLY"] as const;

export type AutomationMetrics = {
    id: string;
    name: string;
    isActive: boolean;
    triggerType: string | null;
    /** Times it answered a trigger successfully. */
    runs: number;
    /** Followers gained through its follow-gate. */
    followersGained: number;
};

export type AccountMetrics = {
    igUserId: string;
    runs: number;
    followersGained: number;
    followersGainedLast30Days: number;
    automations: AutomationMetrics[];
};

export type MetricsRange = { from?: Date; to?: Date };

/**
 * Runs and followers gained for each of the given Instagram accounts and their
 * automations: all time, or within `range` (runs by when the trigger arrived,
 * gains by when the follow was confirmed). followersGainedLast30Days is always
 * the last 30 days.
 */
export async function getAccountMetrics(
    userId: string,
    igUserIds: string[],
    range: MetricsRange = {}
): Promise<AccountMetrics[]> {
    if (igUserIds.length === 0) return [];
    const ranged = Boolean(range.from || range.to);
    const within = ranged ? { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lt: range.to } : {}) } : undefined;

    const [automations, runCounts, gainCounts, accountGains] = await Promise.all([
        prisma.automation.findMany({
            where: { userId, igUserId: { in: igUserIds } },
            select: { id: true, name: true, isActive: true, triggerType: true, igUserId: true },
            orderBy: { createdAt: "desc" },
        }),
        prisma.metaEvents.groupBy({
            by: ["automationId"],
            where: {
                igUserId: { in: igUserIds },
                triggerType: { in: [...RUN_TRIGGERS] },
                status: "COMPLETED",
                ...(within ? { createdAt: within } : {}),
            },
            _count: { _all: true },
        }),
        prisma.followerGain.groupBy({
            by: ["automationId"],
            where: { igUserId: { in: igUserIds }, followedAt: within ?? { not: null } },
            _count: { _all: true },
        }),
        getFollowerGainStats(igUserIds),
    ]);
    // With a range, account totals count the gains confirmed within it.
    const rangedGains = within
        ? await prisma.followerGain.groupBy({
              by: ["igUserId"],
              where: { igUserId: { in: igUserIds }, followedAt: within },
              _count: { _all: true },
          })
        : [];

    const runsByAutomation = new Map(runCounts.map((row) => [row.automationId, row._count._all]));
    const gainsByAutomation = new Map(gainCounts.map((row) => [row.automationId, row._count._all]));

    return igUserIds.map((igUserId) => {
        const own = automations
            .filter((automation) => automation.igUserId === igUserId)
            .map((automation) => ({
                id: automation.id,
                name: automation.name,
                isActive: automation.isActive,
                triggerType: automation.triggerType,
                runs: runsByAutomation.get(automation.id) ?? 0,
                followersGained: gainsByAutomation.get(automation.id) ?? 0,
            }));
        const gains = accountGains.find((stat) => stat.igUserId === igUserId);

        return {
            igUserId,
            runs: own.reduce((sum, automation) => sum + automation.runs, 0),
            // Account totals come from the gains table itself, so followers gained
            // by automations that were since deleted still count.
            followersGained: within
                ? rangedGains.find((row) => row.igUserId === igUserId)?._count._all ?? 0
                : gains?.gained ?? 0,
            followersGainedLast30Days: gains?.gainedLast30Days ?? 0,
            automations: own,
        };
    });
}
