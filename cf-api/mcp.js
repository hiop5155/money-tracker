// ==========================================
// Remote MCP server for Money Tracker (Streamable HTTP, stateless).
//
// Endpoint: POST /mcp (see functions/mcp.js). GET returns 405 because this
// server does not offer a server-initiated SSE stream.
//
// Authentication: Bearer token, either a personal API token (mt_pat_...,
// full ledger access) or an OAuth 2.1 access token (mt_oat_..., scoped).
// The login JWT is intentionally not accepted here. Unauthenticated
// requests get 401 with a WWW-Authenticate header pointing at the Protected
// Resource Metadata so MCP clients can discover the OAuth flow.
//
// Tools are curated ledger operations; they never dump the whole ledger and
// every query is scoped by user_id, same as the REST API.
// ==========================================

import { PAT_PREFIX, verifyPatToken } from './middleware/auth.js';
import {
    ACCESS_TOKEN_PREFIX,
    OAUTH_ISSUER,
    SCOPE_READ,
    SCOPE_WRITE,
    verifyOAuthAccessToken,
} from './oauth.js';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SERVER_INFO = { name: 'money-tracker', title: 'Money Tracker', version: '1.0.0' };

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const expenseProperties = {
    id: { type: 'string', description: 'Expense entry ID' },
    date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
    category: { type: 'string', description: 'Category name, e.g. lunch, transport, salary' },
    amount: { type: 'number', description: 'Positive amount in the account currency (TWD)' },
    type: { type: 'string', enum: ['expense', 'income'], description: 'Entry type' },
    note: { type: 'string', description: 'Free-text note, may be empty' },
};

