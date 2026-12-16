import { Request, Response } from "express";
import { BillingError, sendBillingError } from "../lib/services/billing/errors";
import { getUserPlan, PLANS, SOFT_BUFFER } from "../lib/services/billing/plans";
import { getUsage } from "../lib/services/billing/usage.service";
import { redeemCoupon } from "../lib/services/billing/coupon.service";

/** Wraps a handler so BillingErrors become { error, code } responses. */
export const handle =
    (label: string, fn: (req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof BillingError) return sendBillingError(res, err);
            console.error(`${label} error:`, err);
            return res.status(500).json({ error: "Internal server error" });
        }
    };

// GET /billing/me: the user's plan, its limits and this month's usage.
export const getMyBilling = handle("getMyBilling", async (req, res) => {
    const userId = (req as any).user.id;
    const plan = await getUserPlan(userId);
    const usage = await getUsage(userId, plan);
    res.json({
        plan: plan.plan,
        source: plan.source,
        periodEnd: plan.periodEnd,
        limits: plan.limits,
        usage,
    });
});

// GET /billing/plans: every plan's limits, for the pricing cards.
export const getPlans = handle("getPlans", async (_req, res) => {
    res.json({ plans: PLANS, softBuffer: SOFT_BUFFER });
});

// POST /billing/redeem { code }
export const redeem = handle("redeemCoupon", async (req, res) => {
    const userId = (req as any).user.id;
    const result = await redeemCoupon(userId, req.body?.code);
    res.json({ success: true, ...result });
});
