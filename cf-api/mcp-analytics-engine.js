// ==========================================
// MCP / AI usage analytics via Cloudflare Workers Analytics Engine.
//
// Zero D1 writes, zero HTTP stats endpoints, 90-day retention, queried via
// Cloudflare Analytics Engine SQL API (see scripts/mcp-stats-ae.mjs).
//
// Dataset schema (money_tracker_mcp_usage):
//   index1  : anonymized user hash (16-char SHA-256 hex of secret + userId)
//             -> enables COUNT(DISTINCT index1) for DAU/WAU/MAU without PII
//   blob1   : authType        ('pat' | 'oauth')
//   blob2   : clientName      (e.g. 'Claude', 'Muse', 'PAT Client')
//   blob3   : method          ('initialize' | 'ping' | 'tools/list' | 'tools/call')
//   blob4   : toolName        (tool name for tools/call, '' otherwise)
//   blob5   : status          ('ok' | 'upgrade_blocked' | 'error')
//   blob6   : clientVersion   (from initialize clientInfo.version, '' otherwise)
//   blob7   : protocolVersion (from initialize, '' otherwise)
//   double1 : 1               (event count; sum with _sample_interval)
//   double2 : ok              (1 or 0)
//   double3 : error           (1 or 0)
//   double4 : upgradeBlocked  (1 or 0)
//   double5 : durationMs      (rounded non-negative integer)
// ==========================================

export const MCP_ANALYTICS_DATASET = 'money_tracker_mcp_usage';

const cleanLabel = (value, max = 100, fallback = '') => {
    const trimmed = String(value ?? '').trim().slice(0, max);
    return trimmed || fallback;
};

export async function hashUserId(userId, salt = '') {
    const input = new TextEncoder().encode(`${salt}:${String(userId ?? '')}`);
    const digest = await crypto.subtle.digest('SHA-256', input);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < 8; i += 1) {
        hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}

export async function writeMcpAnalyticsEvent(
    env,
    {
        userId,
        authType,
        clientName = 'Unknown',
        method,
        toolName = '',
        ok = true,
        upgradeBlocked = false,
        durationMs = 0,
        clientVersion = '',
        protocolVersion = '',
    }
) {
    const binding = env?.MCP_ANALYTICS;
    if (!binding || typeof binding.writeDataPoint !== 'function') return;
    if (!userId || !authType || !method) return;

    try {
        const userHash = await hashUserId(userId, env?.JWT_SECRET || '');
        const status = upgradeBlocked ? 'upgrade_blocked' : ok ? 'ok' : 'error';
        const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : 0;

        binding.writeDataPoint({
            indexes: [userHash],
            blobs: [
                cleanLabel(authType, 32, 'unknown'),
                cleanLabel(clientName, 100, 'Unknown'),
                cleanLabel(method, 64, 'unknown'),
                cleanLabel(toolName, 100, ''),
                status,
                cleanLabel(clientVersion, 50, ''),
                cleanLabel(protocolVersion, 32, ''),
            ],
            doubles: [
                1,
                ok ? 1 : 0,
                ok ? 0 : 1,
                upgradeBlocked ? 1 : 0,
                safeDuration,
            ],
        });
    } catch {
        // Best-effort analytics; never break MCP responses.
    }
}
