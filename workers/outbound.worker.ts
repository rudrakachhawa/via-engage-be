import "dotenv/config";
import prisma from "../config/prisma";
import type { Channel } from "amqplib";
import { startRabbitMQ, QUEUE_NAME } from "../queues/outbound.queue";
import {
  canSendMessage,
  incrementMessageCount,
} from "../lib/services/rate-limit/rate-limit.service";
import {
  privateDMReplyToComment,
  publicReplyToComment,
} from "../lib/services/messaging/comment.service";
import { sendInstagramDM } from "../lib/services/messaging/messaging.service";
import { getSenderProfileInfo } from "../lib/services/messaging/instagram.service";
import {
  createProfileLoader,
  payloadHasVariables,
  personalizePayload,
  type FollowerProfile,
} from "../lib/services/messaging/personalize.service";
import {
  recordFollowAsk,
  recordFollowConfirmed,
} from "../lib/services/instagram/follower-gain.service";
import { getUserPlan } from "../lib/services/billing/plans";
import {
  recordBlockedRun,
  releaseRun,
  reserveRun,
  type RunReservation,
} from "../lib/services/billing/usage.service";
import { withBranding } from "../lib/services/billing/branding";

/** Follower-gain tracking is a statistic: it must never stop a message from being sent. */
function track(label: string, work: Promise<unknown>) {
  return work.catch((err) => console.error(`Follower gain tracking failed (${label})`, err));
}

/**
 * Send a sequence of messages using Instagram DM API for the automation response flow.
 */
async function sendAutomationResponseFlow(
  responseFlow: any[],
  accessToken: string,
  recipientIgId: string,
  profile: FollowerProfile | null
) {
  for (const item of responseFlow) {
    // Ensure item is a plain object
    if (item && typeof item === "object" && !Array.isArray(item)) {
      let messagePayload = { ...item } as Record<string, any>;
      delete messagePayload.type;
      // A button template with no buttons is sent as a plain text message.
      const templatePayload = messagePayload.attachment?.payload;
      if (templatePayload && !templatePayload.buttons?.length) {
        messagePayload = {
          text: templatePayload.text
        }
      }
      await sendInstagramDM(
        accessToken,
        recipientIgId,
        personalizePayload(messagePayload, profile)
      );
    }
  }
}

/**
 * Build convert-to-follower message payload using automation options
 */
function buildFollowerMessagePayload(automation: any, buttons: any[], messageText: string) {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        text: messageText,
        buttons: [
          {
            type: "web_url",
            url: `https://instagram.com/${automation.instaAccount?.userName || ""}`,
            title: buttons[0]?.text || "Visit Profile",
          },
          {
            type: "postback",
            payload: JSON.stringify({
              automationId: automation.id,
              action: "CONFIRM_FOLLOW",
            }),
            title: buttons[1]?.text || "I'm Following",
          },
        ],
      },
    },
  };
}

/**
 * Build DM reply to comment payload.
 */
function buildConversationStarterPayload(automation: any, event: any) {
  const starter: any = automation.conversationStarter;
  if (starter?.message || starter?.buttonText) {
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: starter?.message as string,
          buttons: [
            {
              type: "postback",
              payload: JSON.stringify({
                automationId: automation.id,
                commentId: event.commentId,
              }),
              title: starter?.buttonText as string,
            },
          ],
        },
      },
    };
  }
  return { text: automation.messageTemplate };
}

function hasResponseFlow(automation: { responseFlow: unknown }): automation is { responseFlow: any[] } {
  return Array.isArray(automation.responseFlow) && automation.responseFlow.length > 0;
}

/** Readable error text for the event's errorLog, including Meta's error body when present. */
function describeError(error: any): string {
  const metaError = error?.response?.data?.error;
  return metaError ? `${error.toString()} ${JSON.stringify(metaError)}` : String(error);
}

/**
 * Events that start an automation run and count toward the monthly quota.
 * POSTBACK_MESSAGE events (button taps, "I'm following") continue a run that
 * was already counted, so they are neither counted nor blocked: a run that
 * started always finishes.
 */
function startsRun(triggerType: string) {
  return triggerType !== "POSTBACK_MESSAGE";
}

