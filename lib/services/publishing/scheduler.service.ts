import prisma from "../../../config/prisma";
import { publishPostJob } from "../../../queues/outbound.queue";

/*
 * Scheduled posts wait in the database as SCHEDULED. Every TICK_MS this job
 * moves the ones that are due to PENDING and puts them on the publish queue,
 * where the publish worker takes over as for a post published right away.
 * The claim is one statement with SKIP LOCKED, so two servers running this
 * job can't both take a post.
 */

const TICK_MS = 30 * 1000;
const BATCH = 50;

let running = false;

export async function enqueueDuePosts(): Promise<number> {
    if (running) return 0; // the previous tick is still working
    running = true;
    try {
        const due = await prisma.$queryRaw<{ id: string }[]>`
            UPDATE "Post" SET "status" = 'PENDING', "updatedAt" = NOW()
            WHERE "id" IN (
                SELECT "id" FROM "Post"
                WHERE "status" = 'SCHEDULED' AND "scheduledFor" <= NOW()
                ORDER BY "scheduledFor"
                LIMIT ${BATCH}
                FOR UPDATE SKIP LOCKED
            )
            RETURNING "id"`;

        const notQueued: string[] = [];
        for (const { id } of due) {
            try {
                publishPostJob(id);
            } catch {
                notQueued.push(id);
            }
        }
        // Queue down: hand them back to the next tick.
        if (notQueued.length) {
            await prisma.post.updateMany({
                where: { id: { in: notQueued }, status: "PENDING" },
                data: { status: "SCHEDULED" },
            });
            console.warn(`Scheduler: queue unavailable, ${notQueued.length} post(s) wait for the next tick`);
        }
        const queued = due.length - notQueued.length;
        if (queued) console.log(`Scheduler: queued ${queued} scheduled post(s)`);
        return queued;
    } finally {
        running = false;
    }
}

export function startPostSchedulerJob(): void {
    const tick = () => enqueueDuePosts().catch((err) => console.error("Post scheduler failed", err));
    // unref: the timer alone must not keep the process alive.
    setInterval(tick, TICK_MS).unref();
    setTimeout(tick, 10 * 1000).unref();
}
