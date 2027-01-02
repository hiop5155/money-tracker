import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sign } from 'hono/jwt';

import { onRequest as apiHandler } from '../functions/api/[[route]].js';
import { onRequest as mcpHandler } from '../functions/mcp.js';
import { __resetApiTokensSchemaFlagForTests } from '../cf-api/middleware/auth.js';
import { __resetOAuthSchemaFlagForTests, handleAuthorizeDecision, handleRegister, handleToken } from '../cf-api/oauth.js';
import { hashUserId } from '../cf-api/mcp-analytics-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationSql = fs.readFileSync(path.join(__dirname, '../migrations/0001_initial_schema.sql'), 'utf8');

function createMockD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(migrationSql);

    const wrap = (sql, params = []) => ({
        bind(...next) {
            return wrap(sql, next);
        },
        async first() {
            const stmt = sqlite.prepare(sql);
            return stmt.get(...params) ?? null;
        },
        async all() {
            const stmt = sqlite.prepare(sql);
            return { results: stmt.all(...params) };
        },
        async run() {
            const stmt = sqlite.prepare(sql);
            const info = stmt.run(...params);
            return { success: true, meta: { changes: info.changes } };
        },
        _execSync() {
            const stmt = sqlite.prepare(sql);
            const info = stmt.run(...params);
            return { success: true, meta: { changes: info.changes } };
        },
    });

    return {
        prepare: (sql) => wrap(sql),
        async batch(stmts) {
            return stmts.map((s) => s._execSync());
        },
    };
}

function createMockAnalyticsEngine() {
    const points = [];
    return {
        points,
        writeDataPoint(dp) {
            points.push(dp);
        },
    };
}

async function signJwt(secret, payload) {
    return sign({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 }, secret);
}

async function sha256Base64Url(input) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    let bin = '';
    for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function createContext(request, env) {
    const pending = [];
    const ctx = {
        request,
        env,
        waitUntil(p) {
            if (this !== ctx) throw new TypeError('Illegal invocation');
            pending.push(Promise.resolve(p));
        },
        async flush() {
            await Promise.all(pending);
        },
    };
    return ctx;
}

