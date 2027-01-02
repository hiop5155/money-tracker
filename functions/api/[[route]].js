import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { handle } from 'hono/cloudflare-pages';
import { registerAuthRoutes } from '../../cf-api/routes/auth.js';
import { registerLedgerRoutes } from '../../cf-api/routes/ledger.js';
import { registerRecurringRoutes } from '../../cf-api/routes/recurring.js';
import { registerUtilityRoutes } from '../../cf-api/routes/utilities.js';
import { registerPaymentRoutes } from '../../cf-api/routes/payment.js';
import { registerOAuthRoutes } from '../../cf-api/routes/oauth.js';
import { registerAdminRoutes } from '../../cf-api/routes/admin.js';

const app = new Hono().basePath('/api');

// Restrict browser CORS to trusted origins (non-browser clients like Muse do not send Origin and are unaffected)
const ALLOWED_ORIGIN_PATTERNS = [
    /^https:\/\/([a-z0-9-]+\.)?money-tracker\.xyz$/i,
    /^https:\/\/([a-z0-9-]+\.)?money-tracker-6f5\.pages\.dev$/i,
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];

const isAllowedOrigin = (origin, env) => {
    if (!origin) return null;
    if (ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(origin))) return origin;
    const extra = (env?.CORS_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    return extra.includes(origin) ? origin : null;
};

app.use(
    '*',
    cors({
        origin: (origin, c) => isAllowedOrigin(origin, c.env),
    })
);

registerAuthRoutes(app);
registerLedgerRoutes(app);
registerRecurringRoutes(app);
registerUtilityRoutes(app);
registerPaymentRoutes(app);
registerOAuthRoutes(app);
registerAdminRoutes(app);

export const onRequest = handle(app);
