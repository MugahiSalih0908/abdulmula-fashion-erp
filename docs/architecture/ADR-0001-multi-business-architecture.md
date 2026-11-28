# ADR-0001: Multi-business, multi-shop architecture and operational integrity

| | |
|---|---|
| Status | Accepted for planning. Implementation is approved change by change: every Stage 0 commit needs the owner's approval of its exact diff. Amendment 1 (§12, the S0-5 decisions of 23–24 November 2026) was accepted by the owner on 24 November 2026 as the approved S0-5 architecture and implementation plan. It authorizes the plan only (§12). Amendment 2 (§13, 26 November 2026) records the S0-3 customer-repayment and cash-closing implementation. Amendment 2 is accepted: the owner accepted it on 26 November 2026 (§13.10). Amendment 3 (§14, 27 November 2026) records the C17 supplier debt and deletion protection, which exists only as uncommitted changes in the working tree. Amendment 3 is accepted: the owner accepted it on 27 November 2026 (§14.13). On 28 November 2026 the owner approved the F-1 receiving rule and its balance cross-check, and deferred the product cost policy to S0-4 (§14.14). Neither the acceptance nor these decisions authorize commits, pushes, merges, deployment, migrations or production data changes. |
| Decision date | 23 November 2026 |
| Decided by | Business and platform owner |
| Applies to | Abdulmula Fashion ERP: backend API, PWA/POS frontend and offline sales |

## 1. Context and problem

Abdulmula Fashion ERP is an offline-capable PWA and point of sale for a wholesale clothing business in Konyo-Konyo Market, Juba, South Sudan. Today it serves one business and one shop: an Express 4 and Mongoose 8 API on MongoDB Atlas, a React PWA, and an IndexedDB queue for sales made without connectivity.

The owner requires the system to serve several businesses, each with several shops and many phones selling at once. A read-only investigation of commit `85f341d` on 23 November 2026 also found integrity problems that must be fixed before the system grows:

- Invoice and purchase-order numbers are a document count plus one. Simultaneous sales can collide, and a deletion makes later numbers collide or be reissued.
- Any signed-in user, including a cashier, can hard-delete an invoice.
- Editing a product writes stock as an absolute value outside a transaction, so it can undo sales made in the meantime.
- Customer repayments are a read-then-save with no ledger, no audit entry, silent overpayment and no effect on cash closing.
- 12 of the 33 audit actions the backend writes are rejected by the audit schema and lost without any error.
- Cost prices, gross profit and supplier debt reach roles that should not see them.
- A broken, unused offline sync endpoint and a self-dispatching legacy expenses route are still registered.
- Cash days follow the server's UTC date, not Juba time.

## 2. Decision

Adopt a pooled multi-tenant architecture: one database, every business record scoped by `tenantId`, shop-level records also scoped by `shopId`, and authorization enforced on the server. Roll it out in stages. Stage 0 first fixes the integrity problems above on the current single-business system, in a separate worktree, without migrating or modifying any real data.

## 3. Architecture principles

1. The server decides scope and permissions. Hiding a button is not security.
2. A completed sale or payment is never lost, silently deleted or reassigned.
3. Financial and stock history is append-only. Corrections are new, audited records.
4. Money is handled in exact cents by the existing shared calculation module, which is not changed without separate approval.
5. A financial change that touches several documents runs in one transaction with bounded retries, and its audit entry is written in the same transaction.
6. Least privilege: each role sees and does only what its job needs.
7. Business days, numbering years and daily reports use `Africa/Juba` time.
8. Tests and load tests use synthetic data on isolated infrastructure. Production is never a test target.
9. Production data, infrastructure and settings change only with the owner's explicit approval.

## 4. Accepted decisions

- **AD-01 Capacity target.** 5 shops with about 10 phones each (50 in total), 20–28 multi-line wholesale sales per cashier per busy hour: 1,000–1,400 sales per hour (0.28–0.39 per second). These are planning estimates.
- **AD-02 Tenancy.** One shared database. Every business record carries `tenantId`; shop-level records also carry `shopId`. Authorization is enforced on the server. Records outside the caller's scope return 404.
- **AD-03 Go-live gate.** Trading moves to `abdulmula_erp_live` only after multi-tenancy, branch stock, atomic sales, counters, cash, devices and offline ownership are verified on staging.
- **AD-04 Customers.** Customers are shared only within one business. Phone numbers are normalized and possible duplicates are flagged with a warning; phone numbers are not required to be unique.
- **AD-05 Prices.** One business-wide base price. The architecture allows per-shop prices, but they are not built without approval. Wholesale price tiers apply only when the owner configures them.
- **AD-06 Stock.** Stock is held per shop. Online sales never oversell. Offline shortages are posted, flagged and reviewed without rewriting the original sale.
- **AD-07 Numbering.** Atomic per-shop, per-year counters using Africa/Juba time. Initial formats: invoice `KK1-2026-000123`, purchase order `KK1-PO-2026-000123`. Numbers are never reused, and historical numbers are kept as they are.
- **AD-08 Business day.** Midnight to midnight in `Africa/Juba`. Server time decides online dates. Implausible offline timestamps go to review.
- **AD-09 Offline safety.** Completed offline sales and payments are never deleted, reassigned or discarded. Transactions older than 72 hours go to review, and so do credit conflicts. The customer ledger changes only after validation. Offline value limits are set by the owner.
- **AD-10 Revoked devices and reassigned staff.** Sales queued by revoked phones, reassigned cashiers or ended memberships go to review. The original business, shop, cashier, device and transaction ID are preserved.
- **AD-11 Devices.** A device belongs to one shop. Authorized cashiers of that shop can sign in on it. Managers can revoke devices in their own shop. Device limits are configurable.
- **AD-12 Discounts.** Cashier 0%; manager up to 10% within the owner's policy. Cashiers cannot enter arbitrary negotiated prices.
- **AD-13 Voids and refunds.** Cashiers request them. Managers approve within their limits. The owner or an admin handles out-of-policy, high-value and post-closing cases. Partial returns are allowed. Returned stock is added back only after a physical check.
- **AD-14 Cash.** A daily cashbook per shop plus cashier shifts and drawers. Managers approve their branch's daily closing; admins review variances above a configured threshold. Cash and non-cash movements stay separate.
- **AD-15 Platform super admin.** The owner, with authenticator-app MFA and no default access to business data. Support access needs the business owner's approval, lasts four hours, is read-only by default and is fully audited. There is no emergency bypass.
- **AD-16 Retention.** Financial, stock and audit records stay online for at least 24 months, then move to a read-only archive. They are never deleted automatically. The legal retention period must be confirmed with a local accountant.
- **AD-17 Costing.** Keep last-purchase-cost snapshots and preserve existing historical calculations. The costing model does not change in this stage.
- **AD-18 Production protection.** No migration, deletion or rewriting of real records. `abdulmula_erp` stays untouched until its status and data are verified. No Render, Atlas, Vercel or environment-variable change without explicit approval.
- **AD-19 Performance.** The initial targets below are accepted. Standalone k6 testing is approved with synthetic data only, never against production, `abdulmula_erp` or `abdulmula_erp_live`. Paid infrastructure needs separate approval.

  | Measure | Target |
  |---|---|
  | Live sale | p95 ≤ 400 ms, p99 ≤ 1 s |
  | Three-times burst | p95 ≤ 800 ms |
  | Errors | ≤ 0.1%, and no completed sale lost |
  | Barcode lookup | p95 ≤ 200 ms |
  | Catalogue changes | p95 ≤ 300 ms |
  | Dashboard | p95 ≤ 1.5 s |
  | Monthly reports | p95 ≤ 5 s |
  | 2,500 queued sales | synced within 10 minutes |
  | Outage recovery | within 10 minutes |
  | Database failover | within 30 seconds, with no duplicates |

- **AD-20 Workstreams.** Three separate workstreams: the uncommitted mobile UI branch, the Stage 0 worktree based on `85f341d`, and the authentication branch. No commit, push, merge or deployment without separate approval.

## 5. Production status (recorded 23 November 2026)

- The production Render service was inspected and is configured to use `abdulmula_erp`.
- `abdulmula_erp_live` is the intended future live database.
- The owner reports that production has been used only for testing and demonstrations, not for real customer trading, and that the owner is its only user.
- The pending-sales queue on the owner's devices has not been fully inspected.
- In the owner's test, a demonstration checkout completed after connectivity returned and produced one invoice and one stock deduction. This is a single observation, not proof that offline synchronization is complete or correct.
- No migration, archive, reset or other database change has been authorized.

## 6. Stage 0 scope

### 6.1 Approved changes

1. **S0-1** Disable hard deletion of invoices for every role. Refusals are audited, and invoices and stock history are preserved.
2. **S0-2** Customer updates accept only the approved contact fields (name, phone, email, address, notes). Balances, totals and the deletion flag are protected.
3. **S0-3** An atomic customer-payment ledger: unique request IDs, overpayments refused, admin-only reversals with a mandatory reason, all audited. Cash repayments count in expected cash; non-cash repayments are reported separately.
4. **S0-4** Cost prices, gross profit and other cost data are removed from managers and cashiers according to the approved permissions.
5. **S0-5** Every action the backend writes is allowed by the audit schema. Critical financial changes and their audit entries are written atomically, and critical audit failures are never silent.
6. **S0-6** Count-based invoice and purchase-order numbers are replaced by atomic shop-and-year counters with bounded retries.
7. **S0-7** Product updates no longer set stock. Stock changes through an audited adjustment that requires a reason and protects against concurrent changes.
8. **S0-8** After confirming it has no callers, the unused offline sync endpoint `POST /api/invoices/sync-offline` is removed and returns 404.

### 6.2 Approved clarifications

- A supplier update cannot set `debtBalance`. Supplier balances change only through purchase receiving and supplier payments (with S0-2).
- After confirming it has no callers, the unused `POST /api/expenses/add` route is removed and returns 404 (with S0-8). Its current implementation may re-dispatch into itself, so it is never requested during characterization.
- `shared/invoiceCalculations.test.mjs` runs as part of the backend `npm test`, which is the command CI runs.
- A product created by a manager without a cost is marked as pending cost verification and cannot be sold until an admin records a genuine cost. The system never invents a cost and never treats a missing cost as zero (with S0-4).
- Expenses cannot be created on, or deleted from, a closed or approved cashbook day, so a closing is never altered silently. Records that are already approved are preserved (with S0-3).

### 6.3 Approved details

- **Role changes for today's roles:** managers lose purchase-order creation, supplier payments, cost prices, gross profit, supplier debt and the dashboard profit card. Cashiers see only their own sales from the last seven days, including on customer screens. When retries run out, the API answers 503 so phones keep the sale pending.
- **Shop code:** `KK1`, supplied by configuration until Stage 2 introduces the shop record.
- **Year boundary:** an offline sale that syncs in a new year receives the new year's number and keeps its original sale date.
- **Cash closing:**
  - `totalSales` preserves the full sales value of Cash invoices.
  - `expectedCash` counts only cash actually received. For a Cash invoice this is the amount paid, not the invoice total.
  - Unpaid customer balances are receivables, not drawer cash.
  - Deposits on credit invoices and the cash portions of mixed payments are deferred until payment-line support is implemented (planned for Stages 3–4).
- **Where the work happens:** Stage 0 is developed on branch `security/stage0-integrity-2026-11-23`, in a separate worktree based on `85f341d`.
- **Commit order:** this ADR first; then the characterization tests (with the shared calculation tests added to the backend run); then S0-5, S0-6, S0-1, S0-8, S0-2, S0-3, S0-7 and S0-4. Before each commit the diff, tests, build and audit results are reviewed. Nothing is pushed, merged or deployed without approval. Amendment 1 (§12.3) delivers S0-5 as S0-5a, S0-5b-backend and S0-5b-frontend, followed later by S0-5c.

### 6.4 Not changed in Stage 0

- `shared/invoiceCalculations.mjs` and the money calculations it provides.
- The POS checkout and the offline sales queue.
- Authentication and sessions (a separate branch).
- Dependencies, deployment, infrastructure and environment variables.

Amendment 1 (§12.11) adds one store, `requestIdentities`, to the offline database in Dexie version 2. The POS checkout, the offline sales queue and every existing store, index and record stay unchanged.

### 6.5 Required regression tests for later Stage 0 commits

Each later commit adds these tests in the same commit, and updates the characterization assertions marked for it in `backend/tests/stage0/`. Concurrency tests check the final state (unique numbers, exact balances, consistent stock), never timing.

- **S0-3, customer payments and cash closing:**
  - A repeated request ID records one payment, and the same ID with different details is refused.
  - An overpayment is refused and changes nothing.
  - An admin can reverse a payment once, with a mandatory reason; a second reversal is refused.
  - Cash repayments change expected cash; mobile and bank repayments are reported separately.
  - Concurrent payments on one customer leave the exact balance.
- **S0-5, audit, transactions and request identities:** replaced by the test matrix in §12.14 (Amendment 1). Its original requirement, that a failed critical audit write rolls back the financial transaction it belongs to, is kept as T7 and R1.
- **S0-6, numbering:**
  - Concurrent sales receive unique numbers.
  - No number is ever reused.
  - An offline sale synced in a new Juba year receives the new year's number and keeps its original sale date.
- **S0-7, stock adjustments:**
  - A stale stock version is refused.
  - A repeated request ID applies an adjustment only once.
  - Concurrent adjustments leave stock equal to the opening quantity plus all recorded movements.
- **S0-4, financial visibility:** managers and cashiers receive no cost, gross-profit or supplier-debt data, and a product pending cost verification cannot be sold.

## 7. Rollout stages

| Stage | Work | Gate |
|---|---|---|
| 0 | Integrity fixes (section 6) | Owner approval of each exact diff |
| 1 | Authentication and session hardening, phase A, on its own branch | Decision on the dependency pull request; owner approval |
| 2 | Multi-business foundation: businesses, shops, memberships, scoped queries and indexes | Owner approval |
| 3 | Per-shop stock, a single sale service, transfers, voids and refunds | Owner approval; return-window value |
| 4 | Devices, shifts, cash and customer ledgers, offline sync v2 and dashboards; mobile UI phase 2 in parallel | Owner approval; credit-freshness window |
| 5 | Load tests on isolated staging, security review, pilot with synthetic data | Infrastructure approval |
| Cutover | Trading starts on `abdulmula_erp_live`; `abdulmula_erp` is kept unmodified | Backup, real restore test, dry run, reconciliation, rollback plan and owner approval |
| 6 | Onboarding other businesses | Owner approval |

## 8. Security and data-preservation rules

- Secrets are never read, printed, copied, committed or uploaded: `.env` files, database URIs, JWT secrets, API keys, cookies, access tokens and refresh tokens.
- No destructive database command, IndexedDB clearing, deletion of pending offline sales, history rewrite or force-push without explicit, informed approval and a verified backup and recovery plan.
- No Render, Vercel or Atlas change, deployment, merge or environment-variable change without approval. Production credentials are never used locally.
- Unsynchronized sales stay recoverable through authentication changes, account changes, logout and database cutover.
- Any migration requires a backup, a real restore test, a dry run, reconciliation, a rollback plan and approval. Indexes are not dropped without approval.
- Automated tests use the isolated, network-blocked in-memory MongoDB harness and synthetic records. Load tests use isolated staging.
- Tests and security checks are not weakened or skipped to make a build pass. `npm audit fix --force` is not used, and the tested dependency versions and the Workbox override are preserved.

## 9. Deferred decisions

- Return-window value (Stage 3).
- Credit-balance freshness window, per-customer credit limits, and whether managers may register devices (Stage 4).
- Values for offline limits, the discount policy, the cash-variance threshold and device limits (all configurable by the owner).
- Weighted-average costing (a comparison was prepared; no change is approved) and the treatment of transport costs on transfers.
- Per-shop prices and wholesale price tiers.
- The legal retention period, to be confirmed with a local accountant.
- Atlas and Render plans, the cost comparison (needs the current plan details) and paid staging for load tests.
- Archiving or retiring `abdulmula_erp`, and inspecting the pending sales on the owner's devices.
- The dependency-remediation pull request and the authentication branch.

## 10. Risks and assumptions

- **Assumption:** the production API runs in UTC. `backend/render.yaml` sets no `TZ`, and the live service has not been checked. The Stage 0 tests pin `TZ=UTC`.
- The owner's devices may still hold unsynced demonstration sales. They must be inspected before cutover and must stay recoverable.
- Phones running a cached older version of the app may send old request shapes after Stage 0 (for example a product edit that includes stock) and be refused until they update.
- After Stage 0, purchase-order creation and supplier payments need an admin.
- Products pending cost verification cannot be sold until an admin records their cost.
- Invoice and purchase-order numbers will mix the legacy formats (`INV-YYYYMMDD-NNNN`, `PO-YYYYMMDD-NNNN`) with the new `KK1-…` formats.
- The capacity figures are planning estimates until load tests confirm them.
- The test harness runs an in-memory MongoDB 8.0.38 replica set. Production behaviour can differ from local test results, so a passing local test is not a production verification.
- Amendment 1 records the S0-5 rollout, offline-database and rollback risks in §12.17.
- Amendment 2 records the S0-3 risks in §13.8.
- Amendment 3 records the C17 risks in §14.11.

## 11. References

- `docs/PROJECT_HANDOFF_2026-11-21.md`: handoff snapshot.
- `docs/product-cost-snapshots.md`: cost snapshots on invoice lines.
- `backend/tests/stage0/`: the characterization tests (C1–C24) that record behaviour before Stage 0.
- `backend/tests/app.contract.test.js`: API contract tests, including the blocked-CORS response kept by D18 (§12.7).
- MongoDB Node.js driver 6.20.0, `lib/sessions.js` and `lib/operations/execute_operation.js`: commit retries, the general retry loop and transaction error labels (§12.4); `lib/error.js`: the error labels the driver defines (§12.5).
- `cors` 2.8.6, `lib/index.js`: passes the CORS check's error object to the error handler unchanged (§12.7).
- Dexie 3.2.7, `dist/dexie.js`: how the offline database is opened and versioned (§12.13).
- `backend/tests/stage0/cashbook.characterization.test.js` (C13–C13t), `backend/tests/stage0/records.characterization.test.js` (C12–C12g) and `frontend/src/pages/cashClosingPreview.test.mjs`: the S0-3 tests (§13.9).
- Mongoose 8.24.10, `lib/mongoose.js`: `autoCreate` is on by default, so a model creates its collection at start-up unless it turns that off (§13.6).
- `backend/tests/stage0/supplierGuard.test.js` (SG1–SG24, SG2b–SG2e and SG5b–SG5f) and C17 in `backend/tests/stage0/records.characterization.test.js`: the C17 tests, uncommitted (§14.12).
- Mongoose 8.24.10, `lib/connection.js` (the native `Date` snapshot, lines 31–33, and the `readyState` staleness check, lines 117–132) and `lib/drivers/node-mongodb-native/connection.js` (the heartbeat timestamp, lines 500–507): the cause of the separate test-harness change (§14.9).

## 12. Amendment 1 (24 November 2026): S0-5 audit, transactions and request identities

| | |
|---|---|
| Status | Accepted by the owner on 24 November 2026 as the approved S0-5 architecture and implementation plan. Acceptance authorizes the plan only. It doesn't authorize implementation, staging, commits, pushes, merges, production database creation, migrations, deployment or hosting changes, and each of these still needs separate approval. O-3, O-4, O-5, O-6 (provisioning and costs) and O-9 remain open (§12.18). |
| Decisions recorded | D1–D12 and corrections A–D (23 November 2026); D13–D17 (24 November 2026, 10:01); D18–D24 and O-8 (24 November 2026); the nine implementation choices and the eight details confirmed with them, in §12.20 (24 November 2026) |
| Decided by | Business and platform owner |
| Applies to | Stage 0 change S0-5: audit recording, bounded transactions and request identities in the backend, and the request-identity store in the frontend's offline database |
| Does not authorize | Creating a production collection or index, deployment, merging, data migration, or any Render, Vercel, Atlas or environment-variable change. Each implementation diff and each rollout step needs separate approval. |

### 12.1 Scope and superseded provisions

**Planned work only.** Everything in §12 describes planned S0-5 work. None of it is implemented at the current baseline, commit `225f4e4`: no S0-5 code, model, test, offline-database store or page change described here exists yet. The characterization tests in §12.15 already exist at that commit; S0-5 only changes them. Accepting this amendment approves the plan. It doesn't approve or record any implementation or deployment.

This amendment records the S0-5 decisions and the implementation boundaries, tests, rollout and rollback rules that follow from them. It changes only these provisions:

1. **Status row at the top of this ADR:** adds a pointer to this amendment and its status.
2. **§6.3, commit order:** S0-5 is delivered as the commits in §12.3.
3. **§6.4, clarified:** the POS checkout and the offline sales queue still don't change. The offline database gains one store, `requestIdentities`, in Dexie version 2 (§12.11).
4. **§6.5, S0-5 test:** replaced by the test matrix in §12.14. Its requirement, that a failed critical audit write rolls back the financial transaction, is kept as T7 and R1.
5. **§10, risks:** adds a pointer to the S0-5 risks in §12.17.
6. **§11, references:** adds the API contract tests, the MongoDB driver's `lib/sessions.js`, `lib/operations/execute_operation.js` and `lib/error.js`, the `cors` package's `lib/index.js`, and Dexie's `dist/dexie.js`.

Every other provision stays in force, including AD-18 (§4) and the security and data-preservation rules (§8).

### 12.2 Owner decisions and requirements

