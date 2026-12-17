/** An OAuth error, sent as RFC 6749 JSON: { error, error_description }. */
export class OAuthError extends Error {
    constructor(
        public error: string,
        public description: string,
        public status = 400
    ) {
        super(description);
        this.name = "OAuthError";
    }

    toJSON() {
        return { error: this.error, error_description: this.description };
    }
}
