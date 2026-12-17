import express, { Request, Response } from "express";
import verifyFirebaseToken from "../middlewares/user.middleware";
import { removeInstaAccount } from "../controllers/user.controller";
import { syncInstaProfiles } from "../lib/services/instagram/profile.service";
import { refreshDueInstaTokens } from "../lib/services/instagram/token.service";
import { getAccountMetrics } from "../lib/services/instagram/metrics.service";
import { disconnectApp, listConnectedApps } from "../lib/services/oauth/grant.service";
import { ServiceError, sendServiceError } from "../lib/services/errors";

const router = express.Router();

router.post(
    "/login",
    verifyFirebaseToken,
    async (req: Request, res: Response) => {
        // req.user is attached by verifyFirebaseToken (middlewares/user.middleware.ts)
        const user = (req as any).user;

        // Refresh the connected Instagram profiles, whose picture URLs expire.
        // Sign-in sends refreshInstagram: true to refresh them all; other calls
        // (this endpoint is also the frontend's user query) refresh only
        // accounts not synced recently.
        const signingIn = req.body?.refreshInstagram === true;
        const accounts = user.instaAccounts ?? [];

        // At sign-in, also renew this user's tokens that are due, before the
        // profile fetch uses them. The background job covers everyone else.
        if (signingIn && accounts.length > 0) {
            await refreshDueInstaTokens(accounts.map((account: { igUserId: string }) => account.igUserId));
        }

        const instaAccounts = await syncInstaProfiles(accounts, { force: signingIn });

        return res.json({
            success: true,
            user: { ...user, instaAccounts },
        });
    }
);

// Per connected Instagram account: how often its automations ran and the
// followers they gained, in total and per automation.
router.get(
    "/metrics",
    verifyFirebaseToken,
    async (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            const accounts: { igUserId: string }[] = user.instaAccounts ?? [];
            const metrics = await getAccountMetrics(user.id, accounts.map((account) => account.igUserId));
            return res.json({ accounts: metrics });
        } catch (err) {
            console.error("metrics error:", err);
            return res.status(500).json({ error: "Internal server error" });
        }
    }
);

// AI assistants and other apps connected through OAuth (the MCP connector).
router.get("/connected-apps", verifyFirebaseToken, async (req: Request, res: Response) => {
    try {
        return res.json({ apps: await listConnectedApps((req as any).user.id) });
    } catch (err) {
        console.error("connected apps error:", err);
        return res.status(500).json({ error: "Internal server error" });
    }
});

router.delete("/connected-apps/:grantId", verifyFirebaseToken, async (req: Request, res: Response) => {
    try {
        await disconnectApp((req as any).user.id, String(req.params.grantId));
        return res.json({ success: true });
    } catch (err) {
        if (err instanceof ServiceError) return sendServiceError(res, err);
        console.error("disconnect app error:", err);
        return res.status(500).json({ error: "Internal server error" });
    }
});

router.delete(
    "/insta-account/:id",
    verifyFirebaseToken,
    removeInstaAccount
);

export default router;