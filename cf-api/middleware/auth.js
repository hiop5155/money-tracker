import { verify } from 'hono/jwt';

// ==========================================
// Auth middleware
// - auth: accepts the login JWT or a personal API token (PAT, mt_pat_ prefix)
// - jwtAuth: login JWT only (token management, account deletion, payment, etc.)
// Fails closed when JWT_SECRET is unset; never uses a hard-coded fallback secret.
// ==========================================
export const PAT_PREFIX = 'mt_pat_';
export const JWT_EXPIRATION_SECONDS = 30 * 24 * 60 * 60; // 30 days

export const sha256Hex = async (text) => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

// Ensures the api_tokens table exists (lazy creation, same pattern as ensurePaymentSchema).
// The module-level flag skips the DDL on later requests in the same isolate.
let apiTokensSchemaReady = false;
export async function ensureApiTokensSchema(db) {
    if (apiTokensSchemaReady) return;
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS api_tokens (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            prefix TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_used_at TIMESTAMP NULL,
            revoked_at TIMESTAMP NULL
        )
    `).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id)').run();
    apiTokensSchemaReady = true;
}

// Verifies a login JWT (Google sign-in credential). Exported for the OAuth
// consent flow, which must accept the login credential only.
export const verifyLoginJwtToken = async (env, token) => {
    const secret = env?.JWT_SECRET;
    if (!secret) return { error: 'misconfigured' };
    try {
        const payload = await verify(token, secret, 'HS256');
        return { payload };
    } catch {
        return { error: 'invalid' };
    }
};

// Verifies a personal API token against api_tokens. Returns
// { userId, email } or null when invalid/revoked. Shared by the REST auth
// middleware and the MCP endpoint so PAT rules stay in one place.
export async function verifyPatToken(db, token) {
    await ensureApiTokensSchema(db);
    const tokenHash = await sha256Hex(token);
    const row = await db.prepare(
        'SELECT t.id, t.user_id, t.name, t.revoked_at, u.email FROM api_tokens t INNER JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?'
    ).bind(tokenHash).first();
    if (!row || row.revoked_at) return null;
    try {
        await db.prepare('UPDATE api_tokens SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?').bind(row.id).run();
    } catch {}
    return { userId: row.user_id, email: row.email || null, tokenId: row.id, tokenName: row.name || '' };
}

// Test hook: module-level schema flags are per-isolate in production; tests
// create a fresh in-memory DB per case and need the DDL to run again.
export function __resetApiTokensSchemaFlagForTests() {
    apiTokensSchemaReady = false;
}

// First-connect setup wizard flag: users.needs_setup is 1 for accounts created
// after this column exists and 0 for everyone else. The agent runs the wizard
// when the flag is 1 and clears it via the MCP complete_setup tool. It is a
// stored flag, never inferred from categories/budget/entry counts (new
// accounts get default categories and a default budget, so inference would
// skip the wizard). Existing rows get DEFAULT 0 when the column is added, so
// current users are not re-wizarded.
let userSetupSchemaReady = false;
export async function ensureUserSetupSchema(db) {
    if (userSetupSchemaReady) return;
    const { results } = await db.prepare('PRAGMA table_info(users)').all();
    if (!(results || []).some((col) => col.name === 'needs_setup')) {
        await db.prepare('ALTER TABLE users ADD COLUMN needs_setup INTEGER NOT NULL DEFAULT 0').run();
    }
    userSetupSchemaReady = true;
}

export function __resetUserSetupSchemaFlagForTests() {
    userSetupSchemaReady = false;
}

const makeAuth = ({ allowPat }) => async (c, next) => {
    const authHeader = c.req.header('Authorization');
    if (!authHeader) return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);

    const token = authHeader.replace(/^Bearer\s+/i, '').trim();

    if (token.startsWith(PAT_PREFIX)) {
        if (!allowPat) {
            return c.json({ error: 'This operation accepts the login credential only, not an API token', code: 'PAT_NOT_ALLOWED' }, 403);
        }
        try {
            const verified = await verifyPatToken(c.env.DB, token);
            if (!verified) {
                return c.json({ error: 'Token is invalid or has been revoked', code: 'INVALID_TOKEN' }, 401);
            }
            c.set('userId', verified.userId);
            c.set('userEmail', verified.email);
            c.set('authType', 'pat');
        } catch (err) {
            return c.json({ error: 'Token verification failed', code: 'TOKEN_VERIFICATION_FAILED' }, 500);
        }
        await next();
        return;
    }

    const { payload, error } = await verifyLoginJwtToken(c.env, token);
    if (error === 'misconfigured') {
        return c.json({ error: 'JWT_SECRET is not configured on the server', code: 'SERVER_MISCONFIGURED' }, 500);
    }
    if (error || !payload) {
        return c.json({ error: 'Token is invalid or expired', code: 'INVALID_TOKEN' }, 401);
    }

    c.set('userId', payload.id || payload.userId);
    c.set('userEmail', payload.email);
    c.set('authType', 'jwt');
    await next();
};

export const auth = makeAuth({ allowPat: true });
export const jwtAuth = makeAuth({ allowPat: false });

// ==========================================
// 會員方案與付費身份同步輔助函式
// 說明：絕不於程式碼中寫死任何特定用戶 Email，避免抓包洩漏。
// 僅從 Cloudflare 環境變數 PRO_ADMIN_EMAILS 同步資料庫記錄為合法付費會員。
// ==========================================
export const isAdminEmail = (env, email) => {
    const adminEmails = (env?.PRO_ADMIN_EMAILS || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
    if (!adminEmails.length) return false;
    const userEmail = (email || '').toLowerCase().trim();
    return Boolean(userEmail && adminEmails.includes(userEmail));
};

export const ensureUserProStatus = async (db, env, userId, email) => {
    if (!db || !userId) return;
    if (isAdminEmail(env, email)) {
        try {
            await db.prepare(
                'UPDATE users SET plan_type = "pro_lifetime", plan_expires_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND (plan_type IS NULL OR plan_type != "pro_lifetime")'
            ).bind(userId).run();
        } catch (e) {
            console.error('ensureUserProStatus error:', e);
        }
    }
};

export const checkUserIsPro = (user) => {
    if (!user) return false;
    const planType = user.plan_type || 'free';
    if (planType === 'pro_lifetime' || planType === 'lifetime') return true;
    if (user.plan_expires_at) {
        return new Date(user.plan_expires_at) > new Date();
    }
    if (planType === 'pro' || planType.startsWith('pro_')) {
        return true;
    }
    return false;
};

