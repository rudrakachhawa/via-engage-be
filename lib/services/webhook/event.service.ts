import { Prisma } from "@prisma/client"
import prisma from "../../../config/prisma"

const EVENT_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Store an event for the outbound worker.
 * Returns null when an event with the same dedupeKey is already stored
 * (Meta re-delivered the webhook), so the caller doesn't queue it twice.
 */
export async function createEventQueue(
    data: {
        igUserId: string
        automationId: string
        recipientIgId: string
        message: string
        dedupeKey: string
        rawPayload: any
        triggerType: 'DM' | 'STORY_REPLY' | 'COMMENT' | 'POSTBACK_MESSAGE'
        commentId?: string
        mediaId?: string
        /** From the webhook when Meta sends it (comments); fills {username} if the profile lookup fails. */
        recipientUsername?: string
    }
) {
    console.log("Meta event", {
        igUserId: data.igUserId,
        automationId: data.automationId,
        triggerType: data.triggerType,
        recipientIgId: data.recipientIgId,
        dedupeKey: data.dedupeKey,
        commentId: data.commentId,
        mediaId: data.mediaId
    })

    try {
        return await prisma.metaEvents.create({
            data: {
                igUserId: data.igUserId,
                automationId: data.automationId,
                triggerType: data.triggerType,
                recipientIgId: data.recipientIgId,
                commentText: data.message,
                rawPayload: data.rawPayload,
                dedupeKey: data.dedupeKey,
                expiresAt: new Date(Date.now() + EVENT_TTL_MS),
                commentId: data.commentId,
                mediaId: data.mediaId,
                recipientUsername: data.recipientUsername
            }
        })
    } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
            console.log(`Duplicate Meta event skipped, dedupeKey=${data.dedupeKey}`)
            return null
        }
        throw err
    }
}
