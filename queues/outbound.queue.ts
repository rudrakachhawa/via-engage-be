import amqp, { Channel } from "amqplib";

export const QUEUE_NAME = "outbound-messages";
export const DLX_NAME = "outbound-messages.dlx";
export const RETRY_QUEUE = "outbound-messages.retry";
// Posts to publish to Instagram. No retry queue: a failed post is marked
// FAILED and the user retries it from the app.
export const PUBLISH_QUEUE = "publish-jobs";

const RECONNECT_DELAY_MS = 5000;

let channel: Channel | undefined;
// Runs on every new channel, so a consumer is registered again after a reconnect.
let onChannelReady: ((ch: Channel) => void | Promise<void>) | undefined;
let reconnectTimer: NodeJS.Timeout | undefined;

async function setupQueues(ch: Channel) {
    await ch.assertQueue(QUEUE_NAME, {
        durable: true,
        arguments: { "x-dead-letter-exchange": DLX_NAME },
    });
    await ch.assertExchange(DLX_NAME, "direct", { durable: true });
    await ch.assertQueue(RETRY_QUEUE, {
        durable: true,
        arguments: {
            "x-dead-letter-exchange": "",
            "x-dead-letter-routing-key": QUEUE_NAME,
            "x-message-ttl": 60 * 60 * 1000,
        },
    });
    await ch.bindQueue(RETRY_QUEUE, DLX_NAME, QUEUE_NAME);
    await ch.assertQueue(PUBLISH_QUEUE, { durable: true });
}

function scheduleReconnect() {
    if (reconnectTimer) return;
    console.warn(`RabbitMQ unavailable, reconnecting in ${RECONNECT_DELAY_MS / 1000}s...`);
    reconnectTimer = setTimeout(async () => {
        reconnectTimer = undefined;
        try {
            await connectRabbitMQ();
        } catch (err) {
            console.error("RabbitMQ reconnect failed", err);
            scheduleReconnect();
        }
    }, RECONNECT_DELAY_MS);
}

/**
 * Connect and set up the queues. `onReady` is remembered and called with each
 * new channel, including the ones opened by automatic reconnects.
 */
export async function connectRabbitMQ(
    onReady?: (ch: Channel) => void | Promise<void>
): Promise<Channel> {
    if (onReady) onChannelReady = onReady;

    const connection = await amqp.connect(process.env.RABBITMQ_URL!);

    connection.on("error", (err) => console.error("RabbitMQ error", err));
    connection.on("close", () => {
        channel = undefined;
        scheduleReconnect();
    });

    const ch = await connection.createChannel();
    await setupQueues(ch);
    await ch.prefetch(3);
    channel = ch;
    console.log("RabbitMQ connected");

    if (onChannelReady) await onChannelReady(ch);
    return ch;
}

/**
 * Like connectRabbitMQ, but a failed first connection is retried in the
 * background instead of thrown, so the API keeps serving while RabbitMQ
 * (or the dev SSH tunnel) is down. `onReady` runs once it connects.
 */
export async function startRabbitMQ(onReady: (ch: Channel) => void | Promise<void>) {
    try {
        await connectRabbitMQ(onReady);
    } catch (err) {
        console.error("RabbitMQ connect failed:", (err as Error)?.message || err);
        scheduleReconnect();
    }
}

export function getChannel(): Channel {
    if (!channel) throw new Error("Channel not initialized");
    return channel;
}

export function publishOutboundJob(eventId: string) {
    getChannel().sendToQueue(
        QUEUE_NAME,
        Buffer.from(JSON.stringify({ eventId })),
        { persistent: true, contentType: "application/json" }
    );
}

export function publishPostJob(postId: string) {
    getChannel().sendToQueue(
        PUBLISH_QUEUE,
        Buffer.from(JSON.stringify({ postId })),
        { persistent: true, contentType: "application/json" }
    );
}
