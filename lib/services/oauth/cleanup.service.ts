import prisma from "../../../config/prisma";

/*
 * Deletes OAuth rows nobody can use any more. Rows are kept a while after
 * they stop working, so reuse of a code or refresh token is still detected.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const INTERVAL_MS = 6 * HOUR_MS;
const FIRST_RUN_DELAY_MS = 2 * 60 * 1000;
// Unused registrations (a client that never completed a connection).
const KEEP_UNUSED_CLIENT_MS = 30 * DAY_MS;
// Revoked grants stay this long, for support questions.
const KEEP_REVOKED_GRANT_MS = 30 * DAY_MS;

export async function cleanupOAuth(): Promise<void> {
    const now = Date.now();
    const [requests, codes, tokens] = await Promise.all([
        prisma.oAuthAuthorizationRequest.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }),
        prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: new Date(now - DAY_MS) } } }),
        prisma.oAuthToken.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }),
    ]);
    // After the tokens: a grant with no tokens left can't be used again.
    const grants = await prisma.oAuthGrant.deleteMany({
        where: {
            OR: [
                { revokedAt: { lt: new Date(now - KEEP_REVOKED_GRANT_MS) } },
                { tokens: { none: {} }, createdAt: { lt: new Date(now - DAY_MS) } },
            ],
        },
    });
    const clients = await prisma.oAuthClient.deleteMany({
        where: { createdAt: { lt: new Date(now - KEEP_UNUSED_CLIENT_MS) }, grants: { none: {} } },
    });
    const total = requests.count + codes.count + tokens.count + grants.count + clients.count;
    if (total) {
        console.log(
            `[oauth-cleanup] deleted requests=${requests.count} codes=${codes.count} tokens=${tokens.count} grants=${grants.count} clients=${clients.count}`
        );
    }
}

export function startOAuthCleanupJob(): void {
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try {
            await cleanupOAuth();
        } catch (err: any) {
            console.error("[oauth-cleanup] failed:", err?.message || err);
        } finally {
            running = false;
        }
    };
    // unref: the timers alone must not keep the process alive.
    setTimeout(run, FIRST_RUN_DELAY_MS).unref();
    setInterval(run, INTERVAL_MS).unref();
}
