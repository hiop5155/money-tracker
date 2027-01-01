# Money Tracker MCP Server

Money Tracker exposes a remote [Model Context Protocol](https://modelcontextprotocol.io)
server so AI agents can read and write your ledger. Any MCP client can connect;
each user authorizes access to **their own** account only.

- **Endpoint:** `https://money-tracker.xyz/mcp` (Streamable HTTP, stateless)
- **Protocol versions:** `2025-11-25`, `2025-06-18`, `2025-03-26`
- **Authentication:** OAuth 2.1 (for web clients) or a personal API token
  (PAT) as a Bearer token (for programmatic clients)

## Tools

| Tool | Description | Scope |
| --- | --- | --- |
| `get_month_summary` | Monthly income/expense/net totals with per-category breakdown | `ledger:read` |
| `list_expenses` | List entries, newest first; filter by `month` / `category`, capped by `limit` (max 200) | `ledger:read` |
| `list_categories` | List your category names | `ledger:read` |
| `add_expense` | Add an entry (`amount`, `category`, optional `date`/`type`/`note`) | `ledger:write` |
| `update_expense` | Update fields of an entry by `id` | `ledger:write` |
| `delete_expense` | Delete an entry by `id` | `ledger:write` |

Amounts are positive numbers; `type` (`expense` / `income`) carries the sign.
Dates use `YYYY-MM-DD`; defaults use the Asia/Taipei timezone.

Neither PATs nor OAuth tokens can manage API tokens, delete your account, or
access payment settings. Those operations require your normal login.

## Option A: OAuth (Claude.ai, ChatGPT, other web MCP clients)

Add a custom connector / MCP server in your client with the URL:

```
https://money-tracker.xyz/mcp
```

The client discovers the authorization server automatically
(`/.well-known/oauth-protected-resource` →
`/.well-known/oauth-authorization-server`), registers itself dynamically, and
sends you to Money Tracker to sign in with Google and approve access. No token
copying is involved.

- Authorization code flow with mandatory PKCE (S256)
- Access tokens live 1 hour; refresh tokens up to 30 days, rotated on use
- Scopes: `ledger:read`, `ledger:write` (write implies read)
- Revoke a connection anytime in Money Tracker **Settings → Connected Apps
  (MCP)**; revocation takes effect immediately

## Option B: Personal API token (programmatic clients)

1. Sign in at <https://money-tracker.xyz> and open **Settings → API Tokens**.
2. Create a token (name it after the client, e.g. `Claude Code`) and copy it.
   It is shown once; only its hash is stored.
3. Configure your client to send it as a Bearer token to the MCP endpoint.

Revoke the token in Settings at any time to cut off access.

### Muse (custom connector in your own Secure Vault)

Create a custom connector named `money-tracker` in your own Muse Secure Vault
(provider `money-tracker`, host `money-tracker.xyz`, Bearer header) and paste
your PAT there. Your Muse then calls the MCP endpoint (or the REST API) with
the token from your vault — the token never enters chat or any shared Space.

### Claude Code

```bash
claude mcp add --transport http money-tracker https://money-tracker.xyz/mcp \
  --header "Authorization: Bearer mt_pat_YOUR_TOKEN"
```

Or in `.mcp.json` (keep the token in an environment variable, not in git):

```json
{
  "mcpServers": {
    "money-tracker": {
      "type": "http",
      "url": "https://money-tracker.xyz/mcp",
      "headers": { "Authorization": "Bearer ${MONEY_TRACKER_PAT}" }
    }
  }
}
```

### Cursor

In `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "money-tracker": {
      "url": "https://money-tracker.xyz/mcp",
      "headers": { "Authorization": "Bearer mt_pat_YOUR_TOKEN" }
    }
  }
}
```

### Generic JSON-RPC (curl)

```bash
# Discover tools
curl -s https://money-tracker.xyz/mcp \
  -H "Authorization: Bearer mt_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Record an expense
curl -s https://money-tracker.xyz/mcp \
  -H "Authorization: Bearer mt_pat_YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"add_expense","arguments":{"amount":120,"category":"lunch","note":"noodles"}}}'
```

Unauthenticated requests return `401` with a `WWW-Authenticate` header pointing
at the Protected Resource Metadata, which is how OAuth clients start the flow.

## Security notes

- Store your PAT only in your own credential storage (password manager,
  Secure Vault, environment variable). Never paste it into chat, shared
  documents, or shared Spaces — anyone holding it can read and write your
  ledger until you revoke it.
- Prefer OAuth where the client supports it: tokens are short-lived, scoped,
  and revocable per connection.
- Sharing these instructions shares no access: every user connects their own
  account with their own credential.
