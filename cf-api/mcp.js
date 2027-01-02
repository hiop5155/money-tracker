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

import { PAT_PREFIX, checkUserIsPro, ensureUserProStatus, ensureUserSetupSchema, verifyPatToken } from './middleware/auth.js';
import { budgetPairError, categoryLimitPairError } from './budget-validation.js';
import {
    ACCESS_TOKEN_PREFIX,
    OAUTH_ISSUER,
    SCOPE_READ,
    SCOPE_WRITE,
    verifyOAuthAccessToken,
} from './oauth.js';
import { recordMcpInitialize, recordMcpRpc } from './mcp-analytics.js';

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


const recurringProperties = {
    id: { type: 'string', description: 'Recurring rule ID' },
    title: { type: 'string' },
    amount: { type: 'number' },
    category: { type: 'string' },
    frequency: { type: 'string', enum: ['monthly', 'yearly'] },
    startDate: { type: 'string', description: 'YYYY-MM-DD' },
    endDate: { type: 'string', description: 'YYYY-MM-DD' },
    type: { type: 'string', enum: ['expense', 'income'] },
    note: { type: 'string' },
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
    {
        name: 'add_category',
        title: 'Add category',
        description: 'Add a ledger category for the user. Fails if the category already exists.',
        inputSchema: {
            type: 'object',
            properties: { name: { type: 'string', minLength: 1, maxLength: 100, description: 'Category name' } },
            required: ['name'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: { name: { type: 'string' }, categories: { type: 'array', items: { type: 'string' } } },
            required: ['name', 'categories'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'delete_category',
        title: 'Delete category',
        description:
            'Delete a ledger category by name. Existing entries keep their category name as plain text (same as the REST API); only the category itself is removed, so historical records are not deleted or renamed.',
        inputSchema: {
            type: 'object',
            properties: { name: { type: 'string', minLength: 1, maxLength: 100, description: 'Category name to delete' } },
            required: ['name'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                deleted: { type: 'boolean' },
                entriesKeepingName: { type: 'integer', description: 'Existing entries that still carry this category name' },
                categories: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'deleted', 'entriesKeepingName', 'categories'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'get_budget',
        title: 'Get budget',
        description:
            'Get the budget settings: monthly and yearly totals plus optional per-category limits. isSet is false when the user has never saved a budget (values are null then).',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: {
            type: 'object',
            properties: {
                isSet: { type: 'boolean' },
                monthly: { type: ['number', 'null'] },
                yearly: { type: ['number', 'null'] },
                categoryLimits: { type: 'array', items: { type: 'object' } },
            },
            required: ['isSet', 'monthly', 'yearly', 'categoryLimits'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
    {
        name: 'set_budget',
        title: 'Set budget',
        description:
            'Set budget values. Only provided fields change; categoryLimits replaces the whole per-category limit list when provided. Amounts must be zero or positive (0 means no limit set for that period in the web UI). When both are set, yearly must be at least monthly * 12 (same per category limit); partial updates are validated against the resulting pair. During the first-connect wizard, ask about monthly, yearly, and per-category budgets before saving; fields the user skips keep their current (possibly default) values.',
        inputSchema: {
            type: 'object',
            properties: {
                monthly: { type: 'number', minimum: 0, description: 'Monthly budget total' },
                yearly: { type: 'number', minimum: 0, description: 'Yearly budget total' },
                categoryLimits: {
                    type: 'array',
                    maxItems: 100,
                    description: 'Per-category limits; replaces the existing list',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', minLength: 1, maxLength: 100 },
                            monthly: { type: 'number', minimum: 0 },
                            yearly: { type: 'number', minimum: 0 },
                        },
                        required: ['name'],
                        additionalProperties: false,
                    },
                },
            },
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                isSet: { type: 'boolean' },
                monthly: { type: 'number' },
                yearly: { type: 'number' },
                categoryLimits: { type: 'array', items: { type: 'object' } },
            },
            required: ['isSet', 'monthly', 'yearly', 'categoryLimits'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'list_recurring',
        title: 'List recurring rules',
        description: 'List recurring (fixed) income/expense rules, newest first.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: {
            type: 'object',
            properties: {
                recurring: { type: 'array', items: { type: 'object', properties: recurringProperties } },
                count: { type: 'integer' },
            },
            required: ['recurring', 'count'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
    {
        name: 'add_recurring',
        title: 'Add recurring rule',
        description:
            'Add a recurring rule (e.g. rent, subscriptions, salary). Entries are generated immediately for every occurrence between startDate and endDate, same as the web UI. Frequency is monthly or yearly. endDate is required: ask the user for the setting period (start date plus end date or duration, e.g. 12 months) and convert a duration to endDate; do not silently pick a period.',
        inputSchema: {
            type: 'object',
            properties: {
                title: { type: 'string', minLength: 1, maxLength: 100, description: 'Rule title, e.g. rent' },
                amount: { type: 'number', exclusiveMinimum: 0 },
                category: { type: 'string', minLength: 1, maxLength: 100 },
                frequency: { type: 'string', enum: ['monthly', 'yearly'] },
                startDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First occurrence, YYYY-MM-DD' },
                endDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Required. Last possible occurrence, YYYY-MM-DD. Ask the user for the period (end date or duration) and convert durations to this date.' },
                type: { type: 'string', enum: ['expense', 'income'], description: 'Defaults to expense' },
                note: { type: 'string', maxLength: 500 },
            },
            required: ['title', 'amount', 'category', 'frequency', 'startDate', 'endDate'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: { ...recurringProperties, generatedCount: { type: 'integer' } },
            required: ['id', 'title', 'amount', 'category', 'frequency', 'startDate', 'endDate', 'generatedCount'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'update_recurring',
        title: 'Update recurring rule',
        description:
            'Update a recurring rule by ID. Only provided fields change. Future generated entries (after today, Asia/Taipei) are deleted and regenerated from the updated rule; today and past entries are kept as history.',
        inputSchema: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'Recurring rule ID' },
                title: { type: 'string', minLength: 1, maxLength: 100 },
                amount: { type: 'number', exclusiveMinimum: 0 },
                category: { type: 'string', minLength: 1, maxLength: 100 },
                frequency: { type: 'string', enum: ['monthly', 'yearly'] },
                startDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
                endDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
                type: { type: 'string', enum: ['expense', 'income'] },
                note: { type: 'string', maxLength: 500 },
            },
            required: ['id'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: { ...recurringProperties, generatedCount: { type: 'integer' } },
            required: ['id', 'title', 'amount', 'category', 'frequency', 'startDate', 'endDate', 'generatedCount'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'delete_recurring',
        title: 'Delete recurring rule',
        description:
            'Delete a recurring rule by ID. Only future generated entries (after today, Asia/Taipei) are removed; today and past entries stay as history.',
        inputSchema: {
            type: 'object',
            properties: { id: { type: 'string', description: 'Recurring rule ID' } },
            required: ['id'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                id: { type: 'string' },
                deleted: { type: 'boolean' },
                deletedFutureEntries: { type: 'integer' },
            },
            required: ['id', 'deleted', 'deletedFutureEntries'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'import_expenses',
        title: 'Import expenses',
        description:
            'Bulk-import ledger entries from a structured array (the MCP equivalent of CSV import). Pro feature: free accounts are rejected with an upgrade message, same as the REST CSV import. Each row is validated independently and reported in results; missing categories are created automatically. Not idempotent: importing the same rows twice creates duplicates, so do not retry a successful import.',
        inputSchema: {
            type: 'object',
            properties: {
                entries: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 500,
                    description: 'Entries to import (max 500 per call)',
                    items: {
                        type: 'object',
                        properties: {
                            amount: { type: 'number', exclusiveMinimum: 0 },
                            category: { type: 'string', minLength: 1, maxLength: 100 },
                            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD; defaults to today (Asia/Taipei)' },
                            type: { type: 'string', enum: ['expense', 'income'], description: 'Defaults to expense' },
                            note: { type: 'string', maxLength: 500 },
                        },
                        required: ['amount', 'category'],
                        additionalProperties: false,
                    },
                },
            },
            required: ['entries'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                imported: { type: 'integer' },
                failed: { type: 'integer' },
                categoriesCreated: { type: 'array', items: { type: 'string' } },
                results: { type: 'array', items: { type: 'object' } },
            },
            required: ['imported', 'failed', 'categoriesCreated', 'results'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
    },
    {
        name: 'get_setup_status',
        title: 'Get setup status',
        description:
            'Check whether the account still needs first-connect setup (needsSetup flag, set at account creation) plus categories, budget, recurring rules, entry count, and plan. Call this on first connect; if needsSetup is true, walk the user through confirming categories, a monthly budget, and any recurring items conversationally, then call complete_setup.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: {
            type: 'object',
            properties: {
                needsSetup: { type: 'boolean' },
                categories: { type: 'array', items: { type: 'string' } },
                categoryCount: { type: 'integer' },
                budget: { type: 'object' },
                recurringCount: { type: 'integer' },
                expenseCount: { type: 'integer' },
                plan: { type: 'object' },
                suggestedNextSteps: { type: 'array', items: { type: 'string' } },
            },
            required: ['needsSetup', 'categories', 'categoryCount', 'budget', 'recurringCount', 'expenseCount', 'plan', 'suggestedNextSteps'],
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_READ,
    },
    {
        name: 'complete_setup',
        title: 'Complete first-connect setup',
        description:
            'Mark first-connect setup as done (clears the needsSetup flag) and return the updated setup status. Call this after walking the user through the setup wizard, or when the user declines/skips it, so the wizard does not run again on the next connect. Idempotent.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: {
            type: 'object',
            properties: {
                needsSetup: { type: 'boolean' },
                categories: { type: 'array', items: { type: 'string' } },
                categoryCount: { type: 'integer' },
                budget: { type: 'object' },
                recurringCount: { type: 'integer' },
                expenseCount: { type: 'integer' },
                plan: { type: 'object' },
                suggestedNextSteps: { type: 'array', items: { type: 'string' } },
            },
            required: ['needsSetup', 'categories', 'categoryCount', 'budget', 'recurringCount', 'expenseCount', 'plan', 'suggestedNextSteps'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        requiredScope: SCOPE_WRITE,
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
        if (typeof args.amount !== 'number' || !Number.isFinite(args.amount) || args.amount <= 0) {
            throw new ToolError('amount must be a positive number');
        }
        fields.amount = args.amount;
    }
    if (!partial || args.category !== undefined) {
        if (typeof args.category !== 'string') throw new ToolError('category must be a non-empty string up to 100 characters');
        const category = args.category.trim();
        if (!category || category.length > 100) throw new ToolError('category must be a non-empty string up to 100 characters');
        fields.category = category;
    }
    if (args.date !== undefined) {
        if (typeof args.date !== 'string' || !isRealDate(args.date)) throw new ToolError('date must be a real date in YYYY-MM-DD format');
        fields.date = args.date;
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
        if (typeof args.note !== 'string') throw new ToolError('note must be a string up to 500 characters');
        if (args.note.length > 500) throw new ToolError('note must be at most 500 characters');
        fields.note = args.note;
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


const mapRecurring = (row) => ({
    id: row.id,
    title: row.title,
    amount: row.amount,
    category: row.category,
    frequency: row.frequency,
    startDate: row.start_date,
    endDate: row.end_date,
    type: row.type || 'expense',
    note: row.note || '',
});

// Same occurrence generation as the REST recurring routes.
const generateRecurringDates = (startDate, endDate, frequency) => {
    const dates = [];
    let current = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    while (current <= end) {
        dates.push(current.toISOString().split('T')[0]);
        if (dates.length > 600) {
            throw new ToolError('Recurring range generates more than 600 entries; shorten the range');
        }
        const next = new Date(current);
        if (frequency === 'monthly') next.setUTCMonth(next.getUTCMonth() + 1);
        else next.setUTCFullYear(next.getUTCFullYear() + 1);
        current = next;
    }
    return dates;
};

const validateRecurringFields = (args, { partial = false } = {}) => {
    const fields = {};
    const text = (key, max) => {
        if (typeof args[key] !== 'string') throw new ToolError(`${key} must be a non-empty string up to ${max} characters`);
        const value = args[key].trim();
        if (!value || value.length > max) throw new ToolError(`${key} must be a non-empty string up to ${max} characters`);
        fields[key] = value;
    };
    if (!partial || args.title !== undefined) text('title', 100);
    if (!partial || args.category !== undefined) text('category', 100);
    if (!partial || args.amount !== undefined) {
        if (typeof args.amount !== 'number' || !Number.isFinite(args.amount) || args.amount <= 0) {
            throw new ToolError('amount must be a positive number');
        }
        fields.amount = args.amount;
    }
    if (!partial || args.frequency !== undefined) {
        if (!['monthly', 'yearly'].includes(args.frequency)) {
            throw new ToolError('frequency must be "monthly" or "yearly"');
        }
        fields.frequency = args.frequency;
    }
    for (const key of ['startDate', 'endDate']) {
        if (!partial || args[key] !== undefined) {
            if (typeof args[key] !== 'string' || !isRealDate(args[key])) {
                throw new ToolError(`${key} must be a real date in YYYY-MM-DD format`);
            }
            fields[key] = args[key];
        }
    }
    if (args.type !== undefined) {
        if (!['expense', 'income'].includes(args.type)) throw new ToolError('type must be "expense" or "income"');
        fields.type = args.type;
    } else if (!partial) {
        fields.type = 'expense';
    }
    if (args.note !== undefined) {
        if (typeof args.note !== 'string') throw new ToolError('note must be a string up to 500 characters');
        if (args.note.length > 500) throw new ToolError('note must be at most 500 characters');
        fields.note = args.note;
    } else if (!partial) {
        fields.note = '';
    }
    return fields;
};

const insertGeneratedEntries = async (db, userId, rule, dates) => {
    if (dates.length === 0) return 0;
    const stmt = db.prepare(
        'INSERT INTO expenses (id, user_id, date, category, amount, note, recurring_id, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const note = `(固定) ${rule.note || rule.title}`;
    // D1 batch in chunks, same as CSV import.
    for (let i = 0; i < dates.length; i += 50) {
        const chunk = dates.slice(i, i + 50);
        await db.batch(
            chunk.map((date) =>
                stmt.bind(crypto.randomUUID(), userId, date, rule.category, rule.amount, note, rule.id, rule.type)
            )
        );
    }
    return dates.length;
};

const readBudget = async (db, userId) => {
    const row = await db.prepare('SELECT * FROM budgets WHERE user_id = ?').bind(userId).first();
    if (!row) return { isSet: false, monthly: null, yearly: null, categoryLimits: [] };
    let limits = [];
    try {
        limits = JSON.parse(row.category_limits || '[]');
    } catch {}
    return { isSet: true, monthly: row.monthly, yearly: row.yearly, categoryLimits: Array.isArray(limits) ? limits : [] };
};

const validateCategoryLimits = (value) => {
    if (!Array.isArray(value) || value.length > 100) {
        throw new ToolError('categoryLimits must be an array of at most 100 items');
    }
    return value.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new ToolError('categoryLimits items must be objects');
        }
        if (typeof item.name !== 'string') {
            throw new ToolError('categoryLimits[].name must be a non-empty string up to 100 characters');
        }
        const name = item.name.trim();
        if (!name || name.length > 100) throw new ToolError('categoryLimits[].name must be a non-empty string up to 100 characters');
        const limit = { name, monthly: 0, yearly: 0 };
        for (const key of ['monthly', 'yearly']) {
            if (item[key] !== undefined) {
                if (typeof item[key] !== 'number' || !Number.isFinite(item[key]) || item[key] < 0) {
                    throw new ToolError(`categoryLimits[].${key} must be zero or positive`);
                }
                limit[key] = item[key];
            }
        }
        const pairError = categoryLimitPairError(limit);
        if (pairError) throw new ToolError(pairError);
        return limit;
    });
};

const resolveUserPlan = async (db, env, userId) => {
    const initial = await db.prepare('SELECT email, plan_type, plan_expires_at FROM users WHERE id = ?').bind(userId).first();
    if (!initial) return { planType: 'free', isPro: false };
    await ensureUserProStatus(db, env, userId, initial.email);
    const user = await db.prepare('SELECT plan_type, plan_expires_at FROM users WHERE id = ?').bind(userId).first();
    const isPro = checkUserIsPro(user);
    return { planType: isPro ? user.plan_type || 'free' : 'free', isPro };
};

const listCategoryNames = async (db, userId) => {
    const { results } = await db.prepare('SELECT name FROM categories WHERE user_id = ? ORDER BY name').bind(userId).all();
    return (results || []).map((row) => row.name);
};

// ---------------------------------------------------------------------------
// Tool implementations (all queries scoped by user_id)
// ---------------------------------------------------------------------------

// Setup status is driven by the stored users.needs_setup flag (1 at account
// creation, cleared by complete_setup), never inferred from categories,
// budget, or entry counts: new accounts ship with default categories and a
// default budget, so inference would skip the wizard.
async function readSetupStatus(db, userId, env) {
    await ensureUserSetupSchema(db);
    const categories = await listCategoryNames(db, userId);
    const budget = await readBudget(db, userId);
    const recurring = await db.prepare('SELECT COUNT(*) AS count FROM recurring_expenses WHERE user_id = ?').bind(userId).first();
    const expenses = await db.prepare('SELECT COUNT(*) AS count FROM expenses WHERE user_id = ?').bind(userId).first();
    const user = await db.prepare('SELECT needs_setup FROM users WHERE id = ?').bind(userId).first();
    const plan = await resolveUserPlan(db, env, userId);
    const needsSetup = (user?.needs_setup ?? 0) === 1;
    const suggestedNextSteps = needsSetup
        ? [
              'Step 1/5 categories: tell the user their current categories (see "categories" in this result; defaults are pre-created) and ask which to keep, remove, or add. Offer common options if they are unsure: food, transport, housing, utilities, shopping, entertainment, health, education, salary/income. Apply changes with add_category / delete_category.',
              'Step 2/5 budget: ask all three parts; the user may skip any part, but each must be asked. (a) Monthly: tell the user the current monthly budget (see "budget" in this result; a default is pre-set) and ask whether to keep it, change it, or set no limit (pass monthly: 0 to clear a pre-set default). (b) Yearly: tell the user the current yearly budget (also a pre-set default) and ask whether to keep it, change it, or set no limit (pass yearly: 0 so the default is not left in place silently, especially if they changed the monthly amount). When both are set, the yearly budget must be at least monthly * 12; state that minimum and offer monthly * 12 as the suggested default option. (c) Per-category: ask whether they want monthly (or yearly, e.g. for travel/insurance/tax; same yearly >= monthly * 12 rule when both are set) limits for their main categories (offer their categories from step 1; a few is fine, they may decline). Save everything they chose in one set_budget call {monthly?, yearly?, categoryLimits?}; omit only parts they explicitly chose to keep as-is.',
              'Step 3/5 recurring: ask whether they have fixed recurring items (rent, subscriptions, insurance, salary). For each item collect title, amount, category, type ("expense" by default; pass type: "income" for recurring income like salary), frequency (monthly/yearly), and the setting period: start date plus end date or duration (e.g. "for 12 months", "until next June") — the period must be asked, endDate is required by add_recurring, so convert a duration to an endDate and confirm it back to the user; never silently default the period. Create each with add_recurring. If they have none, move on.',
              'Step 4/5 first entry: invite the user to record their first entry, e.g. "lunch 120", and save it with add_expense (amount, category, date defaults to today).',
              'Step 5/5 finish: call complete_setup to clear the setup flag, then give the user a few usage examples so they know what to say next, e.g. record by voice or text ("lunch 120"), ask for this month\'s summary, check how much budget is left, edit or delete an entry, and add a recurring item. If the user declines or skips setup at any point, still call complete_setup so the wizard does not run again on the next connect.',
          ]
        : [];
    return {
        needsSetup,
        categories,
        categoryCount: categories.length,
        budget,
        recurringCount: recurring?.count ?? 0,
        expenseCount: expenses?.count ?? 0,
        plan,
        suggestedNextSteps,
    };
}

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

    async add_category(db, userId, args) {
        const name = String(args.name ?? '').trim();
        if (!name || name.length > 100) throw new ToolError('name must be a non-empty string up to 100 characters');
        const existing = await db.prepare('SELECT id FROM categories WHERE user_id = ? AND name = ?').bind(userId, name).first();
        if (existing) throw new ToolError(`Category already exists: ${name}`);
        await db.prepare('INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)').bind(crypto.randomUUID(), userId, name).run();
        return { name, categories: await listCategoryNames(db, userId) };
    },

    async delete_category(db, userId, args) {
        const name = String(args.name ?? '').trim();
        if (!name) throw new ToolError('name is required');
        const kept = await db.prepare('SELECT COUNT(*) AS count FROM expenses WHERE user_id = ? AND category = ?').bind(userId, name).first();
        const result = await db.prepare('DELETE FROM categories WHERE name = ? AND user_id = ?').bind(name, userId).run();
        if (!result.meta?.changes) throw new ToolError('Category not found');
        return {
            name,
            deleted: true,
            entriesKeepingName: kept?.count ?? 0,
            categories: await listCategoryNames(db, userId),
        };
    },

    async get_budget(db, userId) {
        return readBudget(db, userId);
    },

    async set_budget(db, userId, args) {
        if (args.monthly === undefined && args.yearly === undefined && args.categoryLimits === undefined) {
            throw new ToolError('Provide at least one of monthly, yearly, or categoryLimits');
        }
        const current = await readBudget(db, userId);
        const next = {
            monthly: current.monthly ?? 0,
            yearly: current.yearly ?? 0,
            categoryLimits: current.categoryLimits,
        };
        for (const key of ['monthly', 'yearly']) {
            if (args[key] !== undefined) {
                if (typeof args[key] !== 'number' || !Number.isFinite(args[key]) || args[key] < 0) {
                    throw new ToolError(`${key} must be zero or positive`);
                }
                next[key] = args[key];
            }
        }
        if (args.categoryLimits !== undefined) next.categoryLimits = validateCategoryLimits(args.categoryLimits);
        const pairError = budgetPairError(next.monthly, next.yearly);
        if (pairError) throw new ToolError(pairError);
        await db.prepare(`
            INSERT INTO budgets (id, user_id, monthly, yearly, category_limits)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                monthly = excluded.monthly,
                yearly = excluded.yearly,
                category_limits = excluded.category_limits
        `).bind(crypto.randomUUID(), userId, next.monthly, next.yearly, JSON.stringify(next.categoryLimits)).run();
        return { isSet: true, ...next };
    },

    async list_recurring(db, userId) {
        const { results } = await db.prepare(
            'SELECT * FROM recurring_expenses WHERE user_id = ? ORDER BY created_at DESC'
        ).bind(userId).all();
        const recurring = (results || []).map(mapRecurring);
        return { recurring, count: recurring.length };
    },

    async add_recurring(db, userId, args) {
        const fields = validateRecurringFields(args);
        if (fields.startDate > fields.endDate) throw new ToolError('startDate must be on or before endDate');
        const dates = generateRecurringDates(fields.startDate, fields.endDate, fields.frequency);
        const rule = { id: crypto.randomUUID(), ...fields };
        await db.prepare(
            'INSERT INTO recurring_expenses (id, user_id, title, amount, category, frequency, start_date, end_date, note, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).bind(rule.id, userId, rule.title, rule.amount, rule.category, rule.frequency, rule.startDate, rule.endDate, rule.note, rule.type).run();
        const generatedCount = await insertGeneratedEntries(db, userId, rule, dates);
        return { ...rule, generatedCount };
    },

    async update_recurring(db, userId, args) {
        const id = String(args.id || '');
        if (!id) throw new ToolError('id is required');
        const existing = await db.prepare('SELECT * FROM recurring_expenses WHERE id = ? AND user_id = ?').bind(id, userId).first();
        if (!existing) throw new ToolError('Recurring rule not found');
        const fields = validateRecurringFields(args, { partial: true });
        const rule = { ...mapRecurring(existing), ...fields };
        if (rule.startDate > rule.endDate) throw new ToolError('startDate must be on or before endDate');
        const today = todayTaipei();
        const futureDates = generateRecurringDates(rule.startDate, rule.endDate, rule.frequency).filter((d) => d > today);
        await db.prepare(
            'UPDATE recurring_expenses SET title = ?, amount = ?, category = ?, frequency = ?, start_date = ?, end_date = ?, note = ?, type = ? WHERE id = ? AND user_id = ?'
        ).bind(rule.title, rule.amount, rule.category, rule.frequency, rule.startDate, rule.endDate, rule.note, rule.type, id, userId).run();
        await db.prepare('DELETE FROM expenses WHERE recurring_id = ? AND user_id = ? AND date > ?').bind(id, userId, today).run();
        const generatedCount = await insertGeneratedEntries(db, userId, rule, futureDates);
        return { ...rule, generatedCount };
    },

    async delete_recurring(db, userId, args) {
        const id = String(args.id || '');
        if (!id) throw new ToolError('id is required');
        const today = todayTaipei();
        const future = await db.prepare(
            'SELECT COUNT(*) AS count FROM expenses WHERE recurring_id = ? AND user_id = ? AND date > ?'
        ).bind(id, userId, today).first();
        const result = await db.prepare('DELETE FROM recurring_expenses WHERE id = ? AND user_id = ?').bind(id, userId).run();
        if (!result.meta?.changes) throw new ToolError('Recurring rule not found');
        await db.prepare('DELETE FROM expenses WHERE recurring_id = ? AND user_id = ? AND date > ?').bind(id, userId, today).run();
        return { id, deleted: true, deletedFutureEntries: future?.count ?? 0 };
    },

    async import_expenses(db, userId, args, env) {
        // Same entitlement check as REST CSV import (Pro feature); MCP must
        // not bypass the paywall. Fail closed if the plan cannot be verified.
        const plan = await resolveUserPlan(db, env, userId);
        if (!plan.isPro) {
            throw new ToolError(
                'UPGRADE_REQUIRED: bulk import is a Pro feature. Ask the user to upgrade in the Money Tracker web app (Settings > membership) and retry; do not attempt payment through MCP.'
            );
        }
        const entries = args.entries;
        if (!Array.isArray(entries) || entries.length === 0 || entries.length > 500) {
            throw new ToolError('entries must be an array of 1 to 500 items');
        }
        const results = [];
        const valid = [];
        entries.forEach((entry, index) => {
            try {
                if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                    throw new ToolError('entry must be an object');
                }
                valid.push({ index, fields: validateEntryFields(entry) });
            } catch (err) {
                results.push({ index, ok: false, error: err instanceof ToolError ? err.message : 'invalid entry' });
            }
        });
        const existingCategories = new Set(await listCategoryNames(db, userId));
        const categoriesCreated = [];
        for (const { fields } of valid) {
            if (!existingCategories.has(fields.category)) {
                existingCategories.add(fields.category);
                categoriesCreated.push(fields.category);
            }
        }
        if (categoriesCreated.length > 0) {
            const catStmt = db.prepare('INSERT INTO categories (id, user_id, name) VALUES (?, ?, ?)');
            for (let i = 0; i < categoriesCreated.length; i += 50) {
                const chunk = categoriesCreated.slice(i, i + 50);
                await db.batch(chunk.map((name) => catStmt.bind(crypto.randomUUID(), userId, name)));
            }
        }
        const stmt = db.prepare(
            'INSERT INTO expenses (id, user_id, date, category, amount, type, note, recurring_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)'
        );
        const inserted = valid.map(({ index, fields }) => ({ index, id: crypto.randomUUID(), fields }));
        for (let i = 0; i < inserted.length; i += 50) {
            const chunk = inserted.slice(i, i + 50);
            await db.batch(
                chunk.map(({ id, fields }) =>
                    stmt.bind(id, userId, fields.date, fields.category, fields.amount, fields.type, fields.note)
                )
            );
        }
        for (const { index, id } of inserted) results.push({ index, ok: true, id });
        results.sort((a, b) => a.index - b.index);
        return {
            imported: inserted.length,
            failed: results.length - inserted.length,
            categoriesCreated,
            results,
        };
    },

    async get_setup_status(db, userId, _args, env) {
        return readSetupStatus(db, userId, env);
    },

    async complete_setup(db, userId, _args, env) {
        await ensureUserSetupSchema(db);
        await db.prepare('UPDATE users SET needs_setup = 0 WHERE id = ?').bind(userId).run();
        return readSetupStatus(db, userId, env);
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

// Returns { userId, scopes, authType, credentialId, fallbackClientName } or null.
async function authenticate(request, env) {
    const header = request.headers.get('Authorization') || '';
    const token = header.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    if (token.startsWith(PAT_PREFIX)) {
        const verified = await verifyPatToken(env.DB, token);
        if (!verified) return null;
        return {
            userId: verified.userId,
            scopes: [SCOPE_READ, SCOPE_WRITE],
            authType: 'pat',
            credentialId: verified.tokenId,
            fallbackClientName: 'PAT Client',
        };
    }
    if (token.startsWith(ACCESS_TOKEN_PREFIX)) {
        const verified = await verifyOAuthAccessToken(env.DB, token);
        if (!verified) return null;
        return {
            userId: verified.userId,
            scopes: verified.scopes,
            authType: 'oauth',
            credentialId: verified.grantId,
            fallbackClientName: verified.clientName || 'OAuth Client',
        };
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
    if (params?.arguments !== undefined && (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))) {
        return toolErrorResult('arguments must be a JSON object');
    }
    const args = params?.arguments || {};
    for (const [key, value] of Object.entries(args)) {
        if (value === null) {
            return toolErrorResult(`${key} must not be null; omit optional fields instead`);
        }
    }
    try {
        const data = await toolHandlers[name](env.DB, auth.userId, args, env);
        return toolResult(data);
    } catch (err) {
        if (err instanceof ToolError) return toolErrorResult(err.message);
        // Do not leak internals (or token material) to clients.
        return toolErrorResult('Tool execution failed');
    }
}

const scheduleAnalytics = (ctx, promise) => {
    const safe = Promise.resolve(promise).catch(() => {});
    if (typeof ctx?.waitUntil === 'function') {
        try {
            ctx.waitUntil(safe);
        } catch {
            // Never let waitUntil host errors break an MCP response.
        }
    }
};

export async function handleMcpRequest(request, env, ctx = {}) {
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
    const startedAt = Date.now();

    switch (method) {
        case 'initialize': {
            const requested = params?.protocolVersion;
            const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
                ? requested
                : SUPPORTED_PROTOCOL_VERSIONS[0];
            const clientName = typeof params?.clientInfo?.name === 'string' ? params.clientInfo.name : '';
            const clientVersion = typeof params?.clientInfo?.version === 'string' ? params.clientInfo.version : '';
            const userAgent = request.headers.get('User-Agent') || '';
            scheduleAnalytics(
                ctx,
                (async () => {
                    await recordMcpInitialize(env.DB, {
                        userId: auth.userId,
                        authType: auth.authType,
                        credentialId: auth.credentialId,
                        clientName,
                        clientVersion,
                        protocolVersion,
                        userAgent,
                    });
                    await recordMcpRpc(env.DB, {
                        userId: auth.userId,
                        authType: auth.authType,
                        credentialId: auth.credentialId,
                        fallbackClientName: auth.fallbackClientName,
                        explicitClientName: clientName,
                        method: 'initialize',
                        ok: true,
                        durationMs: Date.now() - startedAt,
                    });
                })()
            );
            return rpcResult(id, {
                protocolVersion,
                capabilities: { tools: { listChanged: false } },
                serverInfo: SERVER_INFO,
                instructions:
                    'Money Tracker ledger tools. On first connect, call get_setup_status. If needsSetup is true, run this setup wizard conversationally, one step at a time: (1) Categories — show the current categories from get_setup_status (defaults are pre-created), ask which to keep/remove/add, offer common options (food, transport, housing, utilities, shopping, entertainment, health, education, salary/income) if unsure, apply with add_category/delete_category. (2) Budget — ask all three parts (user may skip any, but ask each): monthly budget (show the pre-set default, ask keep/change/no limit — pass monthly: 0 for no limit); yearly budget (show the pre-set default, ask keep/change/no limit — pass yearly: 0 for no limit so the default is never left silently, especially after a monthly change; when set, yearly must be at least monthly * 12, state that minimum and offer monthly * 12 as the suggested default); per-category monthly or yearly limits for their main categories (offer step-1 categories, may decline; same yearly >= monthly * 12 rule when both are set). Save choices in one set_budget call. (3) Recurring — ask about fixed items (rent, subscriptions, insurance, salary); for each collect title, amount, category, type (pass type: "income" for recurring income like salary; defaults to "expense"), frequency (monthly/yearly), and the setting period: start date plus end date or duration (endDate is required; convert durations like 12 months to an endDate and confirm; never silently default the period), create with add_recurring. (4) First entry — invite e.g. "lunch 120" and save with add_expense. (5) Daily reminder (optional, never force) — ask if the user would like a daily check-in at a chosen time (e.g. 9:00 PM) where you proactively ask whether they have expenses to record; if yes and your platform supports scheduled reminders/tasks, create that daily reminder to check in and log via add_expense (if your platform does not support proactive schedules, mention that honestly and continue); if the user declines or skips, respect that and move on. (6) Finish — call complete_setup, then give a few usage examples: record by voice or text ("lunch 120"), ask for this month\'s summary, check how much budget is left, edit or delete an entry, add a recurring item. If the user declines or skips setup at any point, still call complete_setup so the wizard does not run again. Use get_month_summary for monthly totals, list_expenses for entries, and add_expense to record spending or income. Amounts are positive numbers; type distinguishes expense from income. Bulk import (import_expenses) is a Pro feature; if it returns UPGRADE_REQUIRED, tell the user to upgrade in the web app instead of retrying.'
            });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
            return new Response(null, { status: 202 });
        case 'ping':
            scheduleAnalytics(
                ctx,
                recordMcpRpc(env.DB, {
                    userId: auth.userId,
                    authType: auth.authType,
                    credentialId: auth.credentialId,
                    fallbackClientName: auth.fallbackClientName,
                    method: 'ping',
                    ok: true,
                    durationMs: Date.now() - startedAt,
                })
            );
            return rpcResult(id, {});
        case 'tools/list':
            scheduleAnalytics(
                ctx,
                recordMcpRpc(env.DB, {
                    userId: auth.userId,
                    authType: auth.authType,
                    credentialId: auth.credentialId,
                    fallbackClientName: auth.fallbackClientName,
                    method: 'tools/list',
                    ok: true,
                    durationMs: Date.now() - startedAt,
                })
            );
            return rpcResult(id, { tools: TOOLS.map(publicTool) });
        case 'tools/call': {
            if (!params || typeof params.name !== 'string') {
                return rpcError(id, -32602, 'Invalid params: tools/call requires a tool name');
            }
            const result = await handleToolsCall(env, auth, params);
            const firstText = result?.content?.[0]?.text || '';
            const upgradeBlocked = Boolean(result?.isError && /UPGRADE_REQUIRED/.test(firstText));
            scheduleAnalytics(
                ctx,
                recordMcpRpc(env.DB, {
                    userId: auth.userId,
                    authType: auth.authType,
                    credentialId: auth.credentialId,
                    fallbackClientName: auth.fallbackClientName,
                    method: 'tools/call',
                    toolName: params.name,
                    ok: !result?.isError,
                    upgradeBlocked,
                    durationMs: Date.now() - startedAt,
                })
            );
            return rpcResult(id, result);
        }
        default:
            if (isNotification) return new Response(null, { status: 202 });
            return rpcError(id, -32601, `Method not found: ${method}`);
    }
}
