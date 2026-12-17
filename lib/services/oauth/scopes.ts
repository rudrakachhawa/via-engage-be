/** What an MCP client can be allowed to do, and how the consent page words it. */
export const SCOPES = {
    "account:read": "See your connected Instagram accounts, plan and usage",
    "automations:read": "See your automations and your Instagram posts and reels",
    "automations:write": "Create, change, turn on or off and delete automations",
    "posts:read": "See your scheduled and published posts",
    "posts:write": "Create, schedule, publish and cancel posts on Instagram",
    "metrics:read": "See automation runs, followers gained and recent activity",
} as const;

export type Scope = keyof typeof SCOPES;

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

export function isScope(value: string): value is Scope {
    return Object.prototype.hasOwnProperty.call(SCOPES, value);
}

/**
 * The scopes of a space-separated `scope` parameter. An empty or missing one
 * means every scope. Returns null when it names a scope that doesn't exist.
 */
export function parseScopeParam(raw: unknown): Scope[] | null {
    const parts = typeof raw === "string" ? raw.split(" ").filter(Boolean) : [];
    if (parts.length === 0) return [...ALL_SCOPES];
    if (!parts.every(isScope)) return null;
    // Keep the order of ALL_SCOPES, without duplicates.
    return ALL_SCOPES.filter((scope) => parts.includes(scope));
}

export function describeScopes(scopes: string[]) {
    return scopes.filter(isScope).map((scope) => ({ scope, description: SCOPES[scope] }));
}
