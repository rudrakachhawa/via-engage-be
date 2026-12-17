import type { Automation, InstaAccount, InstaAccountOauth } from "@prisma/client";
import prisma from "../../../config/prisma";

/*
 * Loading an Instagram account or automation and checking that it belongs to
 * the user. Used by the REST middlewares and by the MCP tools.
 */

export type IgData = { instaAccount: InstaAccount; instaOauth: InstaAccountOauth };

export type AccountLookup =
    | { ok: true; igData: IgData }
    // forbidden: the account exists but belongs to another user. The REST
    // middleware answers 403 for it; other callers must treat it as not found.
    | { ok: false; reason: "not_found" | "forbidden" };

/** The Instagram account and its token, if `igUserId` is connected and belongs to `userId`. */
export async function loadOwnedInstaAccount(userId: string, igUserId: string): Promise<AccountLookup> {
    const [instaAccount, instaOauth] = await Promise.all([
        prisma.instaAccount.findUnique({ where: { igUserId } }),
        prisma.instaAccountOauth.findUnique({ where: { igUserId } }),
    ]);
    if (!instaAccount || !instaOauth) return { ok: false, reason: "not_found" };
    if (instaAccount.userId !== userId) return { ok: false, reason: "forbidden" };
    return { ok: true, igData: { instaAccount, instaOauth } };
}

export type AutomationLookup =
    | { ok: true; automation: Automation; igData: IgData }
    | { ok: false; reason: "not_found" | "no_account" | "account_not_found" };

/**
 * The automation with its Instagram account and token. Only automations of
 * `userId` are found; pass null to skip the owner check (the old
 * automation middleware didn't check it).
 */
export async function loadAutomationWithAccount(
    userId: string | null,
    automationId: string
): Promise<AutomationLookup> {
    const automation = await prisma.automation.findUnique({ where: { id: automationId } });
    if (!automation || (userId !== null && automation.userId !== userId)) return { ok: false, reason: "not_found" };
    if (!automation.igUserId) return { ok: false, reason: "no_account" };

    const [instaAccount, instaOauth] = await Promise.all([
        prisma.instaAccount.findUnique({ where: { igUserId: automation.igUserId } }),
        prisma.instaAccountOauth.findUnique({ where: { igUserId: automation.igUserId } }),
    ]);
    if (!instaAccount || !instaOauth) return { ok: false, reason: "account_not_found" };
    return { ok: true, automation, igData: { instaAccount, instaOauth } };
}

/** True when the account's Instagram token has expired. */
export function instaTokenExpired(oauth: { expiresAt: Date | null }): boolean {
    return !!oauth.expiresAt && oauth.expiresAt.getTime() < Date.now();
}
