import { Prisma, type PlanTier } from "@prisma/client";
import prisma from "../../../config/prisma";
import { BillingError } from "./errors";
import { addMonths, COUPON_CODE_PATTERN, generateCouponCode, normalizeCode } from "./coupon.service";
import { getUserPlan } from "./plans";
import { getUsage, periodStartFor } from "./usage.service";

const bad = (message: string) => new BillingError(400, "VALIDATION", message);

const PAID_PLANS: PlanTier[] = ["PRO", "GROWTH"];
const ALL_PLANS: PlanTier[] = ["FREE", "PRO", "GROWTH"];

function parseIntInRange(value: unknown, name: string, min: number, max: number): number {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}.`);
    return n;
}

/** undefined = not given, null = cleared. */
function parseOptionalDate(value: unknown, name: string): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) throw bad(`${name} is not a valid date.`);
    return date;
}

type CouponStatus = "ACTIVE" | "INACTIVE" | "EXPIRED" | "EXHAUSTED";

function couponStatus(c: { isActive: boolean; expiresAt: Date | null; redemptionCount: number; maxRedemptions: number }): CouponStatus {
    if (!c.isActive) return "INACTIVE";
    if (c.expiresAt && c.expiresAt <= new Date()) return "EXPIRED";
    if (c.redemptionCount >= c.maxRedemptions) return "EXHAUSTED";
    return "ACTIVE";
}

const withStatus = <T extends Parameters<typeof couponStatus>[0]>(c: T) => ({
    ...c,
    remaining: Math.max(c.maxRedemptions - c.redemptionCount, 0),
    status: couponStatus(c),
});

// ── Coupons ─────────────────────────────

export async function createCoupon(adminId: string, body: any) {
    const plan = String(body?.plan ?? "").toUpperCase() as PlanTier;
    if (!PAID_PLANS.includes(plan)) throw bad("plan must be PRO or GROWTH.");
    const durationMonths = parseIntInRange(body?.durationMonths, "durationMonths", 1, 36);
    const maxRedemptions = parseIntInRange(body?.maxRedemptions, "maxRedemptions", 1, 1_000_000);
    const expiresAt = parseOptionalDate(body?.expiresAt, "expiresAt") ?? null;
    if (expiresAt && expiresAt <= new Date()) throw bad("expiresAt must be in the future.");
    const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 500) : null;

    const given = normalizeCode(body?.code);
    if (given && !COUPON_CODE_PATTERN.test(given)) {
        throw bad("code must be 3–32 letters, numbers, - or _.");
    }

    // A generated code is retried on the rare clash; a chosen one is reported.
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = given || generateCouponCode();
        try {
            const coupon = await prisma.coupon.create({
                data: { code, plan, durationMonths, maxRedemptions, expiresAt, note, createdById: adminId },
            });
            return withStatus(coupon);
        } catch (err) {
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
                if (given) throw new BillingError(409, "CODE_TAKEN", `The code ${given} already exists.`);
                continue;
            }
            throw err;
        }
    }
    throw new Error("Could not generate a unique coupon code");
}

export async function listCoupons() {
    const coupons = await prisma.coupon.findMany({
        orderBy: { createdAt: "desc" },
        include: { createdBy: { select: { email: true } } },
    });
    return coupons.map(withStatus);
}

export async function updateCoupon(id: string, body: any) {
    const coupon = await prisma.coupon.findUnique({ where: { id } });
    if (!coupon) throw new BillingError(404, "NOT_FOUND", "Coupon not found.");

    const data: Prisma.CouponUpdateInput = {};
    if (body?.isActive !== undefined) data.isActive = Boolean(body.isActive);
    if (body?.maxRedemptions !== undefined) {
        const max = parseIntInRange(body.maxRedemptions, "maxRedemptions", 1, 1_000_000);
        if (max < coupon.redemptionCount) {
            throw bad(`maxRedemptions can't be below the ${coupon.redemptionCount} uses so far.`);
        }
        data.maxRedemptions = max;
    }
    const expiresAt = parseOptionalDate(body?.expiresAt, "expiresAt");
    if (expiresAt !== undefined) data.expiresAt = expiresAt;
    if (body?.note !== undefined) data.note = body.note ? String(body.note).slice(0, 500) : null;

    // What a code gives can't change once someone has it.
    if (body?.plan !== undefined || body?.durationMonths !== undefined) {
        if (coupon.redemptionCount > 0) throw bad("Plan and months can't change after the code has been used.");
        if (body.plan !== undefined) {
            const plan = String(body.plan).toUpperCase() as PlanTier;
            if (!PAID_PLANS.includes(plan)) throw bad("plan must be PRO or GROWTH.");
            data.plan = plan;
        }
        if (body.durationMonths !== undefined) {
            data.durationMonths = parseIntInRange(body.durationMonths, "durationMonths", 1, 36);
        }
    }

    const updated = await prisma.coupon.update({ where: { id }, data });
    return withStatus(updated);
}

