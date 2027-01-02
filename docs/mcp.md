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
| `add_category` | Add a category | `ledger:write` |
| `delete_category` | Delete a category; existing entries keep the category name as text | `ledger:write` |
| `get_budget` | Monthly/yearly budget and per-category limits (`isSet: false` if never saved) | `ledger:read` |
| `set_budget` | Update budget fields; `categoryLimits` replaces the whole list | `ledger:write` |
| `list_recurring` | List recurring (fixed) income/expense rules | `ledger:read` |
| `add_recurring` | Add a monthly/yearly recurring rule; occurrences are generated immediately | `ledger:write` |
| `update_recurring` | Update a rule; future generated entries are regenerated, history is kept | `ledger:write` |
| `delete_recurring` | Delete a rule and its future generated entries; history is kept | `ledger:write` |
| `import_expenses` | Bulk-import up to 500 entries from a structured array (**Pro feature**) | `ledger:write` |
| `get_setup_status` | Setup flag, categories, budget, recurring/entry counts, and plan — for first-connect setup | `ledger:read` |
| `complete_setup` | Clear the setup flag after the wizard (or when the user skips it); returns updated status | `ledger:write` |

Amounts are positive numbers; `type` (`expense` / `income`) carries the sign.
Dates use `YYYY-MM-DD`; defaults use the Asia/Taipei timezone.

Plan gating matches the web app: bulk import (`import_expenses`, the MCP
equivalent of CSV import) requires a Pro plan and returns an
`UPGRADE_REQUIRED` tool error for free accounts. Categories, budgets, and
recurring rules have no plan restriction, same as the REST API. Upgrading
happens in the web app (Settings → membership); MCP never takes payment.

## First-connect setup wizard

New accounts start with a stored `needs_setup` flag of 1 (existing accounts
are 0). Agents should call `get_setup_status` when connecting for the first
time. If `needsSetup` is true, walk the user through setup conversationally —
note new accounts already have default categories and a default budget, so
confirm/adjust rather than assuming they are missing:

1. Confirm categories → `add_category` / `delete_category`
2. Budgets — ask all three parts (the user may skip any, but each must be
   asked): monthly budget, yearly budget (show the pre-set default and ask
   keep/change/no limit — pass `0` for no limit so defaults are not left
   silently, especially after a monthly change; when set, yearly must be at
   least monthly × 12 — state that minimum and offer monthly × 12 as the
   suggested default), and per-category monthly or yearly limits for their
   main categories → one `set_budget` call with whatever they chose. The
   server enforces yearly ≥ monthly × 12 on every budget write (MCP and REST,
   including per-category limits; 0 means no limit).
3. Ask about fixed recurring items (rent, subscriptions, salary); for each,
   specify `type: "income"` for recurring income (defaults to `"expense"`),
   and ask the setting period — start date plus end date or duration
   (`endDate` is required; convert durations like "12 months" to an
   `endDate` and confirm it; never silently default the period) →
   `add_recurring`
4. Invite them to record their first entry with `add_expense`
5. Call `complete_setup` to clear the flag, then give the user a few usage
   examples: record by voice or text ("lunch 120"), ask for this month's
   summary, check how much budget is left, edit or delete an entry, and add
   a recurring item. If the user declines or skips setup, still call
   `complete_setup` so the wizard does not run again on the next connect.

The server `instructions` returned by `initialize` describe the same flow, so
clients pick it up automatically.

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
