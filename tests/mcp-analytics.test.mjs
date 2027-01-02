import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sign } from 'hono/jwt';
import { onRequest as mcpOnRequest } from '../functions/mcp.js';
import { onRequest as apiOnRequest } from '../functions/api/[[route]].js';
import {
    sha256Hex,
    ensureApiTokensSchema,
    __resetApiTokensSchemaFlagForTests,
    __resetUserSetupSchemaFlagForTests,
} from '../cf-api/middleware/auth.js';
import { __resetOAuthSchemaFlagForTests, ensureOAuthSchema } from '../cf-api/oauth.js';
import { __resetMcpAnalyticsSchemaFlagForTests } from '../cf-api/mcp-analytics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseSchemaSql = fs.readFileSync(path.resolve(__dirname, '../migrations/0001_initial_schema.sql'), 'utf8');
const analyticsSchemaSql = fs.readFileSync(path.resolve(__dirname, '../migrations/0002_mcp_analytics.sql'), 'utf8');

const TEST_JWT_SECRET = 'test-secret-for-mcp-analytics';
const ADMIN_ID = 'admin-1';
const ADMIN_EMAIL = 'admin@example.com';
const USER_ID = 'user-1';
const USER_EMAIL = 'user1@example.com';
const PAT_USER = 'mt_pat_analytics_user_token_000000000001';
const OAUTH_TOKEN_ADMIN = 'mt_oat_analytics_admin_token_00000000001';

function createMockD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec(baseSchemaSql);
    sqlite.exec(analyticsSchemaSql);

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
                const results = sqlite.prepare(d1Sql).all(...normalized);
                return { results, success: true };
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

async function issueJwt(id, email) {
    const now = Math.floor(Date.now() / 1000);
    return sign({ id, email, iat: now, exp: now + 3600 }, TEST_JWT_SECRET, 'HS256');
}

async function callMcp(body, { token, userAgent = 'TestAgent/1.0' } = {}) {
    const pending = [];
    const headers = new Headers({ 'Content-Type': 'application/json', 'User-Agent': userAgent });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const res = await mcpOnRequest({
        request: new Request('https://money-tracker.xyz/mcp', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        }),
        env,
        waitUntil: (p) => pending.push(p),
    });
    await Promise.all(pending);
    return { res, json: await res.json().catch(() => null) };
}

async function callApi(pathname, { method = 'GET', token, envOverrides = {} } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const res = await apiOnRequest({
        request: new Request(`https://money-tracker.xyz${pathname}`, { method, headers }),
        env: { ...env, ...envOverrides },
        params: {},
        waitUntil: () => {},
        next: () => new Response('Not Found', { status: 404 }),
        data: {},
    });
    return { res, json: await res.json().catch(() => null) };
}

beforeEach(async () => {
    __resetApiTokensSchemaFlagForTests();
    __resetUserSetupSchemaFlagForTests();
    __resetOAuthSchemaFlagForTests();
    __resetMcpAnalyticsSchemaFlagForTests();

    db = createMockD1();
    env = {
        DB: db,
        JWT_SECRET: TEST_JWT_SECRET,
        PRO_ADMIN_EMAILS: ADMIN_EMAIL,
    };

    db.sqlite.exec(`
        INSERT INTO users (id, email, name) VALUES ('${ADMIN_ID}', '${ADMIN_EMAIL}', 'Admin');
        INSERT INTO users (id, email, name) VALUES ('${USER_ID}', '${USER_EMAIL}', 'User One');
    `);

    await ensureApiTokensSchema(db);
    db.sqlite
        .prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (?, ?, ?, ?, ?)')
        .run('pat-user-1', USER_ID, 'My PAT', await sha256Hex(PAT_USER), PAT_USER.slice(0, 14));

    await ensureOAuthSchema(db);
    db.sqlite
        .prepare('INSERT INTO oauth_clients (id, client_name, redirect_uris) VALUES (?, ?, ?)')
        .run('client-claude', 'Claude Desktop', '["https://claude.ai/cb"]');
    db.sqlite
        .prepare('INSERT INTO oauth_grants (id, user_id, client_id, scopes) VALUES (?, ?, ?, ?)')
        .run('grant-admin-1', ADMIN_ID, 'client-claude', 'ledger:read ledger:write');
    db.sqlite
        .prepare("INSERT INTO oauth_tokens (token_hash, kind, grant_id, user_id, client_id, scopes, expires_at) VALUES (?, 'access', ?, ?, ?, ?, ?)")
        .run(
            await sha256Hex(OAUTH_TOKEN_ADMIN),
            'grant-admin-1',
            ADMIN_ID,
            'client-claude',
            'ledger:read ledger:write',
            Math.floor(Date.now() / 1000) + 3600
        );
});

