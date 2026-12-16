import prisma from "../../../config/prisma";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The follow-gate asked this person to follow the account (they didn't yet).
 * One row per person per account: asking again keeps the first ask, and a
 * person already counted as gained stays counted.
 */
export async function recordFollowAsk(igUserId: string, followerIgId: string, automationId: string) {
    await prisma.followerGain.upsert({
        where: { igUserId_followerIgId: { igUserId, followerIgId } },
        create: { igUserId, followerIgId, automationId },
        update: {},
    });
}

/**
 * Instagram reports that this person now follows the account. Counted as a
 * gain only if the follow-gate had asked them first, i.e. they weren't
 * following before the tool reached them.
 */
export async function recordFollowConfirmed(igUserId: string, followerIgId: string) {
    await prisma.followerGain.updateMany({
        where: { igUserId, followerIgId, followedAt: null },
        data: { followedAt: new Date() },
    });
}

export type FollowerGainStats = {
    igUserId: string;
    /** Followers gained through the tool, all time. */
    gained: number;
    /** Followers gained in the last 30 days. */
    gainedLast30Days: number;
    /** People the follow-gate asked to follow, all time. */
    asked: number;
};

/** Follower gains for each of the given accounts; accounts with none get zeros. */
export async function getFollowerGainStats(igUserIds: string[]): Promise<FollowerGainStats[]> {
    if (igUserIds.length === 0) return [];
    const since = new Date(Date.now() - 30 * DAY_MS);

    const [asked, gained, recent] = await Promise.all([
        prisma.followerGain.groupBy({
            by: ["igUserId"],
            where: { igUserId: { in: igUserIds } },
            _count: { _all: true },
        }),
        prisma.followerGain.groupBy({
            by: ["igUserId"],
            where: { igUserId: { in: igUserIds }, followedAt: { not: null } },
            _count: { _all: true },
        }),
        prisma.followerGain.groupBy({
            by: ["igUserId"],
            where: { igUserId: { in: igUserIds }, followedAt: { gte: since } },
            _count: { _all: true },
        }),
    ]);

    const countFor = (rows: { igUserId: string; _count: { _all: number } }[], id: string) =>
        rows.find((row) => row.igUserId === id)?._count._all ?? 0;

    return igUserIds.map((igUserId) => ({
        igUserId,
        gained: countFor(gained, igUserId),
        gainedLast30Days: countFor(recent, igUserId),
        asked: countFor(asked, igUserId),
    }));
}
