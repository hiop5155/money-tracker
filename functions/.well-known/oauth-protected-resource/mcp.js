// Path-suffixed Protected Resource Metadata (RFC 9728) for resource /mcp;
// some MCP clients look here first.
import { protectedResourceMetadata } from '../../../cf-api/oauth.js';

export const onRequest = () =>
    new Response(JSON.stringify(protectedResourceMetadata()), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    });
