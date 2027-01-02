#!/usr/bin/env node
// Query Money Tracker MCP / AI usage statistics directly from Cloudflare D1
// via Wrangler CLI (no HTTP stats endpoint is exposed to clients).
//
// Usage:
//   npm run stats:mcp                  # Last 30 days from remote D1
//   npm run stats:mcp -- --days 7      # Last 7 days
//   npm run stats:mcp -- --local       # Query local Wrangler D1
//   npm run stats:mcp -- --json        # Output structured JSON

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let days = 30;
let isLocal = false;
let asJson = false;
let dbName = 'money-tracker-db';

for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--days' && args[i + 1]) {
        days = Math.min(Math.max(Math.trunc(Number(args[i + 1]) || 30), 1), 365);
        i += 1;
    } else if (args[i] === '--db' && args[i + 1]) {
        dbName = args[i + 1];
        i += 1;
    } else if (args[i] === '--local') {
        isLocal = true;
    } else if (args[i] === '--json') {
        asJson = true;
    }
}

if (!/^[A-Za-z0-9_-]+$/.test(dbName)) {
    console.error(`Invalid D1 database name: ${dbName}`);
    process.exit(1);
}

const taipeiDateOffset = (daysAgo = 0) => {
    const ms = Date.now() + 8 * 60 * 60 * 1000 - daysAgo * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString().split('T')[0];
};

const today = taipeiDateOffset(0);
const fromDate = taipeiDateOffset(days - 1);
const from7d = taipeiDateOffset(6);
const from30d = taipeiDateOffset(29);

// Prefer a directly executable `wrangler` binary to avoid npx startup overhead
// and interactive "Ok to proceed? (y)" hangs when stdin is closed.
function resolveWranglerCommand() {
    const localBin = path.resolve(
        process.cwd(),
        'node_modules',
        '.bin',
        process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler'
    );
    if (fs.existsSync(localBin)) {
        return { cmd: localBin, prefixArgs: [] };
    }
    try {
        execFileSync('wrangler', ['--version'], {
            encoding: 'utf8',
            stdio: ['ignore', 'ignore', 'ignore'],
            timeout: 5000,
        });
        return { cmd: 'wrangler', prefixArgs: [] };
    } catch {
        return { cmd: 'npx', prefixArgs: ['--yes', 'wrangler'] };
    }
}

const wranglerRunner = resolveWranglerCommand();

function runD1Batch(sqlList) {
    if (sqlList.length === 0) return [];
    const combinedSql = sqlList.map((s) => s.trim().replace(/;+\s*$/, '')).join(';\n') + ';';
    const cliArgs = [
        ...wranglerRunner.prefixArgs,
        'd1',
        'execute',
        dbName,
        isLocal ? '--local' : '--remote',
        '--json',
        '--command',
        combinedSql,
    ];
    const out = execFileSync(wranglerRunner.cmd, cliArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 45000,
    });
    const parsed = JSON.parse(out);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    return items.map((entry) => entry?.results || []);
}

const querySpecs = [
    {
        key: 'overview',
        tables: ['mcp_usage_daily'],
        sql: `
            SELECT
                COALESCE(SUM(ok_count + err_count), 0) AS total_calls,
                COALESCE(SUM(ok_count), 0) AS ok_calls,
                COALESCE(SUM(err_count), 0) AS err_calls,
                COALESCE(SUM(upgrade_blocked_count), 0) AS upgrade_blocked,
                COALESCE(SUM(total_duration_ms), 0) AS total_duration_ms
            FROM mcp_usage_daily
            WHERE date >= '${fromDate}'
        `,
    },
    {
        key: 'uniqueUsers',
        tables: ['mcp_active_users_daily'],
        sql: `SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${fromDate}'`,
    },
    {
        key: 'dauToday',
        tables: ['mcp_active_users_daily'],
        sql: `SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date = '${today}'`,
    },
    {
        key: 'wau7d',
        tables: ['mcp_active_users_daily'],
        sql: `SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${from7d}'`,
    },
    {
        key: 'mau30d',
        tables: ['mcp_active_users_daily'],
        sql: `SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${from30d}'`,
    },
    {
        key: 'activePats',
        tables: ['api_tokens'],
        sql: `SELECT COUNT(*) AS c FROM api_tokens WHERE revoked_at IS NULL`,
    },
    {
        key: 'activeOAuthGrants',
        tables: ['oauth_grants'],
        sql: `SELECT COUNT(*) AS c FROM oauth_grants WHERE revoked_at IS NULL`,
    },
    {
        key: 'daily',
        tables: ['mcp_usage_daily', 'mcp_active_users_daily'],
        sql: `
            SELECT
                u.date,
                SUM(u.ok_count + u.err_count) AS total_calls,
                SUM(u.ok_count) AS ok_calls,
                SUM(u.err_count) AS err_calls,
                SUM(u.upgrade_blocked_count) AS upgrade_blocked,
                COALESCE((SELECT COUNT(DISTINCT a.user_id) FROM mcp_active_users_daily a WHERE a.date = u.date), 0) AS active_users
            FROM mcp_usage_daily u
            WHERE u.date >= '${fromDate}'
            GROUP BY u.date
            ORDER BY u.date DESC
            LIMIT ${days}
        `,
    },
    {
        key: 'byTool',
        tables: ['mcp_usage_daily'],
        sql: `
            SELECT
                tool_name,
                SUM(ok_count + err_count) AS total_calls,
                SUM(ok_count) AS ok_calls,
                SUM(err_count) AS err_calls,
                SUM(upgrade_blocked_count) AS upgrade_blocked,
                CASE WHEN SUM(ok_count + err_count) > 0
                     THEN ROUND(SUM(total_duration_ms) * 1.0 / SUM(ok_count + err_count))
                     ELSE 0 END AS avg_ms
            FROM mcp_usage_daily
            WHERE date >= '${fromDate}' AND method = 'tools/call' AND tool_name != ''
            GROUP BY tool_name
            ORDER BY total_calls DESC, tool_name ASC
        `,
    },
    {
        key: 'byClient',
        tables: ['mcp_usage_daily', 'mcp_active_users_daily'],
        sql: `
            SELECT
                u.auth_type,
                u.client_name,
                SUM(u.ok_count + u.err_count) AS total_calls,
                SUM(u.ok_count) AS ok_calls,
                SUM(u.err_count) AS err_calls,
                COALESCE((
                    SELECT COUNT(DISTINCT a.user_id)
                    FROM mcp_active_users_daily a
                    WHERE a.date >= '${fromDate}' AND a.auth_type = u.auth_type AND a.client_name = u.client_name
                ), 0) AS unique_users
            FROM mcp_usage_daily u
            WHERE u.date >= '${fromDate}'
            GROUP BY u.auth_type, u.client_name
            ORDER BY total_calls DESC, u.client_name ASC
        `,
    },
    {
        key: 'clientVersions',
        tables: ['mcp_client_identities'],
        sql: `
            SELECT
                client_name,
                client_version,
                protocol_version,
                COUNT(*) AS credentials_count,
                MAX(last_seen_at) AS last_seen_at
            FROM mcp_client_identities
            GROUP BY client_name, client_version, protocol_version
            ORDER BY last_seen_at DESC
            LIMIT 20
        `,
    },
];

