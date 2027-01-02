// ==========================================
// OAuth 2.1 authorization server for the MCP endpoint (/mcp).
//
// Web MCP clients (Claude.ai, ChatGPT, ...) cannot paste a PAT; they run an
// OAuth flow instead. This module implements the pieces they need:
//   - Protected Resource Metadata (RFC 9728)
//   - Authorization Server Metadata (RFC 8414)
//   - Dynamic Client Registration (RFC 7591), public clients only
//   - Authorization code flow with mandatory PKCE (S256), RFC 7636
//   - Refresh tokens with rotation and reuse detection
//   - Token revocation (RFC 7009)
//
// Security notes:
//   - Authorization codes, access tokens, and refresh tokens are opaque
//     random values; only their SHA-256 hashes are stored in D1.
//   - Codes are single-use and live at most 10 minutes; access tokens at
//     most 1 hour; refresh tokens at most 30 days.
//   - Redirect URIs must match a registered URI exactly.
//   - The consent page reuses the existing Google sign-in (login JWT in
//     localStorage / SSO cookie). It never asks for a password or a PAT.
//   - OAuth tokens only carry ledger scopes; they cannot manage API
//     tokens, delete the account, or touch payment endpoints (those stay
//     behind jwtAuth in the REST API).
// ==========================================

import { sha256Hex, verifyLoginJwtToken } from './middleware/auth.js';

export const MCP_RESOURCE = 'https://money-tracker.xyz/mcp';
export const OAUTH_ISSUER = 'https://money-tracker.xyz';
export const SCOPE_READ = 'ledger:read';
export const SCOPE_WRITE = 'ledger:write';
export const SUPPORTED_SCOPES = [SCOPE_READ, SCOPE_WRITE];

export const ACCESS_TOKEN_PREFIX = 'mt_oat_';
export const REFRESH_TOKEN_PREFIX = 'mt_ort_';

const CODE_TTL_SECONDS = 10 * 60;
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export const randomToken = (prefix) => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const part = btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    return prefix + part;
};

// Constant-time string comparison for equal-length inputs (hashes).
export const timingSafeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
};

const escapeHtml = (value) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

const jsonResponse = (body, status = 200, extraHeaders = {}) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
    });

const oauthError = (error, description, status = 400) =>
    jsonResponse({ error, error_description: description }, status);

// Parses a token/revoke request body as form-encoded (OAuth standard) or JSON.
const parseBodyParams = async (request) => {
    const contentType = request.headers.get('Content-Type') || '';
    if (contentType.includes('application/json')) {
        const body = await request.json().catch(() => ({}));
        return new URLSearchParams(
            Object.entries(body).map(([k, v]) => [k, v == null ? '' : String(v)])
        );
    }
    const text = await request.text().catch(() => '');
    return new URLSearchParams(text);
};

export const parseScopes = (scopeParam) => {
    if (!scopeParam) return [...SUPPORTED_SCOPES];
    const requested = scopeParam.split(/\s+/).filter(Boolean);
    const invalid = requested.filter((s) => !SUPPORTED_SCOPES.includes(s));
    if (invalid.length) return null;
    // ledger:write implies ledger:read.
    const scopes = new Set(requested);
    if (scopes.has(SCOPE_WRITE)) scopes.add(SCOPE_READ);
    return SUPPORTED_SCOPES.filter((s) => scopes.has(s));
};

// Redirect URIs: https anywhere, http only for loopback (native clients).
// Fragments are never allowed (RFC 6749 section 3.1.2).
export const isValidRedirectUri = (uri) => {
    if (typeof uri !== 'string' || uri.length > 2048) return false;
    let url;
    try {
        url = new URL(uri);
    } catch {
        return false;
    }
    if (url.hash) return false;
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return true;
    return false;
};

// The resource parameter (RFC 8707) must identify this MCP server when sent.
const isValidResource = (resource) => {
    if (!resource) return true;
    const normalized = resource.replace(/\/$/, '');
    return normalized === MCP_RESOURCE || normalized === OAUTH_ISSUER;
};

// ---------------------------------------------------------------------------
// Schema (lazy creation, same pattern as api_tokens)
// ---------------------------------------------------------------------------

