import express from "express";
import verifyFirebaseToken from "../middlewares/user.middleware";
import { getMyBilling, getPlans, redeem } from "../controllers/billing.controller";

const router = express.Router();

router.get("/me", verifyFirebaseToken, getMyBilling);
router.get("/plans", getPlans);
router.post("/redeem", verifyFirebaseToken, redeem);

export default router;
