# ERP

Multi-tenant SaaS ERP for Indian manufacturing, agri-commodity and food-processing groups.
Requirements: `BRD_ERP_01` (product owner: Neeraj). Work is tracked on the ERP board in Snaprows (collab).

## Status

**Phase 0 — Ledger Core (in progress).** A tenant can set up its structure, post balanced journals under
maker-checker, reverse them, load and lock opening balances, and produce a trial balance. Rules are specified in
the *ERP FICO core addendum* (decisions of 19 Dec 2026).

## Layout

| Path | What |
| --- | --- |
| `db/migrations/` | PostgreSQL 16 schema. Business rules (balancing, periods, numbering, approvals, immutability, audit chain, tenant isolation) are enforced in the database. |
| `db/tests/` | SQL smoke test, run as the restricted `erp_app` login so row-level security is live. |
| `db/seed/` | Synthetic pilot tenant "ABG": a test datafeed only, not a real company. |
| `api/` | NestJS (TypeScript) API. Every request runs in one transaction with tenant and user set. |
| `frontend/` | React (Vite) screens: journal entry, approval inbox, journal display and reversal, trial balance, partner ledger, posting periods, SAP T-code search. `e2e/flow.js` walks the whole flow in Chrome. |

## Run locally

```bash
createdb erp
psql -d erp -f db/migrations/0001_ledger_core.sql
psql -d erp -f db/seed/0001_synthetic_abg.sql
cd api && npm install
DATABASE_URL=postgres://erp_app@localhost/erp AUTH_MODE=dev npm run dev
# second terminal
cd frontend && npm install && npm run dev     # http://localhost:5173, pick a synthetic user to sign in
```

Phase 0 uses development sign-in: send `X-Tenant-Id` and `X-User-Id` headers (seeded IDs are in
`db/seed/0001_synthetic_abg.sql`). Production sign-in replaces it before any real data is loaded.

## API (v1)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Liveness |
| GET | `/api/v1/me` | Current user, roles and approval limit per LE |
| GET | `/api/v1/lookups?le=` | Accounts, business places, profit and cost centres, partners for entry screens |
| GET | `/api/v1/journals?le=&status=&inbox=1` | Journal list; `inbox=1` = submitted by others |
| GET | `/api/v1/dev/users?tenant=` | Dev sign-in only (refused unless AUTH_MODE=dev) |
| GET | `/api/v1/legal-entities` | Legal entities of the tenant |
| GET | `/api/v1/accounts?le=XYZL` | Chart of accounts with LE settings |
| POST | `/api/v1/journals` | Create a draft journal (JV or OB) using codes |
| GET | `/api/v1/journals/:id` | Journal with lines |
| POST | `/api/v1/journals/:id/submit` | Maker submits (rules checked) |
| POST | `/api/v1/journals/:id/approve` | Checker approves and posts (number assigned) |
| POST | `/api/v1/journals/:id/reject` | Checker rejects with a note |
| POST | `/api/v1/journals/:id/reverse` | Reverse a posted journal |
| GET / POST | `/api/v1/periods/:le/:fy[/:period]` | View / open or close periods per role group |
| GET | `/api/v1/reports/trial-balance?le=&fy=` | Trial balance, INR and group currency |
| GET | `/api/v1/reports/bp-ledger?le=&bp=` | Business partner ledger |
| GET | `/api/v1/audit/verify` | Verify the tenant's audit hash chain |

Rule violations return HTTP 422 with a code such as `ERP-FI-001` (unbalanced) or `ERP-WF-004` (self-approval).

## Tests

```bash
psql -d erp_test -f db/tests/0001_ledger_core_smoke.sql   # 32 database checks
cd api && npm test                                        # 16 API tests
cd frontend && node e2e/flow.cjs                           # browser walk-through (API + preview running)
```
