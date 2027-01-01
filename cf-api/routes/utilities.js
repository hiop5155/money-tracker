import { auth, checkUserIsPro } from '../middleware/auth.js';

export function registerUtilityRoutes(app) {
// ==========================================
// 7. 股票報價 (/api/stocks/price/:ticker)
// ==========================================
const SUFFIX_OVERRIDES = {
    '00937B': '.TWO',
    '00675L': '.TW',
    '00929': '.TW',
};

app.get('/stocks/price/:ticker', async (c) => {
    try {
        const cleanTicker = c.req.param('ticker').trim().toUpperCase();
        let suffix = '.TW';
        if (SUFFIX_OVERRIDES[cleanTicker]) {
            suffix = SUFFIX_OVERRIDES[cleanTicker];
        } else if (/^[A-Z]+$/.test(cleanTicker)) {
            suffix = '';
        }
        const yahooSymbol = cleanTicker + suffix;
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1d&range=1d`;

        const resp = await fetch(url, {
            headers: {
                'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            },
        });

        if (!resp.ok) {
            return c.json({ error: `Yahoo Finance API error: ${resp.status}` }, resp.status);
        }

        const data = await resp.json();
        const result = data?.chart?.result?.[0];
        const price = result?.meta?.regularMarketPrice;

        if (price && price > 0) {
            return c.json({
                ticker: yahooSymbol,
                price: parseFloat(price.toFixed(2)),
                isEstimate: false,
                source: 'yahoo_finance',
                timestamp: new Date().toISOString(),
            });
        }

        return c.json({ error: 'Stock price not found', ticker: yahooSymbol }, 404);
    } catch (err) {
        return c.json({ error: 'Failed to fetch stock price', message: err.message }, 500);
    }
});

// ==========================================
// 8. CSV 匯入 (/api/import/csv)
// ==========================================
app.post('/import/csv', auth, async (c) => {
    try {
        const userId = c.get('userId');
        const db = c.env.DB;

        // 驗證 Pro 會員權限
        try {
            const user = await db.prepare('SELECT plan_type, plan_expires_at FROM users WHERE id = ?').bind(userId).first();
            const isPro = checkUserIsPro(user);
            if (!isPro) {
                return c.json({ error: 'UPGRADE_REQUIRED', code: 'UPGRADE_REQUIRED', message: 'CSV 資料匯入為 Pro 專業版專屬功能，請先升級解鎖。' }, 403);
            }
        } catch (checkErr) {
            console.error('Pro plan check exception:', checkErr);
        }

        const body = await c.req.parseBody();
        const file = body['file'];

        if (!file || typeof file.text !== 'function') {
            return c.json({ error: '未上傳檔案或檔案格式錯誤', code: 'INVALID_FILE' }, 400);
        }

        const text = await file.text();
        const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
        if (lines.length < 2) return c.json({ error: 'CSV 檔案無內容', code: 'EMPTY_CSV' }, 400);

        const headerLine = lines[0].replace(/^\ufeff/, '');
        const headers = headerLine.split(',').map((h) => h.trim().replace(/^"|"$/g, ''));

        const DATE_ALIASES = ['日期', 'date', '日付', '날짜'];
        const AMOUNT_ALIASES = ['金額', 'amount', '금액'];
        const CATEGORY_ALIASES = ['類別', '分類', 'category', 'カテゴリ', '카테고리'];
        const NOTE_ALIASES = ['備註', 'note', 'メモ', '메모', 'description'];
        const TYPE_ALIASES = ['收支區分', '類型', 'type', '収支区分', 'タイプ', '구분', '유형'];

        const EXPENSE_VALUES = new Set(['支', '支出', 'expense', 'expenditure', '지출']);
        const INCOME_VALUES = new Set(['收', '收入', 'income', 'revenue', '수입']);

        const findHeaderIndex = (aliases) => {
            return headers.findIndex((h) => {
                const clean = h.trim().toLowerCase();
                return aliases.some((a) => clean === a.toLowerCase());
            });
        };

        const typeIdx = findHeaderIndex(TYPE_ALIASES);
        const dateIdx = findHeaderIndex(DATE_ALIASES);
        const amountIdx = findHeaderIndex(AMOUNT_ALIASES);
        const categoryIdx = findHeaderIndex(CATEGORY_ALIASES);
        const noteIdx = findHeaderIndex(NOTE_ALIASES);

        let skipCount = 0;
        const expensesToInsert = [];
        const categoriesFound = new Set();

        for (let i = 1; i < lines.length; i++) {
            const row = lines[i].split(',').map((col) => col.trim().replace(/^"|"$/g, ''));
            const typeRaw = typeIdx !== -1 ? String(row[typeIdx] || '').trim().toLowerCase() : '';
            if (typeRaw && INCOME_VALUES.has(typeRaw) && !EXPENSE_VALUES.has(typeRaw)) {
                skipCount++;
                continue;
            }

            let dateStr = dateIdx !== -1 ? (row[dateIdx] || '').trim() : '';
            if (dateStr.length === 8 && /^\d{8}$/.test(dateStr)) {
                dateStr = `${dateStr.substring(0, 4)}-${dateStr.substring(4, 6)}-${dateStr.substring(6, 8)}`;
            } else if (dateStr.includes('/')) {
                dateStr = dateStr.replace(/\//g, '-');
            } else if (!dateStr || isNaN(Date.parse(dateStr))) {
                skipCount++;
                continue;
            }

            const amountRaw = amountIdx !== -1 ? String(row[amountIdx] || '0').replace(/[^0-9.-]+/g, '') : '0';
            const amount = parseInt(amountRaw, 10);
            if (isNaN(amount) || amount <= 0) {
                skipCount++;
                continue;
            }

            const category = categoryIdx !== -1 && row[categoryIdx] ? row[categoryIdx] : '未分類';
            const note = noteIdx !== -1 && row[noteIdx] ? row[noteIdx] : '';

            categoriesFound.add(category);
            expensesToInsert.push({
                id: crypto.randomUUID(),
                userId,
                date: dateStr,
                category,
                amount,
                note,
                type: 'expense',
            });
        }

        // 分批寫入 (每批 50 筆)
        const chunkSize = 50;
        const stmt = db.prepare('INSERT INTO expenses (id, user_id, date, category, amount, type, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < expensesToInsert.length; i += chunkSize) {
            const chunk = expensesToInsert.slice(i, i + chunkSize);
            await db.batch(chunk.map((e) => stmt.bind(e.id, e.userId, e.date, e.category, e.amount, e.type, e.note)));
        }

        // 自動新增不存在的分類
        for (const catName of categoriesFound) {
            const exists = await db.prepare('SELECT id FROM categories WHERE user_id = ? AND name = ?').bind(userId, catName).first();
            if (!exists) {
                await db.prepare('INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)').bind(crypto.randomUUID(), userId, catName).run();
            }
        }

        return c.json({
            success: true,
            count: expensesToInsert.length,
            code: 'CSV_IMPORT_SUCCESS',
            message: `匯入成功！新增了 ${expensesToInsert.length} 筆支出記錄 (略過 ${skipCount} 筆非支出項目)`,
        });
    } catch (err) {
        return c.json({ error: 'CSV 處理失敗: ' + err.message, code: 'CSV_IMPORT_FAILED' }, 500);
    }
});
}
