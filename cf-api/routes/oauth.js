import { jwtAuth } from '../middleware/auth.js';
import { listGrants, revokeGrantForUser } from '../oauth.js';

// Connected-app (OAuth grant) management for the settings UI.
// Login JWT only: PATs and OAuth tokens cannot list or revoke grants.
export function registerOAuthRoutes(app) {
    app.get('/oauth/grants', jwtAuth, async (c) => {
        try {
            const grants = await listGrants(c.env.DB, c.get('userId'));
            return c.json({ grants, code: 'OAUTH_GRANTS_LISTED' });
        } catch (err) {
            return c.json({ error: 'Failed to list connected apps', code: 'OAUTH_GRANTS_LIST_FAILED' }, 500);
        }
    });

    app.delete('/oauth/grants/:id', jwtAuth, async (c) => {
        try {
            const revoked = await revokeGrantForUser(c.env.DB, c.get('userId'), c.req.param('id'));
            if (!revoked) {
                return c.json({ error: 'Connection not found or already revoked', code: 'OAUTH_GRANT_NOT_FOUND' }, 404);
            }
            return c.json({ success: true, code: 'OAUTH_GRANT_REVOKED', message: 'Connection revoked' });
        } catch (err) {
            return c.json({ error: 'Failed to revoke connection', code: 'OAUTH_GRANT_REVOKE_FAILED' }, 500);
        }
    });
}
