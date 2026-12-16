import { randomInt } from "crypto";
import { Prisma, type PlanTier } from "@prisma/client";
import prisma from "../../../config/prisma";
import { BillingError } from "./errors";
import { planRank } from "./plans";

export const COUPON_CODE_PATTERN = /^[A-Z0-9_-]{3,32}$/;

export function normalizeCode(raw: unknown): string {
    return String(raw ?? "").trim().toUpperCase();
}

// No 0/O or 1/I, so codes are easy to read out and type.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateCouponCode(length = 8): string {
    let code = "";
    for (let i = 0; i < length; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return code;
}

/** `date` plus `months`, clamped to the last day of the month (31 Jan + 1 = 28/29 Feb). */
export function addMonths(date: Date, months: number): Date {
    const result = new Date(date.getTime());
    const day = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(day, lastDay));
    return result;
}

const couponError = (code: string, message: string, status = 400) => new BillingError(status, code, message);

export type RedeemResult = {
    plan: PlanTier;
    periodStart: Date;
    periodEnd: Date;
    durationMonths: number;
};

/**
 * Redeem a coupon: the user gets the coupon's plan for its number of months.
 *
 * - Same plan already active: the months are added to its end date.
 * - No plan or a lower one: the plan starts now.
 * - A higher plan already active: refused.
 *
 * Everything runs in one transaction. The use count only goes up while it is
 * under the limit, checked in the UPDATE itself, so two people can't take the
 * last use, and the unique (coupon, user) index stops one person using it twice.
 */
export async function redeemCoupon(userId: string, rawCode: unknown): Promise<RedeemResult> {
    const code = normalizeCode(rawCode);
    if (!code) throw couponError("INVALID", "Enter a coupon code.");

    try {
        return await prisma.$transaction(async (tx) => {
            const coupon = await tx.coupon.findUnique({ where: { code } });
            if (!coupon || !coupon.isActive) {
                throw couponError("INVALID", "This coupon code is not valid.");
            }
            const now = new Date();
            if (coupon.expiresAt && coupon.expiresAt <= now) {
                throw couponError("EXPIRED", "This coupon code has expired.");
            }

            const used = await tx.couponRedemption.findUnique({
                where: { couponId_userId: { couponId: coupon.id, userId } },
                select: { id: true },
            });
            if (used) throw couponError("ALREADY_USED", "You have already used this coupon code.");

            const sub = await tx.subscription.findUnique({ where: { userId } });
            const active =
                sub && sub.plan !== "FREE" && (!sub.currentPeriodEnd || sub.currentPeriodEnd > now) ? sub : null;

            if (active && planRank(active.plan) > planRank(coupon.plan)) {
                throw couponError(
                    "HIGHER_PLAN",
                    `You are already on the ${active.plan} plan, which is higher than this coupon's ${coupon.plan} plan.`
                );
            }
            if (active && active.plan === coupon.plan && !active.currentPeriodEnd) {
                throw couponError("HIGHER_PLAN", `You already have the ${active.plan} plan with no end date.`);
            }

            const taken = await tx.coupon.updateMany({
                where: {
                    id: coupon.id,
                    isActive: true,
                    redemptionCount: { lt: tx.coupon.fields.maxRedemptions },
                },
                data: { redemptionCount: { increment: 1 } },
            });
            if (taken.count === 0) {
                throw couponError("EXHAUSTED", "This coupon code has been fully used.");
            }

            const periodStart =
                active && active.plan === coupon.plan && active.currentPeriodEnd ? active.currentPeriodEnd : now;
            const periodEnd = addMonths(periodStart, coupon.durationMonths);

            const redemption = await tx.couponRedemption.create({
                data: { couponId: coupon.id, userId, plan: coupon.plan, periodStart, periodEnd },
            });

            const subscription = {
                plan: coupon.plan,
                source: "COUPON" as const,
                currentPeriodEnd: periodEnd,
                couponRedemptionId: redemption.id,
            };
            await tx.subscription.upsert({
                where: { userId },
                update: subscription,
                create: { userId, ...subscription },
            });

            return { plan: coupon.plan, periodStart, periodEnd, durationMonths: coupon.durationMonths };
        });
    } catch (err) {
        // Two redemptions of the same code by the same user at the same moment.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
            throw couponError("ALREADY_USED", "You have already used this coupon code.");
        }
        throw err;
    }
}
