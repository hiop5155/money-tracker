# Testing Guide

This project includes automated tests for both the Cloudflare Pages Functions API and the React frontend, executed automatically by GitHub Actions (`.github/workflows/ci.yml`).

## Cloudflare Functions API Tests (Node.js `node:test` + `node:sqlite`)

Located in `tests/functions-api.test.mjs` (requires Node.js 22+).

- Runs directly against `functions/api/[[route]].js` (`cf-api/`) using an in-memory `node:sqlite` wrapper that emulates Cloudflare D1.
- Covers authentication (401, fail-closed missing `JWT_SECRET`, expired JWT), Personal API Tokens (PAT lifecycle, hash-only storage, 403 on sensitive routes, revocation, deleted-user `INNER JOIN`), per-user data isolation, recurring rule deletion (future-only), and atomic account deletion.

### Run Functions API Tests

```bash
npm run test:functions
```

## Frontend Tests (React / Vitest)

Located in `client/src/tests/`.

- `insightEngine.test.js`: Unit tests for Smart Insight logic.
- `components.test.jsx`: Component tests for `ExpenseModal`, `InsightCard`, etc.
- `proUpgradeModal.test.jsx`: Pro subscription modal rendering and flows.
- `refactor_verification.test.jsx`: UI regression tests.

### Run Frontend Tests & Lint

```bash
npm run lint --prefix client
npm test --prefix client -- --run
npm run build --prefix client
```

## Legacy Backend Tests (Express / Jest)

Located in `server/tests/` (`logic.test.js`, `api.test.js`) for the legacy Express + MongoDB server. These are not part of the Cloudflare Pages production path.
