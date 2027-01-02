-- =========================================================
-- 0002_mcp_analytics.sql
-- Lightweight daily MCP / AI client usage analytics tables
-- Zero ledger PII stored in daily aggregates; user-linked
-- tables are cleaned up on account deletion.
-- =========================================================

-- 1. Daily aggregated MCP RPC & tool counters (anonymized)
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
);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_daily_date ON mcp_usage_daily(date);

-- 2. Daily active AI users (for exact DAU / WAU / MAU & per-client user counts)
CREATE TABLE IF NOT EXISTS mcp_active_users_daily (
    date TEXT NOT NULL,
    user_id TEXT NOT NULL,
    auth_type TEXT NOT NULL,
    client_name TEXT NOT NULL,
    call_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date, user_id, auth_type, client_name)
);
CREATE INDEX IF NOT EXISTS idx_mcp_active_users_date ON mcp_active_users_daily(date);
CREATE INDEX IF NOT EXISTS idx_mcp_active_users_user ON mcp_active_users_daily(user_id);

-- 3. Latest MCP initialize clientInfo per credential (PAT token id or OAuth grant id)
-- Lets stateless tools/call requests attribute to the real AI client name/version.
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
);
CREATE INDEX IF NOT EXISTS idx_mcp_client_identities_user ON mcp_client_identities(user_id);
