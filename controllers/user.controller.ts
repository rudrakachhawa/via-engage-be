import { Request, Response } from "express";
import prisma from "../config/prisma";
import { unsubscribeInstaAccount } from "../lib/services/instagram/subscription.service";

const socialLogin = async (req: Request, res: Response) => {
    try {
        const decoded = (req as any).user;

        const firebaseUuid: string = decoded?.uid;
        const email: string = decoded?.email;
        const name: string | undefined = decoded?.name;
        const avatar: string | undefined = decoded?.picture;

        // FIND USER
        let user = await prisma.user.findUnique({
            where: {
                firebaseUuid,
            },
        });

        // CREATE USER
        if (!user) {
            user = await prisma.user.create({
                data: {
                    firebaseUuid,
                    email,
                    name,
                    avatar,
                },
            });
        }

        return res.json({
            success: true,
            user,
        });
    } catch (err: unknown) {
        console.log(err);

        let message = "Unexpected error";
        if (err instanceof Error) {
            message = err.message;
        }

        return res.status(500).json({
            message,
        });
    }
};

const removeInstaAccount = async (req: Request, res: Response) => {
    const userId = (req as any).user?.id;
    const igAccountId = req.params.id as string;
    if (!igAccountId) {
        return res.status(400).json({ error: "Instagram account ID is required" });
    }
    try {
        // Only the owner may remove an account. All three deletes run in one
        // transaction so a failure can't leave the account half-removed.
        const owned = await prisma.instaAccount.findFirst({
            where: { igUserId: igAccountId, userId },
            select: { id: true }
        });
        if (!owned) {
            return res.status(404).json({ error: "Instagram account not found" });
        }

        // Stop Meta sending webhooks for this account. This needs the account's
        // token, so it runs before the token is deleted. Best effort: a failure
        // must not block removal, and leftover events match no automation.
        try {
            await unsubscribeInstaAccount(igAccountId);
        } catch (err: any) {
            console.error(
                `[webhook-sub] unsubscribe on account removal failed for igUserId=${igAccountId}:`,
                err?.message || err,
                err?.details ?? ''
            );
        }

        const [{ count }] = await prisma.$transaction([
            prisma.automation.deleteMany({
                where: { userId, igUserId: igAccountId },
            }),
            prisma.instaAccountOauth.deleteMany({
                where: { igUserId: igAccountId, userId },
            }),
            prisma.instaAccount.deleteMany({
                where: { igUserId: igAccountId, userId },
            }),
        ]);

        return res.status(200).json({
            success: true,
            updatedAutomations: count,
            message: `Deactivated and ${count} automation(s) paused.`,
        });
    } catch (err) {
        console.error("Failed to deactivate automations for IG account:", err);
        return res.status(500).json({ error: "Internal server error" });
    }
};

export { socialLogin, removeInstaAccount };
