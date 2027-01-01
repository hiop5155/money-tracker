import { jwtAuth, ensureUserProStatus, checkUserIsPro } from '../middleware/auth.js';

export function registerPaymentRoutes(app) {
// ==========================================
// 9. Helio Web3 (USDT) 金流模組
// ==========================================

// 輔助函式：確保 D1 具有付費方案相關欄位與 orders 表
async function ensurePaymentSchema(db) {
    try {
        await db.prepare('ALTER TABLE users ADD COLUMN plan_type TEXT DEFAULT "free"').run();
    } catch {}
    try {
        await db.prepare('ALTER TABLE users ADD COLUMN plan_expires_at TIMESTAMP NULL').run();
    } catch {}
    try {
        await db.prepare('ALTER TABLE users ADD COLUMN helio_customer_id TEXT NULL').run();
    } catch {}
    try {
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                user_id TEXT,
                order_type TEXT,
                amount REAL,
                currency TEXT DEFAULT 'USDT',
                status TEXT DEFAULT 'completed',
                helio_transaction_id TEXT,
                customer_email TEXT,
                customer_wallet TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `).run();
    } catch {}
}

// 9.1 查詢用戶當前付費狀態 (/api/payment/status)
app.get('/payment/status', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const userEmail = c.get('userEmail');
        const db = c.env.DB;
        await ensurePaymentSchema(db);
        await ensureUserProStatus(db, c.env, userId, userEmail);

        let user = await db.prepare('SELECT id, email, plan_type, plan_expires_at, helio_customer_id FROM users WHERE id = ?').bind(userId).first();
        let planType = user?.plan_type || 'free';
        let planExpiresAt = user?.plan_expires_at || null;

        // 若非終身會員且有設定過期時間，檢查是否已過期
        if (planType !== 'pro_lifetime' && planType !== 'lifetime' && planExpiresAt) {
            if (new Date(planExpiresAt) <= new Date()) {
                planType = 'free';
                planExpiresAt = null;
                await db.prepare('UPDATE users SET plan_type = "free", plan_expires_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(userId).run();
                user = { ...user, plan_type: 'free', plan_expires_at: null };
            }
        }

        const isPro = checkUserIsPro(user);

        return c.json({
            userId,
            email: user?.email || userEmail,
            isPro,
            planType: isPro ? planType : 'free',
            planExpiresAt,
            isAutoRenewing: Boolean(user?.helio_customer_id),
            code: 'PAYMENT_STATUS_SUCCESS',
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// 9.1.1 測試模式：模擬切換方案狀態 (/api/payment/simulate-upgrade)
app.post('/payment/simulate-upgrade', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const body = await c.req.json().catch(() => ({}));
        const planType = body.planType || 'pro_monthly';
        const db = c.env.DB;
        await ensurePaymentSchema(db);

        let expiresAt = null;
        let helioId = null;
        if (planType === 'pro_monthly') {
            const nextMonth = new Date();
            nextMonth.setDate(nextMonth.getDate() + 32);
            expiresAt = nextMonth.toISOString();
            helioId = 'sub_simulated_active';
        } else if (planType === 'pro_yearly') {
            const nextYear = new Date();
            nextYear.setDate(nextYear.getDate() + 370);
            expiresAt = nextYear.toISOString();
            helioId = 'sub_simulated_active';
        } else if (planType === 'pro_lifetime' || planType === 'free') {
            expiresAt = null;
            helioId = null;
        }

        await db.prepare(
            'UPDATE users SET plan_type = ?, plan_expires_at = ?, helio_customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
        ).bind(planType, expiresAt, helioId, userId).run();

        return c.json({
            success: true,
            isPro: planType !== 'free',
            planType,
            planExpiresAt: expiresAt,
            message: planType === 'free' ? '已重設為免費版' : `已模擬解鎖 ${planType} 專業版方案`,
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// 9.1.2 取消訂閱 (/api/payment/cancel - 聯動金流模組與資料庫)
app.post('/payment/cancel', jwtAuth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;
        await ensurePaymentSchema(db);

        // 1. 查詢用戶資訊與金流客戶標識 (helio_customer_id)
        const user = await db.prepare('SELECT id, email, plan_type, plan_expires_at, helio_customer_id FROM users WHERE id = ?').bind(userId).first();
        if (!user) return c.json({ error: '找不到用戶', code: 'USER_NOT_FOUND' }, 404);

        // 2. 聯動金流模組：呼叫 Helio API 終止定期扣款 (若環境變數配置了 HELIO_API_KEY)
        let helioCancelled = false;
        const helioApiKey = c.env.HELIO_API_KEY;
        if (helioApiKey && user.helio_customer_id) {
            try {
                const helioRes = await fetch(`https://api.helio.co/v1/subscriptions/${encodeURIComponent(user.helio_customer_id)}/cancel`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${helioApiKey}`,
                        'Content-Type': 'application/json',
                    },
                });
                if (helioRes.ok) {
                    helioCancelled = true;
                } else {
                    console.warn('Helio API cancel returned non-200:', await helioRes.text());
                }
            } catch (helioErr) {
                console.error('Failed to notify Helio payment provider:', helioErr);
            }
        }

        // 3. 聯動 orders 訂單表：將該用戶當前生效的訂單狀態更新為 cancelled
        await db.prepare(
            'UPDATE orders SET status = "cancelled" WHERE user_id = ? AND status = "completed"'
        ).bind(userId).run();

        // 4. 更新用戶資料表：終止定期扣款（清空 helio_customer_id），但【嚴格保留到期日 plan_expires_at】
        const expiresAt = user.plan_expires_at;
        const isStillValid = expiresAt ? new Date(expiresAt) > new Date() : false;
        const isLifetime = user.plan_type === 'pro_lifetime' || user.plan_type === 'lifetime';
        const isPro = isLifetime || isStillValid;
        const newPlanType = isPro ? user.plan_type : 'free';

        if (!isPro) {
            await db.prepare(
                'UPDATE users SET plan_type = "free", plan_expires_at = NULL, helio_customer_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
            ).bind(userId).run();
        } else {
            await db.prepare(
                'UPDATE users SET helio_customer_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
            ).bind(userId).run();
        }

        return c.json({
            success: true,
            isPro,
            planType: newPlanType,
            planExpiresAt: isPro ? expiresAt : null,
            isAutoRenewing: false,
            helioCancelled,
            code: isStillValid ? 'AUTO_RENEW_CANCELLED' : 'SUBSCRIPTION_CANCELLED',
            message: isStillValid
                ? '已成功終止下期自動扣款，您的專業版權限將持續有效至到期日。'
                : '已成功取消訂閱，金流定期扣款已終止，方案已重設為免費版。',
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// 9.2 Helio 官方 Webhook 監聽器 (/api/payment/helio/webhook)
app.post('/payment/helio/webhook', async (c) => {
    try {
        const db = c.env.DB;
        await ensurePaymentSchema(db);

        // 1. 簽章安全驗證 (若環境變數有配置 HELIO_WEBHOOK_SECRET)
        const secret = c.env.HELIO_WEBHOOK_SECRET;
        if (secret) {
            const authHeader = c.req.header('Authorization') || c.req.header('helio-signature') || '';
            const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
            if (bearerToken !== secret && authHeader !== secret) {
                return c.json({ error: 'Invalid webhook signature', code: 'INVALID_WEBHOOK_SIGNATURE' }, 401);
            }
        }

        // 2. 解析 Helio Webhook Payload
        const payload = await c.req.json();
        const event = payload.event || payload.type || 'PAYMENT_COMPLETED';

        // 交易資料與客戶資訊萃取
        const transaction = payload.transaction || payload.data || payload;
        const customer = transaction.customer || payload.customer || {};
        const customMeta = transaction.customMeta || payload.customMeta || payload.meta || {};

        const targetUserId = customMeta.userId || customMeta.id;
        const targetEmail = (customer.email || customMeta.email || '').toLowerCase().trim();
        const customerWallet = customer.walletAddress || transaction.senderWallet || '';
        const amount = Number(transaction.amount || transaction.price || 0);
        const currency = transaction.currency || 'USDT';
        const txId = transaction.id || transaction.txId || crypto.randomUUID();

        // 若為金流端之取消訂閱事件
        if (event.includes('CANCEL') || event.includes('TERMINAT') || event === 'SUBSCRIPTION_CANCELLED') {
            await db.prepare(
                'UPDATE users SET plan_type = "free", plan_expires_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? OR lower(email) = ?'
            ).bind(targetUserId || '', targetEmail || '').run();
            await db.prepare(
                'UPDATE orders SET status = "cancelled" WHERE (user_id = ? OR lower(customer_email) = ?) AND status = "completed"'
            ).bind(targetUserId || '', targetEmail || '').run();
            return c.json({ success: true, code: 'WEBHOOK_PROCESSED', message: 'Subscription cancellation processed' });
        }

        // 判斷購買型別：月訂閱 (60) / 年訂閱 (600) / 買斷 (1200)
        const selectedPlan = customMeta.plan || '';
        let planType = 'pro_monthly';
        let expiresAt = null;

        if (selectedPlan === 'yearly' || event.includes('YEARLY')) {
            planType = 'pro_yearly';
            const nextYear = new Date();
            nextYear.setDate(nextYear.getDate() + 370);
            expiresAt = nextYear.toISOString();
        } else if (selectedPlan === 'lifetime' || event.includes('LIFETIME')) {
            planType = 'pro_lifetime';
            expiresAt = null;
        } else {
            planType = 'pro_monthly';
            const nextMonth = new Date();
            nextMonth.setDate(nextMonth.getDate() + 32);
            expiresAt = nextMonth.toISOString();
        }

        // 3. 更新用戶資料表
        let updatedUser = null;
        if (targetUserId) {
            updatedUser = await db.prepare(
                'UPDATE users SET plan_type = ?, plan_expires_at = ?, helio_customer_id = COALESCE(?, helio_customer_id), updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING id'
            ).bind(planType, expiresAt, customerWallet, targetUserId).first();
        }

        // 若無 userId 則依據 email 比對
        if (!updatedUser && targetEmail) {
            updatedUser = await db.prepare(
                'UPDATE users SET plan_type = ?, plan_expires_at = ?, helio_customer_id = COALESCE(?, helio_customer_id), updated_at = CURRENT_TIMESTAMP WHERE email = ? RETURNING id'
            ).bind(planType, expiresAt, customerWallet, targetEmail).first();
        }

        // 4. 寫入訂單流水記錄
        await db.prepare(
            'INSERT INTO orders (id, user_id, order_type, amount, currency, status, helio_transaction_id, customer_email, customer_wallet) VALUES (?, ?, ?, ?, ?, "completed", ?, ?, ?)'
        ).bind(crypto.randomUUID(), updatedUser?.id || targetUserId || 'unknown', planType, amount, currency, txId, targetEmail, customerWallet).run();

        return c.json({
            success: true,
            code: 'WEBHOOK_PROCESSED',
            message: `Helio payment processed successfully`,
            planType,
        });
    } catch (err) {
        return c.json({ error: 'Webhook processing failed: ' + err.message, code: 'WEBHOOK_FAILED' }, 500);
    }
});

}
