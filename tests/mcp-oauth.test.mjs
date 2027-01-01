import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sign } from 'hono/jwt';
import { onRequest as mcpOnRequest } from '../functions/mcp.js';
import { onRequest as oauthOnRequest } from '../functions/oauth/[[route]].js';
import { onRequest as apiOnRequest } from '../functions/api/[[route]].js';
import { sha256Hex, __resetApiTokensSchemaFlagForTests } from '../cf-api/middleware/auth.js';
import { __resetOAuthSchemaFlagForTests } from '../cf-api/oauth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(path.resolve(__dirname, '../migrations/0001_initial_schema.sql'), 'utf8');

const TEST_JWT_SECRET = 'test-secret-for-mcp-oauth-tests';
const USER_ID = 'user-1';
const OTHER_USER_ID = 'user-2';
const PAT = 'mt_pat_testtokenfortestingonly0000000000';

// Minimal D1-compatible wrapper over node:sqlite (same pattern as
// tests/functions-api.test.mjs).
function createMockD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec(schemaSql);

    function makeStmt(sql, params = []) {
        const d1Sql = sql.replace(/"([^"]*)"/g, "'$1'");
        const normalized = params.map((v) => (v === undefined ? null : v));
        return {
            bind(...args) {
                return makeStmt(sql, args);
            },
            async first() {
                const row = sqlite.prepare(d1Sql).get(...normalized);
                return row === undefined ? null : row;
            },
            async all() {
                return { results: sqlite.prepare(d1Sql).all(...normalized), success: true };
            },
            async run() {
                const info = sqlite.prepare(d1Sql).run(...normalized);
                return { success: true, meta: { changes: Number(info.changes ?? 0) } };
            },
        };
    }

    return {
        sqlite,
        prepare(sql) {
            return makeStmt(sql);
        },
        async batch(stmts) {
            const results = [];
            sqlite.exec('BEGIN');
            try {
                for (const stmt of stmts) results.push(await stmt.run());
                sqlite.exec('COMMIT');
            } catch (err) {
                sqlite.exec('ROLLBACK');
                throw err;
            }
            return results;
        },
    };
}

let db;
let env;

beforeEach(async () => {
    __resetApiTokensSchemaFlagForTests();
    __resetOAuthSchemaFlagForTests();
    db = createMockD1();
    env = { DB: db, JWT_SECRET: TEST_JWT_SECRET, VITE_GOOGLE_CLIENT_ID: 'test-client-id' };
    db.sqlite.exec(`
        INSERT INTO users (id, email, name) VALUES ('${USER_ID}', 'user1@example.com', 'User One');
        INSERT INTO users (id, email, name) VALUES ('${OTHER_USER_ID}', 'user2@example.com', 'User Two');
        INSERT INTO categories (id, user_id, name) VALUES ('cat-1', '${USER_ID}', 'lunch');
        INSERT INTO categories (id, user_id, name) VALUES ('cat-2', '${USER_ID}', 'salary');
        INSERT INTO expenses (id, user_id, date, category, amount, type, note) VALUES
            ('exp-1', '${USER_ID}', '2027-01-02', 'lunch', 120, 'expense', 'noodles'),
            ('exp-2', '${USER_ID}', '2027-01-03', 'salary', 50000, 'income', ''),
            ('exp-3', '${OTHER_USER_ID}', '2027-01-02', 'lunch', 999, 'expense', 'not yours');
    `);
    // api_tokens is lazy-created by the auth helper; create it via a PAT call
    // path by inserting after ensuring schema through the module under test.
    const { ensureApiTokensSchema } = await import('../cf-api/middleware/auth.js');
    await ensureApiTokensSchema(db);
    db.sqlite
        .prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (?, ?, ?, ?, ?)')
        .run('pat-1', USER_ID, 'Test PAT', await sha256Hex(PAT), PAT.slice(0, 14));
});

const callMcp = async (body, { token, method = 'POST', headers = {} } = {}) => {
    const request = new Request('https://money-tracker.xyz/mcp', {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers,
        },
        body: method === 'POST' ? JSON.stringify(body) : undefined,
    });
    const res = await mcpOnRequest({ request, env });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {}
    return { res, json, text };
};

const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, params });

const callOAuth = async (pathname, { method = 'GET', body, form, token } = {}) => {
    const headers = {};
    let payload;
    if (form) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        payload = new URLSearchParams(form).toString();
    } else if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const request = new Request(`https://money-tracker.xyz${pathname}`, { method, headers, body: payload });
    const res = await oauthOnRequest({ request, env });
    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {}
    return { res, json, text };
};

