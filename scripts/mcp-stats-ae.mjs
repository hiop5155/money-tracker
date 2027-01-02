#!/usr/bin/env node
// Query Money Tracker MCP / AI usage statistics from Cloudflare Workers
// Analytics Engine via the Cloudflare SQL API (CLI-only, no HTTP endpoint
// exposed to clients).
//
// Prerequisites:
//   1. Enable Workers Analytics Engine on your Cloudflare account and deploy
//      with the [[analytics_engine_datasets]] binding in wrangler.toml.
//   2. Create a Cloudflare API Token with permission:
//        Account -> Account Analytics -> Read
//   3. Export environment variables:
//        export CF_ACCOUNT_ID="<your-cloudflare-account-id>"
//        export CF_API_TOKEN="<your-analytics-read-token>"
//
// Usage:
//   npm run stats:mcp:ae                  # Last 30 days
//   npm run stats:mcp:ae -- --days 7      # Last 7 days (max 90)
//   npm run stats:mcp:ae -- --json        # Output structured JSON
//   npm run stats:mcp:ae -- --print-sql   # Print raw SQL queries (no token needed)

const args = process.argv.slice(2);
let days = 30;
let dataset = 'money_tracker_mcp_usage';
let asJson = false;
let printSqlOnly = false;

for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--days' && args[i + 1]) {
        days = Math.min(Math.max(Math.trunc(Number(args[i + 1]) || 30), 1), 90);
        i += 1;
    } else if (args[i] === '--dataset' && args[i + 1]) {
        dataset = args[i + 1];
        i += 1;
    } else if (args[i] === '--json') {
        asJson = true;
    } else if (args[i] === '--print-sql') {
        printSqlOnly = true;
    }
}

if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(dataset)) {
    console.error(`Invalid dataset name: ${dataset}`);
    process.exit(1);
}

const queries = {
    overview: `
SELECT
    round(sum(_sample_interval)) AS total_calls,
    round(sum(double2 * _sample_interval)) AS ok_calls,
    round(sum(double3 * _sample_interval)) AS err_calls,
    round(sum(double4 * _sample_interval)) AS upgrade_blocked,
    if(sum(_sample_interval) > 0, round(sum(double5 * _sample_interval) / sum(_sample_interval)), 0) AS avg_duration_ms,
    count(DISTINCT index1) AS unique_users
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '${days}' DAY
FORMAT JSON`.trim(),

    activeUsers: `
SELECT
    countIf(DISTINCT index1, timestamp >= NOW() - INTERVAL '1' DAY) AS dau_24h,
    countIf(DISTINCT index1, timestamp >= NOW() - INTERVAL '7' DAY) AS wau_7d,
    countIf(DISTINCT index1, timestamp >= NOW() - INTERVAL '30' DAY) AS mau_30d
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '30' DAY
FORMAT JSON`.trim(),

    byClient: `
SELECT
    blob1 AS auth_type,
    blob2 AS client_name,
    round(sum(_sample_interval)) AS total_calls,
    round(sum(double2 * _sample_interval)) AS ok_calls,
    round(sum(double3 * _sample_interval)) AS err_calls,
    count(DISTINCT index1) AS unique_users
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '${days}' DAY
GROUP BY auth_type, client_name
ORDER BY total_calls DESC
LIMIT 50
FORMAT JSON`.trim(),

    byTool: `
SELECT
    blob4 AS tool_name,
    round(sum(_sample_interval)) AS total_calls,
    round(sum(double2 * _sample_interval)) AS ok_calls,
    round(sum(double3 * _sample_interval)) AS err_calls,
    round(sum(double4 * _sample_interval)) AS upgrade_blocked,
    if(sum(_sample_interval) > 0, round(sum(double5 * _sample_interval) / sum(_sample_interval)), 0) AS avg_ms
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '${days}' DAY
  AND blob3 = 'tools/call'
  AND blob4 != ''
GROUP BY tool_name
ORDER BY total_calls DESC
LIMIT 50
FORMAT JSON`.trim(),

    daily: `
SELECT
    toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day_utc,
    round(sum(_sample_interval)) AS total_calls,
    round(sum(double2 * _sample_interval)) AS ok_calls,
    round(sum(double3 * _sample_interval)) AS err_calls,
    round(sum(double4 * _sample_interval)) AS upgrade_blocked,
    count(DISTINCT index1) AS active_users
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '${days}' DAY
GROUP BY day_utc
ORDER BY day_utc DESC
LIMIT 90
FORMAT JSON`.trim(),

    clientVersions: `
SELECT
    blob2 AS client_name,
    blob6 AS client_version,
    blob7 AS protocol_version,
    round(sum(_sample_interval)) AS handshakes,
    max(timestamp) AS last_seen_utc
FROM ${dataset}
WHERE timestamp >= NOW() - INTERVAL '${days}' DAY
  AND blob3 = 'initialize'
GROUP BY client_name, client_version, protocol_version
ORDER BY last_seen_utc DESC
LIMIT 30
FORMAT JSON`.trim(),
};