async function processEvent(eventId: string): Promise<"done" | "rate-limited"> {
  const event = await prisma.metaEvents.findUnique({ where: { id: eventId } });
  if (!event) return "done";

  // Set once a run slot is taken; given back if the run doesn't complete.
  let reservation: RunReservation | null = null;

  try {
    await prisma.metaEvents.update({
      where: { id: event.id },
      data: { status: "PROCESSING" },
    });

    const rateLimit = await canSendMessage(event.igUserId);

    if (!rateLimit.allowed) {
      console.log("Rate Limited — requeueing to retry queue");
      await prisma.metaEvents.update({
        where: { id: event.id },
        data: { status: "PENDING" },
      });
      return "rate-limited";
    }

    // Independent lookups, so run them together.
    const [automation, oauth] = await Promise.all([
      prisma.automation.findUnique({
        where: { id: event.automationId },
        include: { instaAccount: true },
      }),
      prisma.instaAccountOauth.findUnique({
        where: { igUserId: event.igUserId },
      }),
    ]);

    if (!automation) throw new Error("Automation missing");
    if (!oauth) throw new Error("OAuth missing");

    // The account owner's plan decides the quota and the features used below.
    const ownerId = automation.userId ?? automation.instaAccount?.userId ?? null;
    const plan = await getUserPlan(ownerId);

    if (ownerId && startsRun(event.triggerType)) {
      const reserved = await reserveRun(ownerId, plan);
      if (!reserved.allowed) {
        console.log(`Run quota used up, not sending. userId=${ownerId} eventId=${event.id}`);
        await recordBlockedRun(ownerId, reserved.periodStart);
        await prisma.metaEvents.update({
          where: { id: event.id },
          data: {
            status: "QUOTA_EXCEEDED",
            errorLog: `Monthly run limit of the ${plan.plan} plan reached`,
            processedAt: new Date(),
          },
        });
        return "done";
      }
      reservation = reserved;
    }

    // FREE plans add a "Sent via ezzzDM" line to the first DM of a run.
    const brand = <T,>(payload: T): T => (plan.limits.branding ? withBranding(payload) : payload);

    // {first_name} / {username}: the follower's profile is looked up once, and
    // only when a message about to be sent uses one of them.
    const loadProfile = createProfileLoader(
      event.recipientIgId,
      oauth.accessToken,
      event.recipientUsername
    );
    let profile: FollowerProfile | null = null;
    const profileFor = async (payload: unknown) => {
      if (!profile && payloadHasVariables(payload)) profile = await loadProfile();
      return profile;
    };

    switch (event.triggerType) {
      case "POSTBACK_MESSAGE": {
        let sendFollowerMessage = false;
        // The follow-gate is a paid feature: when the plan has lapsed, the
        // automation's response flow is sent instead.
        if (automation.convertToFollower && plan.limits.convertToFollower) {
          // The follow check must succeed, so this lookup is not the lenient loader.
          const senderProfileInfo = await getSenderProfileInfo(
            event.recipientIgId || "",
            oauth.accessToken
          );
          profile = {
            ...senderProfileInfo,
            username: senderProfileInfo?.username || event.recipientUsername || null,
          };
          sendFollowerMessage = !senderProfileInfo.is_user_follow_business;

          // Gains are counted only for people the follow-gate asked first.
          if (!sendFollowerMessage) {
            await track("confirm", recordFollowConfirmed(event.igUserId, event.recipientIgId));
          }
        }

        if (sendFollowerMessage) {
          const convertMessage = automation.convertToFollowerMessage as any;
          const isObject = typeof convertMessage === "object" && convertMessage !== null;
          const messageText =
            isObject && "message" in convertMessage
              ? (convertMessage.message as string)
              : "Please follow our profile!";
          const buttons = isObject && Array.isArray(convertMessage.buttons) ? convertMessage.buttons : [];

          const followerPayload = buildFollowerMessagePayload(automation, buttons, messageText);
          await sendInstagramDM(
            oauth.accessToken,
            event.recipientIgId,
            personalizePayload(followerPayload, await profileFor(followerPayload))
          );
          await track("ask", recordFollowAsk(event.igUserId, event.recipientIgId, automation.id));
        } else if (hasResponseFlow(automation)) {
          await sendAutomationResponseFlow(
            automation.responseFlow,
            oauth.accessToken,
            event.recipientIgId,
            await profileFor(automation.responseFlow)
          );
        }
        break;
      }
      case "COMMENT": {
        const commentReplies = (automation.commentReplies as any[]) || [];
        const replyMessage =
          commentReplies.length > 0
            ? commentReplies[Math.floor(Math.random() * commentReplies.length)]
            : "Check your DM";

        // A public reply only knows the commenter's username, from the webhook,
        // so it never waits on a profile lookup.
        await publicReplyToComment(
          oauth.accessToken,
          event.commentId!,
          personalizePayload(
            { text: String(replyMessage) },
            { username: event.recipientUsername }
          ).text
        );

        const starterPayload = brand(buildConversationStarterPayload(automation, event));
        await privateDMReplyToComment(
          oauth.accessToken,
          event.commentId || "",
          personalizePayload(starterPayload, await profileFor(starterPayload)),
          event.igUserId
        );
        break;
      }
      case "DM":
      case "STORY_REPLY": {
        if (hasResponseFlow(automation)) {
          const [first, ...rest] = automation.responseFlow;
          await sendAutomationResponseFlow(
            [brand(first), ...rest],
            oauth.accessToken,
            event.recipientIgId,
            await profileFor(automation.responseFlow)
          );
        }
        break;
      }
    }

    await incrementMessageCount(rateLimit.key);

    await prisma.metaEvents.update({
      where: { id: event.id },
      data: { status: "COMPLETED", processedAt: new Date() },
    });
    return "done";
  } catch (error) {
    // Only completed runs count: give back the slot this one took.
    if (reservation?.allowed) {
      await releaseRun(reservation.userId, reservation.periodStart).catch((err) =>
        console.error("Failed to release run", event.id, err)
      );
    }
    // Record the failure, but never let a failed status write hide the original error.
    await prisma.metaEvents
      .update({
        where: { id: event.id },
        data: { status: "FAILED", errorLog: describeError(error) },
      })
      .catch((err) => console.error("Failed to mark event FAILED", event.id, err));
    throw error;
  }
}

function registerConsumer(channel: Channel) {
  return channel.consume(QUEUE_NAME, async (msg) => {
    if (!msg) return;

    let eventId: string;
    try {
      ({ eventId } = JSON.parse(msg.content.toString()));
    } catch {
      channel.nack(msg, false, false);
      return;
    }

    console.log("Job Received", eventId);

    // Every path acks or nacks: an unsettled message holds one of the
    // prefetch slots until the connection drops.
    try {
      const result = await processEvent(eventId);
      if (result === "rate-limited") {
        channel.nack(msg, false, false); // dead-lettered to the retry queue
      } else {
        channel.ack(msg);
      }
    } catch (error) {
      console.error("Outbound job failed", eventId, describeError(error));
      channel.nack(msg, false, false);
    }
  });
}

export async function startWorker() {
  // The consumer is registered again on every reconnect, and a first
  // connection that fails is retried rather than crashing the server.
  await startRabbitMQ(async (channel) => {
    await registerConsumer(channel);
    console.log("Outbound Worker Started");
  });
}