| Decision | Approved rule |
|---|---|
| D1 Retry limits | At most 3 transaction attempts per `runTransaction()` call, and at most 3 helper-level `commitTransaction()` calls within each transaction attempt: at most 9 helper-level commit calls across the whole operation (O-8). The MongoDB driver's own internal retry isn't counted (§12.4). An unknown commit result retries only the commit, a transient error retries the whole transaction, and when an error carries both labels the unknown commit result takes precedence. Delays use exponential backoff with jitter between 25 and 250 ms; sleep and randomness are injected, so tests are deterministic. The 503 responses and internal codes are unchanged (§12.7). |
| D2 Failures, and idempotency first | Only the failures in §12.4 are retried. An unknown commit result retries the commit only, never the callback. When retries run out, the response is 503 with a generic message. The internal codes `TRANSACTION_RETRY_EXHAUSTED` and `TRANSACTION_COMMIT_UNKNOWN` appear only in server logs, and no database detail reaches clients. Request identities (§12.8) are built and verified before any non-idempotent create route is converted, so a retry after a successful but unconfirmed commit never creates a second record. |
| D3 Products and stock | Product update is deferred to S0-7. Product create and delete are converted in S0-5b. Stock-editing semantics don't change in S0-5: the existing stock effects of converted routes (opening stock on product creation; stock on purchase-order receiving) are only moved inside transactions. |
| D4 Delivery (amended by D20) | Three logical stages: S0-5a (audit and transaction foundation), S0-5b (financial routes and request identities) and S0-5c (mandatory request IDs, from D13). S0-5b is delivered as two separately releasable commits, S0-5b-backend and S0-5b-frontend (§12.3). |
| D5 Best-effort audit | Customer and supplier creation and deletion stay best effort only while they change no balance, debt, payment history or other financial record. Critical financial changes use transactional audit recording. |
| D6 Exchange rate | `EXCHANGE_RATE_UPDATE` is added, making 39 actions. The rate change and its audit entry are stored atomically, in one transaction. |
| D7 Request IDs | The six operations in §12.8 use client request identities. Enforcement follows the tolerant rollout (D13) and is switched on by S0-5c. |
| D8 Frontend | Durable request identities on the device, the request lifecycle and a pending-attempts notice, for the six operations (§12.11). |
| D9 Unexpected errors | An unexpected 500 response carries a generic message. Expected business responses don't change (§12.7). Error logging is covered by D22. |
| D10 Reused ID | An ID reused with a different operation, user or fingerprint gets 409 with a message only. No public error code is added. |
| D11 Email | `sendEmail()` refuses to run inside a `runTransaction()` callback. No email, external HTTP call or other irreversible side effect runs inside a retried callback. |
| D12 Indexes | S0-5 adds no index to any model and changes no existing index. Any new unique index needs staging verification, a production preflight and separate deployment approval. `RequestRecord` relies only on MongoDB's default unique `_id` index. |
| D13 Tolerant rollout, then enforcement | (1) In S0-5b a missing ID is accepted and logged as `REQUEST_ID_MISSING`. (2) A supplied malformed ID is rejected with 400. (3) After the frontend rollout and device verification, S0-5c rejects both missing and malformed IDs. The rollout is in §12.12. |
| D14 Refused and unconfirmed attempts | Approved with correction. The client treats any 409 as refused: the ID is retired, and the attempt stays visible until dismissed. An unconfirmed outcome keeps its ID. |
| D15 RequestRecord collection | Approved in principle. Only MongoDB's default unique `_id` index is permitted. Mongoose automatic creation and indexing are off for this model only. Creating the production collection needs the manual preflight (§12.9) and separate approval. |
| D16 Cashbook date | Cashbook close sends the business date. The server refuses a date that doesn't match today's date as the server computes it now: UTC, until a separately approved `Africa/Juba` business-day change. |
| D17 Build identifier | Settings shows a build identifier, so the owner can confirm which build each device runs. As agreed, it is a release label maintained by hand in `frontend/src/buildInfo.js` and updated for every frontend release (§12.11). |
| D18 Blocked CORS | The existing blocked-CORS response (500 with `{ success: false, message: 'CORS blocked: <origin>' }`) stays exactly as it is, and A6 must pass the existing contract test. |
| D19 Legacy cashbook close | S0-5b accepts a cashbook close with neither a request ID nor a date (what current builds send). When a request ID is supplied, the date is required, and the client takes it from `GET /api/cashbook/today`. S0-5c requires both. |
| D20 S0-5b split | S0-5b is two separately releasable changes: backend only first, then frontend only. The tolerant backend and RequestRecord readiness are hard prerequisites for the frontend rollout. |
| D21 Repeated product delete | Deleting an already-deleted product returns 200 with the existing message and writes no second `PRODUCT_DELETE` entry. |
| D22 Error-handler logging (resolves O-1) | Directed by the owner on 24 November 2026. S0-5a replaces the error handler's log line with a safe structured line (§12.5) that never contains a raw error message, a stack trace, a token, a password, an IP address, a user agent or a request body. Generic 500 responses (D9) never expose sensitive internal details, including stack traces, in any environment. The blocked-CORS response (D18) is an explicit compatibility exception: it stays exactly as it is, although its Origin value can be an IP address. A6 passes unchanged, and A7 tests the log and the generic responses. The line's fields in §12.5 were approved on 24 November 2026 (§12.20, choice 9); its exact event constant is reviewed in the S0-5a diff. |
| D23 Cashbook date without an ID (resolves O-7) | In S0-5b, a cashbook close that sends a date but no request ID has its date checked against the server's current cashbook business date: a malformed date gets 400 and a stale one 409. The date is never ignored. A request with neither an ID nor a date keeps the legacy behaviour (D19), and S0-5c still requires both. |
| D24 Staging architecture | Staging is a separate service with its own separate database, holding synthetic test data only. Production credentials and production records are never used there. This approves the architecture only: creating accounts, spending, provisioning and hosting or environment changes each need separate approval. |

All 39 audit actions in §12.6 are approved.

#### Mandatory requirements

| ID | Requirement | Tests |
|---|---|---|
| MR-1 | Sign-in, sign-out and failed sign-in keep working when audit writes fail. | A4 |
| MR-2 | Audit failure reports contain no personal data, emails, tokens, IP addresses or user agents. | A3 (A7 covers the error-handler log) |
| MR-3 | `recordAudit()` requires a valid, active transaction session and propagates failures. | T7, T8 |
| MR-4 | `log()` is best effort and never throws. | A3, T9 |
| MR-5 | Audit entries roll back with their financial operation. | T7, R1 |
| MR-6 | An unknown commit result retries the commit only, not the callback. | T4, R3, R4 |
| MR-7 | Every retry uses freshly loaded documents and session-bound reads and writes. | T2, T3 |
| MR-8 | No email, external HTTP call or other irreversible side effect runs inside a retried callback. | T9, G1 |

#### Corrections A–D

- A, persistent request identities: §12.11.
- B, cashbook close idempotency: §12.8 and §12.10.
- C, draft purchase-order replay: §12.10.
- D, deployment compatibility and rollout order: §12.3 and §12.12.

### 12.3 Stages, commits and releases (D4, D13, D20)

| Logical stage | Commit | Contents | Release |
|---|---|---|---|
| S0-5a | S0-5a | The audit action list, `recordAudit()` and `log()`, `runTransaction()`, the email guard, generic 500 messages, the marked CORS error and the safe error-handler log | Backend only. Works with current frontends. |
| S0-5b | S0-5b-backend | `RequestRecord`, request-ID checks in tolerant mode, the readiness check and the route conversions | Backend only, released before S0-5b-frontend. Works with current frontends. |
| S0-5b | S0-5b-frontend | Dexie version 2, device request identities, the six call sites, the pending-attempts notice and the build identifier | Frontend only. Released only after S0-5b-backend and RequestRecord readiness are verified (§12.12, step 2). |
| S0-5c | S0-5c | Missing and malformed IDs both refused | Backend only. Released only after rollout step 3. |

"Separately releasable" means that each commit changes only its own side (S0-5b-backend changes no frontend file and S0-5b-frontend changes no backend file), and that every combination the rollout allows keeps working:

| Backend in service | Frontend before S0-5b-frontend | Frontend S0-5b-frontend or later |
|---|---|---|
| Before S0-5b-backend | Today's behaviour | **Not allowed:** the backend ignores request IDs and dates, so a resend can create a duplicate. |
| S0-5b-backend (tolerant) | Works. Missing IDs are logged, and today's duplicate risk remains until S0-5c (accepted, §12.17). | Full protection |
| S0-5c | The six operations get 400 (intended, after step 3). | Full protection |

**Commit order:** this amendment (documentation only), S0-5a, S0-5b-backend and S0-5b-frontend, then S0-6, S0-1, S0-8, S0-2, S0-3, S0-7 and S0-4 as in §6.3. S0-5c must not be released before rollout step 3 is verified. Because releases come from one branch, any commit placed after S0-5c can only be released with it or after it. Its position is open item O-3 (§12.18).

**Order inside each commit:**

- **S0-5a:** the action list and the schema enum; `log()` and `recordAudit()`; `runTransaction()` and the guard; the marked CORS error (§12.7) and the error-handler response and log changes (D9, D18, D22); tests T1–T9 and A1–A8; full verification.
- **S0-5b-backend:** `RequestRecord`, `idempotency.js` and the readiness check, with no route change yet, verified by I10 and the helper-level tests; the state-safe routes; the six request-ID operations, in the order in §12.10; the remaining tests; full verification. This carries out D2's rule that request identities come before any non-idempotent create is converted.
- **S0-5b-frontend:** Dexie version 2 with F1, F2 and F7; the request-identity store and lifecycle; the six call sites, the notice and the build identifier; F3–F6 and F8–F11; full verification.
- **S0-5c:** the switch to required IDs; I5b, X1's enforcement part and the characterization requests (§12.15); full verification.

**Offline-database rule:** once S0-5b-frontend has been released, every frontend build served on the production origin must declare Dexie version 2 (§12.13). This includes any later release of the mobile UI branch, which today declares only version 1.

### 12.4 Transaction helper (D1, D2, D11)

```js
runTransaction(work, {
  maxAttempts: 3,
  maxCommitAttempts: 3,
  baseDelayMs: 25,
  maxDelayMs: 250,
  sleep,
  random
});
```

1. Each attempt starts a transaction with snapshot read concern, majority write concern and primary read preference, and runs `work(session, { attempt })` in a context marked "inside a transaction".
2. `work` reloads every document on each attempt and reads and writes only through `session`.
3. If `work` throws, the transaction is aborted. An error from the abort itself is ignored, because the server may already have aborted it. The error is retried only if it carries `TransientTransactionError` and an attempt remains. Every other error, including every business refusal, propagates with its own status and is not retried.
4. If the commit fails with `UnknownTransactionCommitResult`, only `commitTransaction()` is called again, and `work` doesn't run again. This label wins when the error also carries `TransientTransactionError`, which matches the installed driver's own order (MongoDB Node.js driver 6.20.0, `withTransaction` in `lib/sessions.js`). If the result is still unknown after the last allowed commit call, the helper stops: it never starts a new attempt, because running `work` again could apply the change twice.
5. A commit error with `TransientTransactionError` but without `UnknownTransactionCommitResult` means the transaction aborted, so a new attempt starts if one remains.
6. Any other commit error is a definite failure and is not retried.
7. Before every retry (a new attempt or a commit-only retry), the helper waits through the injected `sleep`. The delays grow exponentially, include jitter from the injected `random`, and always lie between 25 and 250 ms.
8. When attempts run out: 503, internal code `TRANSACTION_RETRY_EXHAUSTED`. When the commit result is still unknown after the last commit attempt: 503, internal code `TRANSACTION_COMMIT_UNKNOWN`. The public messages are in §12.7.
9. The session is always ended.

**Retry limits, precisely.**

| Limit | Maximum | What is counted |
|---|---|---|
| Transaction attempts | 3 per `runTransaction()` call (D1) | Executions of `work`: the first attempt and at most two retries. Each attempt is a new transaction. |
| Helper commit calls in one attempt | 3 (D1) | `commitTransaction()` calls the helper makes within one attempt: the first commit and at most two commit-only retries. |
| Helper commit calls in one `runTransaction()` call | 9 (O-8) | At most 3 in each of the at most 3 attempts. The count starts again with each new attempt. |

| Per `runTransaction()` call | Maximum |
|---|---|
| Executions of `work` | 3 |
| Helper commit calls | 9 |
| Commit commands sent to the server | 18: each helper commit call sends the commit at most twice in the installed driver (see below) |
| Waits | 8: twice between attempts, and at most twice between commit calls in each attempt |
| Deliberate waiting | 2 seconds: 8 waits of at most 250 ms |

- The driver's internal retries are never counted. In the installed driver (MongoDB Node.js driver 6.20.0, pinned in `backend/package-lock.json`), one `commitTransaction()` call sends the commit at most twice: once, and once more only after a retryable write error (`lib/sessions.js`). That retry uses majority write concern and, by default, a 10-second write-concern timeout; a `wtimeoutMS` already set in the effective write concern overrides the default. `abortTransaction()` also sends its command at most twice. Any such write-concern wait is separate from the helper's waits.
- The commit is sent as a plain command that the driver's general retry loop doesn't handle (`lib/operations/execute_operation.js` gives such commands one try). So the two-command limit also holds if Client-Side Operations Timeout (`timeoutMS`) is turned on, which makes that loop retry other operations until a deadline. With `timeoutMS`, a commit may send fewer commands, because it stops at the deadline, but `timeoutMS` can never raise the maximum of two commands per helper commit call.
- The application code doesn't set `timeoutMS`: `config/db.js` sets only `maxPoolSize`, `serverSelectionTimeoutMS` and `socketTimeoutMS`. The connection string could set it, but it wasn't read; under this driver version that doesn't change the count. Driver 6.20.0 also has no retries for server-overload errors.
- The limit of 18 commit commands is therefore guaranteed for driver 6.20.0. Any driver upgrade, which needs separate approval, must re-check it.
- The driver doesn't retry operations inside `work`, because retryable writes and reads don't apply inside a transaction.
- The helper sets no `maxCommitTimeMS`.
- Tests count at the helper boundary, with a wrapped session, and never rely on driver-internal retries (T4, T6).

`session.withTransaction()` (which retries for up to 120 seconds, with no attempt limit) and Mongoose's `connection.transaction()` (which wraps it) are not used. The two existing `withTransaction()` calls in `purchaseOrders.js` (receive and pay) move to `runTransaction()` in S0-5b-backend. The sessions in `invoices.js` don't change in S0-5 (they belong to S0-6 and S0-1).

**Inside-a-transaction guard (D11, MR-8):** inside a `runTransaction()` callback, `sendEmail()` throws before sending anything, and `log()` writes nothing, reports the misuse in a safe log line and still doesn't throw. The guard sees only `runTransaction()` callbacks. Sessions started elsewhere (today only in `invoices.js`, which sends no email) are invisible to it; G1 and code review cover that gap.

### 12.5 Audit recording and safe logs (D5, D6, MR-1 to MR-5)

- `backend/utils/auditActions.js` is the only list of the 39 actions (§12.6). The `AuditLog` schema's enum comes from it.
- `recordAudit(entry, { session })` throws before writing anything unless `session` has an active transaction and the action is on the list. It writes through `session`, and a failed write propagates, so the financial change rolls back with it. The stored entry has the same fields as today.
- `log(entry)` stays best effort and never throws. It checks the action, and on any failure emits one safe log line.
- Converted financial routes (§12.10) use `recordAudit()`. When a request ID is present, the audit details include it.
- Call sites pass audit actions as string literals, so the C14 source scan stays complete. Any non-literal use is listed and explained in C14.
- Sign-in, sign-out and failed sign-in stay on `log()`, because `auth.js` doesn't change. Customer and supplier creation and deletion also stay on `log()` (D5).

**Safe log line.** One JSON line containing only:

- `event`: a fixed internal event name;
- `action`, `entity` and `entityId`, where they apply;
- `error`: the error's `name`, `code`, `codeName` and allow-listed error labels (below). Never its message or stack: database messages can repeat stored values, and a duplicate-key message, for example, includes the duplicate value, such as an email address;
- `code`: an internal code, where one applies.

It never contains audit details, user names, emails, tokens, passwords, IP addresses, user agents or request bodies. Today `auditLogger.js` prints the error message; S0-5a replaces that line.

**Internal codes** (server logs only, never in responses): `TRANSACTION_RETRY_EXHAUSTED`, `TRANSACTION_COMMIT_UNKNOWN` and `REQUEST_ID_MISSING`. The other safe lines (an audit write failure, misuse inside a transaction, RequestRecord not ready, and the error-handler line) use fixed internal event names chosen in the reviewed diff.

**Error-handler log (D22, resolves O-1).** Today `errorHandler.js` prints the message and stack of every error it handles, and these can contain stored values. S0-5a replaces that with one safe structured line per handled error, containing only:

- `event`: a fixed internal event name. Its exact value is defined once, as a constant, in the S0-5a diff and reviewed there; this amendment doesn't fix it;
- `status`: the final response status;
- `method` and `route`: the matched route pattern (for example `PUT /api/customers/:id`), or `unmatched`; never the concrete URL or its query string;
- `error`: the error's `name`, `code`, `codeName` and allow-listed error labels (below).

The line never contains the error message, a stack trace, duplicate-key values, validation or cast values, request bodies, query strings, headers, cookies, tokens, passwords, IP addresses, user agents, user names or emails.

