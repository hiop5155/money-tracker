import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sign } from 'hono/jwt';
import { onRequest } from '../functions/api/[[route]].js';
import { __resetApiTokensSchemaFlagForTests, __resetUserSetupSchemaFlagForTests } from '../cf-api/middleware/auth.js';
import { __resetOAuthSchemaFlagForTests } from '../cf-api/oauth.js';
import { __resetMcpAnalyticsSchemaFlagForTests } from '../cf-api/mcp-analytics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemaSql = fs.readFileSync(
    path.resolve(__dirname, '../migrations/0001_initial_schema.sql'),
    'utf8'
);

const TEST_JWT_SECRET = 'test-super-secret-jwt-key-for-ci';

/**
 * Minimal Cloudflare D1-compatible wrapper over node:sqlite (in-memory)
 * for integration testing functions/api/[[route]].js.
 */
function createMockD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec(schemaSql);

    function makeStmt(sql, params = []) {
        // Cloudflare D1 allows double-quoted string literals in DML; node:sqlite disables DQS by default.
        const d1Sql = sql.replace(/"([^"]*)"/g, "'$1'");
        const normalized = params.map((v) => (v === undefined ? null : v));
        return {
            _sql: d1Sql,
            _params: normalized,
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
                return {
                    success: true,
                    meta: { changes: Number(info.changes ?? 0) },
                };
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
                for (const stmt of stmts) {
                    results.push(await stmt.run());
                }
                sqlite.exec('COMMIT');
            } catch (err) {
                sqlite.exec('ROLLBACK');
                throw err;
            }
            return results;
        },
    };
}

