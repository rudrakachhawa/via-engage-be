import express, { Request, Response } from "express";
import verifyFirebaseToken from "../middlewares/user.middleware";
import { removeInstaAccount } from "../controllers/user.controller";
import { syncInstaProfiles } from "../lib/services/instagram/profile.service";
import { refreshDueInstaTokens } from "../lib/services/instagram/token.service";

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

router.delete(
    "/insta-account/:id",
    verifyFirebaseToken,
    removeInstaAccount
);

export default router;