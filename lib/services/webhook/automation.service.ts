import prisma from "../../../config/prisma"

// Matching needs only these two columns; the handlers use only `id`.
const MATCH_SELECT = { id: true, keywords: true } as const

function normalize(
    text: string
): string {
    return text
        .toLowerCase()
        .trim()
        .replace(
            /[^\w\s]/g,
            ""
        )
}

/** The first automation with a keyword contained in `text`, in database order. */
function findKeywordMatch<T extends { keywords: string[] }>(
    automations: T[],
    text: string
): T | undefined {
    const normalizedText = normalize(text)
    return automations.find((automation) =>
        automation.keywords.some((keyword) =>
            normalizedText.includes(normalize(keyword))
        )
    )
}

export async function findDmAutomation(
    igUserId: string,
    message: string
) {
    const automations = await prisma.automation.findMany({
        where: {
            igUserId,
            triggerType: "DM",
            isActive: true
        },
        select: MATCH_SELECT
    })
    return findKeywordMatch(automations, message)
}

export async function findStoryAutomation(
    igUserId: string,
    storyId: string,
    message: string
) {
    const automations = await prisma.automation.findMany({
        where: {
            igUserId,
            triggerType: "STORY_REPLY",
            targetContentId: storyId,
            isActive: true
        },
        select: MATCH_SELECT
    })
    return findKeywordMatch(automations, message)
}

export async function findCommentAutomation(
    igUserId: string,
    mediaId: string,
    comment: string
) {
    const automations = await prisma.automation.findMany({
        where: {
            igUserId,
            triggerType: "COMMENT",
            targetContentId: mediaId,
            isActive: true
        },
        select: MATCH_SELECT
    })
    return findKeywordMatch(automations, comment)
}

export async function findAutomationById(automationId: string | null | undefined) {
    // Postbacks without our payload carry no automationId; Prisma would throw on null.
    if (!automationId) return null
    return prisma.automation.findUnique({
        where: {
            id: automationId,
            isActive: true
        },
        select: { id: true, igUserId: true }
    })
}