**Error labels in every safe line.** Only labels on a fixed allow-list are logged. The list is written out in the S0-5a code, not read from the driver at run time, and holds the nine labels that MongoDB Node.js driver 6.20.0 defines (`MongoErrorLabel` in `lib/error.js`): `RetryableWriteError`, `TransientTransactionError`, `UnknownTransactionCommitResult`, `ResumableChangeStreamError`, `HandshakeError`, `ResetPool`, `PoolRequstedRetry` (the driver's spelling), `InterruptInUseConnections` and `NoWritesPerformed`. Any other label is left out. These are fixed protocol names that carry no stored value. A driver upgrade, which needs separate approval, re-checks the list.

**Responses.** A generic 500 response (D9) contains only `success: false` and the fixed generic message, whatever `NODE_ENV` is set to: the development-only `stack` field is never added to it. Every other response keeps its current body. The blocked-CORS response (D18) is an explicit compatibility exception to these rules: it stays exactly as it is, including the request's Origin value, which can be an IP address. A6 passes unchanged, and A7 tests the log line and the generic responses.

**Other server log lines (existing, outside S0-5):** the request log writes each client's IP address; `config/db.js` and `middleware/auth.js` print whole error objects; and several email error lines print error messages. S0-5 doesn't change them. They belong to the Stage 1 security review.

### 12.6 The 39 audit actions

#### Existing actions (22)

```text
LOGIN
LOGOUT
LOGIN_FAILED
PRODUCT_CREATE
PRODUCT_UPDATE
PRODUCT_DELETE
INVOICE_CREATE
INVOICE_DELETE
OFFLINE_CONFLICT_APPROVE
OFFLINE_CONFLICT_REJECT
EXPENSE_CREATE
EXPENSE_DELETE
CUSTOMER_CREATE
CUSTOMER_UPDATE
CUSTOMER_DELETE
SUPPLIER_CREATE
SUPPLIER_UPDATE
SUPPLIER_DELETE
STOCK_ADJUST
USER_CREATE
USER_UPDATE
CASHBOOK_CREATE
```

#### Previously missing actions (12)

```text
CASHBOOK_CLOSING_SUBMIT
CASHBOOK_CLOSING_APPROVE
INVITATION_CREATED
USER_CREATED_FROM_INVITATION
INVITATION_RESENT
INVITATION_DELETED
PURCHASE_ORDER_CREATE
PURCHASE_ORDER_UPDATE
PURCHASE_ORDER_DELETE
PURCHASE_ORDER_ORDERED
PURCHASE_ORDER_RECEIVE
SUPPLIER_PAYMENT
```

#### New actions (5)

```text
INVOICE_DELETE_REFUSED
CUSTOMER_UPDATE_REJECTED
CUSTOMER_PAYMENT_RECORD
CUSTOMER_PAYMENT_REVERSE
EXCHANGE_RATE_UPDATE
```

These are 39 distinct `UPPER_SNAKE_CASE` actions. The list and the schema must match exactly, and tests detect missing, duplicate and unregistered actions (A1, A2).

### 12.7 Error responses (D2, D9, D10, D18)

| Case | Status | Body |
|---|---|---|
| Transaction attempts exhausted, or RequestRecord not ready | 503 | `message`: "The system is busy. Please try again." |
| Commit result still unknown, or a duplicate-key reread that finds no request record (§12.8) | 503 | `message`: "This change could not be confirmed. Check before trying again." |
| Request ID reused with another operation, user or fingerprint (D10) | 409 | message only |
| Malformed request ID; missing request ID (S0-5c only); malformed cashbook date, with or without an ID (D23); missing cashbook date when an ID is sent | 400 | message only |
| Stale cashbook date, with or without an ID (D16, D23) | 409 | message only |
| Unexpected error (D9) | 500 | one fixed generic message, with no raw message or stack trace in any environment (D22) |
| Blocked CORS origin (D18) | 500 | `{ success: false, message: 'CORS blocked: <origin>' }`, unchanged, and only for the error marked by `app.js`'s CORS check (below). An explicit exception to D22: the Origin value can be an IP address. |

Every body has `success: false`. "Message only" means no `code` field: S0-5 adds no public error code. The two 503 messages are the wording in the approved plan. No 503 body names a collection, index, collection option or database, or contains an error message or internal code (D2); this includes the not-ready response (§12.9).

**D9 in detail.** After `errorHandler.js` has applied its existing mappings, a response whose status is 500 gets the generic message. The one exception is the CORS rejection (D18), which is recognized by a dedicated marker, never by its message:

- A new module, `backend/utils/corsBlockedError.js`, creates the CORS rejection error with exactly today's message (`CORS blocked: <origin>`) and marks it with a symbol private to that module, so an error can be marked only through that module. The module also provides the check for the marker.
- `app.js`'s CORS check creates its error only through that module. Nothing else in `app.js` changes: the allowed origins, the CORS options and the middleware order stay as they are. The `cors` package passes that error object to the error handler unchanged.
- `errorHandler.js` gives the D18 response only to an error that carries the marker, and returns it exactly as today. The message text plays no part in recognizing it.
- Any other error, including one whose message starts with `CORS blocked: `, is handled like every other error, so a 500 gets the generic message (A8).

These stay unchanged:

- errors with an explicit status, including every business refusal and the 503s above;
- `EMAIL_` errors, with their existing safe messages and codes;
- `OFFLINE_` codes and `conflictDetails`;
- validation errors (400), duplicate keys (400), invalid IDs (400) and JWT errors (401);
- the fixed 500 messages that `middleware/auth.js`, `routes/auth.js` and `routes/webhooks.js` send directly, which never reach `errorHandler.js`.

How these errors are logged is covered by D22 (§12.5).

### 12.8 Request identities on the server (D2, D7, D10, D13)

| Operation | Route | Scope | Success status |
|---|---|---|---|
| `expense.create` | `POST /api/expenses` | none | 201 |
| `purchaseOrder.create` | `POST /api/purchase-orders` | none | 201 |
| `purchaseOrder.pay` | `PATCH /api/purchase-orders/:id/pay` | the purchase order | 200 |
| `product.create` | `POST /api/products` | none | 201 |
| `exchangeRate.update` | `POST /api/cashbook/rate` | none | 200 |
| `cashbook.close` | `POST /api/cashbook/close` | the business date | 200 |

No other route creates these records. `POST /api/expenses/add` is still registered, but it re-dispatches into itself and never reaches the create handler (C18). Tests never request it, and S0-8 removes it (§6.2).

#### Format and fingerprint

- `clientRequestId` is a JSON body field, not a header, because CORS allows only `Content-Type` and `Authorization`. It is a string of 8–100 characters from `[A-Za-z0-9_-]`; the frontend sends a UUID.
- The fingerprint is SHA-256 over the operation, the scope and the operation's allow-listed fields (§12.11), after the route's own normalization: text trimmed, money amounts in cents, purchase-order items in the order sent.
- `usdToSsp` is a rate, not money. It is fingerprinted exactly as the route stores it, without rounding.
- Only fields the client sent are included, so server defaults such as "now" never change the fingerprint. `clientRequestId` itself is excluded.
- The server's fingerprint is independent of the device's (§12.11).

#### RequestRecord

`backend/models/RequestRecord.js` has the fields `_id`, `operation`, `userId`, `fingerprint`, `entity`, `entityId` and `createdAt`.

- `_id` is a required String holding the client's request ID (a UUID) exactly as sent, once it has passed the format check. The schema declares it as `_id: { type: String, required: true }`, so it is never converted to an ObjectId and no ObjectId is generated in its place.
- Uniqueness comes only from MongoDB's default unique `_id` index (§12.9). No other index is added (D12, D15).
- Records are never deleted automatically.
- I13 checks that the ID is stored and found as a string.

#### Processing order

1. The existing authentication and role checks run first.
2. **Request ID.** A supplied malformed ID gets 400. For a missing ID: in S0-5b the request continues on the legacy path, and a `REQUEST_ID_MISSING` line is logged with only the route pattern (for example `PATCH /api/purchase-orders/:id/pay`, never the concrete URL) and the time; in S0-5c it gets 400.
3. **Format checks:** only what is needed to read the request and compute its fingerprint: types, required fields, lengths, allowed values and the cashbook date format (§12.10). A failure gets 400 with the existing response.
4. **Readiness,** if an ID is present: the check in §12.9, outside any transaction. If not ready: 503.
5. `runTransaction()` starts. If an ID is present, the RequestRecord is read through the session:
   - same operation, user and fingerprint: the entity is reloaded and a duplicate is returned (below), before any state check;
   - anything different: 409.
6. **State checks,** with today's statuses and messages: referenced records exist, order status, balances, cash-day rules, the cashbook date (§12.10) and every other existing rule.
7. The business change, through the session.
8. If an ID is present, the RequestRecord is created through the session.
9. `recordAudit()`, through the session.
10. Commit (§12.4), then the existing success response.

Each check keeps its status and message. Only the order of format checks before state checks can change, which affects only a request that fails both. Legacy requests (no ID, S0-5b only) skip steps 4, 5 and 8, so their change and audit entry are still atomic.

#### Precedence for reused and invalid requests

| Request | Response | Why |
|---|---|---|
| A malformed ID, with any body | 400 | Step 2 |
| A valid ID with a body that fails the format checks or can't be normalized (for example a non-numeric amount), whether the ID is new or already recorded | 400, with the route's existing validation response | Step 3 runs before the lookup. No fingerprint is computed, the stored record isn't read, and the response reveals nothing about the ID. |
| A valid ID and a valid body, while the collection isn't ready | 503 | Step 4 |
| A recorded ID with the same operation, user and fingerprint | 200 duplicate | Step 5, before any state check |
| A recorded ID with a valid body but a different operation, user or fingerprint (D10) | 409, message only | Step 5 |
| An ID that isn't recorded | The route's normal result, including its existing state refusals | Steps 6–10 |
| The same valid ID sent twice at once, where the other request commits first while this one is still running | This request's transaction hits a write conflict and retries; step 5 then returns the duplicate, or 409 if the operation, user or fingerprint differs | Concurrency rules below |
| As above, but this request's insert of the request record fails with a duplicate-key error on `_id` | The transaction aborts and the record is read again outside it, not counted as an attempt: the duplicate, or 409 if anything differs; 503 if the reread finds nothing, without guessing the outcome | Concurrency rules below |

D10's 409 therefore applies only to a payload that has passed the format checks. An invalid payload gets 400, whether its ID is new or reused, and the client treats that 400 as a refusal (§12.11). The race paths apply D10 in the same way: a mismatch is always 409, never a duplicate.

#### Duplicate response

- Status 200, even where the original returned 201.
- The operation's normal success body, with the entity reloaded in its current state, plus `duplicate: true`.
- If the entity has since been deleted, `data` is `null`: an expense or a draft purchase order that was removed, or a product marked `isDeleted: true`. Never 404: the request itself succeeded.
- A duplicate never recreates, restores or changes the entity, and writes no business record, request record or audit entry. A deleted product stays marked `isDeleted: true`, and a removed expense or purchase order isn't recreated.
- A duplicate is returned even when the business state has changed since. Examples: a supplier-payment replay after the order became fully paid, and a cashbook-close replay after the date changed.
- A new ID is never a duplicate, and it must pass every current state check.

#### Concurrency and uncertain outcomes

- Two identical requests at once leave one business record, one RequestRecord and one audit entry.
- A write conflict with a concurrent identical request is transient: the transaction retries, and step 5 then returns the duplicate.
- A duplicate-key error on the RequestRecord `_id` is not transient. The transaction aborts, the record is read again outside it (not counted as an attempt), and the response is the duplicate or 409. If the reread finds no record, the response is 503 with the "could not be confirmed" message (§12.7): the server doesn't guess whether the other request with that ID succeeded, and this request has written nothing. The device keeps the attempt unconfirmed with the same ID (§12.11), so a retry returns the duplicate or applies the operation exactly once. Duplicate-key errors on any other collection are not request-ID collisions and keep today's 400 response.
- An unknown commit result is retried as a commit only. If it stays unknown, the response is 503. The client keeps the ID, and a resend returns the stored result or applies the operation exactly once.

### 12.9 RequestRecord collection (D12, D15)

#### Model settings

The `RequestRecord` schema sets `autoCreate: false` and `autoIndex: false` and declares no index. These settings apply to this model only: the connection defaults and every existing model's indexes are unchanged. The application therefore never creates this collection or an index on it.

#### Manual creation procedure

This procedure is documented here only. No script for it is added in S0-5a, S0-5b or S0-5c, and it never runs at application start-up, during a deployment, during a request or in CI. An operator performs it only after the owner separately approves the change for the target database.

1. Confirm the target database, approved under O-9, and the approved change record.
2. Check whether `requestrecords` exists. If it does, inspect it without changing it, and stop for review.
3. Create `requestrecords` explicitly, outside any application transaction, with default options: no collation, validator, capped size, clustered index or time-series settings.
4. Verify that it exists as an ordinary collection.
5. List its indexes and verify that only the default `_id_` index exists.
6. If anything else is present, stop. Do not drop or change anything.
7. Without changing any privilege, confirm that the application's existing database role allows listing collections and indexes, which the readiness check needs.
8. Record the result and the approval. This record is the gate for rollout step 1 (§12.12).

This amendment creates no collection.

#### Readiness check

- Runs outside any transaction, and only for requests that carry an ID.
- Ready means all of these:
  - `requestrecords` exists as an ordinary collection: not a view and not a time-series collection;
  - it is not capped and has no collation;
  - its indexes are exactly the default `_id_` index on `{ _id: 1 }`: no other index, and not a clustered index. MongoDB always enforces that index as unique, and `listIndexes` reports no `unique` flag for it, so the check doesn't require one.
- A successful result is cached for the life of the server process, so later requests add no database round trips.
- A failed result is not cached: the next request with an ID checks again.
- If not ready: 503 with the generic busy message (§12.7), before the financial transaction starts, and a safe log line. The response contains no internal database information: no collection, index, option or database name, and no error text. Nothing is written, so a request can never create the collection implicitly.
- I10 tests this in the local harness. Staging rehearses the manual procedure (M4).

### 12.10 Route conversions in S0-5b-backend

The state-safe routes are converted first. The six request-ID operations follow in this order: expense create, purchase-order create, supplier payment, product create, exchange rate, cashbook close.

#### State-safe routes (no request ID)

| Route | Repeat after S0-5b | Audit entries |
|---|---|---|
| `POST /api/cashbook/open` | 200 "already open", as today. A concurrent open that commits first also ends as "already open". | one `CASHBOOK_CREATE` |
| `POST /api/cashbook/approve/:id` | 409 "Already approved.", as today. The approval and the day's closed flag are written in one transaction. | one `CASHBOOK_CLOSING_APPROVE` |
| `DELETE /api/expenses/:id` | 404, as today | one `EXPENSE_DELETE` |
| `PUT /api/purchase-orders/:id` | An identical replay returns 200 and saves nothing (below). | one `PURCHASE_ORDER_UPDATE` per genuine change |
| `PATCH /api/purchase-orders/:id/order` | 409, as today | one `PURCHASE_ORDER_ORDERED` |
| `PATCH /api/purchase-orders/:id/receive` | 409, as today. Stock, stock movements, cost prices and supplier debt change once, in the same transaction as the audit entry. | one `PURCHASE_ORDER_RECEIVE` |
| `DELETE /api/purchase-orders/:id` | 404, as today | one `PURCHASE_ORDER_DELETE` |
| `DELETE /api/products/:id` | D21: an already-deleted product returns 200 with the existing message (`"<name>" removed from inventory.`), and nothing is written. An unknown product still gets 404. | one `PRODUCT_DELETE` |

#### Request-ID operations

- **`expense.create`:** validation and response are unchanged.
- **`purchaseOrder.create`:** the supplier and product lookups are state checks (step 6).
- **`purchaseOrder.pay`:** `normalizeSupplierPayment()` mixes format checks with state checks. S0-5b-backend separates them in `purchaseOrderValidation.js`:
  - format checks (amount, payment method, date, reference, note) run at step 3;
  - state checks (order status, balance due, and the amount against the balance due) run at step 6, with the existing cash-day and supplier-debt checks.

  Statuses and messages don't change. The existing `normalizeSupplierPayment()` keeps its behaviour, so `backend/utils/purchaseOrderValidation.test.js` passes unchanged.
- **`product.create`:** the opening-stock movement is written in the same transaction (D3).
- **`exchangeRate.update`:** the rate and `EXCHANGE_RATE_UPDATE` are written in one transaction (D6). The rate keeps the server's UTC `date`.
- **`cashbook.close`:** below.

#### Cashbook close (D16, D19, correction B)

The body with an ID is `{ clientRequestId, date, actualCash, notes }`, where `date` is `YYYY-MM-DD`. "Today" is the route's existing UTC date. Stage 0 doesn't introduce `Africa/Juba` dates here.

| Request | S0-5b | S0-5c |
|---|---|---|
| No ID and no date (what current builds send) | Accepted and handled as today; `REQUEST_ID_MISSING` logged | 400 |
| No ID, with a date | D23: the date is checked against the server's current cashbook date, 400 if malformed and 409 if stale, and never ignored; `REQUEST_ID_MISSING` logged | 400 |
| An ID but no date | 400 | 400 |
| A malformed ID or date | 400 | 400 |
| A valid ID and date | Processed as in §12.8 and the rules below | Same |

D13, D19 and D23 decide every row.

Rules for a request with a valid ID and date:

1. The duplicate lookup runs before the date and closed-day checks. A replay returns 200 duplicate, without recalculating and without a second `CASHBOOK_CLOSING_SUBMIT`, even after the date has changed or the closing was approved.
2. The same ID with a different fingerprint gets 409.
3. A new ID with a date that isn't today gets 409.
4. Then today's checks run, in today's order: no cashbook for today, 404; day already closed, 409; closing already approved, 409.
5. A new ID while today's closing awaits approval re-submits it: the closing is recalculated and overwritten, and gets its own `CASHBOOK_CLOSING_SUBMIT`, as today.

The client takes `date` from the `date` field of `GET /api/cashbook/today`, never from the device clock. The page's existing display fallback (`new Date().toISOString().slice(0, 10)`) is never sent. Between 00:00 and 02:00, a phone's local date in Juba (UTC+2) is a day ahead of the server's UTC date.

#### Draft purchase-order replay (correction C)

Inside the transaction, the route reloads the draft, validates and normalizes the supplier, items (product, quantity and unit cost), discount and note, and compares them with the draft:

- identical: 200 with the current order and today's message; nothing is saved and no audit entry is written;
- any difference: saved and audited as `PURCHASE_ORDER_UPDATE`, as today.

The copied supplier and product names are not compared.

### 12.11 Device-side request identities (D8, D14, D17, correction A)

#### Offline database

`frontend/src/offline/db.js` keeps `new Dexie('AbdumulaFashionERP')` and its `db.version(1).stores(...)` declaration exactly as they are:

| Store | Version 1 indexes |
|---|---|
| `pendingSales` | `'++id, offlineId, createdAt, isSynced'` |
| `products` | `'_id, name, category, barcode, sku, updatedAt'` |
| `customers` | `'_id, name, phone, updatedAt'` |
| `syncMeta` | `'key'` |

Version 2 adds only:

```js
db.version(2).stores({
  requestIdentities: 'id, userId, [userId+operation+scope], updatedAt'
});
```

There is no upgrade function. Stores not named in version 2 keep their version 1 definition, so every existing store, index and record, including `pendingSales`, is preserved. Nothing clears, replaces or deletes an existing store. No frontend build may roll back below version 2 (§12.13).

#### What each attempt stores

- `id`, `userId`, `operation`, `scope` (an empty string when the operation has none), `method`, `path`, `body`, `fingerprint`, `state` (`pending`, `unconfirmed` or `refused`), `attempts`, `lastStatus`, `createdAt` and `updatedAt`.
- `id` is a version 4 UUID from `crypto.randomUUID()`, or built from `crypto.getRandomValues()` where that is unavailable. It never comes from `Math.random()`.
- `fingerprint` is computed on the device from the operation, the scope and the stored body. It need not match the server's.
- Never stored: tokens, passwords, `Authorization` headers, user names, emails or server message text.

#### Stored body allow-lists

| Operation | Fields |
|---|---|
| `expense.create` | `title`, `amount`, `category`, `description`, `date` |
| `purchaseOrder.create` | `supplierId`, `items[].productId`, `items[].quantity`, `items[].unitCost`, `discount`, `note` |
| `purchaseOrder.pay` | `amount`, `paymentMethod`, `date`, `reference`, `note` |
| `product.create` | `name`, `category`, `price`, `costPrice`, `quantity`, `lowStockThreshold`, `sku`, `barcode`, `size`, `color`, `supplier`, `imageUrl`, `description` |
| `exchangeRate.update` | `usdToSsp` |
| `cashbook.close` | `date`, `actualCash`, `notes` |

- These are the fields the current forms send. Each page builds its body with its existing, unchanged normalizer, and only these fields are stored.
- Every send, including the first, uses exactly the stored method, path and body, plus `clientRequestId`.
- For `cashbook.close`, `date` comes from `GET /api/cashbook/today` (§12.10).

#### Lifecycle

| Event or response | What happens |
|---|---|
| The user submits | In one IndexedDB transaction, look for the user's open (`pending` or `unconfirmed`) attempt for the same operation and scope. Same fingerprint: reuse its ID and body. Different fingerprint: stop, show the open attempt and offer Retry, with no new ID. None open: store a new `pending` attempt before sending. |
| 200 or 201, including a duplicate, also with `data: null` | Confirmed: the attempt is deleted. |
| 400, 403, 404 or any 409 | Refused: the ID is retired and never sent again. The attempt stays visible with Dismiss only, never Retry, until the user dismisses it. |
| 401 or 429 | Unconfirmed: the ID and stored body are kept, and Retry is offered after signing in or after a pause. |
| 503, any other 5xx, a timeout or a network failure | Unconfirmed: the ID and stored body are kept, `attempts` and `lastStatus` are updated, and Retry is offered. Nothing is resent automatically. |
| Any other status | Unconfirmed, as above. |
| A reload, browser restart or crash while sending | Attempts persist. A `pending` attempt found after a reload becomes `unconfirmed`. |
| Reopening a page | The page lists the current user's unconfirmed and refused attempts for its operations. An unconfirmed attempt offers Retry, which resends the stored request with the same ID. A refused attempt offers Dismiss only. Nothing is resent automatically. |
| Logout or a user switch | Attempts are kept. Other users never see or retry them. |
| An attempt older than 7 days | It shows "check the records first". It is never deleted automatically, and retrying an unconfirmed attempt stays safe. |

- The client can't tell one 409 from another, because D10 gives only a message, so every 409 is a refusal (D14).
- If a refusal follows an earlier unconfirmed outcome of the same attempt (`attempts` above 1), the notice says the change may already be recorded and asks the user to check the records before entering it again. Role checks run before the duplicate lookup, so after a role change a resend can get 403 even though the original succeeded. The notice still offers Dismiss only.
- **Actions.** An unconfirmed attempt offers Retry and can't be dismissed (correction A). A refused attempt offers Dismiss and can never be retried. Both stay visible until the user resolves them: an unconfirmed attempt by a retry that ends confirmed or refused, a refused attempt by dismissing it.
- Dismissing removes only the local attempt and its notice. It sends no request and changes no server data.
- **Automatic resends.** The request-identity code never resends anything by itself: not in the background, not when the device comes back online, and not after a timeout, a network failure or a 5xx. The only automatic resend is the existing API client's replay after a 401 `TOKEN_EXPIRED` (`services/api.js`, unchanged in S0-5):
  - after refreshing the token, it resends the original request config, so the body and request ID are identical;
  - the request that starts the refresh is replayed at most once;
  - a request that waits for a refresh already in progress is replayed without that once-only flag, so in the rare case that its replay also gets `TOKEN_EXPIRED`, it is replayed once more;
  - no replay can apply a change twice, because `TOKEN_EXPIRED` is returned by the authentication check before any route logic runs;
  - a replay belongs to the same send, so `attempts` doesn't change;
  - if the refresh fails, the client goes to the sign-in page, and the stored attempt is shown as unconfirmed after the reload.

  S0-5 adds no other automatic retry.
- After an unconfirmed outcome, the page refreshes its data, so the user can see whether the record exists.
- A confirmed response with `data: null` puts no entity into the page's data. The page refreshes its data from the server instead, so a deleted record never reappears on the device.
- Request-identity code never reads or writes `pendingSales`, and the offline sales queue never touches `requestIdentities`.

#### Pages

| Page | Operations |
|---|---|
| `ExpensesPage.jsx` | `expense.create` |
| `PurchaseOrdersPage.jsx` | `purchaseOrder.create`, `purchaseOrder.pay` |
| `ProductsPage.jsx` | `product.create` (product update is unchanged) |
| `CashClosingPage.jsx` | `cashbook.close`, `exchangeRate.update` |
| `SettingsPage.jsx` | `exchangeRate.update` (the rate form), and the build identifier |

- `PendingRequestsNotice.jsx` shows the attempts on each of these pages, with Retry on unconfirmed attempts and Dismiss on refused ones, never both. The two exchange-rate forms share the same `exchangeRate.update` attempts.
- `CashbookPage.jsx` also calls close and rate, but no route renders it (`App.jsx` maps `/cashbook` to `CashClosingPage`). It stays unchanged and is the one recorded exception in F9.

#### Build identifier (D17)

- `frontend/src/buildInfo.js` exports a constant release label, updated by hand for every frontend release. Settings, which every role can open, shows it.
- As agreed, the label is maintained by hand and is not generated at build time. S0-5 changes neither `vite.config.js` nor environment variables.
- No earlier build shows a build label (the existing "Version 3.0.0" text is not one), so any label proves that a device runs S0-5b-frontend or later. Every later release must change the label.

### 12.12 Rollout (D13, D20, correction D)

S0-5a has no rollout dependency and can be released on its own before step 0.

| Step | Action | Gate before the next step |
|---|---|---|
| 0 | With separate approval: the manual RequestRecord procedure (§12.9) on the target database. Blocked until the owner has explicitly approved that database and its status and data have been verified (O-9). | The recorded result: an ordinary collection with default options and only `_id_`, and a database role that can list collections and indexes |
| 1 | Release S0-5b-backend (tolerant mode) | The deployed backend commit is confirmed, read-only, on the hosting service; the S0-5b-backend tests, including I5a and I10, passed for that commit; M4 passed on the separate staging service (D24), if it has been provisioned |
| 2 | **Hard gate (D20): only after steps 0 and 1 are verified.** Release S0-5b-frontend, outside trading hours. | — |
| 3 | On each intended device: it has reloaded, Settings shows the build label, and the pending-sales count is unchanged (M1, observation only). On the server, `REQUEST_ID_MISSING` lines have stopped. | The verified device list is recorded |
| 4 | Release S0-5c, after its exact diff is approved | — |
| 5 | An old build gets 400 on all six operations (M2, on staging), and X1 passes | Enforcement verified |

- Every step needs separate approval. This amendment authorizes none.
- The hosting services' deployment settings (for example automatic deployment from a branch) have not been checked. Changing them needs separate approval (O-5).
- Tolerant mode is not full protection: old builds keep today's duplicate risk until S0-5c (§12.17), so the rollout must continue to steps 3–5.

### 12.13 Rollback and offline-data protection

**Why no build may go below Dexie version 2.** Dexie 3.2.7 opens the database at its declared version times 10 (`indexedDB.open(dbName, Math.round(db.verno * 10))` in `dist/dexie.js`) and has no downgrade path. Once a device has opened version 2, a build that declares only version 1 fails with a version error and can't open the database at all, including `pendingSales`.

**Before any rollback:** outside trading hours, and immediately before the frontend rollback, check each intended device for unconfirmed attempts, and resolve them by retrying or record them. An attempt made after the check would be hidden by the rollback.

**Order (the reverse of the rollout):**

1. Roll back S0-5c, if it was released, to tolerant S0-5b-backend.
2. Roll back the frontend with a new, reviewed commit that undoes S0-5b-frontend but keeps the version 2 declaration in `db.js`. Never redeploy an earlier build, including through the hosting service's instant rollback: every build before S0-5b-frontend declares only version 1. The rollback build hides stored attempts without deleting them.
3. Check on the devices that pending sales and stored request identities are unchanged.
4. Only after every device has been checked and its unconfirmed attempts resolved, roll back S0-5b-backend. A backend without request-ID handling would turn a resend into a duplicate. S0-5b-frontend is never restored against a backend older than S0-5b-backend.
5. S0-5a doesn't depend on request IDs. It is rolled back last, if at all.

No rollback drops `requestrecords`, deletes a request record, clears IndexedDB, or deletes or reassigns a pending sale (§8).

### 12.14 Test matrix

Backend tests use the network-blocked in-memory harness with synthetic data, and frontend tests use `fake-indexeddb`. Manual checks use the separate staging service and database (D24), once provisioned with approval, and the intended devices; production is never a test target. A local pass is not a production verification.

| ID | Commit and file | Proves |
|---|---|---|
| T1 | S0-5a, `transactions.test.js` | A successful callback commits once, returns its result and ends the session. |
| T2 | S0-5a, `transactions.test.js` | A transient error on attempt 1 is retried, leaving one business record and one audit entry. |
| T3 | S0-5a, `transactions.test.js` | A real write conflict (attempt 1 reads, an outside write intervenes, then the conflict) is retried with freshly loaded documents, leaving one audit entry. |
| T4 | S0-5a, `transactions.test.js` | An unknown commit result (the commit succeeds, then a labelled error) retries only the commit: `work` runs exactly once, the helper makes exactly two commit calls, and one audit entry remains. The same holds when the error also carries `TransientTransactionError`. |
| T5 | S0-5a, `transactions.test.js` | A business error is not retried, and nothing is written. |
| T6 | S0-5a, `transactions.test.js` | The exact limits in §12.4, counted at the helper boundary. (a) `work` throws `TransientTransactionError` every time: it runs exactly 3 times with 2 waits, nothing is written, and the result is 503, logged as `TRANSACTION_RETRY_EXHAUSTED`. (b) Every commit call reports an unknown result: `work` runs once, the helper makes exactly 3 commit calls with 2 waits and starts no second attempt, and the result is 503, logged as `TRANSACTION_COMMIT_UNKNOWN`. (c) Every commit fails with `TransientTransactionError`: `work` runs exactly 3 times with one commit call each, then 503, logged as `TRANSACTION_RETRY_EXHAUSTED`. (d) Attempt 1's commit is unknown, unknown, then transient, and every later commit is unknown: `work` runs twice, the helper makes 6 commit calls with 5 waits, and the result is 503, logged as `TRANSACTION_COMMIT_UNKNOWN`. (e) The longest possible sequence (unknown, unknown, then transient in attempts 1 and 2; unknown three times in attempt 3) runs `work` 3 times and makes exactly 9 commit calls with 8 waits, never a 10th commit call, and the result is 503, logged as `TRANSACTION_COMMIT_UNKNOWN`. Every wait is within 25–250 ms, and no response contains a database detail or an internal code. |
| T7 | S0-5a, `transactions.test.js` | An audit write failure rolls back the business write. |
| T8 | S0-5a, `transactions.test.js` | `recordAudit()` without an active transaction, or with an unknown action, fails before writing. |
| T9 | S0-5a, `transactions.test.js` | Inside a `runTransaction()` callback, `sendEmail()` throws without sending, and `log()` writes nothing, reports the misuse and doesn't throw. |
| A1 | S0-5a, `auditFoundation.test.js` | The schema enum equals the list of 39 unique `UPPER_SNAKE_CASE` actions. |
| A2 | S0-5a, `auditFoundation.test.js` | Every literal action in the backend source is on the list (the C14 scanner). |
| A3 | S0-5a, `auditFoundation.test.js` | `log()` never throws, for an unknown action or a failing write. An injected error whose message contains a test email address, IP address and user agent produces a safe line containing none of them, and no token. |
| A4 | S0-5a, `auditFoundation.test.js` | With every audit write failing: a correct sign-in returns 200 with tokens; a wrong password returns 401, and the attempt is counted; an unknown email returns 401; sign-out returns 200. |
| A5 | S0-5a, `auditFoundation.test.js` | A normal sign-in stores `LOGIN` exactly once. |
| A6 | S0-5a, `auditFoundation.test.js` | An unexpected 500 returns the generic message. The responses listed as unchanged in §12.7 are unchanged, and `tests/app.contract.test.js`, including the blocked-CORS case, passes unchanged (D18). |
| A7 | S0-5a, `auditFoundation.test.js` | Error-handler log and generic responses (D22). Errors whose message, duplicate-key value, validation value or cast value, or whose request query string, headers or body, carry a test email address, phone number, password, token, IP address, user agent and body value produce log lines containing none of them, no raw error message and no stack trace. That includes a blocked-CORS request from an IP-address origin: its log line contains no Origin value. The lines do contain the expected status, route pattern and error name, so the test can't pass by logging nothing. A generic 500 response contains only `success: false` and the generic message, including with `NODE_ENV` set to `development`. The blocked-CORS response is excluded from that check (D18): A6 and `tests/app.contract.test.js` keep asserting its unchanged body. This is checked with direct calls to the handler and with requests through the test app. An error carrying allow-listed labels and labels outside the allow-list in §12.5 logs only the allow-listed ones. |
| A8 | S0-5a, `auditFoundation.test.js` | Recognizing the CORS rejection (§12.7). The error created by `app.js`'s CORS check gets the D18 response, unchanged (A6 asserts it too). Errors not created through `corsBlockedError.js` get the generic 500, with no Origin value: a plain error with exactly the CORS message (`CORS blocked: https://evil.example`), and one whose message only starts with `CORS blocked: `. This is checked with direct calls to the handler and through a test route in front of the real handler. A source scan shows that `app.js`'s CORS check is the only code that creates the marked error. |
| R1 | S0-5b-backend, `financialAudit.test.js` | With the audit write failing in each converted route, the response is an error and nothing changes: records, stock, movements, cost prices, supplier debt, cashbook flags, closings, rates and request records. |
| R2 | S0-5b-backend, `financialAudit.test.js` | One injected transient failure still gives success, with one record and one audit entry. |
| R3 | S0-5b-backend, `financialAudit.test.js` | An unknown commit at route level gives one record and one audit entry. |
| R4 | S0-5b-backend, `financialAudit.test.js` | A commit that stays unknown gives 503. A resend with the same ID returns the duplicate, with no second record or audit entry. |
| R5 | S0-5b-backend, `financialAudit.test.js` | Exhausted attempts give 503. A resend with the same ID creates the record once. |
| G1 | S0-5b-backend, `financialAudit.test.js` | No misuse report appears in any route test, and no email is sent inside a `runTransaction()` callback. |
| I1 | S0-5b-backend, `idempotency.test.js` | For all six operations, the same ID and payload return 200 duplicate, with no new record, request record or audit entry. |
| I2 | S0-5b-backend, `idempotency.test.js` | The same ID with a different but valid payload returns 409 and writes nothing. The same ID with an invalid payload returns 400 with the route's validation response, and so does a new ID with that payload (§12.8 precedence). |
| I3 | S0-5b-backend, `idempotency.test.js` | The same ID from another user, or for another operation, returns 409 and reveals nothing. |
| I4 | S0-5b-backend, `idempotency.test.js` | Two identical requests sent together leave one business record, one request record and one audit entry, whichever runs first. |
| I5a | S0-5b-backend, `idempotency.test.js` | Tolerant mode: a missing ID is accepted, and `REQUEST_ID_MISSING` is logged with only the route pattern and the time. A malformed ID gets 400. The cashbook rows decided by D13 and D19 behave as listed in §12.10 for S0-5b; the "no ID, with a date" row follows D23: 400 for a malformed date and 409 for a stale one. |
| I5b | S0-5c, `idempotency.test.js` | Missing and malformed IDs get 400 on all six operations, and a close with an ID but no date gets 400. Replaces I5a. |
| I6 | S0-5b-backend, `idempotency.test.js` | A supplier-payment replay after a partial payment, and after a full payment, returns 200 duplicate and adds no payment. The lookup runs before the status and balance checks. A new ID after full payment gets 409. |
| I7 | S0-5b-backend, `idempotency.test.js` | Cashbook close: a replay after the date changed returns 200 duplicate, with no recalculation and no second `CASHBOOK_CLOSING_SUBMIT`; a different fingerprint gets 409; a new ID with a stale date gets 409; a new ID while the closing awaits approval re-submits it and is audited; a new ID after approval gets 409. |
| I8 | S0-5b-backend, `idempotency.test.js` | Draft purchase order: a genuine update is audited once; an identical replay returns 200, with no save and no audit entry; the next genuine change is audited. |
| I9 | S0-5b-backend, `idempotency.test.js` | Each state-safe route in §12.10, repeated, returns the status listed there, writes one audit entry in total and repeats no effect. Product delete follows D21. |
| I10 | S0-5b-backend, `requestRecordReadiness.test.js` | Starting without `requestrecords`, a request with a valid ID gets 503 before any transaction, and the collection still doesn't exist. The body is exactly `{ success: false, message: 'The system is busy. Please try again.' }`, naming no collection, index, option or database. Each other not-ready state, set up in the in-memory test database, also gets that 503: a view, a time-series collection, a capped collection, a collection with a collation, a clustered collection, and an ordinary collection with one extra index. The model creates no collection or index, and a failed check is not cached. After the test creates the collection as in §12.9, a request succeeds, and later requests don't repeat the readiness listing. |
| I11 | S0-5b-backend, `idempotency.test.js` | A replay after the entity was deleted (an expense, a draft purchase order, a product marked `isDeleted: true`) returns 200 with `duplicate: true` and `data: null`, never 404. The entity stays deleted: the product is still marked `isDeleted: true`, no expense or purchase order is recreated, and the replay writes no business record, request record or audit entry. |
| I12 | S0-5b-backend, `idempotency.test.js` | A simulated duplicate-key error on the request record's `_id` aborts the transaction and is resolved by a reread outside it, not counted as an attempt, giving the duplicate or 409. When the reread finds no record, the response is 503 with the "could not be confirmed" message and nothing is written; a resend with the same ID then applies the operation exactly once. A duplicate-key error on another collection keeps today's 400. |
| I13 | S0-5b-backend, `idempotency.test.js` | A stored request record's `_id` is exactly the request-ID string that was sent, of type string and never an ObjectId; the record is found by that string; and the collection still has only its `_id_` index. |
| X1 | S0-5b-backend and S0-5c, `idempotency.test.js` | S0-5b-backend: an inventory of the backend source shows that only the six routes in §12.8 create these records, and that each goes through the request-ID check. `POST /api/expenses/add` is registered, re-dispatches into itself and is never requested. S0-5c adds: each of the six refuses missing and malformed IDs. S0-8 updates the `/add` entry when it removes the route. |
| F1 | S0-5b-frontend, `offlineDatabaseMigration.test.mjs` | A version 1 database holding pending, blocked, rejected and synced sales, products, customers and sync metadata is opened by the version 2 code: every record is unchanged, the old indexes still work and the new store is empty. |
| F2 | S0-5b-frontend, `offlineDatabaseMigration.test.mjs` | The four version 1 declarations are exactly as in §12.11, version 2 adds only `requestIdentities`, and there is no upgrade function. |
| F3 | S0-5b-frontend, `requestIdentity.test.mjs` | The full lifecycle, including a simulated reload with a fresh connection: a `pending` attempt becomes `unconfirmed`, and Retry sends the same ID and body. |
| F4 | S0-5b-frontend, `requestIdentity.test.mjs` | No silent new ID: the same payload reuses its ID, a different payload is blocked while one is open, and a new ID is possible only after resolution. ID generation works without `crypto.randomUUID()`. |
| F5 | S0-5b-frontend, `requestIdentity.test.mjs` | Attempts are scoped by user. Logout and a user switch keep them, and other users never see or retry them. |
| F6 | S0-5b-frontend, `requestIdentity.test.mjs` | Each operation stores exactly its allow-list, and every field the page's normalizer produces is on it. Every send uses exactly the stored body. No token, password, header, name, email or server message is stored. |
| F7 | S0-5b-frontend, `offlineDatabaseMigration.test.mjs` | Request-identity operations never change `pendingSales`. |
| F8 | S0-5b-frontend, `requestIdentity.test.mjs` | Every status maps as in the lifecycle table, including a duplicate with `data: null` (confirmed, with no entity handed to the page), any 409 (refused) and an unlisted status (unconfirmed). An unconfirmed attempt offers Retry and no Dismiss, and Retry resends the same ID and stored body. A refused attempt offers Dismiss and no Retry: its ID is never sent again, and no helper function will resend it. Dismissing sends no request and changes nothing on the server. A refusal after an unconfirmed outcome shows the "may already be recorded" warning, still with Dismiss only. Both kinds stay listed until the user resolves them. |
| F9 | S0-5b-frontend, `requestIdentity.test.mjs` | A static scan: every frontend call to the six routes goes through the request-identity helper, and `CashbookPage.jsx` (unrouted) is the only recorded exception. Cashbook close sends `date` from `GET /api/cashbook/today`, never the device-clock fallback. |
| F10 | S0-5b-frontend, `requestIdentity.test.mjs` | Settings shows the label exported by `buildInfo.js`, and the label is not empty. |
| F11 | S0-5b-frontend, `requestIdentity.test.mjs` | No automatic resend. After a timeout, a network failure, a 503, going offline and back online, a reload or an app start, the helper sends nothing until the user presses Retry, and `attempts` rises by exactly one per user send. A source check of `services/api.js` confirms that its only automatic resends follow a 401 `TOKEN_EXPIRED` and resend the original request config unchanged, so the body and request ID are identical. |
| M1 | Manual, devices, step 3 | Observation only. On each production device, after the automatic reload, open the POS, confirm it loads, and check that the pending-sales count is the same as before the update. Don't complete a sale, change stock, create any production record or interfere with pending offline sales. |
| M2 | Manual, staging, step 5 | An old build against the S0-5c backend gets 400 on all six operations. |
| M3 | Manual, staging | Submit, cut the network, reload and retry: one business record and one audit entry result. |
| M4 | Manual, staging, before step 1 | A rehearsal of the manual procedure in §12.9, including its stop rules, followed by a successful request with an ID. |

**Existing suites:**

- Backend `npm test` passes at every commit. This includes the characterization tests as changed in §12.15, `tests/app.contract.test.js` unchanged (D18) and `utils/purchaseOrderValidation.test.js` unchanged.
- Frontend `node --test src/pages/*.test.mjs src/store/*.test.js` (the CI command) passes, including `responsiveAccessibility.test.mjs` and the three page-normalizer tests, unchanged.
- New frontend tests live in `src/pages`, so CI runs them. The modules they import must load under `node --test`: explicit file extensions and no Vite-only imports.

Before every commit: backend and frontend tests, the production build, the four dependency audits, `git diff --check` and a full diff review. Any failure blocks the commit until it is investigated.

### 12.15 Characterization test transitions and fixtures

**S0-5a:**

- **C13** (`cashbook.characterization.test.js`): the `CASHBOOK_CLOSING_SUBMIT` count goes from 0 to 1. It is stored by `log()`, and from S0-5b-backend inside the closing transaction.
- **C24** (`records.characterization.test.js`): the `SUPPLIER_PAYMENT` count goes from 0 to 1.
- **C14** (`access.characterization.test.js`):
  - the list of written actions missing from the schema becomes empty, and `allowed.length` goes from 22 to 39;
  - the unused list goes from `STOCK_ADJUST` alone to `STOCK_ADJUST` plus the five new actions;
  - the non-literal list is updated for the changed lines of `models/AuditLog.js` and `utils/auditLogger.js`, each entry explained;
  - the purchase-order check: `PURCHASE_ORDER_CREATE` is stored once (0 to 1), and no "Audit log error:" console message appears;
  - the comment naming the new actions lists all five (it names four today), and the title no longer says that 12 actions are dropped.

  The written-actions inventory (33 literals) and the label list don't change.

**S0-5b-backend:**

- **C14:** `EXCHANGE_RATE_UPDATE` joins the written-actions inventory (34) and leaves the unused list. The non-literal list is updated for every new or moved `action` occurrence in the changed routes and in `utils/idempotency.js` (for example a helper that forwards `action` as a variable), each entry explained.
- Every other characterization test passes unchanged: its requests carry no ID (accepted in tolerant mode), and its cash closings carry no date (D19).
- **`fixtures.js`:** `RequestRecord` joins `MODEL_NAMES` (its `init()` creates nothing); `startSuite()` creates `requestrecords` explicitly, with an option to skip that for I10's file; and a new `requestId()` helper returns a fresh valid ID. The helper only generates IDs and doesn't change tolerant mode (D13): until S0-5c, characterization requests send no ID and are accepted and logged as `REQUEST_ID_MISSING`, a malformed ID gets 400 (I5a), and S0-5c makes IDs mandatory, which is when the requests listed below start sending `requestId()` values.
- The new S0-5b tests send a valid ID on the six operations, except the tolerant-mode cases in I5a. S0-5c therefore changes only `idempotency.test.js` among them.

**S0-5b-frontend:** no backend test changes.

**S0-5c:** these successful requests gain a valid ID, and each cash close also sends the date from `GET /api/cashbook/today`. Their assertions don't change.

| File | Requests |
|---|---|
| `access.characterization.test.js` | The shared setup's expense and purchase order (used by C14, C15a, C15b, C16 and C18); C14's purchase order; C16's manager purchase order |
| `cashbook.characterization.test.js` | The `closeAndApproveToday` helper's close (used by C19 and C20); C13's expense, purchase order, supplier payment and close; C19's two expenses; C20's expense; C22's close |
| `records.characterization.test.js` | C23's three products; C24's purchase order and supplier payment |

Cashbook open and approve, purchase-order order and receive, and customer payments (S0-3) need no ID. The refusals of missing IDs, malformed IDs and missing dates are proved by I5b, so no coverage is removed, and no characterization assertion is weakened.

### 12.16 File lists

**Amendment commit:** `docs/architecture/ADR-0001-multi-business-architecture.md` only.

**S0-5a (backend only):**

- New: `backend/utils/auditActions.js`; `backend/utils/transactions.js`; `backend/utils/corsBlockedError.js` (the marked CORS error and its check, §12.7); `backend/tests/stage0/transactions.test.js` (T1–T9); `backend/tests/stage0/auditFoundation.test.js` (A1–A8).
- Changed:
  - `backend/models/AuditLog.js` (enum from the list);
  - `backend/utils/auditLogger.js` (`log()`, `recordAudit()`, the safe line);
  - `backend/utils/sendEmail.js` (D11 guard);
  - `backend/middleware/errorHandler.js` (D9 responses, D18 through the marker, D22 safe log line);
  - `backend/app.js` (the CORS check creates its error through `corsBlockedError.js`; nothing else in the file changes);
  - `backend/tests/stage0/access.characterization.test.js` (C14);
  - `backend/tests/stage0/cashbook.characterization.test.js` (C13);
  - `backend/tests/stage0/records.characterization.test.js` (C24).

**S0-5b-backend (backend only):**

- New: `backend/models/RequestRecord.js`; `backend/utils/idempotency.js`; `backend/tests/stage0/financialAudit.test.js` (R1–R5, G1); `backend/tests/stage0/idempotency.test.js` (I1–I9, I11–I13, X1); `backend/tests/stage0/requestRecordReadiness.test.js` (I10, in its own process because the readiness cache lasts for the process; `node --test`, the backend test command, runs each test file in a separate process).
- Changed:
  - `backend/routes/cashbook.js` (open, close, approve, rate);
  - `backend/routes/expenses.js` (create, delete; `/add` unchanged);
  - `backend/routes/purchaseOrders.js` (create, update, delete, order, receive, pay);
  - `backend/routes/products.js` (create and delete only);
  - `backend/utils/purchaseOrderValidation.js` (format and state checks separated);
  - `backend/tests/stage0/fixtures.js`;
  - `backend/tests/stage0/access.characterization.test.js` (C14).

**S0-5b-frontend (frontend only):**

- New: `frontend/src/offline/requestIdentities.js`; `frontend/src/pages/requestIdentityLifecycle.mjs`; `frontend/src/components/PendingRequestsNotice.jsx`; `frontend/src/buildInfo.js`; `frontend/src/pages/requestIdentity.test.mjs` (F3–F6, F8–F11); `frontend/src/pages/offlineDatabaseMigration.test.mjs` (F1, F2, F7).
- Changed:
  - `frontend/src/offline/db.js` (version 2 added; version 1 unchanged);
  - `frontend/src/pages/ExpensesPage.jsx`;
  - `frontend/src/pages/PurchaseOrdersPage.jsx` (create, pay);
  - `frontend/src/pages/ProductsPage.jsx` (create);
  - `frontend/src/pages/CashClosingPage.jsx` (close, rate);
  - `frontend/src/pages/SettingsPage.jsx` (exchange-rate update, build identifier).

**S0-5c (backend only):** changed `backend/utils/idempotency.js` (required mode); `backend/tests/stage0/idempotency.test.js` (I5a replaced by I5b; X1's enforcement part); `backend/tests/stage0/access.characterization.test.js`, `backend/tests/stage0/cashbook.characterization.test.js` and `backend/tests/stage0/records.characterization.test.js` (§12.15).

**Not changed by any S0-5 commit:**

- Backend: everything in `app.js` except the CORS check's error creation (S0-5a, §12.7); `routes/invoices.js`; `routes/customers.js`; `routes/suppliers.js`; product update in `routes/products.js` (S0-7); `routes/auth.js`, `routes/staff.js` and `routes/invitations.js`; the authentication middleware; `tests/app.contract.test.js`; `tests/helpers/harness.js`; `utils/purchaseOrderValidation.test.js`.
- Frontend: `POSPage.jsx`; `offline/syncManager.js` and the `pendingSales` logic; `services/api.js`; `App.jsx`; `src/store/`; `CashbookPage.jsx`; the page normalizers (`expenseManagement.mjs`, `purchaseOrderManagement.mjs`, `productManagement.mjs`) and their tests; `responsiveAccessibility.test.mjs`; `vite.config.js`.
- Everywhere: `shared/` and its money calculations; dependencies and lockfiles; CI; hosting configuration (`render.yaml`, `vercel.json`); environment variables.

**Overlap with the mobile UI branch** (uncommitted, based on `85f341d`):

- That branch changes `responsiveAccessibility.test.mjs`, `App.jsx`, `services/api.js` and `vite.config.js`, none of which S0-5 changes.
- Because that branch changes `services/api.js`, whose automatic resend F11 checks (§12.11), F11 must be re-verified when the branches are reconciled (O-4).
- `responsiveAccessibility.test.mjs` reads the source of `ExpensesPage.jsx`, `PurchaseOrdersPage.jsx`, `SettingsPage.jsx` and `ProductsPage.jsx`, which S0-5b-frontend changes. S0-5b-frontend must keep that test passing unchanged.
- The UI branch restyles shared components such as `Button`, `Sheet` and `Modal` without changing their props. `PendingRequestsNotice.jsx` relies only on their current props.
- Whichever branch is merged second re-runs every suite and must keep Dexie version 2 (§12.3). The merge order is open item O-4.

### 12.17 Risks

| Risk | Protection |
|---|---|
| In tolerant mode, old builds send no ID, so they keep today's duplicate risk after a timeout or an unknown commit until S0-5c. Accepted, temporary. | `REQUEST_ID_MISSING` monitoring; rollout steps 3–5 |
| A frontend build that declares only Dexie version 1 can't open an upgraded database, including pending sales. This covers any build before S0-5b-frontend, an instant rollback, and the UI branch released without the version 2 declaration. | The rules in §12.3 and §12.13 |
| The automatic PWA update reloads open tabs, possibly mid-checkout. An unsaved cart may be lost; pending sales are safe. | Release outside trading hours; M1 |
| An already-open tab running the old build can't use the offline database after another tab upgrades it, until it reloads. | The automatic reload; the device check in step 3 |
| Request IDs live only on the device that made the attempt. Re-entering the change on another device can create a duplicate. | Resolve attempts on the same device |
| An attempt that stays unconfirmed blocks a different submission of the same operation and scope, by that user on that device, until a retry resolves it. | Retrying is always safe; the 7-day warning |
| After a role change, a resend can get 403 even though the original succeeded. | The "may already be recorded" warning |
| Stored request bodies hold business data on the device, as pending sales do. | Allow-lists only |
| Request records accumulate, and none are deleted automatically. | A retention policy needs separate approval |
| The build label is maintained by hand. | Every release must change it (§12.11) |
| The inside-a-transaction guard can miss code that loses its async context. | G1 and code review |
| Three attempts replace the driver's retries of up to 120 seconds on purchase-order receive and pay, so 503 is possible under contention. | Accepted under D1; the client keeps the ID |
| Snapshot reads and majority writes add latency. | The load-test targets (AD-19) |
| Other server log lines can contain personal data (existing): the request log with IP addresses, whole error objects in `config/db.js` and `middleware/auth.js`, and email error messages. The error-handler line is fixed by D22. | The Stage 1 security review |
| A later release that tightens a format rule for one of the six operations can make the resend of an earlier, already-applied attempt get 400. | The "may already be recorded" warning (§12.11); review every such change |
| With no stack traces in logs or generic responses, unexpected errors are harder to diagnose. | Each log line keeps the route pattern, error name and code; reproduce the error on staging (D24) |
| The existing API client can replay a request twice if it waited for another request's token refresh and its first replay also gets `TOKEN_EXPIRED` (§12.11). | Safe: the same body and ID, and nothing is written before the authentication check. Tightening it belongs to the authentication workstream (Stage 1) |
| Count-based purchase-order numbers can still collide until S0-6. A collision returns 400, and the attempt is refused (existing, §1). | S0-6 |
| The authentication workstream changes logout and sessions. | It must keep `requestIdentities` through logout, account changes and session migration, as it must keep `pendingSales` (§8). |
| The planned authentication work, or any later change, may rewrite the CORS check in `app.js` and create its error without the marker. The blocked-CORS response would then become the generic 500, breaking D18. | A6 and A8 fail; that work must keep the marker (§12.7) |
| Completing S0-5 doesn't prove that offline POS, stock and synchronization are production-ready. | Later stages and staging tests |
| Results from the local harness (in-memory MongoDB 8.0.38) can differ from production. | Never treated as production verification (§10) |

### 12.18 Open items

| ID | Item | Decide before |
|---|---|---|
| O-1 | Resolved by D22: S0-5a makes the error-handler log safe (§12.5) | — |
| O-2 | Settled: the release label maintained by hand in `frontend/src/buildInfo.js` (D17, §12.11) | — |
| O-3 | Where S0-5c's commit sits relative to the later Stage 0 commits (S0-6 onward). Its release already follows rollout steps 1–3 (D13) | Committing S0-5c |
| O-4 | The merge order of the mobile UI branch and S0-5b-frontend. Both branches are based on `85f341d`, so whichever is merged first also brings `acde95b`, `1a6dd47` and `85f341d`. Whichever goes second must keep Dexie version 2 (§12.3, §12.13) | Merging either |
| O-5 | How each release is triggered on Render and Vercel (the live settings have not been checked) | Rollout step 1 |
| O-6 | Partly resolved by D24: the separate staging service and database are approved; provisioning them and their costs still need approval | Rollout step 1 |
| O-7 | Resolved by D23 (§12.10) | — |
| O-8 | Resolved on 24 November 2026: the 3 commit attempts apply to each transaction attempt, so at most 9 helper commit calls per operation (D1, §12.4) | — |
| O-9 | The exact database that rollout step 0 targets, and how that reconciles with AD-18 (`abdulmula_erp` stays untouched until its status and data are verified). No database is assumed: not `abdulmula_erp`, `abdulmula_erp_live`, a staging database or any other. Step 0 stays blocked until the owner explicitly approves the target database and its status and data have been verified | Rollout step 0 |

### 12.19 Requirements for later plans

These are requirements on later work, recorded so they aren't lost. None of them is part of S0-5, and this section doesn't design any of them.

- **A durable release-plan record.** The owner's release-plan decisions exist so far only in planning messages of 24 November 2026, not in the repository. They cover P1–P7, the Abdulmula Heritage visual reference and its colours, the product and staff photo requirements, SEC-1, the staging HTTP end-to-end suite, the release gates and the R1–R5 release-checklist sections. They must be recorded in a durable repository document, approved by the owner, before release planning depends on them. Where that document lives is the owner's decision.
- **S0-6: the Juba-year boundary.** S0-6 numbers invoices and purchase orders by `Africa/Juba` year (§6.3, §6.5), while S0-5 keeps cashbook days in UTC (§12.10). A new number year therefore starts two hours before the UTC cashbook day changes. S0-6's plan must state how that boundary is handled and tested.
- **S0-3 and S0-7: request IDs.** Customer payments (S0-3) and stock adjustments (S0-7) need request IDs (§6.5). Each plan must specify its request-ID handling, including whether it reuses `RequestRecord`, its stored-body allow-list and fingerprint, and its tests.
- **Stage 2: tenant-scoped idempotency.** `RequestRecord` has no business or shop scope. Stage 2's architecture must decide how request identities are scoped per business and shop. Any additional `RequestRecord` index must follow D12: staging verification, a production preflight and separate deployment approval. S0-5 adds no index.

### 12.20 Approval record

- D1–D12 and corrections A–D: approved on 23 November 2026.
- D13: approved on 24 November 2026.
- D14: approved with correction on 24 November 2026. The client treats any 409 as refused; the ID is retired and the attempt stays visible until dismissed. Unconfirmed outcomes keep their ID.
- D15: approved in principle on 24 November 2026. Only MongoDB's default unique `_id` index is permitted, and the collection is created only through the separately approved manual procedure.
- D16: approved on 24 November 2026, keeping the server's current UTC date during Stage 0.
- D17: approved on 24 November 2026.
- All 39 audit actions: approved on 24 November 2026.
- D18–D21: approved on 24 November 2026.
- D22 (resolves O-1): directed by the owner on 24 November 2026. The log line's fields in §12.5 were approved on 24 November 2026 (choice 9 below); the exact event constant is reviewed in the S0-5a diff.
- D23 (resolves O-7) and D24 (staging architecture only): approved on 24 November 2026.
- O-2: settled as the release label maintained by hand (D17).
- O-8: approved on 24 November 2026. D1's 3 commit attempts apply to each transaction attempt, so at most 9 helper commit calls per operation.
- The nine implementation choices, decided by the owner on 24 November 2026:
  1. RequestRecord readiness (§12.9): approved. An ordinary collection, not a view, time-series or capped collection, with no collation and exactly the default unique `_id_` index; checked outside any transaction; a successful result cached for the life of the server process, a failed one never cached. D12 and D15 are unchanged.
  2. Duplicates of deleted entities (§12.8): approved. 200 with `duplicate: true` and `data: null`, including a product marked `isDeleted: true`. A duplicate never recreates or restores a deleted entity.
  3. A duplicate-key reread that finds no request record (§12.8): approved. 503; the request identity is kept, and the response doesn't guess whether the original operation succeeded.
  4. RequestRecord not ready (§12.7, §12.9): approved. 503 with the generic busy message, exposing no internal database information.
  5. Recognizing the CORS rejection (§12.7): message-prefix matching not approved. A dedicated internal marker is used instead, so no unrelated error can get the D18 response, and D18's public response stays exactly as it is. `app.js` and the new `utils/corsBlockedError.js` join S0-5a, and A8 proves that an unrelated error with the same message prefix gets the generic 500 (§12.14, §12.16).
  6. Test-file placements (§12.14, §12.16): approved. I10 in its own file and process; A7 in `auditFoundation.test.js`; I13 and X1 in `idempotency.test.js`; F9–F11 in `requestIdentity.test.mjs`.
  7. `requestId()` (§12.15): approved for S0-5b-backend, with tolerant mode unchanged (D13): missing IDs are accepted and logged until S0-5c, a malformed ID gets 400, and S0-5c makes IDs mandatory.
  8. D18–D24: approved as the stable decision numbers.
  9. D22 log fields (§12.5): approved. A fixed internal event, the status, the method, the matched route pattern, and the error's name, code, codeName and error labels, restricted to the allow-list of known protocol labels. No sensitive value or raw error appears. The exact event constant is reviewed separately in the S0-5a diff.
- The eight details filled in for those choices: confirmed by the owner on 24 November 2026.
  1. A duplicate-key reread that finds no request record gets 503 with "This change could not be confirmed. Check before trying again."; a RequestRecord readiness failure keeps the generic busy message. These are distinct conditions (§12.7, §12.8, §12.9).
  2. The CORS marker is a symbol private to `backend/utils/corsBlockedError.js`, and only the marked CORS rejection gets D18's exact response. A8, in `auditFoundation.test.js` with its source check, and the related risk in §12.17 are kept (§12.7, §12.14).
  3. The label allow-list is exactly the nine labels of MongoDB driver 6.20.0, including the upstream spelling `PoolRequstedRetry`, and applies to every safe structured log line (§12.5).
  4. Readiness requires exactly the default `_id_` index and no clustered collection; the check doesn't require a `unique` flag. D12 and D15 are unchanged (§12.9).
  5. A duplicate with `data: null` gives the page no entity to receive or restore, and the page refreshes from the server (§12.11, F8).
  6. `requestId()` is a test-only helper in `backend/tests/stage0/fixtures.js`. D13's tolerant mode is unchanged (§12.15).
  7. The D22 status sentence in §12.2 is approved. The exact event constant still needs review in the S0-5a implementation diff (§12.5).
  8. I10's stricter scenarios and exact busy response body are approved, with I10 in its own test process (§12.14, §12.16).
- Still open, each until the point in the "Decide before" column of §12.18: O-3, O-4, O-5, the provisioning and costs under O-6, and O-9.

This amendment records decisions and test requirements. It doesn't replace the approval of each implementation diff.

## 13. Amendment 2 (26 November 2026): S0-3 customer repayments and cash-closing reconciliation

| | |
|---|---|
| Status | Accepted by the owner on 26 November 2026. It records implementation already committed locally on branch `stabilization/cashier-access-2026-11-25` in commits `e486f4d` and `8bda08b`, neither of them pushed. Acceptance records these rules as the S0-3 implementation. It doesn't authorize pushing, merging, deployment, production collection creation, migrations or hosting changes, and each of these still needs separate approval. |
| Records | The customer repayment ledger (`e486f4d`) and the cash-closing reconciliation with its per-day cash-day guard (`8bda08b`), built to the owner's S0-3 task requirements of 25–26 November 2026 |
| Decided by | Business and platform owner (requirements and acceptance) |
| Applies to | Stage 0 change S0-3: `POST /api/customers/:id/payments`, `POST /api/cashbook/close`, `GET /api/cashbook/today`, the `CustomerPayment`, `CashDayGuard` and `CashClosing` models, and the cash-closing page |
| Does not authorize | Creating a production collection or index, deployment, merging, data migration, or any Render, Vercel, Atlas or environment-variable change |

### 13.1 Scope and affected provisions

**Implemented, not planned.** Unlike Amendment 1, this amendment records work that exists at the baseline, commit `8bda08b`. It doesn't complete S0-3: the items in §13.7 are still open.

This amendment changes only these provisions:

1. **Status row at the top of this ADR:** adds a pointer to this amendment and its status.
2. **§10, risks:** adds a pointer to the S0-3 risks in §13.8.
3. **§11, references:** adds the S0-3 tests and Mongoose's `autoCreate` default.

It reads these provisions as follows, without changing their text:

- **§6.1 item 3 (S0-3):** the atomic ledger, unique request IDs, refused overpayments, auditing, cash repayments in expected cash and the separate reporting of non-cash repayments are implemented (§13.2–§13.5). Admin-only reversals are not (§13.7).
- **§6.2, expenses on closed or approved days:** not implemented (§13.7).
- **§6.3, cash closing:** `totalSales` is unchanged. Cash repayments now count in `expectedCash`. Counting only the amount actually paid for a Cash invoice (S0-D) is not implemented (§13.7).
- **§6.3 and §12.3, commit order:** the commits made so far differ from the planned order. On this branch they are, oldest first: `225f4e4` (characterization tests), `62367d9` (Amendment 1), `1751584` (S0-5a), `2314162` (CI summary), `ad8f9af` (cashiers see only their own sales, part of S0-4), `44bb96a` (S0-1), `e8061e4` (S0-2, customer updates), `e486f4d` and `8bda08b` (S0-3). S0-5b-backend, S0-5b-frontend, S0-5c, S0-6, S0-7 and S0-8 are not committed, and S0-2 and S0-4 are only partly committed (C17 and C23 still record today's behaviour). The order of the remaining commits is the owner's decision.
- **§12.10, cashbook close:** S0-3 already runs the close in `runTransaction()` with `recordAudit()` (§13.5). S0-5b-backend still adds the request ID, the date checks (D16, D19, D23) and the transactional approval, and must keep the S0-3 totals and guard write.
- **§12.15, C13:** "from S0-5b-backend inside the closing transaction" happened at S0-3 instead. The `CASHBOOK_CLOSING_SUBMIT` count stays 1.
- **§12.19, S0-3 request IDs:** answered in §13.2. The repayment ledger uses its own `_id` as the request ID and doesn't reuse `RequestRecord`.

Every other provision stays in force, including AD-18 (§4), D12 (§12.2) and the security and data-preservation rules (§8).

### 13.2 A. Customer repayment ledger

Commit `e486f4d`; `cashDate` and the cash-day guard write were added by `8bda08b`.

**Route.** `POST /api/customers/:id/payments`, open to every signed-in role, as the old route was. The old `POST /api/customers/:id/pay` (no ledger or audit entry, silent over-reduction, `"Infinity"` accepted) is removed and returns 404. No frontend code called it.

**Body.** Exactly `{ clientRequestId, amount, paymentMethod, reference, note }`, the last two optional. Any other field, including `date` and `creditBalance`, gets 400, so a payment can't be backdated or set a balance. A request with a malformed customer ID, or a body that fails one of the checks below, gets 400 with its own message before any database read, and nothing is written. Every later outcome and its status is in the outcome table below.

| Field | Rule |
|---|---|
| `clientRequestId` | A string of 8–100 characters from `[A-Za-z0-9_-]`, the §12.8 format |
| `amount` | A JSON number above zero and exact to the cent by the shared `addCurrency()`. Numeric strings, `null`, booleans, sub-cent amounts and amounts outside the supported range are refused. |
| `paymentMethod` | `Cash`, `Mobile Transfer` or `Bank Transfer`. Required, and never assumed. |
| `reference`, `note` | Optional text, trimmed, at most 100 and 300 characters |

**Ledger.** `backend/models/CustomerPayment.js`, collection `customerpayments`, one document per repayment: `_id` (the request ID, a String), `customer`, `customerName`, `amount`, `paymentMethod`, `reference`, `note`, `balanceBefore`, `balanceAfter`, `status` (only `recorded` exists today), `recordedBy`, `recordedByName`, `date`, `cashDate` (Cash only, §13.3) and timestamps. Uniqueness comes only from MongoDB's default `_id` index (D12). No route updates or deletes an entry.

**Request IDs (answers §12.19 for S0-3).** The ledger's `_id` is the request ID, so `RequestRecord` isn't used and no fingerprint hash is stored. A repeat is compared field by field:

- the same customer, recording user, amount, method, reference and note: 200 with `duplicate: true` and the recorded payment;
- anything else: 409 "This request ID was already used for a different payment."

The repeat check runs before every state check, so a retry after the day was closed still receives the recorded payment.

**Processing order,** inside one `runTransaction()` (§12.4) after the format checks:

1. the repeat check;
2. the customer exists and isn't deleted, otherwise 404 "Customer not found.";
3. the amount is at most the balance, compared in cents, otherwise 409 `CUSTOMER_OVERPAYMENT`; a balance never goes below zero;
4. for Cash, the cash-day rules (§13.3);
5. the balance update, the cash-day guard write (§13.4), the ledger entry and `CUSTOMER_PAYMENT_RECORD` through `recordAudit()`.

The audit details are `paymentId`, `amount`, `paymentMethod`, `balanceBefore` and `balanceAfter`. Balances use `addCurrency()` and `subtractCurrency()` from the unchanged shared module (principle 4).

**Outcomes, in the order they are decided.**

- Only row 1 is an input-validation error.
- Rows 2–5 are non-recording outcomes of a well-formed request, and must not be described as input-validation errors:
  - Row 2 is either a successful idempotent replay (200) or the refusal of a request ID already used for a different payment (409).
  - Rows 3–5 are business-rule refusals (404 or 409).

  Each returns from the transaction before any write, so its transaction commits no write.
- Rows 7–10 follow `runTransaction()` (§12.4, §13.4).

| Row | Outcome | Status and body | Committed by this request |
|---|---|---|---|
| 1 | A malformed customer ID, or a body that fails the checks above | 400, with the failed check's message, before any database read | No database write, and guard creation doesn't run. A request that passes these checks always triggers the pre-transaction guard upsert (§13.4), even when a later row refuses it. |
| 2 | The request ID is already recorded | 200 with `duplicate: true` and the recorded payment, when the customer, recording user and details match; otherwise 409 "This request ID was already used for a different payment." | No financial or transactional write. The pre-transaction guard record may have been created, but its revision isn't incremented. |
| 3 | Unknown or deleted customer | 404 "Customer not found." | No financial or transactional write. The pre-transaction guard record may have been created, but its revision isn't incremented. |
| 4 | Overpayment | 409 `CUSTOMER_OVERPAYMENT` | No financial or transactional write. The pre-transaction guard record may have been created, but its revision isn't incremented. |
| 5 | A Cash repayment on a day that can't take it | 409 `CASHBOOK_NOT_OPEN`, `CASHBOOK_DAY_CLOSED` or `CASHBOOK_CLOSING_SUBMITTED` (§13.3) | No financial or transactional write. The pre-transaction guard record may have been created, but its revision isn't incremented. |
| 6 | Recorded | 201 with the ledger entry, the customer's new balance and the audit entry's ID | The balance update, the guard increment, the ledger entry and `CUSTOMER_PAYMENT_RECORD`, together |
| 7 | The audit write fails | The generic 500 (D9), when the transaction aborts | Nothing (MR-5) |
| 8 | Transaction attempts run out | 503 "The system is busy. Please try again." | Nothing: the last attempt aborted |
| 9 | The commit result is still unknown after the last commit call | 503 "This change could not be confirmed. Check before trying again." | Unknown: everything in row 6, or nothing. Resend with the same `clientRequestId` (§13.4). |
| 10 | Another request with the same ID inserted its entry first, and the reread outside the transaction finds none | 503 "This payment could not be confirmed. Check the customer's balance before trying again." When the reread finds the entry, the response is row 2's instead. | Nothing. The other request's outcome is unconfirmed. |

**Concurrency.** Concurrent payments on one customer conflict on the customer document and are retried with a fresh balance, so together they can never overpay. A duplicate-key error on the ledger `_id` aborts the transaction, and the entry is read again outside it, as in §12.8 (row 10).

### 13.3 B. Cash and non-cash accounting

Commit `8bda08b`.

**Expected cash.** `expectedCash` = opening cash + the `grandTotal` of Cash invoices + cash customer repayments − all recorded expenses − cash supplier payments, in that order. Mobile and bank repayments are never part of it. Each repayment total is the sum of ledger amounts rounded to the cent with `addCurrency()`. The other terms keep their existing arithmetic, so a day without repayments gives exactly the previous figure. S0-D (§6.3) is still open.

| Total | Ledger entries counted | Day |
|---|---|---|
| `customerCashRepayments` | `paymentMethod` `Cash`, `status` `recorded` | `cashDate`: the UTC date against which the repayment was checked |
| `customerMobileRepayments` | `Mobile Transfer`, `recorded` | `date` within the UTC day: from 00:00:00.000Z up to, but not including, the next day's 00:00:00.000Z |
| `customerBankRepayments` | `Bank Transfer`, `recorded` | As for mobile |

- Each repayment counts in exactly one total and on exactly one day. An entry with any other status (the planned reversal) never counts.
- For a successfully recorded new repayment, the ledger entry's `date`, its `cashDate` (Cash only) and the guarded day (§13.4) come from the same instant. It is captured once per request, after the format checks and before the transaction. The transaction's internal retries keep that instant, so the three agree even when a retry runs after midnight.
- An idempotent replay (§13.2 row 2) is a later HTTP request with its own instant. Its pre-transaction guard upsert may create an empty guard record for the replay's current UTC day. It returns the original ledger entry, doesn't change that entry and doesn't increment the replay day's guard revision.

**Cash-day rules for Cash repayments.** These are the rules for cash supplier payments in `routes/purchaseOrders.js`, which S0-3 doesn't change:

| Day state | Response |
|---|---|
| No cashbook for today | 409 `CASHBOOK_NOT_OPEN` |
| The cashbook is closed | 409 `CASHBOOK_DAY_CLOSED` |
| A closing awaits approval or is approved | 409 `CASHBOOK_CLOSING_SUBMITTED` |

- For each refusal, no customer balance, repayment ledger, payment audit or closing is written; the pre-transaction guard upsert may still create an empty guard record.
- A closing marked `disputed`, which no current route sets, doesn't block, as for supplier payments.
- Only admins and managers can open the cashbook, so a cashier's cash repayment waits until the day is opened (§13.7).

**Mobile and bank repayments** are never refused for the day's state: they are recorded on an unopened day, an open day, a day whose closing awaits approval and an approved day. A repayment recorded after the day's closing never changes the stored closing or its audit entry; the live totals show it.

**Guard writes by outcome** (`ensureCashDayGuard()` before the transaction, `bumpCashDayGuard()` inside it, §13.4):

| Request | Guard record | `cashRevision` | Committed |
|---|---|---|---|
| A successful new repayment | Ensured before its transaction | Incremented inside its transaction | The balance change, the ledger entry and `CUSTOMER_PAYMENT_RECORD`, with the increment |
| A rejected business request: a repayment or a closing refused by a state check (404 or 409) | May be created, empty, before the transaction | Not incremented | No financial record: no customer balance, repayment ledger, payment audit or closing |
| A confirmed abort: an audit-write failure or other error (500), attempts run out (503 "The system is busy"), or a duplicate request ID with no entry on reread (503, §13.2 row 10) | May exist, created before the transaction | Not incremented | Nothing (§13.4) |
| An unknown commit result (503 "This change could not be confirmed") | Exists | May be incremented | Everything a successful request commits, or nothing; the server can't tell which (§13.4) |
| A matching request-ID replay (200 duplicate, §13.2 row 2) | May be created, empty, for the HTTP request's current UTC day, before the transaction | Not incremented | No financial or transactional write. The original ledger entry is returned unchanged. |
| A conflicting reuse of an existing request ID (409, §13.2 row 2) | May be created, empty, for the HTTP request's current UTC day, before the transaction | Not incremented | No financial or transactional write. No payment ledger entry is created or changed. |
| A closing submission | Ensured before its transaction | Incremented inside its transaction | The closing and `CASHBOOK_CLOSING_SUBMIT`, with the increment |

A request refused by the format checks (400) stops before the guard is ensured.

**Frontend.** `frontend/src/pages/cashClosingCalculations.mjs` provides two functions:

- `expectedClosingCash()`: the server's terms, in the server's order;
- `toFiniteAmount()`: a missing, non-numeric, non-finite or unconvertible value, and -0, count as 0.

`CashClosingPage.jsx` uses them for the "Expected cash" card and the close-day form. "Customer cash repayments" appears inside the expected-cash breakdown. "Customer mobile repayments" and "Customer bank repayments" appear in a separate card, marked as reported only. No other screen changed.

### 13.4 C. Cash-day guard

Commit `8bda08b`.

**Problem.** Snapshot isolation stops two transactions from both committing only when they write the same document. Without a shared write, a closing and a repayment could both commit with the closing missing the repayment, and a cash repayment could enter a day whose closing was being submitted. The S0-3 code comments and test titles call this finding A1. It is unrelated to test A1 in §12.14.

**Record.** `backend/models/CashDayGuard.js`, collection `cashdayguards`, one document per day, whether or not that day has a cashbook:

- `_id`: the day as `YYYY-MM-DD`, the server's UTC date, like every cashbook day;
- `cashRevision`: a counter that counts nothing;
- `createdAt`.

Only the default `_id` index exists (D12). The record is never returned by the API and never deleted.

**Flow.**

1. Before the transaction starts, `ensureCashDayGuard()` creates the day's record with an idempotent upsert, outside any transaction. A transaction can't safely be the first to insert a document that another may insert at the same moment. A duplicate `_id` means the record exists. Nothing else is created: no cashbook and no closing.
2. Inside the transaction, every customer repayment (cash, mobile and bank, whatever the day's state) and every closing submission that passes its checks increments `cashRevision` with `bumpCashDayGuard()`, as one of its writes. A refusal or a replay returns before any transactional write or guard revision increment; the pre-transaction guard upsert in step 1 may already have created an empty record (§13.3). If the record is missing, the transaction stops with the generic 500.
3. Whichever of two transactions writes the guard second conflicts and is retried with a fresh read (§12.4).

**Outcome rule.** A repayment is counted in a day's closing exactly when it commits before that closing. Otherwise:

- a cash repayment is refused with `CASHBOOK_CLOSING_SUBMITTED`;
- a mobile or bank repayment is recorded after the closing, which stays as submitted.

This holds even when the day had no cashbook when the repayment started.

**Not written.** Repayments and closings never write the `CashBook` document, whose model is unchanged by S0-3. Opening the cashbook and approving a closing don't write the guard: opening isn't part of the race, and an approval follows a submitted closing, which already refuses cash repayments.

**Cost.** All repayments and closings of one day take turns on one record. A burst can exhaust D1's three attempts and get 503 (§12.7). No repayment is recorded then, and resending the same request ID is safe (§13.2).

**Transaction outcomes.** Every repayment and every closing runs in one `runTransaction()` call (`backend/utils/transactions.js`, §12.4). A non-recording outcome isn't an abort. That covers an idempotent replay or a request-ID refusal (§13.2 row 2), a business-rule refusal (§13.2 rows 3–5), and, for a closing, its 404 or 409. Each returns before any transactional write or guard revision increment, so its transaction commits no write. The pre-transaction guard upsert may already have created an empty record. Every other ending is one of these two cases.

- **Confirmed transaction abort.** An error inside the transaction aborts it. That covers:
  - transient errors retried until the attempts run out (503 "The system is busy. Please try again.");
  - a duplicate request ID on the ledger insert (§13.2 row 10);
  - a failed audit write (below);
  - any other error, including a commit that reports a definite failure (normally the generic 500; the error handler's existing mappings in §12.7 still apply).

  Nothing is committed: no customer balance update, repayment ledger entry, payment audit entry, closing or guard increment. Only the guard record created before the transaction may exist.

  **A confirmed audit-write failure is one such abort, not a separate outcome.** `recordAudit()` throws, and the transaction aborts. The balance, ledger and closing writes are rolled back with it, so none of them is stored, and the response is the generic 500 (MR-5).
- **Unknown transaction commit result.** If a commit's result is still unknown after the last allowed commit call, the response is 503 "This change could not be confirmed. Check before trying again." MongoDB may have committed. If it did, the guard increment and the financial records are committed together:
  - for a repayment, the balance update, the ledger entry and `CUSTOMER_PAYMENT_RECORD`;
  - for a closing, the closing and `CASHBOOK_CLOSING_SUBMIT`.

  Recovery:
  - A repayment client must resend the request with the same `clientRequestId`, as the same user and with the same details. If the first request committed, the resend gets the 200 duplicate (§13.2 row 2) and changes nothing; if it didn't, the resend records the payment.
  - A closing has no request ID yet (§12.10), so its uncertain outcome must be reconciled before it is submitted again: check the day's closing in `GET /api/cashbook/closings`. Submitting again while the closing awaits approval recalculates and overwrites it, and writes another `CASHBOOK_CLOSING_SUBMIT`.

**Atomicity and confirmation.**

- **Atomicity:** the writes of one repayment or one closing commit together or not at all. This holds in every case above.
- **Confirmation:** whether the response tells the client which of the two happened. It does in every case except an unknown commit result.

The server therefore doesn't promise that a client is told exactly once that its change was applied. The request ID guarantees something narrower: resending a repayment with the same `clientRequestId` never applies it twice.

**Current scope.** `CashDayGuard` currently uses a date-only `_id` for the single-business implementation. Before multiple businesses or shops are enabled in a shared deployment (AD-02; Stage 2 in §7), the guard's identity must be extended to include the appropriate business and shop identifier, and tenant isolation and concurrency behaviour must be verified. That extension is not implemented.

### 13.5 D. Closing snapshots

Commit `8bda08b`.

- `CashClosing` gains `customerCashRepayments`, `customerMobileRepayments` and `customerBankRepayments`: numbers, minimum 0, default 0. A closing stored before S0-3 reads 0 for each.
- `POST /api/cashbook/close` runs in one `runTransaction()`. Statuses and messages are unchanged.
  1. The day's cashbook is read: 404 if there is none, 409 if it is closed.
  2. Every total is read, one after another, through the session.
  3. The approved-closing check: 409.
  4. The guard write (§13.4).
  5. The closing upsert, with the three repayment totals.
  6. `CASHBOOK_CLOSING_SUBMIT` through `recordAudit()`. Its details add the three totals.
- Before S0-3 the close ran outside any transaction and recorded its audit entry with `log()`.
- If the audit write fails, the close now gets the generic 500, and its transaction commits nothing: no closing and no audit entry (MR-5). Before, the closing was stored and the failure was only reported.
- A close can get 503 (§12.7). After "The system is busy. Please try again." nothing was stored. After "This change could not be confirmed. Check before trying again." the closing may have been stored, so check it before submitting again (§13.4).
- Re-submitting a closing that awaits approval recalculates and overwrites it, as before. An approved closing is never recalculated, and no later repayment changes a stored closing or its audit entry.
- `GET /api/cashbook/today` adds the three totals. Every existing field of the snapshot and the closing is unchanged.

### 13.6 E. Migration, rollout and rollback

**Migration.** None. No document is rewritten or backfilled, and no index is built (D12). Older closings read 0 through model defaults. Recomputing them would rewrite approved records, which principle 3 rules out.

**Collections.** `customerpayments` and `cashdayguards` are new.

- Neither model turns off Mongoose's automatic collection creation (`autoCreate`, on by default in Mongoose 8.24.10), so a deployment creates both at start-up, each with only the default `_id_` index.
- Unlike `RequestRecord` (D15, §12.9), there is no manual creation procedure. Whether to require one is open (§13.7).
- Nothing has been deployed, so no production collection exists.

**Compatibility.**

- The S0-3 cash-closing page works with a backend before S0-3: missing totals show as 0.
- A page before S0-3 against the S0-3 backend shows "Expected closing cash" without repayments. No current frontend screen records repayments, so the repayment totals stay 0 until one does.
- Releasing backend and frontend together, after approval and outside trading hours, avoids both cases.

**Rollback.** If repayments have been recorded in production, these steps come first, in this order:

1. Suspend repayment writes. The code has no switch for this, so how it is done is the owner's decision.
2. Reconcile every customer's balance against the `CustomerPayment` ledger, and record the result.
3. Preserve the `customerpayments` and `cashdayguards` collections as they are.

Then revert with reviewed revert commits in dependency order: `8bda08b` first, then `e486f4d`. Never rewrite history (§8).

- Ledger entries, guard records and the new closing fields stay stored, and the reverted code doesn't read them.
- Customer balances already reduced by recorded repayments stay as they are.
- No collection is deleted, and nothing is dropped or deleted without approval (§8).
- Reverting `e486f4d` restores the old `POST /api/customers/:id/pay`, which has no ledger or audit entry. It must not be restored while any repayment activity remains unaccounted for.

### 13.7 F. Not complete

| Item | ADR reference | Status |
|---|---|---|
| Admin-only reversal of a payment, once, with a mandatory reason. `CUSTOMER_PAYMENT_REVERSE` is approved but not written (C14's unused list). | §6.1 item 3, §6.5, §12.6 | Not built. Needs a decision on which day's cash a reversed cash repayment leaves, and whether a reversal is a status change or a reversal entry. |
| Expected cash counts only the amount actually paid for a Cash invoice (S0-D). C22 still records today's behaviour. | §6.3 | Not built |
| Expenses can't be created on, or deleted from, a closed or approved day (T-6). C19 and C20 still record today's behaviour. | §6.2 | Not built |
| Cash sales, expenses and cash supplier payments don't write the cash-day guard, so a closing can still miss one that commits while it runs. | §13.4 | Open. Extending the guard to them is the candidate. |
| Approval writes the closing and the day's closed flag outside a transaction, and supplier payments still use `session.withTransaction()`. | §12.4, §12.10 | Planned for S0-5b-backend |
| A device-side request identity for repayments. No frontend screen records repayments yet. | §12.11, §12.19 | Needed when that screen is built |
| Non-cash repayments in reports and the dashboard. Today they are reported only in the cash closing and its live snapshot. | §6.1 item 3 | Owner decision |
| `Africa/Juba` business days. The cash days and the guard use UTC dates, while invoices, expenses and supplier payments use the server's local midnight; these are the same when the server runs in UTC (§10). | AD-08, principle 7, §12.19 | Later stage. `cashDayOf()` and the UTC day bounds are the places to change. |
| No index on the ledger's `cashDate` or `date`, so each closing scans `customerpayments`. | D12 | Any index needs staging verification, a production preflight and separate approval. |
| `customerpayments` and `cashdayguards` are created automatically at deployment. | D15, §12.9, AD-18 | Owner decision: accept this, or require a manual procedure like §12.9. |
| Cash repayments can't be recorded until an admin or manager opens the day. | §6.3, role changes | Owner confirmation of the policy |
| Pushing, merging, deploying and verifying `e486f4d` and `8bda08b` on staging. | §7, §8, AD-18, D24 | Not done; each needs separate approval. |

### 13.8 Risks

| Risk | Protection |
|---|---|
| A burst of repayments on one day can get 503. | No repayment is recorded, and resending the same request ID is safe (§13.2). |
| A closing can miss a cash sale, expense or cash supplier payment that commits while it runs (existing). | §13.7 |
| Rolling back after production use restores the old repayment route, which has no ledger or audit entry. | The steps before rollback, and the conditions on the old route, in §13.6 |
| C19 reads at most 30 closings from `GET /api/cashbook/closings`, and the S0-3 tests add closings dated after its day. | Keep the test closings within that limit, or change C19 to read its closing directly, with approval |
| Results from the local harness (in-memory MongoDB 8.0.38) can differ from production. | Never treated as production verification (§10) |

### 13.9 Tests and verification

| Tests | File | Proves |
|---|---|---|
| C12, C12b–C12g | `backend/tests/stage0/records.characterization.test.js` | The ledger: recording for every role, 26 invalid requests, unknown and deleted customers, repeats, concurrent payments, audit rollback and cent-exact arithmetic |
| C13 | `backend/tests/stage0/cashbook.characterization.test.js` | Expected cash 600 (520 before S0-3), with sales, expenses and supplier payments unchanged |
| C13b–C13j | Same file | Non-cash reporting and the response fields, cash-day attribution, the supplier-payment day rules, repeats after a closing, concurrent cash repayments, both race orders on an open day, unsynchronized races and atomic audit entries |
| C13k–C13o | Same file | The three totals in the snapshot, record, response and audit entry; UTC bounds; status filtering; repayments after submission and approval; both non-cash race orders; concurrent mixed repayments |
| C13p–C13s | Same file | A mobile (C13p, C13r) and a bank (C13q, C13s) repayment that started on a day with no cashbook, in both orders |
| C13t | Same file | Non-cash repayments on an unopened day create only the guard record, and the day's closing counts them once it is opened |
| C14 | `backend/tests/stage0/access.characterization.test.js` | 35 literal audit actions, with `CUSTOMER_PAYMENT_REVERSE` unused |
| Eight preview tests | `frontend/src/pages/cashClosingPreview.test.mjs` | The preview's formula, term order and normalization, and the three lines |
| The product-catalogue check | `frontend/src/pages/responsiveAccessibility.test.mjs` | Brought in line with `ad8f9af`: managers keep the cost fields, cashiers get none |

The race tests force each order by holding one database call until the other request has finished, then check the final state only (§6.5).

**Results, local only.** The test suites passed on the exact source tree committed as `8bda08b`. The patch taken from the tested working tree applies in reverse against that commit with `git apply --check -R`, so the committed files are the tested ones.

**Before the commit,** on the working tree. The runs finished between 19:17 and 19:20 on 26 November 2026 (+05:30), and the commit was made at 19:39:36.

- Backend `npm test`: 192 of 192, and 192 of 192 again when run one file at a time.
- Frontend `node --test src/pages/*.test.mjs src/store/*.test.js`: 101 of 101.
- The production build succeeded.
- `git diff --check` was clean.
- Deliberate-break checks, which undo each protection in turn, were all caught by the tests.

**After the commit,** confirmed by the run's logs: at `8bda08b` with a clean working tree, between 20:26:41 and 20:26:57 on 26 November 2026 (+05:30).

- Backend `npm test`: 192 of 192.
- Frontend: 101 of 101.

The build, the one-file-at-a-time run, `git diff --check` and the break checks were run only before the commit.

None of this is a production verification (§10).

**Re-verification** (read-only, from the repository root):

```sh
git rev-parse --short HEAD                    # the commit under review
git show --stat e486f4d 8bda08b               # the S0-3 files
git diff --check
(cd backend && npm test)
(cd frontend && node --test src/pages/*.test.mjs src/store/*.test.js && npm run build)
```

### 13.10 Approval record

- Requirements: given by the owner in the S0-3 task instructions of 25–26 November 2026.
- Implementation: commits `e486f4d` and `8bda08b`, made locally on 26 November 2026 and not pushed.
- This amendment: proposed on 26 November 2026, and accepted by the owner on 26 November 2026. Its open items are in §13.7.

This amendment records implemented rules and open items. It doesn't replace the approval of any push, merge, deployment or later diff.

## 14. Amendment 3 (27 November 2026): C17 supplier debt and deletion protection

| | |
|---|---|
| Status | Accepted by the owner on 27 November 2026. It records the C17 implementation, which exists only as uncommitted changes in the working tree of branch `stabilization/cashier-access-2026-11-25` at HEAD `0b352ac`. None of it is committed. Acceptance records these rules as the approved C17 behaviour and accepts the temporary exception to D2 in §14.7. On 28 November 2026 the owner approved the F-1 receiving rule and its balance cross-check, and deferred the product cost policy to S0-4 (§14.14). Neither the acceptance nor these decisions authorize staging, commits, pushes, merges, deployment, migrations, production collection or index creation, production data changes or hosting changes, and each of these still needs separate approval. |
| Records | Supplier profile protection; guarded soft deletion of suppliers; the supplier concurrency guard (`relationRevision`); transactional purchase-order creation, draft editing and reassignment, and mark-ordered; and the F-1 rule that settles a purchase order with nothing left to pay when its goods are received (§14.14). Built to the owner's C17 rules (Q1–Q8, 26–27 November 2026), the debt-balance validation the owner requested on 27 November 2026 and the owner's F-1 decisions of 28 November 2026 |
| Decided by | Business and platform owner (requirements and acceptance) |
| Applies to | `PUT` and `DELETE /api/suppliers/:id`; `POST /api/purchase-orders`; `PUT /api/purchase-orders/:id`; `PATCH /api/purchase-orders/:id/order`; `PATCH /api/purchase-orders/:id/receive` (the F-1 status rule only); the `Supplier` model; `backend/utils/supplierGuard.js` |
| Does not authorize | Staging or committing any file, pushing, merging, deployment, data migration, creating a production collection or index, repairing or changing existing supplier or purchase-order records, or any Render, Vercel, Atlas or environment-variable change |

### 14.1 Scope and affected provisions

**Accepted, not committed.** This amendment records work that exists only as uncommitted changes in the working tree. No C17 commit exists. The C17 change consists of these six paths:

- `backend/models/Supplier.js`;
- `backend/routes/suppliers.js`;
- `backend/routes/purchaseOrders.js`;
- `backend/utils/supplierGuard.js` (new);
- `backend/tests/stage0/records.characterization.test.js` (C17);
- `backend/tests/stage0/supplierGuard.test.js` (new).

F-1 (§14.14) adds no path: its rule is in `backend/routes/purchaseOrders.js`, and its tests, SG5b–SG5f, are in `backend/tests/stage0/supplierGuard.test.js`.

The test-infrastructure change to `backend/tests/stage0/fixtures.js` is not one of these paths. It is committed separately, in commit `6e63e3337a1311b24b03c38d8684bee16d900675`, which comes before any C17 commit and stays separate from the C17 implementation commit (§14.9).

Two other working-tree edits are unrelated to C17 and not part of it: formatting in `backend/tests/stage0/cashbook.characterization.test.js` (a space inside two empty function bodies, and one object literal wrapped over more lines) and a blank first line in `frontend/src/pages/CashClosingPage.jsx`. Neither changes behaviour. Neither belongs in a C17 commit.

This amendment changes only these provisions:

1. **Status row at the top of this ADR:** adds a pointer to this amendment and its status.
2. **§10, risks:** adds a pointer to the C17 risks in §14.11.
3. **§11, references:** adds the C17 tests (§14.12) and the Mongoose sources behind the separate test-harness change (§14.9).

It reads these provisions as follows, without changing their text:

- **§6.2, supplier updates:** delivered by C17 (§14.2), not with S0-2.
- **§6.3 and §12.3, commit order:** C17 is a further Stage 0 change. Where its commit goes among the remaining commits is the owner's decision.
- **D2 and §12.3:** purchase-order creation is converted to `runTransaction()` before request identities exist. This is the temporary exception in §14.7. It doesn't cancel D2 or any S0-5b requirement.
- **D5:** supplier deletion stays the best-effort `log()`, because a deletion is allowed only when it changes no debt, payment or other financial record (§14.3).
- **§12.4, last paragraph:** receive and pay keep their existing `session.withTransaction()` and post-commit `log()`. Pay is unchanged; receive's only change is the F-1 status rule (§14.14). Both still move to `runTransaction()` in S0-5b-backend.
- **§12.5, "converted financial routes use `recordAudit()`":** applies now to purchase-order creation, draft editing and reassignment, and the supplier profile update. Mark-ordered runs in a transaction but keeps its post-commit `log()` until S0-5b-backend (§14.5).
- **§12.10:** purchase-order create, update and order already run in `runTransaction()`. S0-5b-backend still owes the work in §14.8. Its receive row requires cost prices to change only once. It doesn't choose a costing method: the product cost policy is deferred to S0-4 (§14.10, §14.14).
- **§12.16, "not changed by any S0-5 commit":** `routes/suppliers.js` is still not part of S0-5. C17 changes it.
- **§12.17, the 503 risk on receive and pay:** extends to the five C17 transactional routes (§14.6, §14.11).
- **§13.1, "S0-2 and S0-4 are only partly committed (C17 and C23 still record today's behaviour)":** stays accurate for the committed history until C17 is committed. The working-tree C17 test records the new behaviour.

Every other provision stays in force, including AD-18, D12, the security and data-preservation rules (§8) and the approval records of Amendments 1 and 2 (§12.20, §13.10).

### 14.2 A. Supplier profile update

`PUT /api/suppliers/:id` stays open to admins and managers. Staff get 403, as before.

- **Accepted:** only the six profile fields `name`, `phone`, `email`, `address`, `company` and `notes`, each as a string, with at least one present.
- **Refused** with 400 and the body `{ success: false, message: "Only a supplier's name, phone, email, address, company and notes can be updated here.", code: 'SUPPLIER_PROTECTED_FIELDS' }`:
  - any other field, including `debtBalance`, `isDeleted`, `addedBy`, `_id`, `__v`, `createdAt`, `updatedAt` and `relationRevision`;
  - update operators such as `$set`, `$inc`, `$unset`, `$rename` and `$setOnInsert`;
  - update pipelines and other array bodies, and a body that isn't a JSON object;
  - a mix of profile and protected fields;
  - a non-string value, including `null`;
  - an empty update.

  The check runs before the supplier is read. A refused request changes nothing and isn't audited, because no audit action exists for a refusal.
- **An accepted update** runs in `runTransaction()`. The live supplier is read through the session, the fields are set with schema validation, and `SUPPLIER_UPDATE` records the before and after values of the changed fields only, through `recordAudit()` in the same transaction.
- A missing or deleted supplier gets 404.

### 14.3 B. Supplier deletion

`DELETE /api/suppliers/:id` stays admin-only (managers and staff get 403) and soft: the supplier document is kept, with `isDeleted: true`. These steps run in one `runTransaction()`:

1. **Claim** the live supplier (§14.4). An unknown or already deleted supplier gets 404 with `{ success: false, message: 'Supplier not found.' }`. A repeated deletion therefore returns 404 and writes no second `SUPPLIER_DELETE`.
2. **Validate the stored debt balance, before rounding.** It must be a JavaScript number, finite and at least 0. A missing, `NaN`, infinite, negative or non-number balance stops the deletion with an internal error inside the transaction:
   - the response is the generic 500;
   - nothing is deleted and the claim rolls back;
   - no `SUPPLIER_DELETE` is written;
   - the error handler's safe log line names the error `InvalidDebtBalanceError`.
3. **Debt, before open orders.** When `roundMoney(debtBalance) > 0`, the response is 409 with the message "This supplier still has an unpaid balance. Settle it before deleting the supplier." The approved boundary: 0.004 rounds to 0 and permits deletion; 0.005 rounds to 0.01 and blocks it.
4. **Open orders.** Any order of the supplier in `draft`, `ordered`, `received` or `partial` gives 409 with the message "This supplier has open purchase orders. Receive and pay them, or delete unpaid drafts, before deleting the supplier." A `paid` order doesn't block. An order received with nothing left to pay becomes `paid` (F-1, §14.14), so on its own it doesn't block either.
5. **Soft delete:** `isDeleted: true`. Exactly one document must change.

**After the transaction:**
- Every refusal is thrown inside the transaction, so the claim rolls back with it.
- `SUPPLIER_DELETE` is written by `log()` after the commit (D5), so a retried transaction can't write it twice.
- Historical orders keep their supplier link and still show the supplier's name.
- Reports keep counting the debt of deleted suppliers: deletion never cancels a liability.

**Suppliers deleted before C17,** when deletion had no checks:

- Their existing ordered, received and partly paid orders stay receivable and payable. Receive and pay look up the supplier without an `isDeleted` filter.
- No new order can be created for them, and no draft can be moved to them (404).
- Their existing drafts can't be marked ordered or edited in place (404, "Supplier not found."). A draft can be moved to a live supplier, or an admin can delete it through the existing draft deletion, `DELETE /api/purchase-orders/:id`, which accepts unpaid drafts only.

`Product.supplier` references are informational and outside C17.

### 14.4 C. Supplier concurrency guard

**The field.** `Supplier.relationRevision` is declared as `{ type: Number, select: false }`:
- no default, no `required` and no index;
- never accepted from a request and never returned in a response;
- a new supplier doesn't carry it until its first claim.

**The claim.** `claimLiveSupplier(supplierId, session)` in `backend/utils/supplierGuard.js`:
- refuses to run without an active transaction session;
- performs one conditional, atomic `findOneAndUpdate`: it matches `_id` with `isDeleted` not `true`, and applies `$inc: { relationRevision: 1 }`;
- uses `timestamps: false`, so `updatedAt` doesn't change;
- returns only `_id`, `name` and `debtBalance`, or `null` for a deleted or unknown supplier, in which case nothing is written.

**Who claims:**
- supplier deletion;
- purchase-order creation;
- draft editing and reassignment, which claim the target supplier even when it doesn't change. The previous supplier isn't claimed: moving a draft away links nothing to it;
- mark-ordered.

**Who doesn't claim:**
- receive and pay: they settle existing obligations and already write the supplier's debt in their own transaction. A receipt with nothing left to pay changes no supplier field only when the supplier's stored debt is a valid number (finite and not below 0, as in §14.3, step 2) and the order's stored balance due is exactly 0 (§14.14);
- draft deletion;
- the supplier profile update.

**The guarantee.**
- Every claiming transaction writes the same supplier document, so snapshot isolation never lets two of them commit concurrently.
- The later one gets a write conflict, and `runTransaction()` retries it with a fresh snapshot. The retry sees either the deletion (404) or the new or advanced open order (409).
- Deletion is therefore serialized against purchase-order creation, target reassignment, draft editing and mark-ordered. No open order can be created or advanced against a supplier deleted through this route.
- A transaction that can't win within its 3 attempts returns 503 and writes nothing.

`$inc` is required: a `$set` of an unchanged value writes nothing and so never conflicts.

No new database index, collection or migration is authorized by this amendment, and no existing document is backfilled. Each supplier's first claim creates the field.

### 14.5 D. Transaction boundaries and audit guarantees

| Route | Transaction | Claim | Audit |
|---|---|---|---|
| `POST /api/purchase-orders` | `runTransaction()`; the supplier-ID format check runs before it | yes | `PURCHASE_ORDER_CREATE` through `recordAudit()`, inside the transaction |
| `PUT /api/purchase-orders/:id` (draft editing and reassignment) | `runTransaction()`; the order-ID format check runs before it | the target supplier | `PURCHASE_ORDER_UPDATE` through `recordAudit()`, inside the transaction |
| `PUT /api/suppliers/:id` | `runTransaction()` | no | `SUPPLIER_UPDATE` through `recordAudit()`, inside the transaction |
| `PATCH /api/purchase-orders/:id/order` (mark-ordered) | `runTransaction()` | yes | `PURCHASE_ORDER_ORDERED` through the post-commit `log()`, a temporary exception that remains until S0-5b-backend (§14.8) |
| `DELETE /api/suppliers/:id` | `runTransaction()` | yes | `SUPPLIER_DELETE` through the post-commit `log()`, which remains under D5 |
| Receive and pay | the existing `session.withTransaction()`, unchanged; receive applies the F-1 status rule inside it (§14.14) | no | the existing post-commit `log()`, unchanged: one `PURCHASE_ORDER_RECEIVE`, and no `SUPPLIER_PAYMENT` for an order settled on receipt; pending S0-5b-backend (§14.8) |

**In the transactional-audit routes** (purchase-order creation, draft editing and reassignment, and the supplier profile update), an audit-write failure rolls back the business operation, including the supplier claim, and returns the generic 500 (D9).

**In the post-commit `log()` routes,** a failed log write leaves the committed change without an audit entry, as before C17.

**Rules for every C17 transaction callback:**

- Documents are reloaded on every attempt, and every read and write that the C17 route code issues goes through the session (MR-7). One query in the C17 creation workflow doesn't. `POST /api/purchase-orders` creates the order inside `runTransaction()` with the session, but that save runs the `PurchaseOrder` model's pre-save hook (`backend/models/PurchaseOrder.js`, unchanged by C17). The hook numbers a new order with a `countDocuments()` that doesn't pass the session, and nothing adds it: the backend doesn't enable Mongoose's `transactionAsyncLocalStorage`. The insert, the supplier claim and `PURCHASE_ORDER_CREATE` stay in the transaction; only the count runs outside it, so it isn't read from the transaction's snapshot. It runs again on every attempt, because each attempt saves a new document, and it runs only when a new order is saved, never for draft editing, mark-ordered, receive or pay. Count-based numbering can issue duplicate numbers whether or not the count uses the session; those collisions are recorded in §14.10 (S0-6). Found by inspection; no test covers the count's session.
- No `log()`, email or external call runs inside the callback (D11, MR-8).
- Refusals keep their existing status, message and order.
- Only 4xx refusals are answered by the route. Everything else, including the transaction 503s, reaches the error handler and its D22 log line.

### 14.6 E. Failure and retry semantics

| Outcome | Response | Written |
|---|---|---|
| A business refusal (400, 404 or 409) | the existing body | nothing; the claim rolls back |
| An invalid stored debt balance on deletion | generic 500 | nothing |
| An audit write fails in a transactional-audit route | generic 500 | nothing |
| A write conflict that a retry resolves | the normal result, on fresh data | once |
| Attempts exhausted | 503, "The system is busy. Please try again." | nothing |
| Commit result still unknown | 503, "This change could not be confirmed. Check before trying again." | unknown |
| A purchase-order number that collides with a committed order | 400, as before C17 (until S0-6) | nothing |

**An unknown commit result is never safe to retry blindly.** The change may already be committed. Check the current state before sending the request again: whether the draft exists, or whether the edit, the order or the deletion took effect. For purchase-order creation, a blind resend can create a duplicate draft (§14.7).

### 14.7 F. Temporary exception to D2

- **Why the exception.** D2 requires request identities before any non-idempotent create route is converted. C17 converts purchase-order creation earlier, because supplier deletion and purchase-order creation must share the supplier concurrency guard (§14.4), which only a transaction provides. Without the conversion, a deletion could commit while an order for that supplier is being created.
- **The temporary risk.** An unknown-commit response, or a lost success response, followed by a resend can create a duplicate draft purchase order.
  - The draft has no stock, debt or cash effect, and an admin can delete an unpaid draft.
  - The duplicate stays until someone notices it.
  - An unknown-commit response is never safe to retry blindly (§14.6).
- **The requirement.** Before production use of the C17 purchase-order creation, S0-5b-backend must add its request identity and duplicate protection (§14.8, items 1 and 2).
- **Temporary only.** The exception cancels neither D2 nor any requirement in §12 or §14.8.

### 14.8 G. Required S0-5b work

S0-5b-backend keeps every requirement of §12. For the routes C17 touches, it must also:

1. **Request identity for purchase-order creation.** Add request identity and duplicate protection as in §12.8, so that a resend returns the recorded order or applies the creation exactly once. The supplier claim, the order, the request record and `recordAudit()` stay in one transaction.
2. **Lookup order.** Run the request-record lookup (§12.8, step 5) before the supplier claim and before every state check. A replay after the supplier was deleted, or after any other state change, then returns the duplicate, as §12.8 requires.
3. **Correction C for draft replays.** An identical draft replay saves nothing and writes no audit entry (§12.10, I8). Include the decision on whether an identical replay skips the supplier claim, so that its counter is unchanged too.
4. **Mark-ordered audit.** Move `PURCHASE_ORDER_ORDERED` into the transaction, through `recordAudit()`.
5. **Receive and pay.** Convert them from `session.withTransaction()` to `runTransaction()`, with `PURCHASE_ORDER_RECEIVE` and `SUPPLIER_PAYMENT` recorded through `recordAudit()` inside the transaction. Reload documents on every attempt, return results from the callback, and keep each supplier-debt write in the same transaction. Keep the F-1 rule, its balance cross-check and its boundary (§14.14) with SG5b–SG5f. Address the supplier-debt effect of receiving an order whose stored `balanceDue` is missing, and decide how receive and pay treat a stored debt balance that isn't a finite, non-negative number (§14.10).
6. **Draft deletion.** Convert `DELETE /api/purchase-orders/:id` to a state-safe transaction whose deletion matches the draft status, so an order marked ordered meanwhile can't be deleted.
7. **Pre-C17 deletions.** Keep the settlement of obligations of suppliers deleted before C17: receive and pay don't filter those suppliers out.
8. **Everything else planned.** Complete the other S0-5b routes, tests (R1–R5, G1, I1–I13 and X1, covering the C17 routes without weakening SG1–SG24) and rollout gates (§12.10, §12.12, §12.14), followed by S0-5b-frontend and S0-5c.

### 14.9 H. Separate test-infrastructure change

**The defect.** Mongoose 8.24.10 compares two clocks:
- its `readyState` getter uses a native `Date` snapshot taken when the module loads (`lib/connection.js`, lines 31–33 and 117–132);
- its driver adapter stamps each heartbeat with the global `Date` (`lib/drivers/node-mongodb-native/connection.js`, lines 500–507).

The Stage 0 fixtures freeze the global `Date` at `FROZEN_NOW`, which is now in the past. About 10 seconds after connecting, a test process therefore sees its connection reported as disconnected, and every `startSession()`, and so every `runTransaction()`, waits 10 seconds and fails.

**The workaround.** A separate working-tree change to `backend/tests/stage0/fixtures.js`, made on 27 November 2026 with the owner's approval:
- `startSuite()` clears `mongoose.connection._lastHeartbeatAt` after every heartbeat;
- it stops the suite if Mongoose no longer has that field;
- it affects test processes only, and real topology-driven connection state is unaffected.

**Status.** It isn't one of the six C17 paths (§14.1). After its own review, and with the owner's approval, it was committed locally on 29 November 2026, on its own and before any C17 commit:
- commit `6e63e3337a1311b24b03c38d8684bee16d900675`, subject `test: stabilize Stage 0 Mongoose heartbeat under frozen clock`;
- it changes only `backend/tests/stage0/fixtures.js`, with 20 additions and 0 deletions;
- it hasn't been pushed or deployed.

**Test evidence for the commit.** Backend `npm test` passed 231 of 231 just before the commit, with this change staged exactly as committed. The working tree then also held the uncommitted C17 changes, so that run isn't an isolated test of the fixture commit: no test has run on the committed tree without the C17 changes.

**Limits:**
- It depends on a private Mongoose field. Its guard checks that the field exists, not that the workaround works.
- It doesn't cover connections made with `createConnection()` or `useDb()`. `transactions.test.js` T1 opens one such connection, briefly.
- It must be re-checked on every Mongoose or MongoDB driver upgrade.

**Dependency.** The C17 test results in §14.12 were obtained with this change present in the working tree. Without it, long-running test files such as `supplierGuard.test.js` fail after about 10 seconds with buffering timeouts.

### 14.10 I. Not complete and known limitations

| Item | Status |
|---|---|
| Request identity and duplicate protection for purchase-order creation; the duplicate-draft risk (§14.7) | S0-5b-backend, before production use |
| Correction C for draft replays | S0-5b-backend |
| Transactional `PURCHASE_ORDER_ORDERED` | S0-5b-backend |
| Receive, pay and draft deletion outside `runTransaction()` | S0-5b-backend |
| Count-based purchase-order numbers. Creations for different suppliers can collide, and after a draft is deleted a number can be issued again (found by inspection); either gives a 400 duplicate-key response | S0-6 |
| Suppliers deleted before C17 that still have debt or open orders are hidden from the supplier list but counted in reports | Owner decision; no data change is authorized |
| There is no cancelled status, so an ordered order that never arrives blocks its supplier's deletion indefinitely | Owner decision |
| `Product.supplier` isn't guarded | Outside C17 |
| Profile fields other than `name` have no length limit. Updating a very large `notes` value can exceed MongoDB's 16 MB limit for the audit entry, and the update then fails with the generic 500 and changes nothing | A later change |
| Two definitions of a live supplier (F-2), both already in use before C17: `isDeleted: false` for the supplier list, read and update, and `isDeleted` not `true` for the claim (§14.4) and the deletion. A supplier document without an `isDeleted` field, or with `isDeleted: null`, is hidden from the list and gets 404 on read and update, yet purchase orders can still be created for it and it can still be deleted. The debt and open-order checks still apply. Neither case is tested | A later alignment |
| Receiving sets each product's cost price to the line's unit cost (`product.costPrice = item.unitCost`), as it has since the receive route was first written. A line with unit cost 0 can therefore overwrite an existing non-zero cost with 0. A cost of 0 is never a known cost, so later sales of that product, until a known cost is recorded again, are recorded as uncosted: a report period that includes one reports its cost of goods sold and gross profit as unavailable. The product's whole stock, including units bought earlier at a known cost, also counts as 0 in inventory value at cost, and the product keeps no record of its earlier cost. Invoices already recorded keep their own cost snapshots. No test covers cost prices after receiving | Owner decision deferred to S0-4 (28 November 2026). No costing method has been chosen, and the receiving behaviour is unchanged |
| Receive and pay don't validate the stored supplier debt balance as deletion does (§14.3, step 2), and none of these cases is tested. A receipt can replace a missing, `null` or `NaN` balance with the order's balance due, net a negative one (or fail validation when the result stays negative) and keep an infinite one. A payment is refused when the balance is missing, `NaN` or negative, but is recorded against an infinite one. Receive doesn't validate the order's stored balance due either: receiving an order whose stored `balanceDue` is infinite makes the supplier's debt infinite, which a JSON response shows as `null`, and deletion then stops with the generic 500 (§14.3, step 2). SG5c receives such an order but doesn't assert the supplier's debt | S0-5b-backend (§14.8) |
| Paying a `paid` order, including one settled on receipt (§14.14), returns 409 "Supplier payments can only be recorded after goods are received.", the existing message for every paid order. The purchase-orders page offers no payment for such an order | A later wording change |
| `PURCHASE_ORDER_RECEIVE` doesn't record that an order was settled on receipt (§14.14): only the order's `paid` status with no payment shows it | A later change. Adding the status to the entry's details needs approval |
| The F-1 boundary (§14.14) is tested only on records seeded in the in-memory test database (SG5c, 14 cases). Consistent zero figures are settled. An overpaid order (25 paid on a total of 20, and 20.004 paid on 20), an infinite `amountPaid`, `grandTotal` or `balanceDue`, a `null` or missing `amountPaid` or `balanceDue`, and a `balanceDue` stored as the string `"0"` are received but not settled. A `balanceDue` of -0.004 and a `NaN` `amountPaid` or `balanceDue` are refused with 400 by the existing validation, and nothing changes. SG5d–SG5f, approved on 28 November 2026, add three records the existing validation accepts, each received but not settled: a total of 20 with nothing paid and a stored balance due of 0 (SG5d), a total of 20 fully paid with a stored balance due of 20 (SG5e), and a `grandTotal` stored as the string `"0"` or as `false`, which Mongoose casts to 0 when it loads the order but never rewrites (SG5f). These test the settlement rule, not Mongoose validation. Whether production holds such records is unknown | Covered by SG5c and SG5d–SG5f (28 November 2026). Checking existing records needs separate owner approval (§14.11) |
| An order whose stored record has no `balanceDue` is loaded with the schema default 0. Receiving it adds that 0 to the supplier's debt instead of the order's outstanding amount, and the receipt's save then stores `balanceDue: 0`, so for an order with a positive total the liability is missing from both the order's balance due and the supplier's debt. F-1 keeps such an order `received` (§14.14) but doesn't correct the debt. An earlier save of the order, such as marking it ordered, loads and saves it the same way, so it may already have stored the default `balanceDue: 0` before the receipt; F-1 then sees a stored 0, and the order still stays `received` when its total less payments is above 0. This existed before F-1. SG5c's missing-`balanceDue` case uses a zero-value order: it shows that such an order isn't settled, not that missing-balance accounting is safe | S0-5b-backend (§14.8) |
| An unknown commit result (§14.6) on supplier deletion or mark-ordered can leave the committed change without its post-commit `log()` entry. A resend then gets 404 or 409, so the entry stays missing | Mark-ordered: S0-5b-backend (§14.8, item 4). Supplier deletion: accepted under D5 |

### 14.11 Risks

| Risk | Protection |
|---|---|
| 503 under contention on the five C17 transactional routes | Accepted under D1. Exhausted attempts write nothing. An unknown commit result needs a check before any resend (§14.6). |
| A duplicate draft after an unknown or lost response and a resend (§14.7) | Temporary exception; S0-5b-backend before production use |
| The page offers Delete for a supplier whose stored balance is invalid, and the user gets the generic 500 | The safe log line names `InvalidDebtBalanceError`; repairing the data needs separate approval |
| The separate test-harness workaround depends on a private Mongoose field | Re-check on every Mongoose or driver upgrade (§14.9) |
| Results from the local harness (in-memory MongoDB 8.0.38) can differ from production | Never treated as production verification (§10) |
| Before C17, the supplier update applied the whole request body, so an admin or manager could set `debtBalance` or `isDeleted` directly, or apply update operators such as `$unset`. Existing supplier records may therefore hold values that C17 refuses or handles inconsistently: a missing or invalid debt balance, or a missing `isDeleted` field (§14.10) | Deletion stops safely on an invalid balance (§14.3, step 2). Checking existing records, even read-only, needs separate owner approval, and so does repairing any |

### 14.12 Tests and verification

**Results of 27 November 2026, before F-1, local only,** recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- `backend/tests/stage0/supplierGuard.test.js`: 30 of 30, covering SG1–SG24 with SG6b, SG16a–SG16c, SG17a–SG17c and SG18a–SG18b. They cover:
  - the profile update;
  - the deletion rules, including the 0.004 and 0.005 boundary and missing, `NaN`, infinite and negative stored balances;
  - suppliers deleted before C17;
  - the guard's privacy and its transaction-only use;
  - audit rollback;
  - both orders of each race, using hold points;
  - 25 unsynchronized rounds of each race.
- C17 in `backend/tests/stage0/records.characterization.test.js` records the refusal of `debtBalance` and `isDeleted` updates.
- Backend `npm test`: 222 of 222. Run one file at a time: 222 of 222, across 23 files.
- Deliberate-break checks M1–M14, which undo each protection in turn, were all caught. Every file was restored and its hash verified.
  - **Correction of 28 November 2026:** the definitions of M1–M14 aren't in the repository, so this result can't be verified or repeated. M1–M14 are recorded as UNAVAILABLE: not passed and not rerun. They are replaced by the documented C17-M01–C17-M14 checks (§14.15).
- `git diff --check` was clean.

**Results of 28 November 2026, after F-1, local only** (Node 20.19.5, npm 10.9.3), recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- `backend/tests/stage0/supplierGuard.test.js`, run on its own: 31 of 31, the tests above plus SG5b (§14.14).
- Backend `npm test`: 223 of 223, across 23 test files. It wasn't repeated one file at a time.
- Frontend suite, `node --test src/pages/*.test.mjs src/store/*.test.js` in `frontend`: 101 of 101.
- Production build, `npm run build` (Vite 6.4.6), with its output written outside the repository: succeeded, with two warnings. The output folder, being outside the project root, wasn't emptied, and one chunk is larger than 500 kB after minification.
- The four dependency audits, `npm audit --audit-level=moderate` and `npm audit --omit=dev --audit-level=moderate` in `backend` and in `frontend`: 0 vulnerabilities each.
- Deliberate-break checks M1–M14 weren't re-run after F-1.

**Results of 28 November 2026, after the F-1 boundary change (§14.14), local only** (Node 20.19.5, npm 10.9.3), recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- `backend/tests/stage0/supplierGuard.test.js`, run on its own: 32 of 32, the tests above plus SG5c. Its first run failed SG5c, 31 of 32: the test expected a field missing from a seeded record to stay missing, but saving the received order writes the field's schema default. With the owner's approval of 28 November 2026 (Option 1, §14.13), SG5c now expects that default, and checks separately that the field was missing before the receipt.
- Backend `npm test`: 224 of 224, across 23 test files.
- The frontend suite, the production build and the four dependency audits weren't re-run: the change touched no frontend file and no dependency.
- Deliberate-break checks M1–M14 weren't re-run.

**Results of 28 November 2026, after the supplemental tests SG5d–SG5f (§14.14), local only** (Node 20.19.5, npm 10.9.3), recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- `backend/tests/stage0/supplierGuard.test.js`, run on its own: 35 of 35, the tests above plus SG5d, SG5e and SG5f, both before the deliberate-break checks and after them.
- Deliberate-break checks C17-M01–C17-M14 (§14.15): all 14 detected, each by its named test at its named assertion. After each check, its file was restored byte for byte and its SHA-256 matched the baseline.
- Backend `npm test`, after the checks: 227 of 227, across 23 test files.
- The frontend suite, the production build and the four dependency audits weren't re-run: the change touched no frontend file and no dependency.
- The original M1–M14 remain UNAVAILABLE: not passed and not rerun (§14.15).

**Results of 28 November 2026, after SG2b–SG2e (C17 final review), local only** (Node 20.19.5, npm 10.9.3), recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- SG2b–SG2e, run on their own on the unchanged source: 4 of 4.
- C17-M02, run again against SG2b–SG2e (§14.15): SG2b, SG2c and SG2d detected each of their 34 cases. SG2e failed only through Mongoose's own validation response, as a validation test should. The file was restored byte for byte, and its SHA-256 matched the baseline.
- `backend/tests/stage0/supplierGuard.test.js`, run on its own: 39 of 39.
- Backend `npm test`: 231 of 231, across 23 test files.
- The frontend suite, the production build and the four dependency audits weren't re-run: no frontend file and no dependency changed.
- The original M1–M14 remain UNAVAILABLE: not passed and not rerun (§14.15).

**Results of the final pre-commit verification, 28 November 2026, local only** (Node 20.19.5, npm 10.9.3), recorded on the uncommitted working tree, with the separate test-harness change (§14.9) present:

- Backend, the results recorded above, not re-run in this verification: `backend/tests/stage0/supplierGuard.test.js`, run on its own, 39 of 39; backend `npm test`, 231 of 231, across 23 test files. Both are local results on the test harness's isolated in-memory MongoDB replica set. They ran on the working tree that held the fixture change, then uncommitted, together with the uncommitted C17 changes. Backend `npm test` passed 231 of 231 again on 29 November 2026, just before the fixture commit `6e63e33`, with the fixture change staged exactly as committed and the C17 changes still uncommitted (§14.9). None of these runs tested the fixture commit in isolation.
- Frontend suite: 101 of 101, with none failed, skipped or cancelled. It was run from `frontend` with the CI command `node --test src/pages/*.test.mjs src/store/*.test.js`, which matched 16 test files.
- Production build, `npm run build` (Vite 6.4.6), with `--outDir` set to a new folder outside the repository: succeeded, writing 85 files there. It gave two warnings: the output folder, being outside the project root, wasn't emptied, and one minified chunk is larger than 500 kB (512.59 kB). The existing `frontend/dist` was preserved unchanged, and nothing was deployed or uploaded.
- The four dependency audits, against the public npm registry and without fixes: 0 vulnerabilities each.
  - `backend`, production dependencies: `npm audit --omit=dev --audit-level=moderate`.
  - `backend`, the complete dependency tree: `npm audit --audit-level=moderate`.
  - `frontend`, production dependencies: `npm audit --omit=dev --audit-level=moderate`.
  - `frontend`, the complete dependency tree: `npm audit --audit-level=moderate`.
- `git diff --check` on the tracked changes passed, and the two new C17 files had no whitespace errors. The SHA-256 of every project file, the package manifests and lockfiles, and `git status` were the same before and after the verification. That isn't the C17 commit's final whitespace check: `git diff --cached --check` must still run once the exact C17 files are staged (below).
- The original M1–M14 remain UNAVAILABLE: not passed and not rerun. The C17-M01–C17-M14 results, including C17-M02's second run, are recorded separately in §14.15.

**Still required before the C17 commit** (§12.14):

1. a final review of the exact C17 file set;
2. once exactly those files are staged, a review of the staged diff and `git diff --cached --check`;
3. the owner's approval of that exact staged diff.

The frontend suite, the production build and the four dependency audits aren't outstanding: they passed in the final pre-commit verification of 28 November 2026 (above).

None of this is a production verification (§10).

### 14.13 Approval record

- Requirements: the owner's C17 rules Q1–Q8 of 26–27 November 2026, the debt-balance validation requested on 27 November 2026, and the owner's F-1 decisions of 28 November 2026 (below).
- Implementation: uncommitted changes in the working tree (§14.1). Nothing has been staged, committed, pushed or deployed.
- Test-harness change: separate (§14.9). Its review and commit decision are distinct from C17's.
- This amendment: proposed on 27 November 2026, and accepted by the owner on 27 November 2026. The acceptance covers:
  - the supplier protection and deletion rules (§14.2, §14.3);
  - the concurrency guard (§14.4);
  - transactional purchase-order creation, draft editing and reassignment, and mark-ordered (§14.5);
  - the temporary exception to D2 and its duplicate-draft risk (§14.7);
  - the transactional audit guarantees and the temporary post-commit audit exceptions (§14.5);
  - the required S0-5b work (§14.8).

  Acceptance doesn't authorize commits, pushes, merges, deployment, migrations or production data changes.
- F-1 decisions of 28 November 2026 (§14.14):
  - **Decision 1, approved: the F-1 rule and its balance cross-check.** Option A: an order with nothing left to pay becomes `paid` when its goods are received, with no payment record, no increase of `amountPaid`, no cashbook movement and no `SUPPLIER_PAYMENT` entry, and it keeps its one `PURCHASE_ORDER_RECEIVE` entry. Any positive balance, 0.01 included, stays `received`. The cross-check is approved as a safeguard: automatic settlement is permitted only when both `grandTotal - amountPaid` and the stored `balanceDue` are 0 after rounding to cents.
    - **Its boundary, approved later on 28 November 2026 (Option A of the F-1 boundary review).** Automatic settlement also requires the stored `grandTotal`, `amountPaid` and `balanceDue` to be finite numbers, not below 0, and the total less payments to be not below 0 before rounding. An overpaid order, even one overpaid by less than half a cent, is never settled, and a missing, null, non-numeric or non-finite stored figure never counts as 0. This replaces the payment route's clamp (`Math.max(0, …)`), which the first F-1 implementation used and which let an overpaid order count as settled.
    - **Missing figures, approved on 28 November 2026 (Option 1).** When a stored record lacks `amountPaid` or `balanceDue`, the receipt still goes ahead under the existing workflow and the order stays `received`, never `paid`. Mongoose may write the field's schema default, 0, when the receipt saves the order; that doesn't change the settlement decision. The accounting risk of a missing `balanceDue` stays recorded for S0-5b (§14.10).
  - **Decision 2, deferred to S0-4: the product cost policy.** Receiving keeps setting `product.costPrice = item.unitCost`, so a zero-unit-cost line can still overwrite a known cost (§14.10). No costing method has been chosen.
- F-1 implementation: the receive route in `backend/routes/purchaseOrders.js`, with SG5b–SG5f, uncommitted like the rest of C17, and verified locally on 28 November 2026, before and after the boundary change and after the supplemental tests (§14.12, §14.15).
- Supplemental verification, approved by the owner on 28 November 2026: three further F-1 regression tests (SG5d–SG5f, §14.14); a new, documented C17 deliberate-break plan, C17-M01–C17-M14, run one check at a time with byte-for-byte restoration (§14.15); and recording that the definitions of the original M1–M14 are unavailable, so those checks weren't passed. The F-1 rule and its accounting behaviour are unchanged. This approval doesn't authorize staging, commits, pushes, merges or deployment.
- C17 final review corrections, approved by the owner on 28 November 2026: the corrected wording on the purchase-order number count (§14.5), and four tests for non-string primitive values in the supplier profile update, three guard regressions (SG2b–SG2d) and one validation test (SG2e), with C17-M02 run again against them (§14.15). No backend source changed. This approval doesn't authorize staging, commits, pushes, merges or deployment.
- Corrections of 28 November 2026: these record the decisions above, the F-1 rule (§14.14) and the verification results (§14.12). They don't authorize commits, pushes, merges, deployment, migrations or production data changes.

This amendment records accepted rules, a temporary exception and required follow-up work for uncommitted changes. It doesn't replace the approval of any commit, push, merge, deployment or later diff.

### 14.14 J. F-1: settling an order with nothing left to pay (28 November 2026)

**The problem.** Before F-1, receiving always set an order to `received`. An order with nothing to pay, because all its unit costs are 0 or its discount equals its subtotal, could then never become `paid`: a supplier payment needs an amount above 0 and an outstanding balance. A `received` order is open, so on its own it blocked its supplier's deletion indefinitely (§14.3, step 4).

**The rule.** When `PATCH /api/purchase-orders/:id/receive` receives an order's goods, it decides on the order's figures as stored: it reads them again in the same transaction, without Mongoose's casting and schema defaults. The order becomes `paid` instead of `received` only when all three of these hold:

1. the stored `grandTotal`, `amountPaid` and `balanceDue` are each a finite number, not below 0;
2. the total less payments, `grandTotal - amountPaid`, is not below 0 before rounding;
3. the total less payments and the stored `balanceDue` both round to 0 with `roundMoney()`.

Otherwise the order becomes `received`, as before. Any positive balance, 0.01 included, stays `received` until a payment settles it. Settlement follows from these figures only, never from zero unit costs or a zero subtotal.

**What never qualifies:**

- **An overpaid order**, whose payments exceed its total. Condition 2 is checked before rounding, so this includes an order overpaid by less than half a cent, whose total less payments `roundMoney()` would turn into `-0`, a value equal to 0. The payment route's clamp (`Math.max(0, …)`) isn't used: a negative remaining balance never counts as 0.
- **A missing, null, non-numeric or non-finite stored figure.** Such a figure never counts as 0, whatever Mongoose's casting or schema default would make of it. A missing `amountPaid` isn't defaulted to 0 either: every way the application creates an order stores it, so a missing one comes from a manual change.
- **An inconsistent record.** The balance cross-check, on the stored `balanceDue` in condition 3, is an approved safeguard (§14.13). For orders created through the API the two figures always agree. A manually altered or legacy record whose figures disagree is not settled merely because one of them is 0: it stays `received`, as before F-1.

**Saving the received order.** The receipt then saves the order as before. When a figure was missing from the stored record, Mongoose writes that field's schema default (`amountPaid: 0` or `balanceDue: 0`) on this save, as it does whenever it saves a document it had to complete with a default. That doesn't change the settlement decision, which was taken earlier, on the raw record: the order stays `received`. The owner accepted this on 28 November 2026 (Option 1, §14.13).

**Records the existing validation refuses.** A stored figure that is `NaN` or below 0 fails Mongoose's validation during the receipt, so the receipt is refused with 400 and nothing changes: no stock, debt, status or audit change. Condition 1 refuses such figures too.

**Settling records no payment:**

- no payment entry: `payments` stays empty and `amountPaid` isn't increased;
- no cashbook movement: the day's cash supplier payments and every cash record stay unchanged;
- no `SUPPLIER_PAYMENT` entry. The receipt still writes its one `PURCHASE_ORDER_RECEIVE` entry, through the existing post-commit `log()`.

**Unchanged by F-1:** stock, stock movements, the product cost update (§14.10), the supplier-debt update (the balance due, as loaded, is added: nothing for a settled order whose stored balance due is exactly 0, but a stored balance due above 0 and below half a cent, which rounds to 0, settles the order and adds that residue to the supplier's debt; found by code review, not tested), the receive route's `session.withTransaction()` and response message, and the payment route. F-1 adds one read of the order's stored figures, in the same transaction. The rule also applies to orders of suppliers deleted before C17, because receiving doesn't filter those suppliers out (§14.3).

**Effect on deletion.** A `paid` order doesn't block deletion (§14.3, step 4), so an order settled on receipt no longer blocks it on its own. A receipt with nothing left to pay changes no supplier field when the supplier's stored debt is a valid number and the order's stored balance due is exactly 0 (§14.4), so it doesn't conflict with a concurrent deletion. Otherwise the receipt can write the supplier document: it can replace a missing, `null` or `NaN` debt (§14.10), or add a sub-cent residue (above). A concurrent deletion's claim then writes the same document, so one of the two transactions gets a write conflict and is retried, or fails, as in §14.4. A deletion can succeed only after reading the order as `paid`, that is, after the receipt has committed. This is a code-review conclusion; no race test covers it.

**A missing `balanceDue`: accounting risk for S0-5b.** Before the settlement decision, the receipt adds the order's balance due, as Mongoose loads it, to the supplier's debt. A stored record without `balanceDue` is loaded with the schema default 0, so for an order with a positive total the receipt adds nothing to the supplier's debt, and its save then stores `balanceDue: 0`: the outstanding liability is missing from both. An earlier save of the order, such as marking it ordered, may already have stored that default before the receipt (§14.10). F-1 keeps such an order `received`, open for a person to reconcile, but doesn't correct the debt. This existed before F-1 and isn't fixed here; it's recorded for S0-5b (§14.10, §14.8). SG5c's missing-`balanceDue` case uses a zero-value order: it shows that such an order isn't settled, not that the accounting is safe.

**Implementation and tests.** The rule is in the receive route of `backend/routes/purchaseOrders.js`. SG5b in `backend/tests/stage0/supplierGuard.test.js` covers both ways to order with nothing to pay, and an order with 0.01 due that stays `received` until a payment settles it. It checks that no payment record, cashbook movement or `SUPPLIER_PAYMENT` entry is created, that exactly one `PURCHASE_ORDER_RECEIVE` entry is written, that stock and stock movements are exact, and that the settled order alone no longer blocks its supplier's deletion. SG5c covers the boundary on 14 records seeded in the in-memory test database: consistent zero figures (settled); overpaid orders and non-finite, null, missing or non-numeric figures (received, not settled); and figures the existing validation refuses (400, nothing changes). In every case it checks that nothing is paid; for the received ones, that the stock, its movement and the one `PURCHASE_ORDER_RECEIVE` entry are as usual. For a missing field it checks separately that the field was absent before the receipt and holds the schema default afterwards (§14.10). SG5d–SG5f, approved on 28 November 2026, each make one part of the rule decisive: in each record, only that part stops the order from being settled. SG5d (a total of 20, nothing paid, a stored balance due of 0) needs the total less payments to round to 0. SG5e (a total of 20, 20 paid, a stored balance due of 20) needs the stored balance due to round to 0. SG5f (a `grandTotal` stored as the string `"0"`, then as `false`) needs the raw stored `grandTotal`, which Mongoose would cast to 0. Each record passes the existing validation, so these test the settlement rule, not Mongoose validation. Each is received but not settled, with the same checks as SG5c's received cases. SG5f also checks that the raw `grandTotal` is unchanged after the receipt. Results are in §14.12; the deliberate-break checks that confirm each of these tests catches its target are in §14.15.

**Product cost policy.** F-1 doesn't change how receiving sets product cost prices. That policy is deferred to S0-4, and no costing method has been chosen (§14.10, §14.13).

**Approval.** On 28 November 2026 the owner approved this rule (Option A) and its balance cross-check, then, later the same day, its boundary for overpaid and malformed figures, and the handling of missing figures (Option 1) (§14.13). The approvals don't authorize staging, commits, pushes, merges or deployment.

### 14.15 K. Deliberate-break (mutation) checks (28 November 2026)

**The original M1–M14: unavailable.** §14.12 records that "deliberate-break checks M1–M14" were run on 27 November 2026. Their definitions (what each one disabled, where, and which test caught it) aren't in the repository, so they can't be verified or repeated. Status: **UNAVAILABLE — definitions not present in repository; not passed and not rerun.** The C17-Mxx checks below are a new plan, approved by the owner on 28 November 2026. They don't reproduce M1–M14, and their identifiers are deliberately different.

**The C17-Mxx plan.** Each check makes one minimal, temporary change to one protection in one source file, runs only its detecting test, and restores the file byte for byte, confirmed by its SHA-256, before the next check begins. A check counts as detected only when the named test fails with an assertion error at the named assertion; a setup failure or an unrelated exception is an invalid run, and a test that still passes means the mutation survived. Each check runs from `backend` with `node --test --test-name-pattern=<pattern> tests/stage0/supplierGuard.test.js`, using the pattern in the table.

| ID | Protection disabled | File and line | Temporary change | Detecting test (pattern) | Expected failure | Result |
|---|---|---|---|---|---|---|
| C17-M01 | Six-field allowlist for supplier updates | `backend/routes/suppliers.js:131` | Drop `SUPPLIER_PROFILE_FIELDS.includes(field) && `, so any string-valued field is accepted | SG2 (`^SG2\b`) | `admin: addedBy`: 400 `SUPPLIER_PROTECTED_FIELDS` expected | **Detected.** SG2 failed at line 279 on `admin: addedBy`: 200 with `success: true` instead of the 400 refusal. Restored |
| C17-M02 | String-only values (no operators or objects in values) | `backend/routes/suppliers.js:131` | Drop ` && typeof body[field] === 'string'` | SG2 (`^SG2\b`) | `admin: operator in a value`: 400 `SUPPLIER_PROTECTED_FIELDS` expected | **Detected.** SG2 failed at line 279 on `admin: operator in a value`: 400 "Invalid ID format: [object Object]", without the `SUPPLIER_PROTECTED_FIELDS` code, instead of the guard's refusal (see below). Restored |
| C17-M03 | Debt above 0 blocks deletion | `backend/routes/suppliers.js:210` | `if (roundMoney(…) > 0)` becomes `if (false && roundMoney(…) > 0)` | SG6 (`^SG6\b`) | Debt 0.005: 409 debt refusal expected | **Detected.** SG6 failed at line 698 on 0.005: 200 "Supplier deleted." instead of the debt 409. Restored |
| C17-M04 | An invalid stored debt stops deletion | `backend/routes/suppliers.js:209` | `if (!isValidDebtBalance(…))` becomes `if (false && !isValidDebtBalance(…))` | SG6b (`^SG6b\b`) | `missing`: generic 500 expected | **Detected.** SG6b failed at line 730 on `missing`: 200 "Supplier deleted." instead of the generic 500. Restored |
| C17-M05 | Open orders block deletion | `backend/routes/suppliers.js:215` | `if (openOrder)` becomes `if (false && openOrder)` | SG5 (`^SG5\b`) | Status `draft`: 409 open-orders refusal expected | **Detected.** SG5 failed at line 342 on `draft`: 200 "Supplier deleted." instead of the open-orders 409. Restored |
| C17-M06 | A paid order doesn't block deletion | `backend/utils/supplierGuard.js:34` | Add `'paid'` to `OPEN_PURCHASE_ORDER_STATUSES` | SG5 (`^SG5\b`) | The supplier with only a paid order: 200 "Supplier deleted." expected | **Detected.** SG5 failed at line 351: the open-orders 409 instead of 200 "Supplier deleted.". Restored |
| C17-M07 | The claim writes the supplier on every call | `backend/utils/supplierGuard.js:47` | `$inc: { relationRevision: 1 }` becomes `$set: { relationRevision: 1 }` | SG11 (`^SG11\b`) | `relationRevision` 3 expected after three claims | **Detected.** SG11 failed at line 868: `relationRevision` 1 instead of 3. Restored |
| C17-M08 | The claim runs only inside a transaction | `backend/utils/supplierGuard.js:42` | `if (!hasActiveTransaction(session))` becomes `if (false && !hasActiveTransaction(session))` | SG12 (`^SG12\b`) | A claim without a session: rejection expected | **Detected.** SG12 failed at line 891: "Missing expected rejection.". Restored |
| C17-M09 | Purchase-order creation claims a live supplier | `backend/routes/purchaseOrders.js:138` | `claimLiveSupplier(supplierId, session)` becomes `Supplier.findById(supplierId).session(session).lean()` | SG15 (`^SG15\b`) | `deleted supplier before invalid items`: 404 "Supplier not found." expected | **Detected.** SG15 failed at line 990 on `deleted supplier before invalid items`: 400 "A purchase order must contain between 1 and 100 items." instead of 404 "Supplier not found.". Restored |
| C17-M10 | Draft editing and moving claim a live supplier | `backend/routes/purchaseOrders.js:202` | The same replacement as C17-M09 | SG10 (`^SG10\b`) | Editing a draft of a deleted supplier in place: 404 expected | **Detected.** SG10 failed at line 834: 200 "Draft purchase order updated." instead of 404. Restored |
| C17-M11 | Mark-ordered claims a live supplier | `backend/routes/purchaseOrders.js:291` | `claimLiveSupplier(order.supplier, session)` becomes `Supplier.findById(order.supplier).session(session).lean()` | SG10 (`^SG10\b`) | Marking a draft of a deleted supplier ordered: 404 expected | **Detected.** SG10 failed at line 829: 200 "Purchase order marked as ordered." instead of 404. Restored |
| C17-M12 | F-1: the total less payments rounds to 0 | `backend/routes/purchaseOrders.js:379` | Drop `roundMoney(outstanding) === 0 && ` | SG5d (`^SG5d\b`) | `received` expected | **Detected.** SG5d failed at line 642, called from line 663: `paid` instead of `received`. Restored |
| C17-M13 | F-1: the stored balance due rounds to 0 | `backend/routes/purchaseOrders.js:380` | Drop ` && roundMoney(stored.balanceDue) === 0` | SG5e (`^SG5e\b`) | `received` expected | **Detected.** SG5e failed at line 642, called from line 673: `paid` instead of `received`. Restored |
| C17-M14 | F-1: the raw stored `grandTotal` | `backend/routes/purchaseOrders.js:375–376` | Read the loaded, cast `po.grandTotal` instead of the raw `stored.grandTotal` (both uses) | SG5f (`^SG5f\b`) | `grandTotal "0"`: `received` expected | **Detected.** SG5f failed at line 642, called from line 686, on `grandTotal "0"`: `paid` instead of `received`. Its `false` case wasn't reached. Restored |

**The run: 28 November 2026, 17:27:06 to 17:28:01, local only.** A script outside the repository ran the checks one at a time, in table order, on the uncommitted working tree, with the separate test-harness change (§14.9) present. Before the first check, the focused suite passed 35 of 35, and every text the checks replace was found exactly once. Each check then:

1. confirmed that the four eligible files matched their baseline SHA-256;
2. copied its target file byte for byte outside the repository, and confirmed the copy's SHA-256;
3. applied the documented replacement and confirmed that the changed file passed `node --check`;
4. ran only its named test: 35 tests counted, 1 failed and 34 skipped, with an `ERR_ASSERTION` at the named assertion;
5. restored the file from the copy and confirmed that its SHA-256 matched the baseline;
6. confirmed that the SHA-256 of every tracked and untracked project file (225 files) matched a snapshot taken before the first check, and that `git status` was unchanged. Files named like `.env`, keys or credentials are left out of the snapshot and weren't read.

**Outcome.** 14 of 14 detected. None survived, none was blocked or invalid, and no file was left changed. After the last check, all four eligible files matched their baseline SHA-256, and the focused suite (35 of 35) and backend `npm test` (227 of 227) passed again (§14.12).

- A test stops at its first failed assertion, so its later cases didn't run under the change.
- C17-M02 was caught by SG2, but not through the guard's refusal. With the string check removed, an object value reached Mongoose's casting, and the error handler answered with its cast-error message. That message, "Invalid ID format", is misleading for a field value. Whether the stored supplier changed wasn't checked, because the test stopped first. The second run below adds tests for values that only the string-only check refuses.
- A detected check shows only that its named test catches that one change. It doesn't prove that the tests catch every defect.
- The optional checks below weren't executed.

**C17-M02, second run: SG2b–SG2e (28 November 2026, 21:55, local only).** These four tests were added in the C17 final review of 28 November 2026, after the first run showed the limitation above. Mongoose casts a number or a boolean sent for a String field to text, and stores `null` in a field that isn't required. Only `name` is required, and the update is a `$set` with `runValidators` (`backend/models/Supplier.js`, `backend/routes/suppliers.js`). For those values the string-only check is the only protection. Each test sends one value at a time, each to its own supplier, as an admin and as a manager. It then compares every case's response, stored supplier and `SUPPLIER_UPDATE` count at once, so a failure names every case.

The C17-M02 change (drop ` && typeof body[field] === 'string'` at `backend/routes/suppliers.js:131`) was applied once. The four tests then ran with `--test-name-pattern=^SG2[b-e]\b`: 39 tests counted, 4 failed and 35 skipped, each failure an `ERR_ASSERTION`. The file was then restored from its byte-for-byte copy, and its SHA-256 matched the baseline. Every project file (225) matched the snapshot taken just before the change, and `git status` was unchanged.

| Test | Kind | Cases (admin and manager) | Result with the string-only check removed |
|---|---|---|---|
| SG2b | Guard regression | A number in each of the six profile fields (12345, 911000041, 0, -7, 1.5, 100): 12 | **Detected, every case.** Each got 200, changed the stored supplier and wrote one `SUPPLIER_UPDATE` |
| SG2c | Guard regression | `true` or `false` in each of the six profile fields: 12 | **Detected, every case.** Each got 200, changed the stored supplier and wrote one `SUPPLIER_UPDATE` |
| SG2d | Guard regression | `null` in each of the five optional fields: 10 | **Detected, every case.** Each got 200, changed the stored supplier and wrote one `SUPPLIER_UPDATE` |
| SG2e | Validation test, not a guard regression | `null` for the required `name`: 2 | Failed, but not as guard evidence. Each got Mongoose's own 400 "Path `name` is required.", and the stored supplier was unchanged: Mongoose refuses this value without the guard |

The values visible in the failure output were stored as text (`name: '12345'`, `name: 'true'`) or as `null` (`phone: null`); the output is truncated, so not every stored value is shown. With the guard in place, all four tests pass (§14.12). The first run's result for C17-M02 (SG2, above) is unchanged.

**Optional checks, not part of this plan.** These are listed for the owner and weren't executed: removing `outstanding >= 0` (expected detector: SG5c, the 20.004 case); reading all three F-1 figures from the loaded document instead of the raw read (SG5c, the missing-field cases); removing `select: false` from `relationRevision` in `backend/models/Supplier.js` (SG11, SG12); dropping `isDeleted: { $ne: true }` from the claim (SG4, SG9, SG10); and removing `timestamps: false` from the claim (SG11). `backend/models/Supplier.js` has no check in this plan.
