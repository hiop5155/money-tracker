# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) and other coding agents when working with code in this repository.

## Project Overview

Money Tracker is a full-stack personal finance app deployed on **Cloudflare Pages + Cloudflare D1**.
- **Frontend:** React 19 + Vite + Tailwind CSS v4 (`client/`), i18n (`zh-TW`, `en-US`, `ja-JP`, `ko-KR`).
- **Production Backend:** Cloudflare Pages Functions using **Hono** (`functions/api/[[route]].js`) + modular routes in `cf-api/` + **Cloudflare D1** (`migrations/0001_initial_schema.sql`).
- **Legacy Backend (reference only):** `server/` (Express + MongoDB) and `api/` + `vercel.json` are legacy pre-Cloudflare files. Do not add new production features to `server/` unless explicitly requested.

## Commands

### Root
```bash
npm install                    # Install root deps (Hono, Prettier)
npm run build                  # Build client for Cloudflare Pages
npm run test:functions         # Run Cloudflare Functions API tests (node:test + node:sqlite)
npm run format                 # Format entire project with Prettier
```

### Frontend (from `client/`)
```bash
npm run dev                    # Start Vite dev server on port 5173
npm run build                  # Production build to client/dist/
npm run lint                   # Run ESLint
npm test -- --run              # Run Vitest + React Testing Library tests once
npm run format                 # Prettier formatting
```

### Cloudflare D1 Migrations
```bash
npx wrangler d1 migrations apply money-tracker-db --local
npx wrangler d1 migrations apply money-tracker-db --remote
```

## Architecture

### Cloudflare Pages Functions API (`functions/api/[[route]].js` + `cf-api/`)
- Entrypoint: `functions/api/[[route]].js` mounts Hono on `/api` and registers routes from `cf-api/routes/`:
  - `cf-api/middleware/auth.js` — `auth` (accepts login JWT or `mt_pat_` PAT), `jwtAuth` (login JWT only), `ensureApiTokensSchema`, Pro status helpers.
  - `cf-api/routes/auth.js` — Google OAuth (`/api/auth/google`, 30-day JWT `exp`), account deletion (`/api/auth/delete`), PAT CRUD (`/api/api-tokens`).
  - `cf-api/routes/ledger.js` — `/api/data`, `/api/expenses`, `/api/categories`, `/api/budget`.
  - `cf-api/routes/recurring.js` — `/api/recurring` (deleting a rule deletes only future expenses `date > today` in UTC+8; past/today records are preserved).
  - `cf-api/routes/utilities.js` — `/api/stocks/price/:ticker`, `/api/import/csv`.
  - `cf-api/routes/payment.js` — Helio Web3 payment status, cancel, and webhook routes.
  - `cf-api/routes/oauth.js` — connected-app (OAuth grant) list/revoke for settings UI (`/api/oauth/grants`, `jwtAuth` only).
- **MCP server + OAuth 2.1:** `functions/mcp.js` (`POST /mcp`, Streamable HTTP, stateless; implementation `cf-api/mcp.js`), `functions/oauth/[[route]].js` (dynamic registration, consent reusing Google sign-in, token, revoke; implementation `cf-api/oauth.js`), discovery metadata under `functions/.well-known/`. Auth: PAT Bearer (full ledger access) or OAuth access token (scoped `ledger:read`/`ledger:write`); login JWT is not accepted on `/mcp`. See `docs/mcp.md`.
- **Note on Cloudflare Pages routing:** Helper modules must live outside `functions/` (in `cf-api/`) so Cloudflare Pages does not expose them as HTTP routes.

### Important Patterns
- **Secrets & Fail-Closed Auth:** `JWT_SECRET` must be set as a Cloudflare Pages secret; signing and verification fail closed with `500 SERVER_MISCONFIGURED` if unset.
- **Personal API Tokens (PAT):** Prefix `mt_pat_`, SHA-256 hash stored in `api_tokens`. Allowed on ledger endpoints (`auth`), blocked with `403` on sensitive endpoints (`jwtAuth`).
- **Data Isolation:** Every D1 query filters by `user_id`.
- **AI Insights:** Local statistical engine (`client/src/utils/insightEngine.js`) — no external AI API calls.

### Test Files & CI
- `tests/functions-api.test.mjs` — Cloudflare Functions API integration tests (`node:test` + `node:sqlite`)
- `tests/mcp-oauth.test.mjs` — MCP endpoint + OAuth 2.1 flow tests (same harness)
- `client/src/tests/*.test.{js,jsx}` — Frontend unit & component tests (Vitest)
- `.github/workflows/ci.yml` — Runs client lint, build, Vitest, and Functions API tests on PRs and pushes to `main`.
- `server/openapi.yaml` — OpenAPI 3.0 specification for the API.