const base64url = (bytes) =>
    Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function pkcePair() {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

async function loginJwt(userId = USER_ID) {
    const now = Math.floor(Date.now() / 1000);
    return sign({ id: userId, email: 'user1@example.com', iat: now, exp: now + 3600 }, TEST_JWT_SECRET, 'HS256');
}

// Registers a client and runs authorize+consent, returning everything the
// token exchange needs.
async function authorizeClient({ scope } = {}) {
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const reg = await callOAuth('/oauth/register', {
        method: 'POST',
        body: { client_name: 'Test Client', redirect_uris: [redirectUri] },
    });
    assert.equal(reg.res.status, 201);
    const clientId = reg.json.client_id;
    const { verifier, challenge } = await pkcePair();

    const decision = await callOAuth('/oauth/authorize/decision', {
        method: 'POST',
        token: await loginJwt(),
        body: {
            client_id: clientId,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope: scope || '',
            state: 'state-123',
            decision: 'approve',
        },
    });
    assert.equal(decision.res.status, 200);
    const redirect = new URL(decision.json.redirect_to);
    assert.equal(redirect.searchParams.get('state'), 'state-123');
    return { clientId, redirectUri, verifier, code: redirect.searchParams.get('code') };
}

async function exchangeCode({ clientId, redirectUri, verifier, code }) {
    return callOAuth('/oauth/token', {
        method: 'POST',
        form: {
            grant_type: 'authorization_code',
            code,
            client_id: clientId,
            redirect_uri: redirectUri,
            code_verifier: verifier,
        },
    });
}

describe('MCP endpoint', () => {
    test('unauthenticated request returns 401 with resource_metadata header', async () => {
        const { res } = await callMcp(rpc('initialize', { protocolVersion: '2025-06-18' }));
        assert.equal(res.status, 401);
        assert.match(
            res.headers.get('WWW-Authenticate'),
            /Bearer resource_metadata="https:\/\/money-tracker\.xyz\/\.well-known\/oauth-protected-resource"/
        );
    });

    test('GET returns 405 (no SSE stream)', async () => {
        const { res } = await callMcp(null, { method: 'GET', token: PAT });
        assert.equal(res.status, 405);
    });

    test('foreign Origin is rejected', async () => {
        const { res } = await callMcp(rpc('ping', {}), { token: PAT, headers: { Origin: 'https://evil.example.com' } });
        assert.equal(res.status, 403);
    });

    test('initialize negotiates protocol version and tools/list exposes schemas', async () => {
        const init = await callMcp(rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }), { token: PAT });
        assert.equal(init.res.status, 200);
        assert.equal(init.json.result.protocolVersion, '2025-03-26');
        assert.equal(init.json.result.serverInfo.name, 'money-tracker');

        const list = await callMcp(rpc('tools/list', {}), { token: PAT });
        const names = list.json.result.tools.map((t) => t.name);
        assert.deepEqual(names, ['get_month_summary', 'list_expenses', 'add_expense', 'update_expense', 'delete_expense', 'list_categories']);
        for (const tool of list.json.result.tools) {
            assert.ok(tool.inputSchema, `${tool.name} has inputSchema`);
            assert.ok(tool.annotations, `${tool.name} has annotations`);
            assert.equal(tool.requiredScope, undefined, 'internal scope field is not exposed');
        }
    });

    test('notifications/initialized returns 202', async () => {
        const { res } = await callMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, { token: PAT });
        assert.equal(res.status, 202);
    });

    test('PAT can read summary scoped to its own user and write entries', async () => {
        const summary = await callMcp(
            rpc('tools/call', { name: 'get_month_summary', arguments: { month: '2027-01' } }),
            { token: PAT }
        );
        const data = summary.json.result.structuredContent;
        assert.equal(data.income, 50000);
        assert.equal(data.expense, 120); // other user's 999 is not included
        assert.equal(data.count, 2);

        const added = await callMcp(
            rpc('tools/call', { name: 'add_expense', arguments: { amount: 80, category: 'lunch', date: '2027-01-04', note: 'rice' } }),
            { token: PAT }
        );
        assert.equal(added.json.result.isError, false);
        assert.ok(added.json.result.structuredContent.id);

        const listed = await callMcp(
            rpc('tools/call', { name: 'list_expenses', arguments: { month: '2027-01', category: 'lunch' } }),
            { token: PAT }
        );
        assert.equal(listed.json.result.structuredContent.count, 2);
    });

    test('invalid tool arguments are tool errors, not transport errors', async () => {
        const { res, json } = await callMcp(
            rpc('tools/call', { name: 'add_expense', arguments: { amount: -5, category: 'lunch' } }),
            { token: PAT }
        );
        assert.equal(res.status, 200);
        assert.equal(json.result.isError, true);
    });

    test('login JWT is not accepted on /mcp', async () => {
        const { res } = await callMcp(rpc('ping', {}), { token: await loginJwt() });
        assert.equal(res.status, 401);
    });
});

