import { jwtAuth, isAdminEmail } from '../middleware/auth.js';
import { getMcpStats } from '../mcp-analytics.js';

export function registerAdminRoutes(app) {
    // ==========================================
    // Admin MCP / AI Usage Analytics (/api/admin/mcp-stats)
    // Login JWT + PRO_ADMIN_EMAILS only (fails closed if unset).
    // ==========================================
    app.get('/admin/mcp-stats', jwtAuth, async (c) => {
        if (!isAdminEmail(c.env, c.get('userEmail'))) {
            return c.json({ error: 'Admin access required', code: 'ADMIN_ONLY' }, 403);
        }
        try {
            const daysParam = c.req.query('days');
            const days = daysParam !== undefined ? Number(daysParam) : 30;
            const stats = await getMcpStats(c.env.DB, { days });
            return c.json({ ...stats, code: 'MCP_STATS_OK' });
        } catch (err) {
            return c.json({ error: 'Failed to load MCP stats: ' + err.message, code: 'MCP_STATS_FAILED' }, 500);
        }
    });
}
