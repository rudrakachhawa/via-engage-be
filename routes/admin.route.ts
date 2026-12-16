import express from "express";
import verifyFirebaseToken from "../middlewares/user.middleware";
import requireAdmin from "../middlewares/admin.middleware";
import {
    createCouponHandler,
    getCouponHandler,
    listCouponsHandler,
    overview,
    searchUsersHandler,
    setUserPlanHandler,
    updateCouponHandler,
} from "../controllers/admin.controller";

const router = express.Router();

// Every admin route needs a signed-in user with role ADMIN.
router.use(verifyFirebaseToken, requireAdmin);

router.get("/overview", overview);
router.get("/coupons", listCouponsHandler);
router.post("/coupons", createCouponHandler);
router.get("/coupons/:id", getCouponHandler);
router.patch("/coupons/:id", updateCouponHandler);
router.get("/users", searchUsersHandler);
router.patch("/users/:id/plan", setUserPlanHandler);

export default router;