describe('MCP / AI usage analytics', () => {
    test('captures initialize clientInfo, aggregates PAT & OAuth tool calls, errors, and upgrade blocks', async () => {
        // 1. User connects with PAT and sends initialize with clientInfo = Muse
        const initRes = await callMcp(
            {
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2025-11-25',
                    clientInfo: { name: 'Meta Muse', version: '2.1.0' },
                },
            },
            { token: PAT_USER, userAgent: 'MuseRuntime/2.1' }
        );
        assert.equal(initRes.res.status, 200);

        // 2. Subsequent stateless tools/call with same PAT inherits clientName = "Meta Muse"
        await callMcp(
            {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'add_expense', arguments: { amount: 120, category: 'lunch' } },
            },
            { token: PAT_USER }
        );

        // 3. Tool error (invalid negative amount)
        await callMcp(
            {
                jsonrpc: '2.0',
                id: 3,
                method: 'tools/call',
                params: { name: 'add_expense', arguments: { amount: -5, category: 'lunch' } },
            },
            { token: PAT_USER }
        );

        // 4. Pro-gated tool triggers UPGRADE_REQUIRED
        await callMcp(
            {
                jsonrpc: '2.0',
                id: 4,
                method: 'tools/call',
                params: { name: 'import_expenses', arguments: { entries: [{ amount: 50, category: 'coffee' }] } },
            },
            { token: PAT_USER }
        );

        // 5. Admin connects via OAuth (without initialize -> falls back to oauth_clients.client_name "Claude Desktop")
        await callMcp(
            {
                jsonrpc: '2.0',
                id: 5,
                method: 'tools/call',
                params: { name: 'get_month_summary', arguments: {} },
            },
            { token: OAUTH_TOKEN_ADMIN }
        );

        // Query admin stats endpoint
        const adminJwt = await issueJwt(ADMIN_ID, ADMIN_EMAIL);
        const { res, json } = await callApi('/api/admin/mcp-stats?days=30', { token: adminJwt });
        assert.equal(res.status, 200);
        assert.equal(json.code, 'MCP_STATS_OK');
        assert.equal(json.range.days, 30);

        // Overview checks: 5 total calls (initialize + 4 tools/call), 3 ok, 2 err, 1 upgradeBlocked, 2 unique users
        assert.equal(json.overview.totalCalls, 5);
        assert.equal(json.overview.okCalls, 3);
        assert.equal(json.overview.errCalls, 2);
        assert.equal(json.overview.upgradeBlocked, 1);
        assert.equal(json.overview.uniqueUsers, 2);
        assert.equal(json.overview.dauToday, 2);
        assert.equal(json.overview.activePats, 1);
        assert.equal(json.overview.activeOAuthGrants, 1);

        // By tool breakdown
        const addExpTool = json.byTool.find((t) => t.toolName === 'add_expense');
        assert.equal(addExpTool.totalCalls, 2);
        assert.equal(addExpTool.okCalls, 1);
        assert.equal(addExpTool.errCalls, 1);

        const importTool = json.byTool.find((t) => t.toolName === 'import_expenses');
        assert.equal(importTool.totalCalls, 1);
        assert.equal(importTool.upgradeBlocked, 1);

        // By client breakdown (PAT inherited "Meta Muse"; OAuth fell back to "Claude Desktop")
        const museClient = json.byClient.find((c) => c.clientName === 'Meta Muse');
        assert.equal(museClient.authType, 'pat');
        assert.equal(museClient.totalCalls, 4);
        assert.equal(museClient.uniqueUsers, 1);

        const claudeClient = json.byClient.find((c) => c.clientName === 'Claude Desktop');
        assert.equal(claudeClient.authType, 'oauth');
        assert.equal(claudeClient.totalCalls, 1);
        assert.equal(claudeClient.uniqueUsers, 1);

        // Auth type breakdown
        assert.deepEqual(json.byAuthType.pat, { calls: 4, uniqueUsers: 1 });
        assert.deepEqual(json.byAuthType.oauth, { calls: 1, uniqueUsers: 1 });

        // Client versions recorded from initialize
        assert.equal(json.clientVersions.length, 1);
        assert.equal(json.clientVersions[0].clientName, 'Meta Muse');
        assert.equal(json.clientVersions[0].clientVersion, '2.1.0');
    });

    test('/api/admin/mcp-stats enforces jwtAuth and PRO_ADMIN_EMAILS (fails closed)', async () => {
        // Unauthenticated -> 401
        assert.equal((await callApi('/api/admin/mcp-stats')).res.status, 401);

        // PAT -> 403 PAT_NOT_ALLOWED
        const patRes = await callApi('/api/admin/mcp-stats', { token: PAT_USER });
        assert.equal(patRes.res.status, 403);
        assert.equal(patRes.json.code, 'PAT_NOT_ALLOWED');

        // Non-admin login JWT -> 403 ADMIN_ONLY
        const userJwt = await issueJwt(USER_ID, USER_EMAIL);
        const nonAdminRes = await callApi('/api/admin/mcp-stats', { token: userJwt });
        assert.equal(nonAdminRes.res.status, 403);
        assert.equal(nonAdminRes.json.code, 'ADMIN_ONLY');

        // Unset PRO_ADMIN_EMAILS -> fails closed with 403 even for admin email
        const adminJwt = await issueJwt(ADMIN_ID, ADMIN_EMAIL);
        const unsetAdminRes = await callApi('/api/admin/mcp-stats', {
            token: adminJwt,
            envOverrides: { PRO_ADMIN_EMAILS: '' },
        });
        assert.equal(unsetAdminRes.res.status, 403);
        assert.equal(unsetAdminRes.json.code, 'ADMIN_ONLY');
    });

    test('account deletion removes user-linked analytics rows while keeping anonymized daily counts', async () => {
        await callMcp(
            {
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-11-25', clientInfo: { name: 'Muse', version: '1.0' } },
            },
            { token: PAT_USER }
        );
        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM mcp_active_users_daily WHERE user_id = ?').get(USER_ID).c,
            1
        );
        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM mcp_client_identities WHERE user_id = ?').get(USER_ID).c,
            1
        );

        const userJwt = await issueJwt(USER_ID, USER_EMAIL);
        const delRes = await callApi('/api/auth/delete', { method: 'DELETE', token: userJwt });
        assert.equal(delRes.res.status, 200);

        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM mcp_active_users_daily WHERE user_id = ?').get(USER_ID).c,
            0
        );
        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM mcp_client_identities WHERE user_id = ?').get(USER_ID).c,
            0
        );
        // Anonymized daily aggregate remains
        assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS c FROM mcp_usage_daily').get().c, 1);
    });
});
