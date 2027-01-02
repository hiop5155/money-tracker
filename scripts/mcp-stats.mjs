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

const taipeiDateOffset = (daysAgo = 0) => {
    const ms = Date.now() + 8 * 60 * 60 * 1000 - daysAgo * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString().split('T')[0];
};

const today = taipeiDateOffset(0);
const fromDate = taipeiDateOffset(days - 1);
const from7d = taipeiDateOffset(6);
const from30d = taipeiDateOffset(29);

function runD1(sql) {
    const wranglerArgs = [
        'wrangler',
        'd1',
        'execute',
        dbName,
        isLocal ? '--local' : '--remote',
        '--json',
        '--command',
        sql,
    ];
    const out = execFileSync('npx', wranglerArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const parsed = JSON.parse(out);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    return first?.results || [];
}

const safeRun = (sql) => {
    try {
        return runD1(sql);
    } catch (err) {
        const msg = err?.stderr?.toString() || err?.message || String(err);
        if (msg.includes('no such table')) return [];
        throw err;
    }
};

const overview = safeRun(`
    SELECT
        COALESCE(SUM(ok_count + err_count), 0) AS total_calls,
        COALESCE(SUM(ok_count), 0) AS ok_calls,
        COALESCE(SUM(err_count), 0) AS err_calls,
        COALESCE(SUM(upgrade_blocked_count), 0) AS upgrade_blocked,
        COALESCE(SUM(total_duration_ms), 0) AS total_duration_ms
    FROM mcp_usage_daily
    WHERE date >= '${fromDate}'
`)[0] || { total_calls: 0, ok_calls: 0, err_calls: 0, upgrade_blocked: 0, total_duration_ms: 0 };

const uniqueUsers = safeRun(`SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${fromDate}'`)[0]?.c ?? 0;
const dauToday = safeRun(`SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date = '${today}'`)[0]?.c ?? 0;
const wau7d = safeRun(`SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${from7d}'`)[0]?.c ?? 0;
const mau30d = safeRun(`SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= '${from30d}'`)[0]?.c ?? 0;
const activePats = safeRun(`SELECT COUNT(*) AS c FROM api_tokens WHERE revoked_at IS NULL`)[0]?.c ?? 0;
const activeOAuthGrants = safeRun(`SELECT COUNT(*) AS c FROM oauth_grants WHERE revoked_at IS NULL`)[0]?.c ?? 0;

const daily = safeRun(`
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
    LIMIT 31
`);

const byTool = safeRun(`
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
`);

const byClient = safeRun(`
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
`);

const clientVersions = safeRun(`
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
`);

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
