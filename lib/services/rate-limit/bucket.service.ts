import { redis } from "../../../config/redis";

/*
 * Fixed-window request limits in Redis: at most `limit` hits per key per
 * window. If Redis is unreachable the request is allowed: a limiter outage
 * must not take the API down with it.
 */

const REDIS_TIMEOUT_MS = 1000;

export type BucketResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

export async function hitBucket(name: string, id: string, limit: number, windowSeconds: number): Promise<BucketResult> {
    const window = Math.floor(Date.now() / 1000 / windowSeconds);
    const key = `rl:${name}:${id}:${window}`;
    const retryAfterSeconds = windowSeconds - (Math.floor(Date.now() / 1000) % windowSeconds);
    try {
        // The shared client queues commands while disconnected, so don't wait long.
        const timeout = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Redis timeout")), REDIS_TIMEOUT_MS).unref()
        );
        const reply = redis.multi().incr(key).expire(key, windowSeconds + 5).exec();
        const [[, count]] = (await Promise.race([reply, timeout])) as [[Error | null, number]];
        return { allowed: count <= limit, remaining: Math.max(limit - count, 0), retryAfterSeconds };
    } catch (err: any) {
        console.error(`[rate-limit] ${name} check failed, allowing:`, err?.message || err);
        return { allowed: true, remaining: limit, retryAfterSeconds: 0 };
    }
}
