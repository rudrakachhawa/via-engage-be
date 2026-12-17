/** Full error text for logs, including Meta's error body when present. */
export function describeError(error: any): string {
    const metaError = error?.response?.data?.error;
    return metaError ? `${error.toString()} ${JSON.stringify(metaError)}` : String(error);
}

/**
 * Short error text to show a user. Meta's own user-facing message when it
 * sent one, otherwise its technical message, otherwise the error itself.
 */
export function readableMetaError(error: any): string {
    const metaError = error?.response?.data?.error;
    const text =
        metaError?.error_user_msg ||
        metaError?.message ||
        (error instanceof Error ? error.message : String(error));
    return String(text).slice(0, 500);
}
