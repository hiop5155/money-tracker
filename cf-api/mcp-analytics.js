// ==========================================
// Lightweight MCP / AI client usage analytics (Cloudflare D1).
//
// - Aggregated daily counters (no ledger content or PII in mcp_usage_daily)
// - Daily active user set (mcp_active_users_daily) for exact DAU / WAU / MAU
// - Credential-to-clientInfo mapping (mcp_client_identities) so stateless
//   tools/call requests inherit the AI client name/version from initialize
// - All writes are best-effort (never throw into the MCP response path) and
//   run via ctx.waitUntil() in Cloudflare Pages so latency impact is zero.
// ==========================================

import { ensureApiTokensSchema } from './middleware/auth.js';
import { ensureOAuthSchema } from './oauth.js';

let analyticsSchemaReady = false;

export async function ensureMcpAnalyticsSchema(db) {
    if (analyticsSchemaReady) return;
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS mcp_usage_daily (
            date TEXT NOT NULL,
            auth_type TEXT NOT NULL,
            client_name TEXT NOT NULL,
            method TEXT NOT NULL,
            tool_name TEXT NOT NULL DEFAULT '',
            ok_count INTEGER NOT NULL DEFAULT 0,
            err_count INTEGER NOT NULL DEFAULT 0,
            upgrade_blocked_count INTEGER NOT NULL DEFAULT 0,
            total_duration_ms INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (date, auth_type, client_name, method, tool_name)
        )
    `).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_mcp_usage_daily_date ON mcp_usage_daily(date)').run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS mcp_active_users_daily (
            date TEXT NOT NULL,
            user_id TEXT NOT NULL,
            auth_type TEXT NOT NULL,
            client_name TEXT NOT NULL,
            call_count INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (date, user_id, auth_type, client_name)
        )
    `).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_mcp_active_users_date ON mcp_active_users_daily(date)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_mcp_active_users_user ON mcp_active_users_daily(user_id)').run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS mcp_client_identities (
            auth_type TEXT NOT NULL,
            credential_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            client_name TEXT NOT NULL,
            client_version TEXT NOT NULL DEFAULT '',
            protocol_version TEXT NOT NULL DEFAULT '',
            user_agent TEXT NOT NULL DEFAULT '',
            last_seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (auth_type, credential_id)
        )
    `).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_mcp_client_identities_user ON mcp_client_identities(user_id)').run();

    analyticsSchemaReady = true;
}

export function __resetMcpAnalyticsSchemaFlagForTests() {
    analyticsSchemaReady = false;
}

const taipeiDateOffset = (daysAgo = 0) => {
    const ms = Date.now() + 8 * 60 * 60 * 1000 - daysAgo * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString().split('T')[0];
};

const cleanLabel = (value, max = 100, fallback = 'Unknown') => {
    const trimmed = String(value ?? '').trim().slice(0, max);
    return trimmed || fallback;
};

export async function recordMcpInitialize(
    db,
    { userId, authType, credentialId, clientName, clientVersion = '', protocolVersion = '', userAgent = '' }
) {
    if (!db || !userId || !authType || !credentialId) return;
    try {
        await ensureMcpAnalyticsSchema(db);
        const name = cleanLabel(clientName, 100, '');
        if (!name) return;
        await db.prepare(`
            INSERT INTO mcp_client_identities (
                auth_type, credential_id, user_id, client_name, client_version, protocol_version, user_agent, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(auth_type, credential_id) DO UPDATE SET
                user_id = excluded.user_id,
                client_name = excluded.client_name,
                client_version = excluded.client_version,
                protocol_version = excluded.protocol_version,
                user_agent = excluded.user_agent,
                last_seen_at = CURRENT_TIMESTAMP
        `)
            .bind(
                authType,
                credentialId,
                userId,
                name,
                String(clientVersion ?? '').trim().slice(0, 50),
                String(protocolVersion ?? '').trim().slice(0, 32),
                String(userAgent ?? '').trim().slice(0, 200)
            )
            .run();
    } catch {
        // Best-effort analytics; never break MCP requests.
    }
}

export async function recordMcpRpc(
    db,
    {
        userId,
        authType,
        credentialId,
        fallbackClientName = 'Unknown',
        explicitClientName = '',
        method,
        toolName = '',
        ok = true,
        upgradeBlocked = false,
        durationMs = 0,
    }
) {
    if (!db || !userId || !authType || !method) return;
    try {
        await ensureMcpAnalyticsSchema(db);
        let resolvedClientName = String(explicitClientName || '').trim().slice(0, 100);
        if (!resolvedClientName && credentialId) {
            const identity = await db.prepare(
                'SELECT client_name FROM mcp_client_identities WHERE auth_type = ? AND credential_id = ?'
            )
                .bind(authType, credentialId)
                .first();
            if (identity?.client_name) resolvedClientName = identity.client_name;
        }
        const clientName = cleanLabel(resolvedClientName || fallbackClientName, 100, 'Unknown');
        const date = taipeiDateOffset(0);
        const safeTool = String(toolName || '').slice(0, 100);
        const okInc = ok ? 1 : 0;
        const errInc = ok ? 0 : 1;
        const upgradeInc = upgradeBlocked ? 1 : 0;
        const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : 0;

        await db.batch([
            db.prepare(`
                INSERT INTO mcp_usage_daily (
                    date, auth_type, client_name, method, tool_name,
                    ok_count, err_count, upgrade_blocked_count, total_duration_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(date, auth_type, client_name, method, tool_name) DO UPDATE SET
                    ok_count = ok_count + excluded.ok_count,
                    err_count = err_count + excluded.err_count,
                    upgrade_blocked_count = upgrade_blocked_count + excluded.upgrade_blocked_count,
                    total_duration_ms = total_duration_ms + excluded.total_duration_ms
            `).bind(date, authType, clientName, method, safeTool, okInc, errInc, upgradeInc, safeDuration),
            db.prepare(`
                INSERT INTO mcp_active_users_daily (date, user_id, auth_type, client_name, call_count)
                VALUES (?, ?, ?, ?, 1)
                ON CONFLICT(date, user_id, auth_type, client_name) DO UPDATE SET
                    call_count = call_count + 1
            `).bind(date, userId, authType, clientName),
        ]);
    } catch {
        // Best-effort analytics; never break MCP requests.
    }
}

// Deletes user-identifiable analytics rows on account deletion while leaving
// anonymized daily counters in mcp_usage_daily intact.
export async function deleteMcpAnalyticsForUser(db, userId) {
    if (!db || !userId) return;
    await ensureMcpAnalyticsSchema(db);
    await db.batch([
        db.prepare('DELETE FROM mcp_active_users_daily WHERE user_id = ?').bind(userId),
        db.prepare('DELETE FROM mcp_client_identities WHERE user_id = ?').bind(userId),
    ]);
}

export async function getMcpStats(db, { days = 30 } = {}) {
    await ensureMcpAnalyticsSchema(db);
    await ensureApiTokensSchema(db);
    await ensureOAuthSchema(db);

    const safeDays = Math.min(Math.max(Math.trunc(Number(days) || 30), 1), 365);
    const today = taipeiDateOffset(0);
    const fromDate = taipeiDateOffset(safeDays - 1);
    const from7d = taipeiDateOffset(6);
    const from30d = taipeiDateOffset(29);

    const [
        overviewRow,
        uniqueUsersRow,
        dauRow,
        wauRow,
        mauRow,
        activePatsRow,
        activeGrantsRow,
        dailyUsageRes,
        dailyUsersRes,
        byToolRes,
        byClientUsageRes,
        byClientUsersRes,
        byAuthUsageRes,
        byAuthUsersRes,
        clientVersionsRes,
    ] = await Promise.all([
        db.prepare(`
            SELECT
                COALESCE(SUM(ok_count + err_count), 0) AS total_calls,
                COALESCE(SUM(ok_count), 0) AS ok_calls,
                COALESCE(SUM(err_count), 0) AS err_calls,
                COALESCE(SUM(upgrade_blocked_count), 0) AS upgrade_blocked,
                COALESCE(SUM(total_duration_ms), 0) AS total_duration_ms
            FROM mcp_usage_daily
            WHERE date >= ?
        `).bind(fromDate).first(),
        db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= ?').bind(fromDate).first(),
        db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date = ?').bind(today).first(),
        db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= ?').bind(from7d).first(),
        db.prepare('SELECT COUNT(DISTINCT user_id) AS c FROM mcp_active_users_daily WHERE date >= ?').bind(from30d).first(),
        db.prepare('SELECT COUNT(*) AS c FROM api_tokens WHERE revoked_at IS NULL').first(),
        db.prepare('SELECT COUNT(*) AS c FROM oauth_grants WHERE revoked_at IS NULL').first(),
        db.prepare(`
            SELECT
                date,
                SUM(ok_count + err_count) AS total_calls,
                SUM(ok_count) AS ok_calls,
                SUM(err_count) AS err_calls,
                SUM(upgrade_blocked_count) AS upgrade_blocked
            FROM mcp_usage_daily
            WHERE date >= ?
            GROUP BY date
            ORDER BY date ASC
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT date, COUNT(DISTINCT user_id) AS active_users
            FROM mcp_active_users_daily
            WHERE date >= ?
            GROUP BY date
            ORDER BY date ASC
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT
                tool_name,
                SUM(ok_count + err_count) AS total_calls,
                SUM(ok_count) AS ok_calls,
                SUM(err_count) AS err_calls,
                SUM(upgrade_blocked_count) AS upgrade_blocked,
                SUM(total_duration_ms) AS total_duration_ms
            FROM mcp_usage_daily
            WHERE date >= ? AND method = 'tools/call' AND tool_name != ''
            GROUP BY tool_name
            ORDER BY total_calls DESC, tool_name ASC
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT
                auth_type,
                client_name,
                SUM(ok_count + err_count) AS total_calls,
                SUM(ok_count) AS ok_calls,
                SUM(err_count) AS err_calls
            FROM mcp_usage_daily
            WHERE date >= ?
            GROUP BY auth_type, client_name
            ORDER BY total_calls DESC, client_name ASC
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT auth_type, client_name, COUNT(DISTINCT user_id) AS unique_users
            FROM mcp_active_users_daily
            WHERE date >= ?
            GROUP BY auth_type, client_name
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT auth_type, SUM(ok_count + err_count) AS calls
            FROM mcp_usage_daily
            WHERE date >= ?
            GROUP BY auth_type
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT auth_type, COUNT(DISTINCT user_id) AS unique_users
            FROM mcp_active_users_daily
            WHERE date >= ?
            GROUP BY auth_type
        `).bind(fromDate).all(),
        db.prepare(`
            SELECT
                client_name,
                client_version,
                protocol_version,
                COUNT(*) AS credentials_count,
                MAX(last_seen_at) AS last_seen_at
            FROM mcp_client_identities
            GROUP BY client_name, client_version, protocol_version
            ORDER BY last_seen_at DESC
            LIMIT 50
        `).all(),
    ]);

    const totalCalls = overviewRow?.total_calls ?? 0;
    const okCalls = overviewRow?.ok_calls ?? 0;
    const errCalls = overviewRow?.err_calls ?? 0;
    const upgradeBlocked = overviewRow?.upgrade_blocked ?? 0;
    const totalDurationMs = overviewRow?.total_duration_ms ?? 0;

    const usersByDate = new Map((dailyUsersRes.results || []).map((r) => [r.date, r.active_users]));
    const daily = (dailyUsageRes.results || []).map((r) => ({
        date: r.date,
        totalCalls: r.total_calls,
        okCalls: r.ok_calls,
        errCalls: r.err_calls,
        upgradeBlocked: r.upgrade_blocked,
        activeUsers: usersByDate.get(r.date) ?? 0,
    }));

    const byTool = (byToolRes.results || []).map((r) => ({
        toolName: r.tool_name,
        totalCalls: r.total_calls,
        okCalls: r.ok_calls,
        errCalls: r.err_calls,
        upgradeBlocked: r.upgrade_blocked,
        avgDurationMs: r.total_calls > 0 ? Math.round(r.total_duration_ms / r.total_calls) : 0,
    }));

    const usersByClient = new Map(
        (byClientUsersRes.results || []).map((r) => [`${r.auth_type}:${r.client_name}`, r.unique_users])
    );
    const byClient = (byClientUsageRes.results || []).map((r) => ({
        authType: r.auth_type,
        clientName: r.client_name,
        totalCalls: r.total_calls,
        okCalls: r.ok_calls,
        errCalls: r.err_calls,
        uniqueUsers: usersByClient.get(`${r.auth_type}:${r.client_name}`) ?? 0,
    }));

    const byAuthType = {
        pat: { calls: 0, uniqueUsers: 0 },
        oauth: { calls: 0, uniqueUsers: 0 },
    };
    for (const r of byAuthUsageRes.results || []) {
        if (byAuthType[r.auth_type]) byAuthType[r.auth_type].calls = r.calls;
    }
    for (const r of byAuthUsersRes.results || []) {
        if (byAuthType[r.auth_type]) byAuthType[r.auth_type].uniqueUsers = r.unique_users;
    }

    const clientVersions = (clientVersionsRes.results || []).map((r) => ({
        clientName: r.client_name,
        clientVersion: r.client_version,
        protocolVersion: r.protocol_version,
        credentialsCount: r.credentials_count,
        lastSeenAt: r.last_seen_at,
    }));

    return {
        range: { days: safeDays, from: fromDate, to: today },
        overview: {
            totalCalls,
            okCalls,
            errCalls,
            upgradeBlocked,
            errorRate: totalCalls > 0 ? Number((errCalls / totalCalls).toFixed(4)) : 0,
            avgDurationMs: totalCalls > 0 ? Math.round(totalDurationMs / totalCalls) : 0,
            uniqueUsers: uniqueUsersRow?.c ?? 0,
            dauToday: dauRow?.c ?? 0,
            wau7d: wauRow?.c ?? 0,
            mau30d: mauRow?.c ?? 0,
            activePats: activePatsRow?.c ?? 0,
            activeOAuthGrants: activeGrantsRow?.c ?? 0,
        },
        daily,
        byTool,
        byClient,
        byAuthType,
        clientVersions,
    };
}
