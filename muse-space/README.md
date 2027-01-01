# money-tracker Muse Space

Source code of the **money-tracker 記帳** Space for [Muse](https://muse.ai).
It is the shareable companion to [money-tracker](https://money-tracker.xyz): share
this Space with someone and their own Muse can connect them to money-tracker, so
they can keep their books just by talking — "記一筆午餐 120" ("log a lunch, 120") —
with no app to open and no form to fill in.

## Two layers, one Space

**For the user's Muse (machine-readable).** The `getSetup` server action
(`server/src/actions.ts`) returns the complete, structured connection spec:
the MCP endpoint, transport, tool list, both auth paths with step-by-step
instructions, PAT handling principles, post-connect verification steps, and a
one-line explanation template for the user. A Muse that receives this shared
Space reads `getSetup` and can set its own user up end to end; the user never
has to understand or relay any technical detail. The Space description in
`space.json` says the same, so a receiving Muse knows to call `getSetup`
first.

**For the user (the page).** `client/src/App.tsx` is a guide page, not a
ledger: the value proposition up front, a labeled example conversation,
copyable example sentences, a one-tap copy of the command to paste to their
own Muse ("幫我連 money-tracker MCP…"), three setup steps, a safety
checklist, and an FAQ. Phone-first, light/dark aware.

## No PAT ever touches this Space

This Space never receives, stores, or forwards anyone's money-tracker
personal API token (PAT), and it has no ledger UI and no database tables
(`server/src/schema.ts` is intentionally empty; the migrations in `drizzle/`
are the history of earlier designs, ending with dropping the old connection
table entirely). The legacy actions (`getStatus`, `connectPat`, `getData`,
`addExpense`, …) are signposts only: they accept no token (`connectPat`
takes a strict empty object, so a token argument is rejected outright),
store nothing, and return guidance pointing at `getSetup`.

Each person creates their own API token on the money-tracker.xyz settings
page and stores it in their own Muse secure credential storage as a custom
connector (provider `money-tracker`, host `money-tracker.xyz`, Bearer header
auth). Sharing this Space shares only the connection method — never anyone's
account, token, or ledger. Everyone connects their own account and sees only
their own books, and anyone can revoke their token at any time from the
money-tracker settings page.

## The MCP connection

money-tracker exposes a remote MCP server (Streamable HTTP, stateless
JSON-RPC) at:

```
https://money-tracker.xyz/mcp
```

Tools: `get_month_summary`, `list_expenses`, `add_expense`,
`update_expense`, `delete_expense`, `list_categories`.

Two auth paths:

- **PAT Bearer** — for Muse and other clients that accept a bearer token
  (Claude Code, Cursor, …). Create an API token in money-tracker settings
  and send it as `Authorization: Bearer <PAT>`.
- **OAuth 2.1** — for web MCP clients that only do OAuth (Claude.ai,
  ChatGPT, …), with discovery at
  `/.well-known/oauth-protected-resource` and
  `/.well-known/oauth-authorization-server`.

Full connection docs, including per-client examples, live in
[`docs/mcp.md`](../docs/mcp.md) in the money-tracker repo.

## Sharing

Share the Space from Muse like any other Space. The recipient opens it,
taps the copy button, and pastes the command to their own Muse — that Muse
reads `getSetup`, walks them through creating their own token and storing it
in their own credential storage, verifies the connection (`tools/list` plus
a `get_month_summary` read), and then bookkeeping is just conversation.

## Layout

```
space.json            Space metadata (name, description, entry)
client/               React guide page (src/App.tsx is the whole UI)
server/src/actions.ts getSetup spec + legacy signpost actions
server/src/schema.ts  Intentionally empty — the Space stores no data
drizzle/              Migration history (ends with no tables)
icon.webp             Space icon
```

The Space is built and run by the Muse runtime; `@hatch/space-sdk` is
provided by that runtime (see `package.json`), so this folder is a source
reference rather than a standalone buildable app.