export const TOOLS = [
    {
        name: 'get_month_summary',
        title: 'Get month summary',
        description:
            'Summarize one month of the ledger: total income, total expense, net, entry count, and per-category totals. Use this instead of listing every entry when the user asks how much they spent.',
        inputSchema: {
            type: 'object',
            properties: {
                month: {
                    type: 'string',
                    pattern: '^\\d{4}-\\d{2}$',
                    description: 'Month in YYYY-MM format. Defaults to the current month (Asia/Taipei).',
                },
            },
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                month: { type: 'string' },
                income: { type: 'number' },
                expense: { type: 'number' },
                net: { type: 'number' },
                count: { type: 'integer' },
                byCategory: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            category: { type: 'string' },
                            type: { type: 'string' },
                            total: { type: 'number' },
                            count: { type: 'integer' },
                        },
                    },
                },
            },
            required: ['month', 'income', 'expense', 'net', 'count', 'byCategory'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
    {
        name: 'list_expenses',
        title: 'List expenses',
        description:
            'List ledger entries, newest first. Filter by month and/or category. Results are capped; use get_month_summary for totals over a whole month.',
        inputSchema: {
            type: 'object',
            properties: {
                month: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'Month in YYYY-MM format' },
                category: { type: 'string', description: 'Exact category name to filter by' },
                limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max entries to return (default 50)' },
            },
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                expenses: { type: 'array', items: { type: 'object', properties: expenseProperties } },
                count: { type: 'integer' },
            },
            required: ['expenses', 'count'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
    {
        name: 'add_expense',
        title: 'Add expense',
        description:
            'Add one ledger entry. Amount must be positive; use type to distinguish expense from income. Date defaults to today (Asia/Taipei).',
        inputSchema: {
            type: 'object',
            properties: {
                amount: { type: 'number', exclusiveMinimum: 0, description: 'Positive amount' },
                category: { type: 'string', minLength: 1, maxLength: 100, description: 'Category name' },
                date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Date in YYYY-MM-DD format' },
                type: { type: 'string', enum: ['expense', 'income'], description: 'Defaults to expense' },
                note: { type: 'string', maxLength: 500, description: 'Free-text note' },
            },
            required: ['amount', 'category'],
            additionalProperties: false,
        },
        outputSchema: { type: 'object', properties: expenseProperties, required: ['id', 'date', 'category', 'amount', 'type'] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'update_expense',
        title: 'Update expense',
        description: 'Update fields of an existing ledger entry by ID. Only provided fields change.',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'Expense entry ID' },
                amount: { type: 'number', exclusiveMinimum: 0 },
                category: { type: 'string', minLength: 1, maxLength: 100 },
                date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
                type: { type: 'string', enum: ['expense', 'income'] },
                note: { type: 'string', maxLength: 500 },
            },
            required: ['id'],
            additionalProperties: false,
        },
        outputSchema: { type: 'object', properties: expenseProperties, required: ['id', 'date', 'category', 'amount', 'type'] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'delete_expense',
        title: 'Delete expense',
        description: 'Permanently delete one ledger entry by ID.',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'string', description: 'Expense entry ID' } },
            required: ['id'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
            required: ['id', 'deleted'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'list_categories',
        title: 'List categories',
        description: "List the user's ledger category names.",
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: {
            type: 'object',
            properties: { categories: { type: 'array', items: { type: 'string' } } },
            required: ['categories'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
];

const publicTool = ({ requiredScope, ...tool }) => tool;

// ---------------------------------------------------------------------------
// Validation helpers (stricter than the REST API, which trusts its own UI)
// ---------------------------------------------------------------------------

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const todayTaipei = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());

const isRealDate = (value) => {
    if (!DATE_RE.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

class ToolError extends Error {}

const requireMonth = (value, { optional = false } = {}) => {
    if (value === undefined || value === null || value === '') {
        if (optional) return null;
        return todayTaipei().slice(0, 7);
    }
    if (typeof value !== 'string' || !MONTH_RE.test(value)) {
        throw new ToolError('month must be in YYYY-MM format');
    }
    return value;
};

const validateEntryFields = (args, { partial = false } = {}) => {
    const fields = {};
    if (!partial || args.amount !== undefined) {
        const amount = Number(args.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new ToolError('amount must be a positive number');
        fields.amount = amount;
    }
    if (!partial || args.category !== undefined) {
        const category = String(args.category ?? '').trim();
        if (!category || category.length > 100) throw new ToolError('category must be a non-empty string up to 100 characters');
        fields.category = category;
    }
    if (args.date !== undefined) {
        if (!isRealDate(String(args.date))) throw new ToolError('date must be a real date in YYYY-MM-DD format');
        fields.date = String(args.date);
    } else if (!partial) {
        fields.date = todayTaipei();
    }
    if (args.type !== undefined) {
        if (!['expense', 'income'].includes(args.type)) throw new ToolError('type must be "expense" or "income"');
        fields.type = args.type;
    } else if (!partial) {
        fields.type = 'expense';
    }
    if (args.note !== undefined) {
        const note = String(args.note);
        if (note.length > 500) throw new ToolError('note must be at most 500 characters');
        fields.note = note;
    } else if (!partial) {
        fields.note = '';
    }
    return fields;
};

const mapExpense = (row) => ({
    id: row.id,
    date: row.date,
    category: row.category,
    amount: row.amount,
    type: row.type || 'expense',
    note: row.note || '',
});

// ---------------------------------------------------------------------------
// Tool implementations (all queries scoped by user_id)
// ---------------------------------------------------------------------------

const toolHandlers = {
    async get_month_summary(db, userId, args) {
        const month = requireMonth(args.month);
        const { results } = await db.prepare(
            `SELECT category, type, SUM(amount) AS total, COUNT(*) AS count
             FROM expenses WHERE user_id = ? AND substr(date, 1, 7) = ?
             GROUP BY category, type ORDER BY total DESC`
        ).bind(userId, month).all();
        let income = 0;
        let expense = 0;
        let count = 0;
        const byCategory = (results || []).map((row) => {
            const type = row.type || 'expense';
            if (type === 'income') income += row.total;
            else expense += row.total;
            count += row.count;
            return { category: row.category, type, total: row.total, count: row.count };
        });
        return { month, income, expense, net: income - expense, count, byCategory };
    },

    async list_expenses(db, userId, args) {
        const month = requireMonth(args.month, { optional: true });
        const limit = args.limit === undefined ? 50 : Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
            throw new ToolError('limit must be an integer between 1 and 200');
        }
        const conditions = ['user_id = ?'];
        const binds = [userId];
        if (month) {
            conditions.push('substr(date, 1, 7) = ?');
            binds.push(month);
        }
        if (args.category !== undefined) {
            const category = String(args.category).trim();
            if (!category) throw new ToolError('category must be a non-empty string');
            conditions.push('category = ?');
            binds.push(category);
        }
        const { results } = await db.prepare(
            `SELECT id, date, category, amount, type, note FROM expenses
             WHERE ${conditions.join(' AND ')} ORDER BY date DESC, created_at DESC LIMIT ?`
        ).bind(...binds, limit).all();
        const expenses = (results || []).map(mapExpense);
        return { expenses, count: expenses.length };
    },

    async add_expense(db, userId, args) {
        const fields = validateEntryFields(args);
        const id = crypto.randomUUID();
        await db.prepare(
            'INSERT INTO expenses (id, user_id, date, category, amount, type, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)'
        ).bind(id, userId, fields.date, fields.category, fields.amount, fields.type, fields.note).run();
        return { id, ...fields };
    },

    async update_expense(db, userId, args) {
        const id = String(args.id || '');
        if (!id) throw new ToolError('id is required');
        const existing = await db.prepare(
            'SELECT id, date, category, amount, type, note FROM expenses WHERE id = ? AND user_id = ?'
        ).bind(id, userId).first();
        if (!existing) throw new ToolError('Expense not found');
        const fields = validateEntryFields(args, { partial: true });
        const merged = { ...mapExpense(existing), ...fields };
        await db.prepare(
            'UPDATE expenses SET date = ?, category = ?, amount = ?, type = ?, note = ? WHERE id = ? AND user_id = ?'
        ).bind(merged.date, merged.category, merged.amount, merged.type, merged.note, id, userId).run();
        return merged;
    },

    async delete_expense(db, userId, args) {
        const id = String(args.id || '');
        if (!id) throw new ToolError('id is required');
        const result = await db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').bind(id, userId).run();
        if (!result.meta?.changes) throw new ToolError('Expense not found');
        return { id, deleted: true };
    },

    async list_categories(db, userId) {
        const { results } = await db.prepare('SELECT name FROM categories WHERE user_id = ? ORDER BY name')
            .bind(userId)
            .all();
        return { categories: (results || []).map((row) => row.name) };
    },
};

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

const RESOURCE_METADATA_URL = `${OAUTH_ISSUER}/.well-known/oauth-protected-resource`;

const unauthorized = (description = 'Authentication required') =>
    new Response(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: description } }),
        {
            status: 401,
            headers: {
                'Content-Type': 'application/json',
                'WWW-Authenticate': `Bearer resource_metadata="${RESOURCE_METADATA_URL}", scope="${SCOPE_READ} ${SCOPE_WRITE}"`,
            },
        }
    );

// Returns { userId, scopes, authType } or null.
async function authenticate(request, env) {
    const header = request.headers.get('Authorization') || '';
    const token = header.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    if (token.startsWith(PAT_PREFIX)) {
        const verified = await verifyPatToken(env.DB, token);
        if (!verified) return null;
        return { userId: verified.userId, scopes: [SCOPE_READ, SCOPE_WRITE], authType: 'pat' };
    }
    if (token.startsWith(ACCESS_TOKEN_PREFIX)) {
        const verified = await verifyOAuthAccessToken(env.DB, token);
        if (!verified) return null;
        return { userId: verified.userId, scopes: verified.scopes, authType: 'oauth' };
    }
    return null;
}

// DNS-rebinding protection: browsers must come from a trusted origin.
// Non-browser MCP clients do not send Origin and are unaffected.
const ALLOWED_ORIGIN_PATTERNS = [
    /^https:\/\/([a-z0-9-]+\.)?money-tracker\.xyz$/i,
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];
const isAllowedOrigin = (origin) => !origin || ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin));

