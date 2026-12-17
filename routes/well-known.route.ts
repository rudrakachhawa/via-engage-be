import express, { Request, Response } from "express";
import { MCP_RESOURCE_URL, OAUTH_ISSUER } from "../lib/services/oauth/config";
import { ALL_SCOPES } from "../lib/services/oauth/scopes";

const router = express.Router();

// RFC 9728: which authorization server protects the MCP endpoint.
function protectedResource(_req: Request, res: Response) {
    res.json({
        resource: MCP_RESOURCE_URL,
        authorization_servers: [OAUTH_ISSUER],
        scopes_supported: ALL_SCOPES,
        bearer_methods_supported: ["header"],
        resource_name: "EzzzDM",
    });
}

// RFC 8414: the authorization server's endpoints and capabilities.
function authorizationServer(_req: Request, res: Response) {
    res.json({
        issuer: OAUTH_ISSUER,
        authorization_endpoint: `${OAUTH_ISSUER}/oauth/authorize`,
        token_endpoint: `${OAUTH_ISSUER}/oauth/token`,
        registration_endpoint: `${OAUTH_ISSUER}/oauth/register`,
        revocation_endpoint: `${OAUTH_ISSUER}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ALL_SCOPES,
        authorization_response_iss_parameter_supported: true,
    });
}

router.get("/oauth-protected-resource", protectedResource);
router.get("/oauth-protected-resource/mcp", protectedResource);
router.get("/oauth-authorization-server", authorizationServer);

export default router;
