// OAuth 2.1 authorization server endpoints for MCP clients:
//   POST /oauth/register            dynamic client registration
//   GET  /oauth/authorize           consent page (existing Google sign-in)
//   POST /oauth/authorize/decision  consent decision (login JWT required)
//   POST /oauth/token               authorization_code + refresh_token
//   POST /oauth/revoke              token revocation
// Implementation lives in cf-api/oauth.js.
import {
    handleAuthorize,
    handleAuthorizeDecision,
    handleRegister,
    handleRevoke,
    handleToken,
} from '../../cf-api/oauth.js';

export async function onRequest({ request, env }) {
    const { pathname } = new URL(request.url);
    const route = pathname.replace(/^\/oauth\/?/, '');
    if (request.method === 'POST' && route === 'register') return handleRegister(request, env);
    if (request.method === 'GET' && route === 'authorize') return handleAuthorize(request, env);
    if (request.method === 'POST' && route === 'authorize/decision') return handleAuthorizeDecision(request, env);
    if (request.method === 'POST' && route === 'token') return handleToken(request, env);
    if (request.method === 'POST' && route === 'revoke') return handleRevoke(request, env);
    return new Response(JSON.stringify({ error: 'not_found', error_description: 'Unknown OAuth endpoint' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
    });
}