// ---------------------------------------------------------------------------
// JSON-RPC handling
// ---------------------------------------------------------------------------

const rpcResult = (id, result) =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    });

const rpcError = (id, code, message, status = 200) =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });

const toolResult = (data) => ({
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
    isError: false,
});

const toolErrorResult = (message) => ({
    content: [{ type: 'text', text: message }],
    isError: true,
});

async function handleToolsCall(env, auth, params) {
    const name = params?.name;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return toolErrorResult(`Unknown tool: ${name}`);
    if (!auth.scopes.includes(tool.requiredScope)) {
        return toolErrorResult(
            `Insufficient scope: ${name} requires ${tool.requiredScope}. Reconnect with write access to use this tool.`
        );
    }
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
        const data = await toolHandlers[name](env.DB, auth.userId, args);
        return toolResult(data);
    } catch (err) {
        if (err instanceof ToolError) return toolErrorResult(err.message);
        // Do not leak internals (or token material) to clients.
        return toolErrorResult('Tool execution failed');
    }
}

export async function handleMcpRequest(request, env) {
    if (request.method === 'GET') {
        return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method Not Allowed: this MCP server is stateless and does not offer an SSE stream' } }),
            { status: 405, headers: { 'Content-Type': 'application/json', Allow: 'POST' } }
        );
    }
    if (request.method !== 'POST') {
        return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    }
    if (!isAllowedOrigin(request.headers.get('Origin'))) {
        return rpcError(null, -32000, 'Forbidden origin', 403);
    }

    let auth;
    try {
        auth = await authenticate(request, env);
    } catch {
        return rpcError(null, -32603, 'Internal error', 500);
    }
    if (!auth) return unauthorized();

    let message;
    try {
        message = await request.json();
    } catch {
        return rpcError(null, -32700, 'Parse error');
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return rpcError(message?.id ?? null, -32600, 'Invalid Request');
    }

    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;

    switch (method) {
        case 'initialize': {
            const requested = params?.protocolVersion;
            const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
                ? requested
                : SUPPORTED_PROTOCOL_VERSIONS[0];
            return rpcResult(id, {
                protocolVersion,
                capabilities: { tools: { listChanged: false } },
                serverInfo: SERVER_INFO,
                instructions:
                    'Money Tracker ledger tools. Use get_month_summary for monthly totals, list_expenses for entries, and add_expense to record spending or income. Amounts are positive numbers; type distinguishes expense from income.',
            });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
            return new Response(null, { status: 202 });
        case 'ping':
            return rpcResult(id, {});
        case 'tools/list':
            return rpcResult(id, { tools: TOOLS.map(publicTool) });
        case 'tools/call': {
            if (!params || typeof params.name !== 'string') {
                return rpcError(id, -32602, 'Invalid params: tools/call requires a tool name');
            }
            return rpcResult(id, await handleToolsCall(env, auth, params));
        }
        default:
            if (isNotification) return new Response(null, { status: 202 });
            return rpcError(id, -32601, `Method not found: ${method}`);
    }
}
