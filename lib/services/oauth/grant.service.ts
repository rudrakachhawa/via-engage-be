import prisma from "../../../config/prisma";
import { notFound } from "../errors";
import { describeScopes } from "./scopes";
import { revokeGrant } from "./token.service";

/*
 * Connected apps: the grants a user approved that can still be used, i.e.
 * not revoked and holding a refresh token that hasn't expired.
 */

export async function listConnectedApps(userId: string) {
    const now = new Date();
    const grants = await prisma.oAuthGrant.findMany({
        where: {
            userId,
            revokedAt: null,
            tokens: { some: { type: "REFRESH", revokedAt: null, rotatedAt: null, expiresAt: { gt: now } } },
        },
        include: { client: true },
        orderBy: { createdAt: "desc" },
    });
    return grants.map((grant) => ({
        grantId: grant.id,
        clientName: grant.client.name,
        clientUri: grant.client.clientUri,
        logoUri: grant.client.logoUri,
        scopes: describeScopes(grant.scopes),
        connectedAt: grant.createdAt,
        lastUsedAt: grant.lastUsedAt,
    }));
}

/** Disconnect an app: its tokens stop working at once. Throws 404. */
export async function disconnectApp(userId: string, grantId: string): Promise<void> {
    const grant = await prisma.oAuthGrant.findFirst({ where: { id: grantId, userId, revokedAt: null } });
    if (!grant) throw notFound("Connected app");
    await revokeGrant(grant.id);
}