async function callApi(db, pathname, { method = 'GET', token, body, envOverrides = {} } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');

    const request = new Request(`https://money-tracker.test${pathname}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const env = {
        DB: db,
        JWT_SECRET: TEST_JWT_SECRET,
        ...envOverrides,
    };

    const res = await onRequest({
        request,
        env,
        params: {},
        waitUntil: () => {},
        next: () => new Response('Not Found', { status: 404 }),
        data: {},
    });

    const text = await res.text();
    let json = null;
    try {
        json = JSON.parse(text);
    } catch {
        // non-JSON response
    }
    return { status: res.status, json, text };
}

function seedUser(db, { id, email, name = 'Test User' }) {
    db.sqlite
        .prepare('INSERT INTO users (id, email, name) VALUES (?, ?, ?)')
        .run(id, email, name);
}

async function issueJwt({ id, email, expOffsetSeconds = 3600 }) {
    const now = Math.floor(Date.now() / 1000);
    return sign({ id, email, iat: now, exp: now + expOffsetSeconds }, TEST_JWT_SECRET, 'HS256');
}

describe('Cloudflare Functions API (functions/api/[[route]].js)', () => {
    let db;
    let aliceJwt;
    let bobJwt;

    beforeEach(async () => {
        __resetApiTokensSchemaFlagForTests();
        __resetUserSetupSchemaFlagForTests();
        __resetOAuthSchemaFlagForTests();
        __resetMcpAnalyticsSchemaFlagForTests();
        db = createMockD1();
        seedUser(db, { id: 'user-alice', email: 'alice@example.com', name: 'Alice' });
        seedUser(db, { id: 'user-bob', email: 'bob@example.com', name: 'Bob' });
        aliceJwt = await issueJwt({ id: 'user-alice', email: 'alice@example.com' });
        bobJwt = await issueJwt({ id: 'user-bob', email: 'bob@example.com' });
    });

    test('rejects unauthenticated requests with 401', async () => {
        const res = await callApi(db, '/api/data');
        assert.equal(res.status, 401);
        assert.equal(res.json.code, 'UNAUTHORIZED');
    });

    test('fails closed with 500 when JWT_SECRET is unset', async () => {
        const dataRes = await callApi(db, '/api/data', {
            token: aliceJwt,
            envOverrides: { JWT_SECRET: '' },
        });
        assert.equal(dataRes.status, 500);
        assert.equal(dataRes.json.code, 'SERVER_MISCONFIGURED');

        const loginRes = await callApi(db, '/api/auth/google', {
            method: 'POST',
            body: { credential: 'dummy' },
            envOverrides: { JWT_SECRET: '' },
        });
        assert.equal(loginRes.status, 500);
        assert.equal(loginRes.json.code, 'SERVER_MISCONFIGURED');
    });

    test('rejects expired JWTs with 401', async () => {
        const expiredJwt = await issueJwt({
            id: 'user-alice',
            email: 'alice@example.com',
            expOffsetSeconds: -60,
        });
        const res = await callApi(db, '/api/data', { token: expiredJwt });
        assert.equal(res.status, 401);
        assert.equal(res.json.code, 'INVALID_TOKEN');
    });

    test('PAT lifecycle: create, list, use on ledger, block on sensitive routes, revoke', async () => {
        // 1. Create PAT
        const createRes = await callApi(db, '/api/api-tokens', {
            method: 'POST',
            token: aliceJwt,
            body: { name: 'Muse' },
        });
        assert.equal(createRes.status, 201);
        assert.equal(createRes.json.name, 'Muse');
        assert.match(createRes.json.token, /^mt_pat_[A-Za-z0-9_-]+$/);
        const pat = createRes.json.token;
        const tokenId = createRes.json.id;

        // DB must store hash, never plaintext
        const rawRow = db.sqlite
            .prepare('SELECT token_hash FROM api_tokens WHERE id = ?')
            .get(tokenId);
        assert.ok(rawRow.token_hash);
        assert.notEqual(rawRow.token_hash, pat);

        // 2. List PATs (metadata only)
        const listRes = await callApi(db, '/api/api-tokens', { token: aliceJwt });
        assert.equal(listRes.status, 200);
        assert.equal(listRes.json.tokens.length, 1);
        assert.equal(listRes.json.tokens[0].token, undefined);
        assert.equal(listRes.json.tokens[0].token_hash, undefined);

        // 3. Use PAT to create an expense and fetch /api/data
        const expRes = await callApi(db, '/api/expenses', {
            method: 'POST',
            token: pat,
            body: {
                date: '2027-01-01',
                category: '餐飲',
                amount: 150,
                type: 'expense',
                note: 'Lunch via Muse',
            },
        });
        assert.equal(expRes.status, 200);

        const dataRes = await callApi(db, '/api/data', { token: pat });
        assert.equal(dataRes.status, 200);
        assert.equal(dataRes.json.expenses.length, 1);
        assert.equal(dataRes.json.expenses[0].amount, 150);

        // last_used_at should be updated
        const afterUse = await callApi(db, '/api/api-tokens', { token: aliceJwt });
        assert.ok(afterUse.json.tokens[0].last_used_at);

        // 4. Sensitive endpoints must reject PAT with 403
        for (const [method, path] of [
            ['GET', '/api/api-tokens'],
            ['POST', '/api/api-tokens'],
            ['DELETE', `/api/api-tokens/${tokenId}`],
            ['DELETE', '/api/auth/delete'],
            ['GET', '/api/payment/status'],
            ['POST', '/api/payment/cancel'],
        ]) {
            const blocked = await callApi(db, path, {
                method,
                token: pat,
                body: method === 'GET' ? undefined : {},
            });
            assert.equal(blocked.status, 403, `Expected 403 for PAT on ${method} ${path}`);
            assert.equal(blocked.json.code, 'PAT_NOT_ALLOWED');
        }

        // 5. Revoke PAT and verify immediate 401
        const revokeRes = await callApi(db, `/api/api-tokens/${tokenId}`, {
            method: 'DELETE',
            token: aliceJwt,
        });
        assert.equal(revokeRes.status, 200);

        const afterRevoke = await callApi(db, '/api/data', { token: pat });
        assert.equal(afterRevoke.status, 401);
        assert.equal(afterRevoke.json.code, 'INVALID_TOKEN');
    });

    test('PAT is rejected if its owning user no longer exists (INNER JOIN)', async () => {
        const createRes = await callApi(db, '/api/api-tokens', {
            method: 'POST',
            token: aliceJwt,
            body: { name: 'OrphanCheck' },
        });
        const pat = createRes.json.token;

        db.sqlite.prepare('DELETE FROM users WHERE id = ?').run('user-alice');

        const res = await callApi(db, '/api/data', { token: pat });
        assert.equal(res.status, 401);
        assert.equal(res.json.code, 'INVALID_TOKEN');
    });

    test('enforces strict per-user data isolation', async () => {
        const createRes = await callApi(db, '/api/expenses', {
            method: 'POST',
            token: aliceJwt,
            body: {
                date: '2027-01-01',
                category: '交通',
                amount: 80,
                type: 'expense',
                note: 'Alice MRT',
            },
        });
        const expenseId = createRes.json.id || createRes.json._id;

        // Bob cannot see Alice's expense
        const bobData = await callApi(db, '/api/data', { token: bobJwt });
        assert.equal(bobData.status, 200);
        assert.equal(bobData.json.expenses.length, 0);

        // Bob attempting to delete Alice's expense does not delete it
        await callApi(db, `/api/expenses/${expenseId}`, {
            method: 'DELETE',
            token: bobJwt,
        });
        const aliceData = await callApi(db, '/api/data', { token: aliceJwt });
        assert.equal(aliceData.json.expenses.length, 1);
    });

    test('deleting a recurring rule removes only future expenses and preserves past/today records', async () => {
        const createRes = await callApi(db, '/api/recurring', {
            method: 'POST',
            token: aliceJwt,
            body: {
                title: 'Rent',
                amount: 12000,
                category: '居住',
                frequency: 'monthly',
                startDate: '2020-01-01',
                endDate: '2020-03-01',
                note: 'Past rent',
            },
        });
        assert.equal(createRes.status, 200);
        const ruleId = createRes.json.id;

        // Also seed a far-future expense linked to the same recurring_id
        db.sqlite
            .prepare(
                'INSERT INTO expenses (id, user_id, date, category, amount, type, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .run('future-exp-1', 'user-alice', '2099-12-01', '居住', 12000, 'expense', 'Future rent', ruleId);

        const delRes = await callApi(db, `/api/recurring/${ruleId}`, {
            method: 'DELETE',
            token: aliceJwt,
        });
        assert.equal(delRes.status, 200);

        const remaining = db.sqlite
            .prepare('SELECT id, date FROM expenses WHERE user_id = ? ORDER BY date ASC')
            .all('user-alice');
        assert.ok(remaining.length >= 1, 'Past recurring records should be preserved');
        assert.ok(
            remaining.every((r) => r.id !== 'future-exp-1'),
            'Future recurring record should be deleted'
        );
    });

    test('account deletion removes user, expenses, and API tokens atomically', async () => {
        await callApi(db, '/api/api-tokens', {
            method: 'POST',
            token: aliceJwt,
            body: { name: 'ToBeDeleted' },
        });
        await callApi(db, '/api/expenses', {
            method: 'POST',
            token: aliceJwt,
            body: { date: '2027-01-01', category: '餐飲', amount: 50, type: 'expense' },
        });

        const delRes = await callApi(db, '/api/auth/delete', {
            method: 'DELETE',
            token: aliceJwt,
        });
        assert.equal(delRes.status, 200);

        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get('user-alice').c,
            0
        );
        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM expenses WHERE user_id = ?').get('user-alice').c,
            0
        );
        assert.equal(
            db.sqlite.prepare('SELECT COUNT(*) AS c FROM api_tokens WHERE user_id = ?').get('user-alice').c,
            0
        );
    });

    test('CSV import enforces Pro plan check cleanly', async () => {
        const form = new FormData();
        form.append('file', new Blob(['date,category,amount,type,note\n2027-01-01,餐飲,120,expense,CSV test\n'], { type: 'text/csv' }), 'test.csv');

        const req = new Request('https://money-tracker.test/api/import/csv', {
            method: 'POST',
            headers: { Authorization: `Bearer ${aliceJwt}` },
            body: form,
        });
        const res = await onRequest({
            request: req,
            env: { DB: db, JWT_SECRET: TEST_JWT_SECRET },
            params: {},
            waitUntil: () => {},
            next: () => new Response('Not Found', { status: 404 }),
            data: {},
        });
        assert.equal(res.status, 403);
        const body = await res.json();
        assert.equal(body.code, 'UPGRADE_REQUIRED');
    });
});