function extractErrorText(err) {
    return `${err?.stderr?.toString() || ''}\n${err?.stdout?.toString() || ''}\n${err?.message || String(err)}`.trim();
}

if (!asJson) {
    console.error(`Querying Cloudflare D1 (${dbName}, ${isLocal ? 'local' : 'remote'})...`);
}

const resultsByKey = Object.fromEntries(querySpecs.map((q) => [q.key, []]));

try {
    // Fast path: run all 11 queries in a single Wrangler D1 invocation (~2s).
    const allResults = runD1Batch(querySpecs.map((q) => q.sql));
    querySpecs.forEach((q, idx) => {
        resultsByKey[q.key] = allResults[idx] || [];
    });
} catch (err) {
    const msg = extractErrorText(err);
    if (!msg.includes('no such table')) {
        console.error('Failed to query Cloudflare D1 via Wrangler:\n' + msg);
        process.exit(1);
    }
    // Fallback when analytics or OAuth/PAT tables haven't been initialized yet:
    // inspect existing tables once, then batch only the runnable queries.
    const [existingRows] = runD1Batch([`SELECT name FROM sqlite_master WHERE type = 'table'`]);
    const existingTables = new Set((existingRows || []).map((r) => r.name));
    const runnable = querySpecs.filter((q) => q.tables.every((t) => existingTables.has(t)));
    if (runnable.length > 0) {
        const partialResults = runD1Batch(runnable.map((q) => q.sql));
        runnable.forEach((q, idx) => {
            resultsByKey[q.key] = partialResults[idx] || [];
        });
    }
}

const overview = resultsByKey.overview[0] || {
    total_calls: 0,
    ok_calls: 0,
    err_calls: 0,
    upgrade_blocked: 0,
    total_duration_ms: 0,
};
const uniqueUsers = resultsByKey.uniqueUsers[0]?.c ?? 0;
const dauToday = resultsByKey.dauToday[0]?.c ?? 0;
const wau7d = resultsByKey.wau7d[0]?.c ?? 0;
const mau30d = resultsByKey.mau30d[0]?.c ?? 0;
const activePats = resultsByKey.activePats[0]?.c ?? 0;
const activeOAuthGrants = resultsByKey.activeOAuthGrants[0]?.c ?? 0;
const daily = resultsByKey.daily;
const byTool = resultsByKey.byTool;
const byClient = resultsByKey.byClient;
const clientVersions = resultsByKey.clientVersions;

const totalCalls = overview.total_calls ?? 0;
const report = {
    range: { days, from: fromDate, to: today, target: isLocal ? 'local' : 'remote', db: dbName },
    overview: {
        totalCalls,
        okCalls: overview.ok_calls ?? 0,
        errCalls: overview.err_calls ?? 0,
        upgradeBlocked: overview.upgrade_blocked ?? 0,
        errorRate: totalCalls > 0 ? Number(((overview.err_calls ?? 0) / totalCalls).toFixed(4)) : 0,
        avgDurationMs: totalCalls > 0 ? Math.round((overview.total_duration_ms ?? 0) / totalCalls) : 0,
        uniqueUsers,
        dauToday,
        wau7d,
        mau30d,
        activePats,
        activeOAuthGrants,
    },
    daily,
    byTool,
    byClient,
    clientVersions,
};

if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
}

console.log(`\n=== Money Tracker MCP / AI Stats (${fromDate} ~ ${today}, ${isLocal ? 'local' : 'remote'} D1) ===\n`);
console.table([report.overview]);

if (byClient.length > 0) {
    console.log('\n--- By AI Client ---');
    console.table(byClient);
}
if (byTool.length > 0) {
    console.log('\n--- By Tool ---');
    console.table(byTool);
}
if (daily.length > 0) {
    console.log('\n--- Daily Trend ---');
    console.table(daily);
}
if (clientVersions.length > 0) {
    console.log('\n--- Recent Client Versions ---');
    console.table(clientVersions);
}
if (totalCalls === 0) {
    console.log('No MCP calls recorded in this date range yet.');
}
