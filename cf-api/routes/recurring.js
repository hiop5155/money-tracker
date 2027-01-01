import { auth } from '../middleware/auth.js';

export function registerRecurringRoutes(app) {
// ==========================================
// 6. 週期性記帳 (/api/recurring)
// ==========================================
const generateDates = (start, end, freq) => {
    const dates = [];
    let current = new Date(start);
    const endDate = new Date(end);
    if (current > endDate) return dates;
    while (current <= endDate) {
        dates.push(new Date(current));
        if (freq === 'monthly') current.setMonth(current.getMonth() + 1);
        else if (freq === 'yearly') current.setFullYear(current.getFullYear() + 1);
        else break;
    }
    return dates;
};

app.get('/recurring', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const { results } = await c.env.DB.prepare(
            'SELECT * FROM recurring_expenses WHERE user_id = ? ORDER BY created_at DESC'
        ).bind(userId).all();

        const list = (results || []).map((r) => ({
            _id: r.id,
            id: r.id,
            userId: r.user_id,
            title: r.title,
            amount: r.amount,
            category: r.category,
            frequency: r.frequency,
            startDate: r.start_date,
            endDate: r.end_date,
            note: r.note,
            type: r.type,
            createdAt: r.created_at,
        }));
        return c.json(list);
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.post('/recurring', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const { title, amount, category, frequency, startDate, endDate, note } = await c.req.json();
        const id = crypto.randomUUID();

        await c.env.DB.prepare(
            'INSERT INTO recurring_expenses (id, user_id, title, amount, category, frequency, start_date, end_date, note, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(id, userId, title, Number(amount || 0), category, frequency, startDate, endDate, note || '', 'expense').run();

        const dates = generateDates(startDate, endDate, frequency);
        const insertStmt = c.env.DB.prepare(
            'INSERT INTO expenses (id, user_id, date, category, amount, note, recurring_id, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );

        const batch = dates.map((dateObj) =>
            insertStmt.bind(
                crypto.randomUUID(),
                userId,
                dateObj.toISOString().split('T')[0],
                category,
                Number(amount || 0),
                `(固定) ${note || title}`,
                id,
                'expense'
            )
        );

        if (batch.length > 0) {
            await c.env.DB.batch(batch);
        }

        return c.json({
            _id: id,
            id,
            userId,
            title,
            amount: Number(amount || 0),
            category,
            frequency,
            startDate,
            endDate,
            note,
        });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.put('/recurring/:id', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const id = c.req.param('id');
        const { title, amount, category, frequency, startDate, endDate, note } = await c.req.json();

        await c.env.DB.prepare(
            'UPDATE recurring_expenses SET title = ?, amount = ?, category = ?, frequency = ?, start_date = ?, end_date = ?, note = ? WHERE id = ? AND user_id = ?'
        ).bind(title, Number(amount || 0), category, frequency, startDate, endDate, note || '', id, userId).run();

        // 刪除未來的關聯交易
        const now = new Date();
        const localDate = new Date(now.getTime() + 8 * 60 * 60 * 1000);
        const todayStr = localDate.toISOString().split('T')[0];

        await c.env.DB.prepare(
            'DELETE FROM expenses WHERE recurring_id = ? AND user_id = ? AND date > ?'
        ).bind(id, userId, todayStr).run();

        // 重新生成未來交易
        const dates = generateDates(startDate, endDate, frequency).filter((d) => d.toISOString().split('T')[0] > todayStr);
        const insertStmt = c.env.DB.prepare(
            'INSERT INTO expenses (id, user_id, date, category, amount, note, recurring_id, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );

        const batch = dates.map((dateObj) =>
            insertStmt.bind(
                crypto.randomUUID(),
                userId,
                dateObj.toISOString().split('T')[0],
                category,
                Number(amount || 0),
                `(固定) ${note || title}`,
                id,
                'expense'
            )
        );

        if (batch.length > 0) {
            await c.env.DB.batch(batch);
        }

        return c.json({ _id: id, id, userId, title, amount, category, frequency, startDate, endDate, note, code: 'RECURRING_CREATED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

app.delete('/recurring/:id', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const id = c.req.param('id');

        await c.env.DB.prepare('DELETE FROM recurring_expenses WHERE id = ? AND user_id = ?').bind(id, userId).run();

        const now = new Date();
        const localDate = new Date(now.getTime() + 8 * 60 * 60 * 1000);
        const todayStr = localDate.toISOString().split('T')[0];

        await c.env.DB.prepare(
            'DELETE FROM expenses WHERE recurring_id = ? AND user_id = ? AND date > ?'
        ).bind(id, userId, todayStr).run();

        return c.json({ success: true, code: 'RECURRING_DELETED' });
    } catch (err) {
        return c.json({ error: err.message }, 500);
    }
});

}
