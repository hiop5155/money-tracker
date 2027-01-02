import { sign } from 'hono/jwt';
import {
    PAT_PREFIX,
    JWT_EXPIRATION_SECONDS,
    sha256Hex,
    ensureApiTokensSchema,
    ensureUserSetupSchema,
    jwtAuth,
    ensureUserProStatus,
} from '../middleware/auth.js';
import { deleteOAuthDataForUser } from '../oauth.js';
import { deleteMcpAnalyticsForUser } from '../mcp-analytics.js';

export function registerAuthRoutes(app) {
// ==========================================
// 1. Google OAuth 登入 & 舊帳號自動綁定
// ==========================================
app.post('/auth/google', async (c) => {
    try {
        if (!c.env.JWT_SECRET) {
            return c.json({ error: 'JWT_SECRET is not configured on the server', code: 'SERVER_MISCONFIGURED' }, 500);
        }
        const { credential } = await c.req.json();
        if (!credential) return c.json({ error: '缺少 Google 憑證', code: 'MISSING_CREDENTIAL' }, 400);

        const resp = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${credential}`);
        if (!resp.ok) return c.json({ error: 'Google 驗證無效', code: 'INVALID_GOOGLE_AUTH' }, 400);
        const gUser = await resp.json();

        const db = c.env.DB;
        const email = (gUser.email || '').toLowerCase().trim();
        const googleId = gUser.sub;
        const name = gUser.name || email.split('@')[0];
        const avatar = gUser.picture || '';

        // 先檢查 email 或 google_id 是否已有用戶
        const existing = await db.prepare('SELECT * FROM users WHERE email = ? OR google_id = ?').bind(email, googleId).first();

        let userId;
        if (existing) {
            userId = existing.id;
            await db.prepare(
                'UPDATE users SET google_id = ?, name = COALESCE(NULLIF(?, ""), name), avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
            ).bind(googleId, name, avatar, userId).run();
        } else {
            userId = crypto.randomUUID();
            await ensureUserSetupSchema(db);
            await db.prepare(
                'INSERT INTO users (id, google_id, email, name, avatar_url, needs_setup) VALUES (?, ?, ?, ?, ?, 1)'
            ).bind(userId, googleId, email, name, avatar).run();
        }

        // 若為伺服器環境變數指定之特權帳號，確保 D1 資料庫紀錄為合法 pro_lifetime
        await ensureUserProStatus(db, c.env, userId, email);

        const secret = c.env.JWT_SECRET;
        const now = Math.floor(Date.now() / 1000);
        const token = await sign({ id: userId, email, iat: now, exp: now + JWT_EXPIRATION_SECONDS }, secret, 'HS256');
        return c.json({ token, email, name, avatar, code: 'LOGIN_SUCCESS' });
    } catch (err) {
        return c.json({ error: '登入失敗: ' + err.message, code: 'LOGIN_FAILED' }, 500);
    }
});

// ==========================================
// 1.1 刪除帳號 (/api/auth/delete)
// ==========================================
app.on(['PUT', 'DELETE'], '/auth/delete', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;
        await ensureApiTokensSchema(db);
        await deleteOAuthDataForUser(db, userId);
        await deleteMcpAnalyticsForUser(db, userId);

        // Atomically delete all of the user's expenses, categories, budgets, recurring rules, API tokens, and the account itself
        await db.batch([
            db.prepare('DELETE FROM api_tokens WHERE user_id = ?').bind(userId),
            db.prepare('DELETE FROM expenses WHERE user_id = ?').bind(userId),
            db.prepare('DELETE FROM categories WHERE user_id = ?').bind(userId),
            db.prepare('DELETE FROM budgets WHERE user_id = ?').bind(userId),
            db.prepare('DELETE FROM recurring_expenses WHERE user_id = ?').bind(userId),
            db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
        ]);

        return c.json({ success: true, code: 'ACCOUNT_DELETED', message: '帳號及所有關聯資料已徹底刪除' });
    } catch (err) {
        return c.json({ error: '刪除帳號失敗: ' + err.message, code: 'ACCOUNT_DELETE_FAILED' }, 500);
    }
});

// ==========================================
// 1.2 Personal API token management (/api/api-tokens)
// Login JWT only; the plaintext is returned once at creation and only its SHA-256 hash is stored.
// ==========================================
const MAX_ACTIVE_API_TOKENS = 10;

app.post('/api-tokens', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;
        await ensureApiTokensSchema(db);

        const body = await c.req.json().catch(() => ({}));
        const name = String(body.name || 'API Token').trim().slice(0, 100) || 'API Token';

        const active = await db.prepare(
            'SELECT COUNT(*) AS count FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL'
        ).bind(userId).first();
        if ((active?.count || 0) >= MAX_ACTIVE_API_TOKENS) {
            return c.json({ error: `At most ${MAX_ACTIVE_API_TOKENS} active tokens are allowed; revoke an existing one first`, code: 'API_TOKEN_LIMIT' }, 400);
        }

        const randomBytes = crypto.getRandomValues(new Uint8Array(32));
        const randomPart = btoa(String.fromCharCode(...randomBytes))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
        const token = PAT_PREFIX + randomPart;
        const id = crypto.randomUUID();
        const prefix = token.slice(0, 14);

        await db.prepare(
            'INSERT INTO api_tokens (id, user_id, name, token_hash, prefix) VALUES (?, ?, ?, ?, ?)'
        ).bind(id, userId, name, await sha256Hex(token), prefix).run();

        const created = await db.prepare(
            'SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens WHERE id = ?'
        ).bind(id).first();

        return c.json({ ...created, token, code: 'API_TOKEN_CREATED' }, 201);
    } catch (err) {
        return c.json({ error: 'Failed to create API token: ' + err.message, code: 'API_TOKEN_CREATE_FAILED' }, 500);
    }
});

app.get('/api-tokens', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;
        await ensureApiTokensSchema(db);

        const { results } = await db.prepare(
            'SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC'
        ).bind(userId).all();

        return c.json({ tokens: results || [], code: 'API_TOKENS_LISTED' });
    } catch (err) {
        return c.json({ error: 'Failed to list API tokens: ' + err.message, code: 'API_TOKEN_LIST_FAILED' }, 500);
    }
});

app.delete('/api-tokens/:id', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;
        await ensureApiTokensSchema(db);

        const result = await db.prepare(
            'UPDATE api_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND revoked_at IS NULL'
        ).bind(c.req.param('id'), userId).run();

        if (!result.meta?.changes) {
            return c.json({ error: 'Token not found or already revoked', code: 'API_TOKEN_NOT_FOUND' }, 404);
        }
        return c.json({ success: true, code: 'API_TOKEN_REVOKED', message: 'API token revoked' });
    } catch (err) {
        return c.json({ error: 'Failed to revoke API token: ' + err.message, code: 'API_TOKEN_REVOKE_FAILED' }, 500);
    }
});

}
