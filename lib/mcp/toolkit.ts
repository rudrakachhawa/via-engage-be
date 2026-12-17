import type { InstaAccount } from "@prisma/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { ServiceError } from "../services/errors";
import { BillingError } from "../services/billing/errors";
import { WebhookSubscriptionError } from "../services/instagram/subscription.service";
import { readableMetaError } from "../services/instagram/meta-error";
import { SITE_URL } from "../services/oauth/config";
import type { Scope } from "../services/oauth/scopes";

/*
 * Shared plumbing for the MCP tools: who is calling, picking the Instagram
 * account, turning errors into messages that say what to do next, and one
 * log line per call.
 */

export type McpContext = {
    userId: string;
    email: string;
    instaAccounts: InstaAccount[];
    clientName: string;
    scopes: string[];
};

export const LINKS = {
    billing: `${SITE_URL}/billing`,
    igAccounts: `${SITE_URL}/ig-accounts`,
    automations: `${SITE_URL}/automations`,
    posts: `${SITE_URL}/posts`,
};

/** A refusal whose message is already written for the model and the user. */
export class ToolError extends Error {
    constructor(message: string, public code = "TOOL_ERROR") {
        super(message);
        this.name = "ToolError";
    }
}

export const accountArg = z
    .string()
    .max(100)
    .optional()
    .describe(
        "Instagram account: its username (with or without @) or its igUserId. Leave out when the user has only one account."
    );

const usernames = (accounts: InstaAccount[]) => accounts.map((account) => `@${account.userName}`).join(", ");

function findAccount(ctx: McpContext, account: string): InstaAccount | undefined {
    const wanted = account.trim().replace(/^@/, "").toLowerCase();
    return ctx.instaAccounts.find(
        (candidate) => candidate.igUserId === account.trim() || candidate.userName.toLowerCase() === wanted
    );
}

/**
 * The account a tool acts on. `account` names one of the user's accounts;
 * without it, the user's only account. Anything else is a ToolError that
 * lists the usernames.
 */
export function resolveAccount(ctx: McpContext, account?: string): InstaAccount {
    if (ctx.instaAccounts.length === 0) {
        throw new ToolError(
            `No Instagram account is connected to this EzzzDM account. Connect one at ${LINKS.igAccounts}.`,
            "NO_ACCOUNT"
        );
    }
    if (account && account.trim()) {
        const found = findAccount(ctx, account);
        if (!found) {
            throw new ToolError(
                `No connected Instagram account matches "${account}". Connected accounts: ${usernames(ctx.instaAccounts)}.`,
                "ACCOUNT_NOT_FOUND"
            );
        }
        return found;
    }
    if (ctx.instaAccounts.length > 1) {
        throw new ToolError(
            `This user has several Instagram accounts: ${usernames(ctx.instaAccounts)}. Pass one of them as "account".`,
            "ACCOUNT_AMBIGUOUS"
        );
    }
    return ctx.instaAccounts[0];
}

/** Like resolveAccount, but no `account` means every account (for lists and totals). */
export function resolveAccounts(ctx: McpContext, account?: string): InstaAccount[] {
    if (account && account.trim()) return [resolveAccount(ctx, account)];
    return ctx.instaAccounts;
}

export function usernameOf(ctx: McpContext, igUserId: string | null | undefined): string | null {
    const account = ctx.instaAccounts.find((candidate) => candidate.igUserId === igUserId);
    return account ? account.userName : null;
}

