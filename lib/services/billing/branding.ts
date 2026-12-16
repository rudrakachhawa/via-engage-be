/** Added to the first DM of a run on plans with branding (FREE). */
export const BRANDING_LINE = "\n\n⚡ Sent via ezzzDM";

// Instagram's limits: 1000 characters for a text message, 640 for a button template's text.
const TEXT_LIMIT = 1000;
const TEMPLATE_TEXT_LIMIT = 640;

/**
 * The message with the branding line added to its text, or unchanged when it
 * has no text or the line would push it past Instagram's length limit.
 */
export function withBranding<T>(payload: T): T {
    if (!payload || typeof payload !== "object") return payload;
    const message = payload as any;

    if (typeof message.text === "string" && message.text.length + BRANDING_LINE.length <= TEXT_LIMIT) {
        return { ...message, text: message.text + BRANDING_LINE };
    }

    const templateText = message.attachment?.payload?.text;
    if (typeof templateText === "string" && templateText.length + BRANDING_LINE.length <= TEMPLATE_TEXT_LIMIT) {
        return {
            ...message,
            attachment: {
                ...message.attachment,
                payload: { ...message.attachment.payload, text: templateText + BRANDING_LINE },
            },
        };
    }
    return payload;
}
