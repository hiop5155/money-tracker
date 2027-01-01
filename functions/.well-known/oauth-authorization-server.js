// Authorization Server Metadata (RFC 8414).
import { authorizationServerMetadata } from '../../cf-api/oauth.js';

export const onRequest = () =>
    new Response(JSON.stringify(authorizationServerMetadata()), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
    });
