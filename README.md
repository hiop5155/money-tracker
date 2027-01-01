# Money Tracker

A full-stack personal finance management application built with **React 19 (Vite)**, **Cloudflare Pages Functions (Hono)**, and **Cloudflare D1 (SQLite)**.

## Project Overview

The Money Tracker allows users to track their expenses and income, manage categories, and set detailed budgets. It features Google OAuth authentication, revocable Personal API Tokens (PAT), data visualization, recurring transaction management, and CSV import/export capabilities.

### Architecture & Tech Stack

- **Frontend:** React 19 (Vite), Tailwind CSS v4, Recharts, Lucide React (`client/`)
- **Backend (Production):** Cloudflare Pages Functions with Hono (`functions/api/[[route]].js` + `cf-api/`)
- **Database (Production):** Cloudflare D1 (`migrations/0001_initial_schema.sql`)
- **Authentication:** Google OAuth + 30-day JWT (`HS256`) + revocable Personal API Tokens (`mt_pat_...`)
- **Legacy Backend (Reference only):** `server/` (Express + MongoDB) and `api/` (Vercel)

## Features

- **User Authentication & API Access:**
    - Google OAuth sign-in issuing 30-day JWTs (fails closed if `JWT_SECRET` is unset).
    - **Personal API Tokens (PAT):** Create and revoke `mt_pat_...` tokens in Settings for external tools (e.g., Muse) to read/write ledger data without exposing login credentials.
    - **Account Management:** Atomic account and data deletion.
- **Transaction Tracking:**
    - Track both **Income** and **Expenses**.
    - Calendar interface for daily overview.
    - **Calculator Keypad** for easy amount input.
- **Advanced Search:** Filter transactions by keyword, date, category, and amount.
- **Recurring Transactions:** Set up automatic monthly or yearly records (deleting a rule removes only future records and preserves history; expired rules are visually dimmed).
- **Budgeting:**
    - Set monthly and yearly total budgets.
    - **Category Limits:** Set specific spending limits for individual categories.
    - **Remain Budget:** Real-time calculation of remaining budget while adding expenses.
- **Smart Analytics:**
    - **Trend Analysis:** Historical view with Year and Period (H1/H2) selection.
    - **AI Insights:** Local statistical engine for anomaly detection and burn rate warnings with actionable advice.
- **Data Visualization:** Interactive charts (Pie/Bar) to visualize spending and income patterns.
- **Dark Mode & Modern Design System:** Built-in dark/light theme with curated aesthetic tokens (Warm White `#F8F9FA`, Deep Charcoal `#0B0F17`, Surface `#121824`, and Double-Bezel cards).
- **Internationalization (i18n):** Multi-language engine supporting Traditional Chinese (`zh-TW`), English (`en-US`), Japanese (`ja-JP`), and Korean (`ko-KR`).
- **Bento Financial Dashboard:** Real-time remaining budget calculations, dynamic daily spending limits, micro progress bars, and rounded calendar grid with `tabular-nums` anti-jitter typography.
- **Data Import/Export:** Robust multi-language CSV import/export compatible with Daily Budget (天天記帳) and cross-language column headers.

## Testing & Quality Assurance

Automated checks run via GitHub Actions (`.github/workflows/ci.yml`):

- **Frontend:** Vitest + React Testing Library (`npm test --prefix client -- --run`) and ESLint (`npm run lint --prefix client`)
- **Cloudflare Functions API:** Node.js `node:test` + `node:sqlite` D1 mock (`npm run test:functions`)

See [TESTING.md](./TESTING.md) for full documentation.

## Getting Started

### Prerequisites

- Node.js v22+ (required for `node:sqlite` in Functions API tests)
- Wrangler CLI (`npx wrangler`) for local Cloudflare Pages / D1 preview

### Installation & Development

From the project root:

```bash
# Install root and frontend dependencies
npm install
npm install --prefix client

# Run frontend dev server (http://localhost:5173)
npm run dev --prefix client

# Build frontend
npm run build --prefix client

# Run tests
npm run test:functions
npm test --prefix client -- --run
```

### Cloudflare Pages Secrets (Production)

Configure these secrets in Cloudflare Pages (**Settings → Variables and Secrets**):
- `JWT_SECRET` (required — login and JWT verification fail closed if unset)
- `PRO_ADMIN_EMAILS` (optional, comma-separated admin emails)
- `HELIO_API_KEY` / `HELIO_WEBHOOK_SECRET` (optional, for Helio payments)

## Development Conventions

- **Production API:** ES Modules in `functions/api/[[route]].js` and `cf-api/`. Helper modules live outside `functions/` so Cloudflare Pages does not expose them as routes.
- **Frontend:** Built with React and Vite using ES Modules (`client/`).
- **Security:** Data routes require a valid JWT or PAT; sensitive routes (token management, account deletion, payment) require a login JWT. Users can only access their own data.

## Code Formatting

This project uses **Prettier** for consistent code formatting.

**Server:**

```bash
cd server
npm run format
```

**Client:**

```bash
cd client
npm run format
```
