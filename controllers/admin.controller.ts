import { handle } from "./billing.controller";
import {
    createCoupon,
    getCouponDetail,
    getOverview,
    listCoupons,
    searchUsers,
    setUserPlan,
    updateCoupon,
} from "../lib/services/billing/admin.service";

const param = (value: string | string[]) => (Array.isArray(value) ? value[0] : value);

export const overview = handle("admin overview", async (_req, res) => {
    res.json(await getOverview());
});

export const listCouponsHandler = handle("admin listCoupons", async (_req, res) => {
    res.json({ coupons: await listCoupons() });
});

export const createCouponHandler = handle("admin createCoupon", async (req, res) => {
    const coupon = await createCoupon((req as any).user.id, req.body);
    res.status(201).json({ coupon });
});

export const getCouponHandler = handle("admin getCoupon", async (req, res) => {
    res.json(await getCouponDetail(param(req.params.id)));
});

export const updateCouponHandler = handle("admin updateCoupon", async (req, res) => {
    res.json({ coupon: await updateCoupon(param(req.params.id), req.body) });
});

export const searchUsersHandler = handle("admin searchUsers", async (req, res) => {
    res.json({ users: await searchUsers(req.query.q) });
});

export const setUserPlanHandler = handle("admin setUserPlan", async (req, res) => {
    res.json({ plan: await setUserPlan(param(req.params.id), req.body) });
});