async function callApi(env, pathname, { method = 'GET', token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const request = new Request(`https://money-tracker.xyz${pathname}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const res = await apiHandler({ request, env });
    return { status: res.status, data: await res.json().catch(() => null) };
}

async function callMcp(env, token, payload) {
    const request = new Request('https://money-tracker.xyz/mcp', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
    });
    const ctx = createContext(request, env);
    const res = await mcpHandler(ctx);
    await ctx.flush();
    return { status: res.status, data: await res.json().catch(() => null) };
}

describe('MCP Workers Analytics Engine telemetry', () => {
    let db;
    let ae;
    let env;
    let adminJwt;
    let userJwt;
    let patToken;

    beforeEach(async () => {
        __resetApiTokensSchemaFlagForTests();
        __resetOAuthSchemaFlagForTests();
        db = createMockD1();
        ae = createMockAnalyticsEngine();
        env = {
            DB: db,
            MCP_ANALYTICS: ae,
            JWT_SECRET: 'test-ae-secret-key',
            PRO_ADMIN_EMAILS: 'admin@example.com',
        };
        await db
            .prepare("INSERT INTO users (id, email, name) VALUES ('user-admin', 'admin@example.com', 'Admin')")
            .run();
        await db
            .prepare("INSERT INTO users (id, email, name) VALUES ('user-free', 'free@example.com', 'Free User')")
            .run();

        adminJwt = await signJwt(env.JWT_SECRET, { id: 'user-admin', email: 'admin@example.com' });
        userJwt = await signJwt(env.JWT_SECRET, { id: 'user-free', email: 'free@example.com' });

        const patRes = await callApi(env, '/api/api-tokens', {
            method: 'POST',
            token: userJwt,
            body: { name: 'My Personal Secret Token' },
        });
        assert.equal(patRes.status, 201);
        patToken = patRes.data.token;
    });

    it('writes anonymized data points for PAT and OAuth MCP RPC calls', async () => {
        // PAT flow: initialize, add_expense (ok), unknown_tool (error), import_expenses (upgrade_blocked)
        await callMcp(env, patToken, {
            method: 'initialize',
            params: {
                protocolVersion: '2025-11-25',
                clientInfo: { name: 'Muse', version: '2.1.0' },
            },
        });
        await callMcp(env, patToken, {
            method: 'tools/call',
            params: { name: 'add_expense', arguments: { amount: 120, category: '餐飲', note: 'lunch' } },
        });
        await callMcp(env, patToken, {
            method: 'tools/call',
            params: { name: 'nonexistent_tool', arguments: {} },
        });
        await callMcp(env, patToken, {
            method: 'tools/call',
            params: {
                name: 'import_expenses',
                arguments: { entries: [{ date: '2027-01-01', category: '餐飲', amount: 100 }] },
            },
        });

        // OAuth flow for admin user
        const regRes = await handleRegister(
            new Request('https://money-tracker.xyz/oauth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    client_name: 'Claude',
                    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
                }),
            }),
            env
        );
        const { client_id: clientId } = await regRes.json();
        const verifier = 'v'.repeat(48);
        const challenge = await sha256Base64Url(verifier);
        const decisionRes = await handleAuthorizeDecision(
            new Request('https://money-tracker.xyz/oauth/authorize/decision', {
                method: 'POST',
                headers: { Authorization: `Bearer ${adminJwt}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    decision: 'approve',
                    client_id: clientId,
                    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
                    code_challenge: challenge,
                    code_challenge_method: 'S256',
                    scope: 'ledger:read ledger:write',
                    resource: 'https://money-tracker.xyz/mcp',
                }),
            }),
            env
        );
        const { redirect_to: redirectTo } = await decisionRes.json();
        const code = new URL(redirectTo).searchParams.get('code');
        const tokenRes = await handleToken(
            new Request('https://money-tracker.xyz/oauth/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'authorization_code',
                    code,
                    client_id: clientId,
                    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
                    code_verifier: verifier,
                }),
            }),
            env
        );
        const { access_token: oauthToken } = await tokenRes.json();

        await callMcp(env, oauthToken, { method: 'ping' });
        await callMcp(env, oauthToken, { method: 'tools/list' });

        assert.equal(ae.points.length, 6);

        const freeHash = await hashUserId('user-free', env.JWT_SECRET);
        const adminHash = await hashUserId('user-admin', env.JWT_SECRET);
        assert.notEqual(freeHash, adminHash);
        assert.equal(freeHash.length, 16);

        // Verify raw user IDs and user-entered PAT label never leak into any data point
        for (const dp of ae.points) {
            const serialized = JSON.stringify(dp);
            assert.equal(serialized.includes('user-free'), false);
            assert.equal(serialized.includes('user-admin'), false);
            assert.equal(serialized.includes('My Personal Secret Token'), false);
        }

        // 1. initialize (PAT + Muse)
        assert.deepEqual(ae.points[0].indexes, [freeHash]);
        assert.deepEqual(ae.points[0].blobs, ['pat', 'Muse', 'initialize', '', 'ok', '2.1.0', '2025-11-25']);
        assert.equal(ae.points[0].doubles[0], 1);
        assert.equal(ae.points[0].doubles[1], 1);
        assert.equal(ae.points[0].doubles[2], 0);
        assert.equal(ae.points[0].doubles[3], 0);

        // 2. add_expense (ok, static PAT Client fallback)
        assert.deepEqual(ae.points[1].blobs, ['pat', 'PAT Client', 'tools/call', 'add_expense', 'ok', '', '']);
        assert.equal(ae.points[1].doubles[1], 1);

        // 3. nonexistent_tool (error)
        assert.deepEqual(ae.points[2].blobs, ['pat', 'PAT Client', 'tools/call', 'nonexistent_tool', 'error', '', '']);
        assert.equal(ae.points[2].doubles[1], 0);
        assert.equal(ae.points[2].doubles[2], 1);
        assert.equal(ae.points[2].doubles[3], 0);

        // 4. import_expenses (upgrade_blocked)
        assert.deepEqual(
            ae.points[3].blobs,
            ['pat', 'PAT Client', 'tools/call', 'import_expenses', 'upgrade_blocked', '', '']
        );
        assert.equal(ae.points[3].doubles[1], 0);
        assert.equal(ae.points[3].doubles[2], 1);
        assert.equal(ae.points[3].doubles[3], 1);

        // 5. OAuth ping (inherits OAuth client_name 'Claude')
        assert.deepEqual(ae.points[4].indexes, [adminHash]);
        assert.deepEqual(ae.points[4].blobs, ['oauth', 'Claude', 'ping', '', 'ok', '', '']);

        // 6. OAuth tools/list
        assert.deepEqual(ae.points[5].indexes, [adminHash]);
        assert.deepEqual(ae.points[5].blobs, ['oauth', 'Claude', 'tools/list', '', 'ok', '', '']);
    });

    it('gracefully no-ops when MCP_ANALYTICS binding is missing or throws', async () => {
        const resNoBinding = await callMcp({ ...env, MCP_ANALYTICS: undefined }, patToken, { method: 'ping' });
        assert.equal(resNoBinding.status, 200);
        assert.deepEqual(resNoBinding.data.result, {});

        const throwingBinding = {
            writeDataPoint() {
                throw new Error('Analytics Engine unavailable');
            },
        };
        const resThrowing = await callMcp({ ...env, MCP_ANALYTICS: throwingBinding }, patToken, { method: 'ping' });
        assert.equal(resThrowing.status, 200);
        assert.deepEqual(resThrowing.data.result, {});
    });

    it('does not expose any HTTP stats endpoint to clients', async () => {
        const unauth = await callApi(env, '/api/admin/mcp-stats');
        assert.equal(unauth.status, 404);
        const withAdmin = await callApi(env, '/api/admin/mcp-stats', { token: adminJwt });
        assert.equal(withAdmin.status, 404);
    });
});
