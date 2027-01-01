// Protected Resource Metadata (RFC 9728) for the MCP endpoint.
import { protectedResourceMetadata } from '../../cf-api/oauth.js';

export const onRequest = () =>
    new Response(JSON.stringify(protectedResourceMetadata()), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    });