// IST calendar day, for the redemptions chart.
function istDay(date: Date): string {
    return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

export async function getCouponDetail(id: string) {
    const coupon = await prisma.coupon.findUnique({
        where: { id },
        include: {
            createdBy: { select: { email: true } },
            redemptions: {
                orderBy: { redeemedAt: "desc" },
                include: {
                    user: {
                        select: {
                            id: true,
                            email: true,
                            name: true,
                            avatar: true,
                            createdAt: true,
                            subscription: true,
                            instaAccounts: { select: { igUserId: true, userName: true } },
                        },
                    },
                },
            },
        },
    });
    if (!coupon) throw new BillingError(404, "NOT_FOUND", "Coupon not found.");

    const now = new Date();
    const periodStart = periodStartFor(now);
    const userIds = coupon.redemptions.map((r) => r.userId);
    const usageRows = userIds.length
        ? await prisma.usagePeriod.findMany({ where: { userId: { in: userIds }, periodStart } })
        : [];
    const runsByUser = new Map(usageRows.map((row) => [row.userId, row.runs]));

    const users = coupon.redemptions.map((r) => {
        const sub = r.user.subscription;
        // Still on this coupon's plan right now.
        const activeFromCoupon = r.periodEnd > now && sub?.couponRedemptionId === r.id;
        return {
            redemptionId: r.id,
            redeemedAt: r.redeemedAt,
            plan: r.plan,
            periodStart: r.periodStart,
            periodEnd: r.periodEnd,
            activeFromCoupon,
            user: {
                id: r.user.id,
                email: r.user.email,
                name: r.user.name,
                avatar: r.user.avatar,
                signedUpAt: r.user.createdAt,
                currentPlan:
                    sub && sub.plan !== "FREE" && (!sub.currentPeriodEnd || sub.currentPeriodEnd > now)
                        ? sub.plan
                        : "FREE",
                instaAccounts: r.user.instaAccounts,
                runsThisMonth: runsByUser.get(r.userId) ?? 0,
            },
        };
    });

    const perDay = new Map<string, number>();
    for (const r of coupon.redemptions) {
        const day = istDay(r.redeemedAt);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    const redemptionsByDay = [...perDay.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, count]) => ({ date, count }));

    const { redemptions, ...rest } = coupon;
    return {
        coupon: withStatus(rest),
        metrics: {
            redemptions: coupon.redemptionCount,
            remaining: Math.max(coupon.maxRedemptions - coupon.redemptionCount, 0),
            activeUsers: users.filter((u) => u.activeFromCoupon).length,
            expiredUsers: users.filter((u) => u.periodEnd <= now).length,
            usersWithInstagram: users.filter((u) => u.user.instaAccounts.length > 0).length,
            totalRunsThisMonth: users.reduce((sum, u) => sum + u.user.runsThisMonth, 0),
        },
        redemptionsByDay,
        users,
    };
}

// ── Users ───────────────────────────────

export async function searchUsers(query: unknown) {
    const q = String(query ?? "").trim();
    const users = await prisma.user.findMany({
        where: q
            ? { OR: [{ email: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] }
            : undefined,
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
            id: true,
            email: true,
            name: true,
            avatar: true,
            role: true,
            createdAt: true,
            _count: { select: { instaAccounts: true } },
        },
    });
    return Promise.all(
        users.map(async (user) => {
            const plan = await getUserPlan(user.id);
            const usage = await getUsage(user.id, plan);
            return {
                ...user,
                plan: plan.plan,
                planSource: plan.source,
                planEndsAt: plan.periodEnd,
                runsThisMonth: usage.runs,
                blockedRunsThisMonth: usage.blockedRuns,
            };
        })
    );
}

/** Set a user's plan by hand. FREE removes the subscription; months empty = no end date. */
export async function setUserPlan(userId: string, body: any) {
    const plan = String(body?.plan ?? "").toUpperCase() as PlanTier;
    if (!ALL_PLANS.includes(plan)) throw bad("plan must be FREE, PRO or GROWTH.");
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new BillingError(404, "NOT_FOUND", "User not found.");

    if (plan === "FREE") {
        await prisma.subscription.deleteMany({ where: { userId } });
        return getUserPlan(userId);
    }

    const months =
        body?.months === undefined || body?.months === null || body?.months === ""
            ? null
            : parseIntInRange(body.months, "months", 1, 120);
    const data = {
        plan,
        source: "MANUAL" as const,
        currentPeriodEnd: months ? addMonths(new Date(), months) : null,
        couponRedemptionId: null,
    };
    await prisma.subscription.upsert({ where: { userId }, update: data, create: { userId, ...data } });
    return getUserPlan(userId);
}

// ── Overview ────────────────────────────

export async function getOverview() {
    const now = new Date();
    const [users, subs, coupons, redemptions, usage] = await Promise.all([
        prisma.user.count(),
        prisma.subscription.findMany({ select: { plan: true, currentPeriodEnd: true } }),
        prisma.coupon.count(),
        prisma.couponRedemption.count(),
        prisma.usagePeriod.aggregate({
            where: { periodStart: periodStartFor(now) },
            _sum: { runs: true, blockedRuns: true },
        }),
    ]);
    const paid = { PRO: 0, GROWTH: 0 };
    for (const s of subs) {
        if (s.plan === "FREE" || (s.currentPeriodEnd && s.currentPeriodEnd <= now)) continue;
        paid[s.plan]++;
    }
    return {
        users,
        plans: { FREE: users - paid.PRO - paid.GROWTH, ...paid },
        coupons,
        redemptions,
        runsThisMonth: usage._sum.runs ?? 0,
        blockedRunsThisMonth: usage._sum.blockedRuns ?? 0,
    };
}
