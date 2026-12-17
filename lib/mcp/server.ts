import fs from "fs";
import path from "path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "./toolkit";
import { getPlanAndUsage, listInstagramAccounts } from "./tools/account.tools";
import { getAutomationTool, listAutomationsTool, listInstagramMedia } from "./tools/automation-read.tools";
import { getPostTool, listPostsTool } from "./tools/post-read.tools";
import { getMetrics, getRecentActivity } from "./tools/metrics.tools";

/** The backend's package.json version (found from source under tsx and from dist). */
function packageVersion(): string {
    let dir = __dirname;
    for (let i = 0; i < 5; i++) {
        const file = path.join(dir, "package.json");
        if (fs.existsSync(file)) {
            try {
                return JSON.parse(fs.readFileSync(file, "utf8")).version || "0.0.0";
            } catch {
                break;
            }
        }
        dir = path.dirname(dir);
    }
    return "0.0.0";
}

const VERSION = packageVersion();

const INSTRUCTIONS = `EzzzDM automates Instagram for creators and businesses: it answers comments, DMs and story replies that contain keywords (a public reply plus a DM), and publishes or schedules posts, carousels and reels.

- Call list_instagram_accounts first when the user may have more than one account, and pass "account" to tools when they do.
- Before scheduling a post, ask the user for their time zone and send publish_at as ISO-8601 with that offset.
- Before anything that publishes, deletes or cancels, show the user exactly what will happen (account, caption, media, time, or the item being deleted) and get an explicit yes. Only then pass confirm: true.
- Reply and DM text can use {first_name} and {username}; EzzzDM fills them in for each person.
- Plan limits apply. When a tool says a limit was reached, tell the user and share the upgrade link it gives.`;

const TOOLS = [
    listInstagramAccounts,
    getPlanAndUsage,
    listInstagramMedia,
    listAutomationsTool,
    getAutomationTool,
    listPostsTool,
    getPostTool,
    getMetrics,
    getRecentActivity,
];

/** A server for one request, with only the tools the client's scopes allow. */
export function createMcpServer(ctx: McpContext): McpServer {
    const server = new McpServer({ name: "ezzzdm", title: "EzzzDM", version: VERSION }, { instructions: INSTRUCTIONS });
    for (const register of TOOLS) register(server, ctx);
    return server;
}