describe('OAuth 2.1 flow', () => {
    test('registration rejects invalid redirect URIs', async () => {
        for (const uri of ['http://evil.example.com/cb', 'https://example.com/cb#frag', 'not-a-url']) {
            const { res, json } = await callOAuth('/oauth/register', {
                method: 'POST',
                body: { client_name: 'X', redirect_uris: [uri] },
            });
            assert.equal(res.status, 400, uri);
            assert.equal(json.error, 'invalid_redirect_uri');
        }
    });

    test('authorize rejects unregistered redirect_uri without redirecting', async () => {
        const reg = await callOAuth('/oauth/register', {
            method: 'POST',
            body: { client_name: 'X', redirect_uris: ['https://claude.ai/cb'] },
        });
        const { challenge } = await pkcePair();
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: reg.json.client_id,
            redirect_uri: 'https://evil.example.com/cb',
            code_challenge: challenge,
            code_challenge_method: 'S256',
        });
        const { res } = await callOAuth(`/oauth/authorize?${params}`);
        assert.equal(res.status, 400);
        assert.equal(res.headers.get('Location'), null);
    });

    test('PKCE happy path issues tokens that work on /mcp', async () => {
        const flow = await authorizeClient();
        const tokenRes = await exchangeCode(flow);
        assert.equal(tokenRes.res.status, 200);
        assert.match(tokenRes.json.access_token, /^mt_oat_/);
        assert.match(tokenRes.json.refresh_token, /^mt_ort_/);
        assert.equal(tokenRes.json.expires_in, 3600);

        const summary = await callMcp(
            rpc('tools/call', { name: 'get_month_summary', arguments: { month: '2027-01' } }),
            { token: tokenRes.json.access_token }
        );
        assert.equal(summary.json.result.structuredContent.expense, 120);
    });

    test('wrong PKCE verifier is rejected', async () => {
        const flow = await authorizeClient();
        const { verifier: wrongVerifier } = await pkcePair();
        const tokenRes = await exchangeCode({ ...flow, verifier: wrongVerifier });
        assert.equal(tokenRes.res.status, 400);
        assert.equal(tokenRes.json.error, 'invalid_grant');
    });

    test('authorization code cannot be reused', async () => {
        const flow = await authorizeClient();
        const first = await exchangeCode(flow);
        assert.equal(first.res.status, 200);
        const second = await exchangeCode(flow);
        assert.equal(second.res.status, 400);
        assert.equal(second.json.error, 'invalid_grant');
    });

    test('read-only scope cannot call write tools', async () => {
        const flow = await authorizeClient({ scope: 'ledger:read' });
        const tokenRes = await exchangeCode(flow);
        assert.equal(tokenRes.json.scope, 'ledger:read');

        const added = await callMcp(
            rpc('tools/call', { name: 'add_expense', arguments: { amount: 10, category: 'lunch' } }),
            { token: tokenRes.json.access_token }
        );
        assert.equal(added.json.result.isError, true);
        assert.match(added.json.result.content[0].text, /ledger:write/);

        const listed = await callMcp(
            rpc('tools/call', { name: 'list_expenses', arguments: { month: '2027-01' } }),
            { token: tokenRes.json.access_token }
        );
        assert.equal(listed.json.result.isError, false);
    });

    test('refresh token rotation invalidates the old token and reuse revokes the grant', async () => {
        const flow = await authorizeClient();
        const first = await exchangeCode(flow);

        const refreshed = await callOAuth('/oauth/token', {
            method: 'POST',
            form: { grant_type: 'refresh_token', refresh_token: first.json.refresh_token, client_id: flow.clientId },
        });
        assert.equal(refreshed.res.status, 200);
        assert.notEqual(refreshed.json.refresh_token, first.json.refresh_token);

        // Reusing the rotated-out refresh token revokes the whole grant.
        const reuse = await callOAuth('/oauth/token', {
            method: 'POST',
            form: { grant_type: 'refresh_token', refresh_token: first.json.refresh_token, client_id: flow.clientId },
        });
        assert.equal(reuse.res.status, 400);

        const afterRevoke = await callMcp(rpc('ping', {}), { token: refreshed.json.access_token });
        assert.equal(afterRevoke.res.status, 401);
    });

    test('revoke endpoint disables the access token', async () => {
        const flow = await authorizeClient();
        const tokenRes = await exchangeCode(flow);
        const revoke = await callOAuth('/oauth/revoke', {
            method: 'POST',
            form: { token: tokenRes.json.access_token, client_id: flow.clientId },
        });
        assert.equal(revoke.res.status, 200);
        const after = await callMcp(rpc('ping', {}), { token: tokenRes.json.access_token });
        assert.equal(after.res.status, 401);
    });

    test('consent decision requires a login JWT (PAT is not enough)', async () => {
        const reg = await callOAuth('/oauth/register', {
            method: 'POST',
            body: { client_name: 'X', redirect_uris: ['https://claude.ai/cb'] },
        });
        const { challenge } = await pkcePair();
        const decision = await callOAuth('/oauth/authorize/decision', {
            method: 'POST',
            token: PAT,
            body: {
                client_id: reg.json.client_id,
                redirect_uri: 'https://claude.ai/cb',
                code_challenge: challenge,
                code_challenge_method: 'S256',
                decision: 'approve',
            },
        });
        assert.equal(decision.res.status, 401);
    });

    test('consent page includes clickjacking and referrer protection headers', async () => {
        const reg = await callOAuth('/oauth/register', {
            method: 'POST',
            body: { client_name: 'HeaderCheck', redirect_uris: ['https://claude.ai/cb'] },
        });
        const { challenge } = await pkcePair();
        const qs = new URLSearchParams({
            response_type: 'code',
            client_id: reg.json.client_id,
            redirect_uri: 'https://claude.ai/cb',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope: 'ledger:read',
            resource: 'https://money-tracker.xyz/mcp',
        });
        const page = await callOAuth(`/oauth/authorize?${qs.toString()}`);
        assert.equal(page.res.status, 200);
        assert.equal(page.res.headers.get('x-frame-options'), 'DENY');
        assert.equal(page.res.headers.get('content-security-policy'), "frame-ancestors 'none'");
        assert.equal(page.res.headers.get('referrer-policy'), 'no-referrer');
        assert.equal(page.res.headers.get('cache-control'), 'no-store');
    });

    test('PAT management endpoints preserve OAuth grants, while account deletion removes them', async () => {
        const flow = await authorizeClient();
        const tokenRes = await exchangeCode(flow);
        const accessToken = tokenRes.json.access_token;

        const jwt = await loginJwt();
        const callApi = async (pathname, { method = 'GET', body } = {}) => {
            const headers = new Headers({ Authorization: `Bearer ${jwt}` });
            if (body !== undefined) headers.set('Content-Type', 'application/json');
            const req = new Request(`https://money-tracker.xyz${pathname}`, {
                method,
                headers,
                body: body !== undefined ? JSON.stringify(body) : undefined,
            });
            const res = await apiOnRequest({
                request: req,
                env: { DB: db, JWT_SECRET: TEST_JWT_SECRET },
                params: {},
                waitUntil: () => {},
                next: () => new Response('Not Found', { status: 404 }),
                data: {},
            });
            return { res, json: await res.json().catch(() => null) };
        };

        // List, create, and revoke a PAT — none of these should wipe OAuth grants/tokens.
        assert.equal((await callApi('/api/api-tokens')).res.status, 200);
        const created = await callApi('/api/api-tokens', { method: 'POST', body: { name: 'Temp' } });
        assert.equal(created.res.status, 201);
        assert.equal((await callApi(`/api/api-tokens/${created.json.id}`, { method: 'DELETE' })).res.status, 200);

        // Existing OAuth access token must still work on /mcp.
        const stillWorks = await callMcp(rpc('ping', {}), { token: accessToken });
        assert.equal(stillWorks.res.status, 200);

        // Account deletion must wipe OAuth grants and tokens.
        assert.equal((await callApi('/api/auth/delete', { method: 'DELETE' })).res.status, 200);
        const afterDelete = await callMcp(rpc('ping', {}), { token: accessToken });
        assert.equal(afterDelete.res.status, 401);
    });
});
