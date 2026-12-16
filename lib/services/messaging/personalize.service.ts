import { getSenderProfileInfo } from "./instagram.service";

/** Placeholders the editor offers: {first_name} and {username}. */
const VARIABLE_PATTERN = /\{(first_name|username)\}/g;

export type FollowerProfile = {
    name?: string | null;
    username?: string | null;
    is_user_follow_business?: boolean;
};

export function hasVariables(text: unknown): boolean {
    return typeof text === "string" && /\{(first_name|username)\}/.test(text);
}

/** True when any text in a message payload (or list of payloads) uses a placeholder. */
export function payloadHasVariables(value: unknown): boolean {
    if (typeof value === "string") return hasVariables(value);
    if (Array.isArray(value)) return value.some(payloadHasVariables);
    if (value && typeof value === "object") {
        return Object.values(value).some(payloadHasVariables);
    }
    return false;
}

/**
 * Replace {first_name} and {username} with the follower's details.
 * Falls back to "there" so a missing name reads "Hey there!", never "Hey {first_name}!".
 */
export function personalize(text: string, profile: FollowerProfile | null | undefined): string {
    if (typeof text !== "string") return text;
    const username = profile?.username?.trim() || "";
    const firstName = profile?.name?.trim().split(/\s+/)[0] || username;

    return text.replace(VARIABLE_PATTERN, (_, variable: string) => {
        if (variable === "first_name") return firstName || "there";
        return username ? `@${username}` : "there";
    });
}

/** Deep copy of a message payload with every "text" and "title" string personalized. */
export function personalizePayload<T>(value: T, profile: FollowerProfile | null | undefined): T {
    if (Array.isArray(value)) {
        return value.map((item) => personalizePayload(item, profile)) as T;
    }
    if (value && typeof value === "object") {
        const copy: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
            copy[key] =
                (key === "text" || key === "title") && typeof item === "string"
                    ? personalize(item, profile)
                    : personalizePayload(item, profile);
        }
        return copy as T;
    }
    return value;
}

/**
 * Loads the follower's profile at most once per job, and only when needed.
 * The Instagram profile API can refuse (for example before the person has ever
 * messaged the account); then the username from the webhook is used.
 */
export function createProfileLoader(
    recipientIgId: string,
    accessToken: string,
    knownUsername?: string | null
) {
    let pending: Promise<FollowerProfile> | null = null;

    return function loadProfile(): Promise<FollowerProfile> {
        if (!pending) {
            pending = getSenderProfileInfo(recipientIgId, accessToken)
                .then((profile: FollowerProfile) => ({
                    ...profile,
                    username: profile?.username || knownUsername || null,
                }))
                .catch((error) => {
                    console.warn(
                        "Follower profile lookup failed; using fallback",
                        recipientIgId,
                        error?.response?.data?.error?.message ?? String(error)
                    );
                    return { name: null, username: knownUsername || null };
                });
        }
        return pending;
    };
}
