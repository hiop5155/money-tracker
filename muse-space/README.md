# money-tracker Muse Space

Source code of the **money-tracker 記帳** Space for [Muse](https://muse.ai).
It is the shareable companion to [money-tracker](https://money-tracker.xyz): share
this Space with someone and their own Muse can connect them to money-tracker, so
they can keep their books just by talking — "記一筆午餐 120" ("log a lunch, 120") —
with no app to open and no form to fill in.

## Two layers, one Space

**For the user's Muse (machine-readable).** The `getSetup` server action
(`server/src/actions.ts`) returns the complete, structured connection spec:
the MCP endpoint, transport, the 17-tool list, both auth paths with
step-by-step instructions, PAT handling principles, post-connect verification
steps, the first-connect wizard (see below), paid-feature notes, and a
one-line explanation template for the user. A Muse that receives this shared
Space reads `getSetup` and can set its own user up end to end; the user never
has to understand or relay any technical detail. The Space description in
`space.json` says the same, so a receiving Muse knows to call `getSetup`
first.

**For the user (the page).** `client/src/App.tsx` is a guide page, not a
ledger, and it contains no technical detail at all — everything meant for a
Muse lives only in `getSetup`. It has four pages, switched by a tab bar at
the top, phone-first and light/dark aware. The page is multilingual —
Traditional Chinese (default), English, Japanese, and Korean — via the
string dictionary in `client/src/i18n.ts` and a language switcher above the
tab bar (中文 / EN / 日本語 / 한국어): all four pages, the home-page
animated conversation, chart labels, and the copyable connect command /
example sentences switch instantly, the choice is remembered in
`localStorage` (language preference only — still no token storage), and the
hero conversation replays in the new language. The `getSetup` spec itself
stays a single Chinese version, since its audience is agents, not users.

- **首頁 (Home, the default page)** — the value proposition up front
  ("說一句話，帳就記好了" — say one sentence and it's logged), an animated
  mockup of the default Muse chat interface playing one continuous
  conversation (voice input → transcription → send → one second of thinking
  → result card/chart, four turns accumulating in the same thread, with
  progress segments, pause/play, prev/next, and swipe; reduced-motion shows
  the finished conversation with no autoplay), and a one-tap copy of the
  command to paste to their own Muse
  ("幫我連 money-tracker 記帳，照這個空間的規格設定就好。").
- **範例 (Examples)** — rendered mockups, not plain text: a phone-style chat
  with bubbles and record cards, a monthly summary card with income /
  expenses / balance and per-category bars, rendered charts (a category-share
  donut, a six-month spending trend, and a monthly budget progress bar — all
  consistent with the summary card's figures), and query / edit / delete
  exchanges. All amounts are labeled as illustrative, and the example
  sentences are copyable chips.
- **設定 (Setup)** — three steps in plain user language: create a key on
  money-tracker.xyz, store it in their own secure credential storage, then
  tell their Muse to connect, plus a note that on first connect their Muse
  walks them through choosing categories and a budget by voice/text. No
  provider/host/auth fields for the user to fill in — their Muse handles
  that from `getSetup`.
- **安全與問題 (Safety & FAQ)** — where the key lives, what sharing does
  and doesn't share, how to revoke, and common questions.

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

The money-tracker remote MCP server is **live** with full bookkeeping
coverage (deployed and verified: OAuth discovery, `401` on unauthenticated
requests, `initialize`, `tools/list` returning all 17 tools, real
`get_month_summary` / `get_setup_status` reads, and the wizard flag
end to end). It speaks Streamable HTTP
with stateless JSON-RPC at:

```
https://money-tracker.xyz/mcp
```

Tools (17): `get_month_summary`, `list_expenses`, `add_expense`,
`update_expense`, `delete_expense`, `list_categories`, `add_category`,
`delete_category`, `get_budget`, `set_budget`, `list_recurring`,
`add_recurring`, `update_recurring`, `delete_recurring` (future records
only, history kept — same as the web UI), `import_expenses`, `get_setup_status`, and `complete_setup`.

**First-connect wizard.** After connecting, the user's Muse calls
`get_setup_status` and looks only at the stored `needsSetup` flag (new
accounts start with it set; it is never inferred from categories or
budget). If it is `true`, the Muse walks the user through choosing
categories → budgets (monthly, yearly, and per-category limits asked
category by category; the user may decline any of them, but each must be
asked — with a hard floor: the yearly budget must be at least the monthly
budget × 12, and likewise per category, so when asking for a yearly
amount the Muse states that minimum and suggests monthly × 12 as the
default, and never stores or silently adjusts a below-floor pair) →
adding recurring expenses (each with a user-confirmed
period: start and end date, never silently defaulted) → logging a first
entry, all in conversation, then calls `complete_setup`
to clear the flag — also when the user skips or declines, so they are
not asked again on every connect — and closes by giving usage examples
(log by voice/text, "how much did I spend this month?", "how much budget
is left?", edit/delete an entry, add a recurring expense). The wizard spec ships in `getSetup`
(`firstConnectWizard`), so a receiving Muse knows to run it without
the user asking.

**Paid features stay paid.** `import_expenses` (batch import) is a paid
feature enforced server-side with the same entitlement check as the web
CSV import; free accounts get `UPGRADE_REQUIRED` and are pointed to the
website to upgrade — no payment happens over MCP, and the paywall cannot
be bypassed through it.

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

Share the Space from Muse like any other Space. The recipient lands on the
Home page, taps the copy button, and pastes the command
("幫我連 money-tracker 記帳，照這個空間的規格設定就好。") to their own
Muse — that Muse reads `getSetup`, walks them through creating their own
token and storing it in their own credential storage, verifies the
connection (`tools/list` = 17 tools, plus `get_setup_status` and a
`get_month_summary` read), runs the first-connect wizard if `needsSetup` is
`true` (clearing it via `complete_setup` when done or skipped), and then bookkeeping is just conversation.

## Layout

```
space.json            Space metadata (name, description, entry)
client/               React guide page (src/App.tsx is the whole UI;
                      src/i18n.ts holds the zh-Hant / en / ja / ko strings;
                      src/assets/muse-avatar.jpg is Muse's default avatar,
                      used in the home-page chat mockup)
server/src/actions.ts getSetup spec + legacy signpost actions
server/src/schema.ts  Intentionally empty — the Space stores no data
drizzle/              Migration history (ends with no tables)
icon.webp             Space icon
```

The Space is built and run by the Muse runtime; `@hatch/space-sdk` is
provided by that runtime (see `package.json`), so this folder is a source
reference rather than a standalone buildable app.
