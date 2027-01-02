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
import { sha256Hex, __resetApiTokensSchemaFlagForTests, __resetUserSetupSchemaFlagForTests, ensureUserSetupSchema } from '../cf-api/middleware/auth.js';
import { __resetOAuthSchemaFlagForTests } from '../cf-api/oauth.js';
import { __resetMcpAnalyticsSchemaFlagForTests } from '../cf-api/mcp-analytics.js';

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
    __resetUserSetupSchemaFlagForTests();
    __resetOAuthSchemaFlagForTests();
    __resetMcpAnalyticsSchemaFlagForTests();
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
        assert.deepEqual(names, [
            'get_month_summary', 'list_expenses', 'add_expense', 'update_expense', 'delete_expense', 'list_categories',
            'add_category', 'delete_category', 'get_budget', 'set_budget',
            'list_recurring', 'add_recurring', 'update_recurring', 'delete_recurring',
            'import_expenses', 'get_setup_status', 'complete_setup',
        ]);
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

describe('MCP full bookkeeping tools', () => {
    const callTool = async (name, args = {}, token = PAT) => {
        const { res, json } = await callMcp(rpc('tools/call', { name, arguments: args }), { token });
        assert.equal(res.status, 200);
        return json.result;
    };
    const futureDate = (months) => {
        const d = new Date();
        d.setUTCDate(15);
        d.setUTCMonth(d.getUTCMonth() + months);
        return d.toISOString().split('T')[0];
    };

    test('category add/delete keeps historical entries with the name', async () => {
        const added = await callTool('add_category', { name: 'pets' });
        assert.equal(added.isError, false);
        assert.ok(added.structuredContent.categories.includes('pets'));

        const duplicate = await callTool('add_category', { name: 'pets' });
        assert.equal(duplicate.isError, true);

        await callTool('add_expense', { amount: 300, category: 'pets', date: '2027-01-05' });
        const deleted = await callTool('delete_category', { name: 'pets' });
        assert.equal(deleted.structuredContent.deleted, true);
        assert.equal(deleted.structuredContent.entriesKeepingName, 1);
        assert.ok(!deleted.structuredContent.categories.includes('pets'));

        const listed = await callTool('list_expenses', { category: 'pets' });
        assert.equal(listed.structuredContent.count, 1); // history kept

        const missing = await callTool('delete_category', { name: 'pets' });
        assert.equal(missing.isError, true);
    });

    test('budget get/set round-trip with partial updates and category limits', async () => {
        const before = await callTool('get_budget');
        assert.equal(before.structuredContent.isSet, false);
        assert.equal(before.structuredContent.monthly, null);

        const set = await callTool('set_budget', {
            monthly: 30000,
            categoryLimits: [{ name: 'lunch', monthly: 6000 }],
        });
        assert.equal(set.isError, false);
        assert.equal(set.structuredContent.monthly, 30000);
        assert.equal(set.structuredContent.yearly, 0);
        assert.deepEqual(set.structuredContent.categoryLimits, [{ name: 'lunch', monthly: 6000, yearly: 0 }]);

        const partial = await callTool('set_budget', { yearly: 360000 });
        assert.equal(partial.structuredContent.monthly, 30000); // untouched
        assert.equal(partial.structuredContent.yearly, 360000);

        const invalid = await callTool('set_budget', { monthly: -1 });
        assert.equal(invalid.isError, true);

        // Yearly must cover monthly * 12 (30000 * 12 = 360000 already set).
        const tooLow = await callTool('set_budget', { yearly: 200000 });
        assert.equal(tooLow.isError, true);
        assert.match(tooLow.content[0].text, /at least monthly budget \* 12 \(30000 \* 12 = 360000\)/);
        // Partial monthly raise validated against the resulting pair.
        const partialTooLow = await callTool('set_budget', { monthly: 40000 });
        assert.equal(partialTooLow.isError, true);
        // Exactly monthly * 12 is accepted.
        const exact = await callTool('set_budget', { monthly: 25000, yearly: 300000 });
        assert.equal(exact.isError, false);
        // Per-category limits follow the same rule when both are set.
        const badLimit = await callTool('set_budget', {
            categoryLimits: [{ name: 'drinks', monthly: 1000, yearly: 10000 }],
        });
        assert.equal(badLimit.isError, true);
        assert.match(badLimit.content[0].text, /categoryLimits "drinks"/);
        const goodLimit = await callTool('set_budget', {
            categoryLimits: [{ name: 'drinks', monthly: 1000, yearly: 12000 }],
        });
        assert.equal(goodLimit.isError, false);
        const empty = await callTool('set_budget', {});
        assert.equal(empty.isError, true);
    });

    test('REST PUT /api/budget enforces yearly >= monthly * 12', async () => {
        const jwt = await loginJwt();
        const putBudget = async (body) => {
            const req = new Request('https://money-tracker.xyz/api/budget', {
                method: 'PUT',
                headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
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
        const tooLow = await putBudget({ monthly: 25000, yearly: 200000, categoryLimits: [] });
        assert.equal(tooLow.res.status, 400);
        assert.equal(tooLow.json.code, 'BUDGET_YEARLY_TOO_LOW');
        assert.match(tooLow.json.error, /300000/);
        const badLimit = await putBudget({
            monthly: 25000, yearly: 300000,
            categoryLimits: [{ name: 'drinks', monthly: 1000, yearly: 10000 }],
        });
        assert.equal(badLimit.res.status, 400);
        const exact = await putBudget({ monthly: 25000, yearly: 300000, categoryLimits: [] });
        assert.equal(exact.res.status, 200);
    });

    test('recurring lifecycle generates, regenerates future, and keeps history on update and delete', async () => {
        const start = futureDate(1);
        const end = futureDate(3);
        const added = await callTool('add_recurring', {
            title: 'rent', amount: 15000, category: 'housing', frequency: 'monthly', startDate: start, endDate: end,
        });
        assert.equal(added.isError, false, JSON.stringify(added));
        assert.equal(added.structuredContent.generatedCount, 3);
        const ruleId = added.structuredContent.id;

        // Seed a past entry linked to the same recurring rule to verify history preservation.
        db.sqlite
            .prepare('INSERT INTO expenses (id, user_id, date, category, amount, type, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run('past-rec-1', USER_ID, '2020-01-15', 'housing', 15000, 'expense', '(固定) rent', ruleId);

        const listed = await callTool('list_recurring');
        assert.equal(listed.structuredContent.count, 1);
        assert.equal(listed.structuredContent.recurring[0].title, 'rent');

        const updated = await callTool('update_recurring', { id: ruleId, amount: 16000 });
        assert.equal(updated.structuredContent.amount, 16000);
        assert.equal(updated.structuredContent.generatedCount, 3);
        const entries = await callTool('list_expenses', { category: 'housing' });
        assert.equal(entries.structuredContent.count, 4); // 1 past + 3 regenerated future
        const pastAfterUpdate = entries.structuredContent.expenses.find((e) => e.id === 'past-rec-1');
        assert.equal(pastAfterUpdate.amount, 15000); // past entry untouched

        const deleted = await callTool('delete_recurring', { id: ruleId });
        assert.equal(deleted.structuredContent.deletedFutureEntries, 3);
        const after = await callTool('list_expenses', { category: 'housing' });
        assert.equal(after.structuredContent.count, 1);
        assert.equal(after.structuredContent.expenses[0].id, 'past-rec-1'); // history preserved

        const badRange = await callTool('add_recurring', {
            title: 'x', amount: 1, category: 'c', frequency: 'monthly', startDate: end, endDate: start,
        });
        assert.equal(badRange.isError, true);
        const badFreq = await callTool('add_recurring', {
            title: 'x', amount: 1, category: 'c', frequency: 'weekly', startDate: start, endDate: end,
        });
        assert.equal(badFreq.isError, true);
    });

    test('setup flag: existing users default to no wizard', async () => {
        // Seeded users predate the flag; even with no budget set, no wizard.
        const status = await callTool('get_setup_status');
        const data = status.structuredContent;
        assert.equal(data.needsSetup, false);
        assert.equal(data.categoryCount, 2);
        assert.equal(data.budget.isSet, false);
        assert.equal(data.expenseCount, 2);
        assert.equal(data.plan.isPro, false);
        assert.deepEqual(data.suggestedNextSteps, []);
    });

    test('setup flag: new account (flag=1) needs setup despite defaults, complete_setup clears it', async () => {
        await ensureUserSetupSchema(db);
        db.sqlite.exec(`UPDATE users SET needs_setup = 1 WHERE id = '${USER_ID}'`);
        // Default categories + budget present must NOT suppress the wizard.
        await callTool('set_budget', { monthly: 10000, yearly: 120000 });
        const status = await callTool('get_setup_status');
        assert.equal(status.structuredContent.needsSetup, true);
        assert.equal(status.structuredContent.suggestedNextSteps.length, 5);
        assert.match(status.structuredContent.suggestedNextSteps[0], /Step 1\/5 categories/);
        // Budget step must ask monthly, yearly, and per-category (skippable,
        // but asked) so defaults are never left in place silently.
        assert.match(status.structuredContent.suggestedNextSteps[1], /Step 2\/5 budget/);
        assert.match(status.structuredContent.suggestedNextSteps[1], /yearly: 0/);
        assert.match(status.structuredContent.suggestedNextSteps[1], /Per-category/);
        assert.match(status.structuredContent.suggestedNextSteps[1], /monthly \(or yearly/);
        assert.match(status.structuredContent.suggestedNextSteps[1], /each must be asked/);
        assert.match(status.structuredContent.suggestedNextSteps[1], /at least monthly \* 12/);
        // Recurring step must ask the setting period and income type; endDate is required.
        assert.match(status.structuredContent.suggestedNextSteps[2], /Step 3\/5 recurring/);
        assert.match(status.structuredContent.suggestedNextSteps[2], /type: "income"/);
        assert.match(status.structuredContent.suggestedNextSteps[2], /setting period/);
        assert.match(status.structuredContent.suggestedNextSteps[2], /endDate is required/);
        assert.match(status.structuredContent.suggestedNextSteps[2], /never silently default/);
        assert.match(status.structuredContent.suggestedNextSteps[4], /complete_setup/);
        // Closing step must give usage examples after complete_setup.
        assert.match(status.structuredContent.suggestedNextSteps[4], /usage examples/);
        assert.match(status.structuredContent.suggestedNextSteps[4], /lunch 120/);
        assert.match(status.structuredContent.suggestedNextSteps[4], /budget is left/);

        const done = await callTool('complete_setup');
        assert.equal(done.isError, false);
        assert.equal(done.structuredContent.needsSetup, false);
        assert.deepEqual(done.structuredContent.suggestedNextSteps, []);
        const after = await callTool('get_setup_status');
        assert.equal(after.structuredContent.needsSetup, false);
        // Idempotent, and scoped: other user untouched (still default 0).
        const again = await callTool('complete_setup');
        assert.equal(again.structuredContent.needsSetup, false);
        assert.equal(db.sqlite.prepare('SELECT needs_setup FROM users WHERE id = ?').get(OTHER_USER_ID).needs_setup, 0);
    });

    test('new Google sign-up gets needs_setup=1, existing login stays 0', async () => {
        const originalFetch = globalThis.fetch;
        const googleUsers = {
            'new-credential': { sub: 'google-new', email: 'new@example.com', name: 'New User', picture: '' },
            'existing-credential': { sub: 'google-1', email: 'user1@example.com', name: 'User One', picture: '' },
        };
        globalThis.fetch = async (url) => {
            const credential = new URL(url).searchParams.get('id_token');
            const gUser = googleUsers[credential];
            return { ok: Boolean(gUser), json: async () => gUser || {} };
        };
        try {
            for (const credential of ['new-credential', 'existing-credential']) {
                const res = await apiOnRequest({
                    request: new Request('https://money-tracker.xyz/api/auth/google', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ credential }),
                    }),
                    env,
                });
                assert.equal(res.status, 200);
            }
        } finally {
            globalThis.fetch = originalFetch;
        }
        assert.equal(db.sqlite.prepare("SELECT needs_setup FROM users WHERE email = 'new@example.com'").get().needs_setup, 1);
        assert.equal(db.sqlite.prepare('SELECT needs_setup FROM users WHERE id = ?').get(USER_ID).needs_setup, 0);
    });

    test('import_expenses is Pro-gated like REST CSV import', async () => {
        const entries = [{ amount: 50, category: 'coffee', date: '2027-01-06' }];
        const denied = await callTool('import_expenses', { entries });
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /UPGRADE_REQUIRED/);
        const listed = await callTool('list_expenses', { category: 'coffee' });
        assert.equal(listed.structuredContent.count, 0); // nothing imported

        db.sqlite.exec(`UPDATE users SET plan_type = 'pro_lifetime' WHERE id = '${USER_ID}'`);
        const ok = await callTool('import_expenses', {
            entries: [
                { amount: 50, category: 'coffee', date: '2027-01-06' },
                { amount: -1, category: 'coffee', date: '2027-01-06' },
                { amount: 900, category: 'books', date: '2027-01-07', type: 'expense', note: 'novel' },
            ],
        });
        assert.equal(ok.isError, false, JSON.stringify(ok));
        assert.equal(ok.structuredContent.imported, 2);
        assert.equal(ok.structuredContent.failed, 1);
        assert.deepEqual(ok.structuredContent.categoriesCreated.sort(), ['books', 'coffee']);
        assert.equal(ok.structuredContent.results[1].ok, false);
    });

    test('read-only OAuth scope cannot use new write tools', async () => {
        const flow = await authorizeClient({ scope: 'ledger:read' });
        const tokenRes = await exchangeCode(flow);
        const readToken = tokenRes.json.access_token;
        for (const [name, args] of [
            ['add_category', { name: 'x' }],
            ['set_budget', { monthly: 1 }],
            ['add_recurring', { title: 'x', amount: 1, category: 'c', frequency: 'monthly', startDate: '2027-02-01', endDate: '2027-03-01' }],
            ['import_expenses', { entries: [{ amount: 1, category: 'c' }] }],
            ['complete_setup', {}],
        ]) {
            const result = await callTool(name, args, readToken);
            assert.equal(result.isError, true, name);
            assert.match(result.content[0].text, /Insufficient scope/);
        }
        const read = await callTool('get_setup_status', {}, readToken);
        assert.equal(read.isError, false);
    });

    test('new tools are scoped to the token owner', async () => {
        // Other user's recurring rule and category must be invisible/untouchable.
        db.sqlite.exec(`
            INSERT INTO categories (id, user_id, name) VALUES ('cat-other', '${OTHER_USER_ID}', 'secret-cat');
            INSERT INTO recurring_expenses (id, user_id, title, amount, category, frequency, start_date, end_date, note, type)
            VALUES ('rec-other', '${OTHER_USER_ID}', 'theirs', 1, 'secret-cat', 'monthly', '2027-02-01', '2027-03-01', '', 'expense');
        `);
        const listed = await callTool('list_recurring');
        assert.equal(listed.structuredContent.count, 0);
        const delRule = await callTool('delete_recurring', { id: 'rec-other' });
        assert.equal(delRule.isError, true);
        const delCat = await callTool('delete_category', { name: 'secret-cat' });
        assert.equal(delCat.isError, true);
        const row = db.sqlite.prepare("SELECT COUNT(*) AS c FROM recurring_expenses WHERE id = 'rec-other'").get();
        assert.equal(row.c, 1);
    });

    test('rejects null and wrong-type arguments across MCP tools', async () => {
        const nullNote = await callTool('add_expense', { amount: 100, category: 'lunch', note: null });
        assert.equal(nullNote.isError, true);

        await callTool('set_budget', { monthly: 25000 });
        const nullBudget = await callTool('set_budget', { monthly: null });
        assert.equal(nullBudget.isError, true);
        const emptyStrBudget = await callTool('set_budget', { monthly: '' });
        assert.equal(emptyStrBudget.isError, true);
        const badCatLimit = await callTool('set_budget', { categoryLimits: [{ name: 'lunch', monthly: null }] });
        assert.equal(badCatLimit.isError, true);
        // Existing budget must remain intact
        const budgetAfter = await callTool('get_budget');
        assert.equal(budgetAfter.structuredContent.monthly, 25000);

        const nullMonth = await callTool('list_expenses', { month: null });
        assert.equal(nullMonth.isError, true);

        const nullRecNote = await callTool('add_recurring', {
            title: 'sub', amount: 100, category: 'lunch', frequency: 'monthly',
            startDate: futureDate(1), endDate: futureDate(2), note: null,
        });
        assert.equal(nullRecNote.isError, true);

        // Nested null note in import_expenses is rejected per-row (not stored as "null")
        db.sqlite.exec(`UPDATE users SET plan_type = 'pro_lifetime' WHERE id = '${USER_ID}'`);
        const importRes = await callTool('import_expenses', {
            entries: [{ amount: 50, category: 'lunch', date: '2027-01-06', note: null }],
        });
        assert.equal(importRes.isError, false);
        assert.equal(importRes.structuredContent.imported, 0);
        assert.equal(importRes.structuredContent.failed, 1);
    });

    test('PRO_ADMIN_EMAILS grants Pro in get_setup_status and import_expenses, while expired Pro fails closed as free', async () => {
        // Expired pro_monthly must report isPro: false, planType: 'free', and reject import_expenses
        db.sqlite.exec(`UPDATE users SET plan_type = 'pro_monthly', plan_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = '${USER_ID}'`);
        const expiredStatus = await callTool('get_setup_status');
        assert.deepEqual(expiredStatus.structuredContent.plan, { planType: 'free', isPro: false });
        const expiredImport = await callTool('import_expenses', {
            entries: [{ amount: 50, category: 'lunch', date: '2027-01-06' }],
        });
        assert.equal(expiredImport.isError, true);
        assert.match(expiredImport.content[0].text, /UPGRADE_REQUIRED/);

        // PRO_ADMIN_EMAILS elevates user to pro_lifetime automatically
        env.PRO_ADMIN_EMAILS = 'user1@example.com';
        const adminStatus = await callTool('get_setup_status');
        assert.deepEqual(adminStatus.structuredContent.plan, { planType: 'pro_lifetime', isPro: true });
        const adminImport = await callTool('import_expenses', {
            entries: [{ amount: 50, category: 'admin-cat', date: '2027-01-06' }],
        });
        assert.equal(adminImport.isError, false);
        assert.equal(adminImport.structuredContent.imported, 1);
    });
});