let oauthSchemaReady = false;
async function createOAuthTables(db) {
    const statements = [
        `CREATE TABLE IF NOT EXISTS oauth_clients (
            id TEXT PRIMARY KEY,
            client_name TEXT NOT NULL DEFAULT '',
            redirect_uris TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS oauth_grants (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            scopes TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_used_at TIMESTAMP NULL,
            revoked_at TIMESTAMP NULL
        )`,
        'CREATE INDEX IF NOT EXISTS idx_oauth_grants_user_id ON oauth_grants(user_id)',
        `CREATE TABLE IF NOT EXISTS oauth_codes (
            code_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            scopes TEXT NOT NULL,
            resource TEXT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS oauth_tokens (
            token_hash TEXT PRIMARY KEY,
            grant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('access', 'refresh')),
            scopes TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            revoked_at INTEGER NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`,
        'CREATE INDEX IF NOT EXISTS idx_oauth_tokens_grant_id ON oauth_tokens(grant_id)',
    ];
    for (const sql of statements) await db.prepare(sql).run();
}

export async function ensureOAuthSchema(db) {
    if (oauthSchemaReady) return;
    await createOAuthTables(db);
    oauthSchemaReady = true;
}

// Test hook: module-level schema flags are per-isolate in production; tests
// create a fresh in-memory DB per case and need the DDL to run again.
export function __resetOAuthSchemaFlagForTests() {
    oauthSchemaReady = false;
}

// ---------------------------------------------------------------------------
// Discovery metadata
// ---------------------------------------------------------------------------

export const protectedResourceMetadata = () => ({
    resource: MCP_RESOURCE,
    authorization_servers: [OAUTH_ISSUER],
    scopes_supported: SUPPORTED_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'Money Tracker MCP',
});

