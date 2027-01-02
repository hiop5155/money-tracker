import { auth, ensureUserProStatus } from '../middleware/auth.js';
import { budgetPairError, categoryLimitPairError } from '../budget-validation.js';

export function registerLedgerRoutes(app) {
// ==========================================
// 2. 主資料獲取 (/api/data)
// ==========================================
app.get('/data', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;

        // 1. 取得記帳記錄
        const { results: rawExpenses } = await db.prepare(
            'SELECT * FROM expenses WHERE user_id = ? ORDER BY date DESC, created_at DESC'
        ).bind(userId).all();

        const expenses = (rawExpenses || []).map((e) => ({
            id: e.id,
            _id: e.id,
            userId: e.user_id,
            date: e.date,
            category: e.category,
            amount: e.amount,
            type: e.type || 'expense',
            note: e.note || '',
            recurringId: e.recurring_id,
            createdAt: e.created_at,
        }));

        // 2. 取得分類
        const { results: rawCategories } = await db.prepare(
            'SELECT name FROM categories WHERE user_id = ?'
        ).bind(userId).all();

        let categoryList = (rawCategories || []).map((r) => r.name);
        if (categoryList.length === 0) {
            const defaults = ['早餐', '午餐', '晚餐', '飲料', '日用品', '娛樂', '稅金', '保險', '薪水', '交通'];
            const stmt = db.prepare('INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)');
            await db.batch(defaults.map((name) => stmt.bind(crypto.randomUUID(), userId, name)));
            categoryList = defaults;
        }

        // 3. 取得預算設定
        const budgetRow = await db.prepare('SELECT * FROM budgets WHERE user_id = ?').bind(userId).first();
        let budget;
        if (!budgetRow) {
            const defaultId = crypto.randomUUID();
            await db.prepare(
                'INSERT INTO budgets (id, user_id, monthly, yearly, category_limits) VALUES (?, ?, 10000, 120000, "[]")'
            ).bind(defaultId, userId).run();
            budget = { id: defaultId, userId, monthly: 10000, yearly: 120000, categoryLimits: [] };
        } else {
            let limits = [];
            try {
                limits = JSON.parse(budgetRow.category_limits || '[]');
            } catch {}
            budget = {
                id: budgetRow.id,
                userId: budgetRow.user_id,
                monthly: budgetRow.monthly,
                yearly: budgetRow.yearly,
                categoryLimits: limits,
            };
        }

        // 4. 取得用戶方案權限狀態
        let userPlan = 'free';
        let planExpiresAt = null;
        const userEmail = c.get('userEmail');
        try {
            await ensureUserProStatus(db, c.env, userId, userEmail);
            const userRow = await db.prepare('SELECT id, email, plan_type, plan_expires_at FROM users WHERE id = ?').bind(userId).first();
            userPlan = userRow?.plan_type || 'free';
            planExpiresAt = userRow?.plan_expires_at || null;

            // 檢查是否已過期 (非終身會員且有設定過期時間者)
            if (userPlan !== 'pro_lifetime' && userPlan !== 'lifetime' && planExpiresAt) {
                if (new Date(planExpiresAt) <= new Date()) {
                    userPlan = 'free';
                    planExpiresAt = null;
                    await db.prepare('UPDATE users SET plan_type = "free", plan_expires_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(userId).run();
                }
            }
        } catch {
            userPlan = 'free';
        }

        return c.json({ expenses, categories: categoryList, budget, userPlan, planExpiresAt });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// ==========================================
// 3. 記帳 CRUD (/api/expenses)
// ==========================================
app.post('/expenses', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const body = await c.req.json();
        const id = crypto.randomUUID();
        const { category, amount, note, date, type, recurringId } = body;

        await c.env.DB.prepare(
            'INSERT INTO expenses (id, user_id, date, category, amount, type, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(id, userId, date, category, Number(amount || 0), type || 'expense', note || '', recurringId || null).run();

        return c.json({
            id,
            _id: id,
            userId,
            date,
            category,
            amount: Number(amount || 0),
            type: type || 'expense',
            note: note || '',
            recurringId: recurringId || null,
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.delete('/expenses/:id', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const id = c.req.param('id');
        await c.env.DB.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').bind(id, userId).run();
        return c.json({ success: true, code: 'EXPENSE_DELETED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.put('/expenses/:id', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const id = c.req.param('id');
        const { category, amount, note, date, type } = await c.req.json();

        await c.env.DB.prepare(
            'UPDATE expenses SET category = ?, amount = ?, note = ?, date = ?, type = ? WHERE id = ? AND user_id = ?'
        ).bind(category, Number(amount || 0), note || '', date, type || 'expense', id, userId).run();

        return c.json({
            id,
            _id: id,
            userId,
            category,
            amount: Number(amount || 0),
            note: note || '',
            date,
            type: type || 'expense',
            code: 'EXPENSE_UPDATED',
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// ==========================================
// 4. 分類管理 (/api/categories)
// ==========================================
app.post('/categories', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const { name } = await c.req.json();
        const id = crypto.randomUUID();
        await c.env.DB.prepare('INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)').bind(id, userId, name).run();
        return c.json({ success: true, code: 'CATEGORY_CREATED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.delete('/categories/:name', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const name = decodeURIComponent(c.req.param('name'));
        await c.env.DB.prepare('DELETE FROM categories WHERE name = ? AND user_id = ?').bind(name, userId).run();
        return c.json({ success: true, code: 'CATEGORY_DELETED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

// ==========================================
// 5. 預算設定 (/api/budget)
// ==========================================
app.put('/budget', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const { monthly, yearly, categoryLimits } = await c.req.json();
        if (categoryLimits !== undefined && !Array.isArray(categoryLimits)) {
            return c.json({ error: 'categoryLimits must be an array', code: 'INVALID_CATEGORY_LIMITS' }, 400);
        }
        const pairError = budgetPairError(Number(monthly || 0), Number(yearly || 0));
        if (pairError) return c.json({ error: pairError, code: 'BUDGET_YEARLY_TOO_LOW' }, 400);
        for (const limit of categoryLimits || []) {
            const limitError = categoryLimitPairError({
                name: limit?.name,
                monthly: Number(limit?.monthly || 0),
                yearly: Number(limit?.yearly || 0),
            });
            if (limitError) return c.json({ error: limitError, code: 'BUDGET_YEARLY_TOO_LOW' }, 400);
        }
        const id = crypto.randomUUID();
        const limitsJson = JSON.stringify(categoryLimits || []);

        await c.env.DB.prepare(`
            INSERT INTO budgets (id, user_id, monthly, yearly, category_limits)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                monthly = excluded.monthly,
                yearly = excluded.yearly,
                category_limits = excluded.category_limits
        `).bind(id, userId, Number(monthly || 0), Number(yearly || 0), limitsJson).run();

        return c.json({ userId, monthly, yearly, categoryLimits, code: 'BUDGET_UPDATED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

}