if (printSqlOnly) {
    for (const [name, sql] of Object.entries(queries)) {
        console.log(`-- === ${name} ===`);
        console.log(sql);
        console.log('');
    }
    process.exit(0);
}

const accountId = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || '';
const apiToken = process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || '';

if (!accountId || !apiToken) {
    console.error(
        'Missing Cloudflare credentials. Set CF_ACCOUNT_ID and CF_API_TOKEN (with Account Analytics: Read permission),\n' +
            'or run with --print-sql to inspect the SQL queries.'
    );
    process.exit(1);
}

const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/analytics_engine/sql`;

async function runQuery(sql) {
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'text/plain; charset=utf-8',
        },
        body: sql,
    });
    const text = await res.text();
    if (!res.ok) {
        if (res.status === 404 || /Unknown table|does not exist/i.test(text)) {
            return [];
        }
        throw new Error(`Analytics Engine SQL API error (${res.status}): ${text}`);
    }
    const parsed = JSON.parse(text);
    return Array.isArray(parsed?.data) ? parsed.data : [];
}

const [overviewRows, activeRows, byClient, byTool, daily, clientVersions] = await Promise.all([
    runQuery(queries.overview),
    runQuery(queries.activeUsers),
    runQuery(queries.byClient),
    runQuery(queries.byTool),
    runQuery(queries.daily),
    runQuery(queries.clientVersions),
]);

const ov = overviewRows[0] || {
    total_calls: 0,
    ok_calls: 0,
    err_calls: 0,
    upgrade_blocked: 0,
    avg_duration_ms: 0,
    unique_users: 0,
};
const act = activeRows[0] || { dau_24h: 0, wau_7d: 0, mau_30d: 0 };
const totalCalls = Number(ov.total_calls) || 0;
const errCalls = Number(ov.err_calls) || 0;

const report = {
    range: { days, dataset },
    overview: {
        totalCalls,
        okCalls: Number(ov.ok_calls) || 0,
        errCalls,
        upgradeBlocked: Number(ov.upgrade_blocked) || 0,
        errorRate: totalCalls > 0 ? Number((errCalls / totalCalls).toFixed(4)) : 0,
        avgDurationMs: Number(ov.avg_duration_ms) || 0,
        uniqueUsers: Number(ov.unique_users) || 0,
        dau24h: Number(act.dau_24h) || 0,
        wau7d: Number(act.wau_7d) || 0,
        mau30d: Number(act.mau_30d) || 0,
    },
    byClient,
    byTool,
    daily,
    clientVersions,
};

if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
}

console.log(`\n=== Money Tracker MCP / AI Stats (Last ${days} days, Workers Analytics Engine: ${dataset}) ===\n`);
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
    console.log('\n--- Daily Trend (UTC) ---');
    console.table(daily);
}
if (clientVersions.length > 0) {
    console.log('\n--- Recent Client Versions ---');
    console.table(clientVersions);
}
if (totalCalls === 0) {
    console.log('No MCP events recorded in Analytics Engine for this range yet.');
}
