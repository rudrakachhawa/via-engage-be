import { findDmAutomation } from "../automation.service";
import { createEventQueue } from "../event.service";
import { publishOutboundJob } from "../../../../queues/outbound.queue";

export async function processDmEvents(
    events: any[],
    payload: any
) {
    for (const event of events) {
        const automation = await findDmAutomation(
            event.igUserId,
            event.message
        )
        if (!automation) continue

        const dbEvent = await createEventQueue({
            igUserId: event.igUserId,
            automationId: automation.id,
            recipientIgId: event.senderId,
            message: event.message,
            dedupeKey: event.dedupeKey,
            rawPayload: payload,
            triggerType: "DM"
        })
        if (dbEvent) publishOutboundJob(dbEvent.id)
    }
}