/** An error turned into a message for the model. Never includes stack traces or database errors. */
export function describeToolError(err: unknown): { message: string; code: string } {
    if (err instanceof ToolError) return { message: err.message, code: err.code };
    if (err instanceof BillingError) {
        const upgrade = err.code === "PLAN_LIMIT" ? ` Upgrade at ${LINKS.billing}.` : "";
        return { message: `${err.message}${upgrade}`, code: err.code };
    }
    if (err instanceof WebhookSubscriptionError) {
        const reconnect = err.code.startsWith("INSTA_") ? ` Reconnect it at ${LINKS.igAccounts}.` : "";
        return { message: `${err.message}${reconnect}`, code: err.code };
    }
    if (err instanceof ServiceError) {
        const code = err.code ?? `HTTP_${err.status}`;
        if (err.code === "INSTA_TOKEN_EXPIRED") {
            return {
                message: `Instagram access for this account expired. Reconnect it at ${LINKS.igAccounts}, then try again.`,
                code,
            };
        }
        const missing = err.body.missingFields;
        if (Array.isArray(missing) && missing.length) {
            return {
                message: `The automation can't go live yet. Missing: ${missing.join(", ")}. Set them with update_automation, then turn it on.`,
                code: "MISSING_FIELDS",
            };
        }
        return { message: err.message, code };
    }
    const metaError = (err as any)?.response?.data?.error;
    if (metaError) {
        if (metaError.code === 190) {
            return {
                message: `Instagram rejected the account's access token. Reconnect the account at ${LINKS.igAccounts}.`,
                code: "INSTA_TOKEN_INVALID",
            };
        }
        return { message: `Instagram returned an error: ${readableMetaError(err)}`, code: "INSTAGRAM_ERROR" };
    }
    return { message: "Something went wrong on EzzzDM's side. Try again in a minute.", code: "INTERNAL" };
}

type ToolSpec<In extends z.ZodRawShape, Out extends z.ZodRawShape | undefined> = {
    name: string;
    title: string;
    description: string;
    scope: Scope;
    input: In;
    output?: Out;
    annotations: ToolAnnotations;
    run: (
        args: z.infer<z.ZodObject<In>>,
        ctx: McpContext
    ) => Promise<Out extends z.ZodRawShape ? z.infer<z.ZodObject<Out>> : Record<string, unknown> | string>;
};

/** Every tool's required scope, including tools hidden from a client without it. */
export const TOOL_SCOPES = new Map<string, Scope>();

/**
 * Register a tool when the client's grant has its scope. The result goes back
 * as compact JSON text, plus structuredContent when the tool has an output
 * schema. Errors become isError results with a message for the model.
 */
export function defineTool<In extends z.ZodRawShape, Out extends z.ZodRawShape | undefined = undefined>(
    spec: ToolSpec<In, Out>
) {
    TOOL_SCOPES.set(spec.name, spec.scope);
    return (server: McpServer, ctx: McpContext) => {
        if (!ctx.scopes.includes(spec.scope)) return;
        (server.registerTool as any)(
            spec.name,
            {
                title: spec.title,
                description: spec.description,
                inputSchema: spec.input,
                ...(spec.output ? { outputSchema: spec.output } : {}),
                annotations: { title: spec.title, ...spec.annotations },
            },
            async (args: z.infer<z.ZodObject<In>>) => {
                const started = Date.now();
                let outcome: { ok: true } | { ok: false; code: string } = { ok: true };
                try {
                    const data = await spec.run(args, ctx);
                    if (typeof data === "string") return { content: [{ type: "text", text: data }] };
                    return {
                        content: [{ type: "text", text: JSON.stringify(data) }],
                        ...(spec.output ? { structuredContent: data } : {}),
                    };
                } catch (err) {
                    const { message, code } = describeToolError(err);
                    outcome = { ok: false, code };
                    if (code === "INTERNAL") {
                        console.error(`[mcp] ${spec.name} failed:`, (err as Error)?.message || err);
                    }
                    return { isError: true, content: [{ type: "text", text: message }] };
                } finally {
                    // One line per call. Arguments are never logged: they can hold DM text.
                    console.log(
                        JSON.stringify({
                            mcp: "tool",
                            userId: ctx.userId,
                            client: ctx.clientName,
                            tool: spec.name,
                            ms: Date.now() - started,
                            ...(outcome.ok ? { ok: true } : { ok: false, error: outcome.code }),
                        })
                    );
                }
            }
        );
    };
}

export const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

/** Parses an ISO-8601 date argument; throws a ToolError naming the argument. */
export function parseDateArg(value: string | undefined, name: string): Date | undefined {
    if (value === undefined) return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new ToolError(`${name} must be an ISO-8601 date, like 2026-12-01 or 2026-12-01T09:00:00+05:30.`);
    return date;
}
