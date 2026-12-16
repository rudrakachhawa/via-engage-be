/**
 * The story a message replies to, or null when it is not a story reply.
 * Meta documents `reply_to` inside `message`; older payloads had it on the
 * messaging event itself, so both are read. A `reply_to` without a story
 * (a reply to an earlier DM) is not a story reply.
 */
function getRepliedStory(msg: any): { id: string } | null {
    const replyTo = msg?.message?.reply_to ?? msg?.reply_to
    const story = replyTo?.story
    const storyId = story?.id ?? story?.story_id
    return storyId ? { id: String(storyId) } : null
}

/**
 * A key that is the same only when Meta delivers the same message again.
 * `mid` is Meta's unique message id; the fallback adds the sender so two
 * people messaging in the same millisecond don't collide. The prefix keeps
 * the kinds of event apart, since they share one unique column.
 */
function messagingDedupeKey(kind: string, mid: unknown, msg: any, entry: any): string {
    if (mid) return `${kind}:${mid}`
    const time = msg?.timestamp ?? entry?.time
    return `${kind}:${msg?.sender?.id}:${msg?.recipient?.id ?? entry?.id}:${time}`
}

export function parseDmWebhook(
    payload: any
) {
    const events: {
        igUserId: string
        senderId: string
        message: string
        messageId: string
        timestamp: number
        dedupeKey: string
    }[] = []

    for (const entry of payload?.entry || []) {
        for (const msg of entry.messaging || []) {
            const text = msg?.message?.text
            if (!text) continue
            if (msg.message?.is_echo) continue
            // Story replies are handled by the story automation only,
            // so one reply can't fire a DM automation too.
            if (getRepliedStory(msg)) continue

            events.push({
                igUserId: msg.recipient.id,
                senderId: msg.sender.id,
                message: text,
                messageId: msg.timestamp.toString(),
                timestamp: msg.timestamp,
                dedupeKey: messagingDedupeKey("dm", msg.message?.mid, msg, entry)
            })
        }
    }

    return events
}

export function parseStoryWebhook(
    payload: any
) {
    const events: any[] = []

    for (const entry of payload?.entry || []) {
        for (const msg of entry.messaging || []) {
            const story = getRepliedStory(msg)
            if (!story) continue

            const text = msg?.message?.text
            if (!text) continue
            if (msg.message?.is_echo) continue

            events.push({
                igUserId: msg.recipient.id,
                senderId: msg.sender.id,
                storyId: story.id,
                message: text,
                messageId: msg.timestamp.toString(),
                dedupeKey: messagingDedupeKey("story", msg.message?.mid, msg, entry)
            })
        }
    }

    return events
}

export function parseCommentWebhook(
    payload: any
) {
    const events: any[] = []

    for (const entry of payload?.entry || []) {
        for (const change of entry.changes || []) {
            if (change.field !== "comments") continue

            // Skip if there is a parent_id (i.e., it's a reply, not a top-level comment)
            if ("parent_id" in change.value) continue

            const value = change.value
            const text = value?.text
            if (!text) continue

            events.push({
                igUserId: entry.id,
                senderId: value.from.id,
                mediaId: value.media.id,
                commentId: value.id,
                comment: text,
                username: value.from.username,
                // Comment ids are unique, so they are the dedupe key as they are.
                dedupeKey: value.id,
                messageId: entry.time.toString(),
            })
        }
    }

    return events
}

export function parsePostBackWebhook(
    payload: any
) {
    const events: any[] = []

    for (const entry of payload?.entry || []) {
        // Postbacks arrive in the "messaging" array, not "changes"
        for (const messaging of entry.messaging || []) {
            if (!messaging.postback) continue

            const postback = messaging.postback
            let postbackPayload: any = {}

            // Try to parse postback.payload if it's a stringified JSON
            if (typeof postback.payload === "string") {
                try {
                    postbackPayload = JSON.parse(postback.payload)
                } catch {
                    postbackPayload = {}
                }
            } else if (typeof postback.payload === "object" && postback.payload) {
                postbackPayload = postback.payload
            }

            events.push({
                igUserId: entry.id,
                senderId: messaging.sender?.id,
                commentId: postbackPayload.commentId ?? null,
                automationId: postbackPayload.automationId ?? null,
                mid: postback.mid ?? null,
                title: postback.title ?? null,
                dedupeKey: messagingDedupeKey("postback", postback.mid, messaging, entry),
                messageId: messaging.timestamp?.toString() ?? entry.time?.toString() ?? undefined,
                payload: postbackPayload
            })
        }
    }

    return events
}

export function detectWebhookTypes(
    payload: any
) {
    const result = {
        hasMessaging: false,
        hasComments: false,
        isPostBack: false
    }

    for (const entry of payload?.entry || []) {
        if (entry.messaging?.length) {
            result.hasMessaging = true

            if (entry.messaging[0]?.postback) {
                result.isPostBack = true
                result.hasMessaging = false
            }
        }

        if (entry.changes?.length) {
            result.hasComments = true
        }
    }

    return result
}
