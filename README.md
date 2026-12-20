# ERP

Multi-tenant SaaS ERP for Indian manufacturing, agri-commodity and food-processing groups.
Requirements: `BRD_ERP_01` (product owner: Neeraj). Work is tracked on the ERP board in Snaprows (collab).

## Status

**Phase 0 — Ledger Core (in progress).** Production sign-in is in place. A tenant can set up its structure, post balanced journals under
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
psql -d erp -f db/migrations/0002_auth.sql
psql -d erp -f db/migrations/0003_permissions_numbering_evidence.sql
psql -d erp -f db/migrations/0004_gst_series_ob_acceptance.sql
psql -d erp -f db/migrations/0005_org_coding_segments_cc_templates.sql
psql -d erp -f db/migrations/0006_structured_periods_material_group.sql
psql -d erp -f db/migrations/0007_material_master.sql
psql -d erp -f db/migrations/0008_org_master_details.sql
psql -d erp -f db/migrations/0009_pin_state_check.sql
psql -d erp -f db/migrations/0010_cost_centre_definitions.sql
psql -d erp -f db/migrations/0011_group_departments.sql
psql -d erp -f db/seed/0001_synthetic_abg.sql
cd api && npm install
DATABASE_URL=postgres://erp_app@localhost/erp AUTH_MODE=dev npm run dev   # or AUTH_MODE=session MFA_KEY=... COOKIE_SECURE=false
# second terminal
cd frontend && npm install && npm run dev     # http://localhost:5173, pick a synthetic user to sign in
```

## Run it on your own Windows computer

Synthetic test data only, dev sign-in (pick a test user), nothing leaves the computer.

1. First time: double-click `install-erp.cmd` (from the installer zip, or `scripts\windows\` in the repository).
   It installs Git, Node.js 20+ and PostgreSQL 16 binaries if missing (via winget / EDB download), downloads the code to
   `C:\dev\ERP` (branch `phase0-ledger-core`; GitHub asks you to sign in if the repository is private), creates a private
   database in `%LOCALAPPDATA%\ERP-local` on port 5433 (localhost only, no password), loads all migrations and the
   synthetic test company, and installs the packages.
2. Every day: `C:\dev\ERP\scripts\windows\start-local.cmd` starts the database, the API (:3000) and the web app, and
   opens http://localhost:5173. `stop-local.cmd` stops everything.
3. After pulling new code with new migrations: `scripts\windows\setup-local.cmd -Reset` rebuilds the local database
   from scratch (test data only).

An installed PostgreSQL 16 or 17 is used if present (its own service is left alone; the ERP runs a separate local
database on port 5433).

## Controls (decisions of 19 Dec 2026)

- **Roles are sets of permissions** (`journal.view/create/edit/delete/approve/approve_above_limit/post_direct/reverse`,
  `period.manage/reopen`, `migration.manage`, `master.manage`, `user.manage`, `report.view`). Default roles per tenant:
  Viewer, Accountant, Accountant (posts directly), Approver, Finance Manager, Finance Controller, Super Admin.
- **Approval flow per LE**: `direct` (small organisations: holders of `journal.post_direct` post without a second person),
  `maker_checker`, or `tiered` (above the LE limit a Finance Manager approves). Opening balances and corrections always
  need a second person.
- **Segregation of duties**: conflicting permission pairs are refused (e.g. `user.manage` + `journal.approve`) or saved
  with an audited warning (e.g. `journal.post_direct` + `journal.approve`). Nobody can change their own roles.
- **Document numbers** are stored as display number, prefix and running serial (`JV/XYZL/2026-27/` + `184`).
- **GST document series** (FBN1) belong to one GSTIN each. The organisation chooses the format: with separators
  (`INV/2627/00001`), without (`INV262700001`) or number only. Within one GSTIN and year no prefix may equal or start
  another, and a number-only series must stand alone, so a number can never repeat. At most 16 characters (CGST Rule
  46(b)); the full printed number is what GSTR-1 and e-invoices carry. A series that has issued numbers keeps its format.
- **Currency**: local and group currency are INR to start; foreign-currency documents convert at the periodic rate.
- **Opening balances** (LTMC): the old system is independent of this platform. CSV uploads (GL balances, open items)
  are checked row by row and staged with automatic clearing lines and the source file as evidence; a legacy trial
  balance can be uploaded for comparison. The user then **accepts** the load (differences or a clearing balance must be
  acknowledged with a note) or **deletes it for reload**. Acceptance posts and closes the migration period; afterwards
  only an OC correction (reason, append-only evidence with SHA-256, second person) changes an opening balance.

## Organisation coding (master-data review, 19 Dec 2026)

- Legal entity **short code** (2 characters); business place **SAP-style code** and **TDS section**; plant **function**
  (ROF, COF, PPL, PKG, CNF, TRD, ISD).
- Segments are **unit** or **product** segments. A profit centre has one of each and may belong to one **plant**; a plant
  profit centre is usable only in that plant's legal entity. Journal lines carry both segments, derived from the profit centre.
- **Structured codes, standard for every rollout**: plant = two digits + LE short code (`01XY`), profit centre = plant +
  unit letter + product letter (`01XYPE`), cost centre = profit centre + department letter + two digits (`01XYPEA01`).
  A unit and a product segment may share a letter (A admin / A agri commodity).
- **Cost centre catalogue**: departments (12 defaults, editable) and templates, copied to a profit centre with the
  generator (screen OX18, `master.manage`).

## Posting periods by account type (SAP OB52 standard)

Each period opens per role group for “+” (all account types), which must be open for any posting. An entry for a
specific account type (A assets, D customers, K vendors, M materials, S general ledger) can close that type on its own;
it never opens a period that “+” has closed. Removing the entry returns the type to “+”. Lines map to D or K through
their reconciliation account, otherwise S.

## Material group code

Pairs of two characters, odd pairs numeric (00-99), even pairs letters (AA-ZZ): material group, base material, packing
size, packing type (positions can be added). Each pair is a code in its own table and unique across the scheme, so two
numeric pairs in one code never share a value and any pair names its table. Groups are named from their pairs unless
given a name (screen OMSF).

## Organisation masters (OX18)

Add, edit, activate / deactivate and delete for every organisation object:

- **Group**: name, description, office address, contact (adding or removing a whole group is a platform task).
- **Legal entity**: code, short code, constitution, CIN / LLPIN / registration no. (format checked), PAN, TAN,
  incorporation date, registered and corporate office (ward, taluka, district, city, state, country, PIN), contact,
  approval limit, cut-over date. A new entity gets the current fiscal year's periods (closed).
- **GSTIN (business place)**: GSTIN, SAP-style and TDS section codes, address (must be in the GSTIN's state).
- **Plant**: code (two digits + LE short code), function (incl. HOF head office), address in its GSTIN's state, contact.
- **Segments** (types of business) and **product groups** (product lines), each with a written definition.
- **Profit centre** = the segment + product group a plant adopts; **one per plant**; code = plant + segment + product group.
- **Cost centre** code reads `nn cc s p d xx`: plant number, LE short code, segment, product group, department letter,
  number. Each cost centre and each catalogue template carries a written definition.
- **Departments under group control**: the group keeps one list (letter = functional area, up to 26; the cost centre's two
  digits are up to 100 departments / cost centres within it), with definitions and display order, and gives each legal
  entity the departments it may use. A department in use at an entity cannot be withdrawn from it.
- **Plant departments**: each plant states the departments it has, chosen from its legal entity's (pre-filled from its function).
- **Suggested cost centres**: catalogue templates name the plant functions they suit; a plant is offered the templates
  for its function, its profit centre's segment and its departments, and you tick which to create.

Inactive objects take no new postings or dependants. Delete works only while nothing uses the object; otherwise the
screen says what uses it and offers deactivation.

## Material master (Phase 1)

- **Material types** (OMS2): 11 defaults per group, each with its own 10-digit number range, price control (V moving
  average / S standard), valuation class, and whether it may be bought, made or sold. Ranges never overlap; the counter
  never goes back; price control is fixed once materials use the type.
- **Material** (MM01 / MM03): number drawn gap-free from the type's range (or given inside it), pair-coded material
  group, base unit, HSN (4/6/8 digits), weights, batch management and shelf life. Number fixed; type and base unit fixed
  once the material is extended to a plant.
- **Units**: units of measure with GST UQC; conversions inside a dimension (KG, QTL, MT) and alternative units per
  material (1 CS = 12 EA, or EA per KG).
- **Plant extension**: price control comes from the type; standard price per plant for S materials (missing prices are
  listed); moving average price is set only by goods movements; buy/make checked against the type; MRP type, reorder
  point, purchasing group, default storage location.

## Sign-in

`AUTH_MODE=session` (the default) is production sign-in:

- Email and password (scrypt hashes, at least 12 characters, not containing the email name).
- Authenticator-app code (TOTP) required for Super Admin, Finance Controller and Finance Manager (approves journals above
  the LE limit), or any user flagged.
  Secrets are encrypted with `MFA_KEY` (32 random bytes, base64) and never written to the audit trail.
- httpOnly, SameSite=Strict session cookie; 12-hour absolute and 30-minute idle limits (`SESSION_HOURS`,
  `SESSION_IDLE_MINUTES`). State-changing calls must send `X-ERP-Request: 1`.
- 5 failed attempts lock the account for 15 minutes. Every sign-in, failure, enrolment and password change is
  in the hash-chained audit trail.
- No self-registration: a Super Admin issues a one-time invite (72 h) or reset (2 h) link from **Users** (SU01).
  The tenant always comes from the session, never from the request.

`AUTH_MODE=dev` is for local work with the synthetic tenant only: pick a user on the sign-in screen, or send
`X-Tenant-Id` and `X-User-Id` headers. Never run dev mode against real data.

Single sign-on (Microsoft Entra ID or Google per tenant) is deferred by decision of 19 Dec 2026.

### Email

| Variable | Meaning |
| --- | --- |
| `MAIL_PROVIDER` | `brevo` (current choice), `log` (development: kept in memory and logged), or `none` (default: the admin copies the link) |
| `BREVO_API_KEY` | Brevo transactional API key (keep it in the host's secret store, never in the repo) |
| `MAIL_FROM`, `MAIL_FROM_NAME` | Sender address (a domain verified in Brevo) and display name |
| `APP_BASE_URL` | Public address of the app, used to build setup links |

With a provider configured, invite and reset links are emailed and never shown to the admin. A failed send rolls the
link back so the admin can retry. Amazon SES is planned as the next provider behind the same interface (`api/src/mail.ts`).

## API (v1)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Liveness |
| GET | `/api/v1/me` | Current user, roles and approval limit per LE |
| GET | `/api/v1/lookups?le=` | Accounts, business places, profit and cost centres, partners for entry screens |
| GET | `/api/v1/journals?le=&status=&inbox=1` | Journal list; `inbox=1` = submitted by others |
| GET | `/api/v1/dev/users?tenant=` | Dev sign-in only (refused unless AUTH_MODE=dev) |
| POST | `/api/v1/auth/login` · `/auth/mfa/enroll` · `/auth/mfa/verify` · `/auth/logout` | Sign-in steps |
| POST | `/api/v1/auth/setup` | Set a password from a one-time link |
| GET / POST | `/api/v1/admin/users[/:id/setup-link]` | Users; issue invite or reset link (Super Admin) |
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
| GET | `/api/v1/org/structure` | LEs, business places, plants, segments, profit centres |
| GET | `/api/v1/org/cost-centres?pc=` | Cost centres, with department |
| GET / POST | `/api/v1/org/cc-catalogue[/templates]` | Cost centre departments and templates |
| POST | `/api/v1/org/profit-centres/:code/cost-centres/generate` | Create the catalogue's cost centres for one profit centre |
| DELETE | `/api/v1/periods/:le/:fy/:period/:roleGroup/:accountType` | Remove an account-type entry (type follows “+”) |
| GET | `/api/v1/materials/code-schemes/MATGRP[/decode?code=]` | Pair tables; explain a code pair by pair |
| POST / PUT | `/api/v1/materials/code-schemes/MATGRP/{dimensions,values[/:code]}` | Add a position or a pair; rename or deactivate a pair |
| GET / POST | `/api/v1/materials/groups` | Material groups |
| GET / PUT | `/api/v1/materials/types[/:code]` | Material types; change name, range end, buy/make/sell |
| GET | `/api/v1/materials/uoms` | Units of measure |
| GET / POST / PUT | `/api/v1/materials/materials[/:code]` | Search, create, change, display materials |
| POST | `/api/v1/materials/materials/:code/{uoms,plants}` | Alternative unit; extend to or change a plant |

Rule violations return HTTP 422 with a code such as `ERP-FI-001` (unbalanced) or `ERP-WF-004` (self-approval).

## Tests

```bash
psql -d erp_test -f db/tests/0001_ledger_core_smoke.sql   # 33 database checks (fresh DB, migrations only)
psql -d erp_t3 -f db/tests/0003_controls_smoke.sql        # 44 checks (fresh DB, migrations + seed)
psql -d erp_t5 -f db/tests/0005_org_coding_smoke.sql      # 24 checks (fresh DB, migrations + seed)
psql -d erp_t6 -f db/tests/0006_periods_matgroup_smoke.sql # 23 checks (fresh DB, migrations + seed)
psql -d erp_t7 -f db/tests/0007_material_master_smoke.sql  # 34 checks (fresh DB, migrations + seed)
psql -d erp_t8 -f db/tests/0008_org_master_smoke.sql      # 25 checks (fresh DB, migrations + seed)
cd api && npm test                                        # 46 API tests (ledger, sign-in, email, permissions, migration, GST series)
cd frontend && node e2e/flow.cjs                          # ledger walk-through in Chrome (dev mode)
cd frontend && node e2e/signin.cjs                        # sign-in walk-through in Chrome (session mode)
cd frontend && node e2e/controls.cjs                      # approval modes, SoD, evidenced OB correction (dev mode)
cd frontend && node e2e/migration.cjs                     # opening balance cockpit and GST series (dev mode)
```