export const authorizationServerMetadata = () => ({
    issuer: OAUTH_ISSUER,
    authorization_endpoint: `${OAUTH_ISSUER}/oauth/authorize`,
    token_endpoint: `${OAUTH_ISSUER}/oauth/token`,
    registration_endpoint: `${OAUTH_ISSUER}/oauth/register`,
    revocation_endpoint: `${OAUTH_ISSUER}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SUPPORTED_SCOPES,
});

// ---------------------------------------------------------------------------
// Dynamic client registration (public clients only, no client secret)
// ---------------------------------------------------------------------------

export async function handleRegister(request, env) {
    let body;
    try {
        body = await request.json();
    } catch {
        return oauthError('invalid_client_metadata', 'Request body must be JSON');
    }

    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
        return oauthError('invalid_redirect_uri', 'redirect_uris must be a non-empty array');
    }
    for (const uri of redirectUris) {
        if (!isValidRedirectUri(uri)) {
            return oauthError('invalid_redirect_uri', `Invalid redirect_uri: ${uri}`);
        }
    }

    const grantTypes = body.grant_types || ['authorization_code', 'refresh_token'];
    if (!Array.isArray(grantTypes) || grantTypes.some((g) => !['authorization_code', 'refresh_token'].includes(g))) {
        return oauthError('invalid_client_metadata', 'Only authorization_code and refresh_token grants are supported');
    }
    const responseTypes = body.response_types || ['code'];
    if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== 'code')) {
        return oauthError('invalid_client_metadata', 'Only the code response type is supported');
    }
    const authMethod = body.token_endpoint_auth_method || 'none';
    if (authMethod !== 'none') {
        return oauthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method "none") are supported');
    }

    const clientName = String(body.client_name || 'MCP Client').trim().slice(0, 100) || 'MCP Client';
    const clientId = crypto.randomUUID();

    const db = env.DB;
    await ensureOAuthSchema(db);
    await db.prepare('INSERT INTO oauth_clients (id, client_name, redirect_uris) VALUES (?, ?, ?)')
        .bind(clientId, clientName, JSON.stringify(redirectUris))
        .run();

    return jsonResponse(
        {
            client_id: clientId,
            client_id_issued_at: Math.floor(Date.now() / 1000),
            client_name: clientName,
            redirect_uris: redirectUris,
            grant_types: grantTypes,
            response_types: responseTypes,
            token_endpoint_auth_method: 'none',
        },
        201
    );
}

// ---------------------------------------------------------------------------
// Authorization endpoint + consent page
// ---------------------------------------------------------------------------

// Validates authorize parameters. Returns { client, scopes, params } or
// { error, description, redirectUri } where redirectUri is set only when it
// is safe to redirect the error back to the client (registered URI matched).
async function validateAuthorizeParams(db, params) {
    const clientId = params.get('client_id') || '';
    const redirectUri = params.get('redirect_uri') || '';

    await ensureOAuthSchema(db);
    const client = clientId
        ? await db.prepare('SELECT id, client_name, redirect_uris FROM oauth_clients WHERE id = ?').bind(clientId).first()
        : null;
    if (!client) {
        return { error: 'invalid_client', description: 'Unknown client_id' };
    }

    let registeredUris = [];
    try {
        registeredUris = JSON.parse(client.redirect_uris || '[]');
    } catch {}
    if (!redirectUri || !registeredUris.includes(redirectUri)) {
        // Never redirect to an unregistered URI.
        return { error: 'invalid_request', description: 'redirect_uri does not match a registered URI' };
    }

    const fail = (error, description) => ({ error, description, redirectUri, state: params.get('state') });

    if ((params.get('response_type') || '') !== 'code') {
        return fail('unsupported_response_type', 'Only response_type=code is supported');
    }
    const codeChallenge = params.get('code_challenge') || '';
    if (!codeChallenge || (params.get('code_challenge_method') || '') !== 'S256') {
        return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
        return fail('invalid_request', 'Invalid code_challenge');
    }
    const scopes = parseScopes(params.get('scope'));
    if (!scopes) {
        return fail('invalid_scope', `Supported scopes: ${SUPPORTED_SCOPES.join(' ')}`);
    }
    const resource = params.get('resource');
    if (!isValidResource(resource)) {
        return fail('invalid_target', 'resource must identify the Money Tracker MCP server');
    }

    return {
        client,
        scopes,
        params: {
            client_id: clientId,
            redirect_uri: redirectUri,
            code_challenge: codeChallenge,
            code_challenge_method: 'S256',
            scope: scopes.join(' '),
            state: params.get('state') || '',
            resource: resource || '',
        },
    };
}

const redirectWithParams = (redirectUri, params) => {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value) url.searchParams.set(key, value);
    }
    return new Response(null, { status: 302, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } });
};

export async function handleAuthorize(request, env) {
    const url = new URL(request.url);
    const result = await validateAuthorizeParams(env.DB, url.searchParams);
    if (result.error) {
        if (result.redirectUri) {
            return redirectWithParams(result.redirectUri, {
                error: result.error,
                error_description: result.description,
                state: result.state,
            });
        }
        return oauthError(result.error, result.description);
    }
    return new Response(consentPageHtml(result, env), {
        status: 200,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "frame-ancestors 'none'",
            'Referrer-Policy': 'no-referrer',
        },
    });
}

// Consent decision. The page POSTs here with the user's login JWT in the
// Authorization header (not a cookie), so the request is CSRF-safe. All
// authorize parameters are re-validated server-side before a code is issued.
export async function handleAuthorizeDecision(request, env) {
    let body;
    try {
        body = await request.json();
    } catch {
        return oauthError('invalid_request', 'Request body must be JSON');
    }

    const authHeader = request.headers.get('Authorization') || '';
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
    const { payload, error } = await verifyLoginJwtToken(env, jwt);
    if (error === 'misconfigured') {
        return oauthError('server_error', 'JWT_SECRET is not configured on the server', 500);
    }
    if (error || !payload) {
        return oauthError('access_denied', 'Please sign in to Money Tracker first', 401);
    }
    const userId = payload.id || payload.userId;
    if (!userId) return oauthError('access_denied', 'Invalid login credential', 401);

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: String(body.client_id || ''),
        redirect_uri: String(body.redirect_uri || ''),
        code_challenge: String(body.code_challenge || ''),
        code_challenge_method: String(body.code_challenge_method || ''),
        scope: String(body.scope || ''),
        state: String(body.state || ''),
        resource: String(body.resource || ''),
    });
    const result = await validateAuthorizeParams(env.DB, params);
    if (result.error) {
        return oauthError(result.error, result.description);
    }

    const { redirect_uri: redirectUri, state } = result.params;
    if (body.decision !== 'approve') {
        const url = new URL(redirectUri);
        url.searchParams.set('error', 'access_denied');
        url.searchParams.set('error_description', 'The user denied the request');
        if (state) url.searchParams.set('state', state);
        return jsonResponse({ redirect_to: url.toString() });
    }

    const code = randomToken('mt_code_');
    const expiresAt = Math.floor(Date.now() / 1000) + CODE_TTL_SECONDS;
    await env.DB.prepare(
        `INSERT INTO oauth_codes (code_hash, user_id, client_id, redirect_uri, code_challenge, scopes, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
        .bind(
            await sha256Hex(code),
            userId,
            result.params.client_id,
            redirectUri,
            result.params.code_challenge,
            result.scopes.join(' '),
            result.params.resource || null,
            expiresAt
        )
        .run();

    const url = new URL(redirectUri);
    url.searchParams.set('code', code);
    if (state) url.searchParams.set('state', state);
    return jsonResponse({ redirect_to: url.toString() });
}

// Server-rendered consent page. Reuses the existing Google sign-in: if the
// browser already holds a Money Tracker login JWT (localStorage or the SSO
// cookie) it is used directly; otherwise the Google Identity Services button
// signs the user in through the existing /api/auth/google endpoint.
function consentPageHtml({ client, scopes, params }, env) {
    const googleClientId = env.GOOGLE_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || '';
    const scopeItems = scopes
        .map(
            (s) =>
                `<li>${s === SCOPE_WRITE ? 'Read and write your ledger (add, update, delete entries)' : 'Read your ledger (summaries, entries, categories)'}</li>`
        )
        .join('');
    // JSON embedded for the inline script; escape </script> breakouts.
    const embedded = JSON.stringify({ ...params, googleClientId }).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Money Tracker</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; justify-content: center; padding: 2rem 1rem; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 1rem; padding: 1.5rem; max-width: 26rem; width: 100%; }
  h1 { font-size: 1.1rem; margin: 0 0 .5rem; }
  p, li { font-size: .875rem; color: #94a3b8; }
  .client { color: #e2e8f0; font-weight: 600; }
  button { border: 0; border-radius: .75rem; padding: .6rem 1.1rem; font-weight: 600; cursor: pointer; }
  #approve { background: #2563eb; color: #fff; }
  #deny { background: transparent; color: #94a3b8; border: 1px solid #334155; }
  .row { display: flex; gap: .75rem; margin-top: 1.25rem; }
  #error { color: #f87171; font-size: .8rem; min-height: 1rem; }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="card">
  <h1>Connect <span class="client">${escapeHtml(client.client_name)}</span> to Money Tracker</h1>
  <p>This application is requesting access to your Money Tracker account:</p>
  <ul>${scopeItems}</ul>
  <p>It will not be able to manage API tokens, delete your account, or access payment settings. You can revoke this access anytime in Money Tracker settings.</p>
  <p id="error"></p>
  <div id="signin" class="hidden">
    <p>Sign in to Money Tracker to continue:</p>
    <div id="google-button"></div>
  </div>
  <div id="consent" class="hidden">
    <p id="signed-in-as"></p>
    <div class="row">
      <button id="approve">Approve</button>
      <button id="deny">Deny</button>
    </div>
  </div>
</div>
<script src="https://accounts.google.com/gsi/client" async defer></script>
<script>
const PARAMS = ${embedded};
const errorEl = document.getElementById('error');
function storedToken() {
  const fromStorage = localStorage.getItem('token');
  if (fromStorage) return fromStorage;
  const match = document.cookie.match(/(?:^|; )mt_auth_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}
function showConsent() {
  document.getElementById('signin').classList.add('hidden');
  document.getElementById('consent').classList.remove('hidden');
  const name = localStorage.getItem('username');
  if (name) document.getElementById('signed-in-as').textContent = 'Signed in as ' + name;
}
async function decide(decision) {
  errorEl.textContent = '';
  const res = await fetch('/oauth/authorize/decision', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + storedToken() },
    body: JSON.stringify({ ...PARAMS, decision }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.redirect_to) { window.location.href = data.redirect_to; return; }
  if (res.status === 401) { localStorage.removeItem('token'); showSignIn(); }
  errorEl.textContent = data.error_description || 'Something went wrong. Please try again.';
}
document.getElementById('approve').addEventListener('click', () => decide('approve'));
document.getElementById('deny').addEventListener('click', () => decide('deny'));
async function onGoogleCredential(response) {
  const res = await fetch('/api/auth/google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: response.credential }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) { errorEl.textContent = 'Google sign-in failed. Please try again.'; return; }
  localStorage.setItem('token', data.token);
  if (data.email) localStorage.setItem('username', data.email);
  showConsent();
}
function showSignIn() {
  document.getElementById('consent').classList.add('hidden');
  document.getElementById('signin').classList.remove('hidden');
  const init = () => {
    if (!window.google || !PARAMS.googleClientId) { setTimeout(init, 200); return; }
    google.accounts.id.initialize({ client_id: PARAMS.googleClientId, callback: onGoogleCredential });
    google.accounts.id.renderButton(document.getElementById('google-button'), { theme: 'filled_blue', size: 'large' });
  };
  init();
}
if (storedToken()) showConsent(); else showSignIn();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Token endpoint (authorization_code + refresh_token with rotation)
// ---------------------------------------------------------------------------

async function issueTokens(db, { grantId, userId, clientId, scopes }) {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = randomToken(ACCESS_TOKEN_PREFIX);
    const refreshToken = randomToken(REFRESH_TOKEN_PREFIX);
    await db.batch([
        db.prepare(
            `INSERT INTO oauth_tokens (token_hash, grant_id, user_id, client_id, kind, scopes, expires_at)
             VALUES (?, ?, ?, ?, 'access', ?, ?)`
        ).bind(await sha256Hex(accessToken), grantId, userId, clientId, scopes.join(' '), now + ACCESS_TTL_SECONDS),
        db.prepare(
            `INSERT INTO oauth_tokens (token_hash, grant_id, user_id, client_id, kind, scopes, expires_at)
             VALUES (?, ?, ?, ?, 'refresh', ?, ?)`
        ).bind(await sha256Hex(refreshToken), grantId, userId, clientId, scopes.join(' '), now + REFRESH_TTL_SECONDS),
    ]);
    return {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: scopes.join(' '),
    };
}

async function exchangeAuthorizationCode(db, params) {
    const code = params.get('code') || '';
    const clientId = params.get('client_id') || '';
    const redirectUri = params.get('redirect_uri') || '';
    const verifier = params.get('code_verifier') || '';
    if (!code || !clientId || !verifier) {
        return oauthError('invalid_request', 'code, client_id, and code_verifier are required');
    }

    const row = await db.prepare('SELECT * FROM oauth_codes WHERE code_hash = ?')
        .bind(await sha256Hex(code))
        .first();
    const now = Math.floor(Date.now() / 1000);
    if (!row || row.used_at || row.expires_at < now) {
        return oauthError('invalid_grant', 'Authorization code is invalid, expired, or already used');
    }
    if (row.client_id !== clientId || row.redirect_uri !== redirectUri) {
        return oauthError('invalid_grant', 'client_id or redirect_uri does not match the authorization code');
    }
    const resource = params.get('resource');
    if (resource && !isValidResource(resource)) {
        return oauthError('invalid_target', 'resource must identify the Money Tracker MCP server');
    }

    // PKCE S256: BASE64URL(SHA256(verifier)) must equal the stored challenge.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const computed = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    if (!timingSafeEqual(computed, row.code_challenge)) {
        return oauthError('invalid_grant', 'PKCE code_verifier does not match code_challenge');
    }

    // Single-use: atomically mark the code used before issuing tokens.
    const claimed = await db.prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
        .bind(now, row.code_hash)
        .run();
    if (!claimed.meta?.changes) {
        return oauthError('invalid_grant', 'Authorization code has already been used');
    }

    const scopes = row.scopes.split(/\s+/).filter(Boolean);
    const grantId = crypto.randomUUID();
    await db.prepare('INSERT INTO oauth_grants (id, user_id, client_id, scopes, last_used_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)')
        .bind(grantId, row.user_id, clientId, row.scopes)
        .run();

    const tokens = await issueTokens(db, { grantId, userId: row.user_id, clientId, scopes });
    return jsonResponse(tokens);
}

async function exchangeRefreshToken(db, params) {
    const refreshToken = params.get('refresh_token') || '';
    const clientId = params.get('client_id') || '';
    if (!refreshToken || !clientId) {
        return oauthError('invalid_request', 'refresh_token and client_id are required');
    }

    const row = await db.prepare('SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = ?')
        .bind(await sha256Hex(refreshToken), 'refresh')
        .first();
    const now = Math.floor(Date.now() / 1000);
    if (!row) return oauthError('invalid_grant', 'Refresh token is invalid');
    if (row.revoked_at) {
        // Reuse of a rotated/revoked refresh token: revoke the whole grant.
        await revokeGrant(db, row.grant_id);
        return oauthError('invalid_grant', 'Refresh token has been revoked');
    }
    if (row.expires_at < now) return oauthError('invalid_grant', 'Refresh token has expired');
    if (row.client_id !== clientId) return oauthError('invalid_grant', 'client_id does not match the refresh token');

    const grant = await db.prepare('SELECT * FROM oauth_grants WHERE id = ?').bind(row.grant_id).first();
    if (!grant || grant.revoked_at) return oauthError('invalid_grant', 'This connection has been revoked');

    // Rotation: the presented refresh token is invalidated before issuing new tokens.
    const claimed = await db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
        .bind(now, row.token_hash)
        .run();
    if (!claimed.meta?.changes) {
        await revokeGrant(db, row.grant_id);
        return oauthError('invalid_grant', 'Refresh token has already been used');
    }
    await db.prepare('UPDATE oauth_grants SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.grant_id).run();

    const scopes = row.scopes.split(/\s+/).filter(Boolean);
    const tokens = await issueTokens(db, { grantId: row.grant_id, userId: row.user_id, clientId, scopes });
    return jsonResponse(tokens);
}

export async function handleToken(request, env) {
    const params = await parseBodyParams(request);
    const grantType = params.get('grant_type') || '';
    const db = env.DB;
    await ensureOAuthSchema(db);
    if (grantType === 'authorization_code') return exchangeAuthorizationCode(db, params);
    if (grantType === 'refresh_token') return exchangeRefreshToken(db, params);
    return oauthError('unsupported_grant_type', 'Only authorization_code and refresh_token are supported');
}

// ---------------------------------------------------------------------------
// Revocation (RFC 7009: always 200 for well-formed requests)
// ---------------------------------------------------------------------------

async function revokeGrant(db, grantId) {
    const now = Math.floor(Date.now() / 1000);
    await db.batch([
        db.prepare('UPDATE oauth_grants SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL').bind(grantId),
        db.prepare('UPDATE oauth_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL').bind(now, grantId),
    ]);
}

export async function handleRevoke(request, env) {
    const params = await parseBodyParams(request);
    const token = params.get('token') || '';
    if (token) {
        const db = env.DB;
        await ensureOAuthSchema(db);
        const row = await db.prepare('SELECT grant_id FROM oauth_tokens WHERE token_hash = ?')
            .bind(await sha256Hex(token))
            .first();
        if (row) await revokeGrant(db, row.grant_id);
    }
    return jsonResponse({});
}

// ---------------------------------------------------------------------------
// Access-token verification for /mcp and grant management for settings UI
// ---------------------------------------------------------------------------

// Returns { userId, scopes, grantId, clientName } or null. Never throws on invalid tokens.
export async function verifyOAuthAccessToken(db, token) {
    await ensureOAuthSchema(db);
    const row = await db.prepare(
        `SELECT t.user_id, t.scopes, t.expires_at, t.revoked_at, t.grant_id, g.revoked_at AS grant_revoked_at, c.client_name
         FROM oauth_tokens t
         INNER JOIN oauth_grants g ON g.id = t.grant_id
         LEFT JOIN oauth_clients c ON c.id = g.client_id
         WHERE t.token_hash = ? AND t.kind = 'access'`
    )
        .bind(await sha256Hex(token))
        .first();
    if (!row || row.revoked_at || row.grant_revoked_at) return null;
    if (row.expires_at < Math.floor(Date.now() / 1000)) return null;
    try {
        await db.prepare('UPDATE oauth_grants SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.grant_id).run();
    } catch {}
    return {
        userId: row.user_id,
        scopes: row.scopes.split(/\s+/).filter(Boolean),
        grantId: row.grant_id,
        clientName: row.client_name || 'OAuth Client',
    };
}

export async function listGrants(db, userId) {
    await ensureOAuthSchema(db);
    const { results } = await db.prepare(
        `SELECT g.id, g.scopes, g.created_at, g.last_used_at, g.revoked_at, c.client_name
         FROM oauth_grants g LEFT JOIN oauth_clients c ON c.id = g.client_id
         WHERE g.user_id = ? ORDER BY g.created_at DESC`
    )
        .bind(userId)
        .all();
    return results || [];
}

export async function revokeGrantForUser(db, userId, grantId) {
    await ensureOAuthSchema(db);
    const grant = await db.prepare('SELECT id FROM oauth_grants WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
        .bind(grantId, userId)
        .first();
    if (!grant) return false;
    await revokeGrant(db, grantId);
    return true;
}

// Deletes all OAuth data for a user (account deletion).
export async function deleteOAuthDataForUser(db, userId) {
    // Account deletion is rare; always run the idempotent DDL so this works
    // even when no OAuth endpoint has run yet in this isolate.
    await createOAuthTables(db);
    await db.batch([
        db.prepare('DELETE FROM oauth_tokens WHERE user_id = ?').bind(userId),
        db.prepare('DELETE FROM oauth_codes WHERE user_id = ?').bind(userId),
        db.prepare('DELETE FROM oauth_grants WHERE user_id = ?').bind(userId),
    ]);
}
