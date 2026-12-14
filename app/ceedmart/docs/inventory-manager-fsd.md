**CEEDMART INVENTORY MANAGER**  
*Functional Specification Document (FSD)*  
*Version 1.0 \| 18 November 2026 \| Implementation guide for Claude Code*

**1\. SYSTEM SUMMAR**Y

Build a lightweight reconciliation application around Ceedmart’s existing inventory-tracking system. The existing system remains authoritative for POS and online sales movements and supplies expected on-hand stock. This application records physical shelf counts, pins the expected-stock snapshot, compares the two, captures review decisions and produces reports.  
MVP integration is read-only. Never subtract POS/online transactions again when the supplied expected balance already includes them. Do not assume the source system is a Google Sheet or invent endpoints; inspect the existing repository and source integration before implementation.

**2\. ACTORS AND PERMISSION**S

Operator: read assigned products and expected snapshot (subject to blind-count setting), create/edit own draft counts, submit, view own submitted counts.  
Supervisor: view team counts, request recount, set reason codes, approve/reject and view reports.  
Inventory administrator: configure location, item aliases, conversion tiers and source mapping; rerun imports; resolve import exceptions.  
Report viewer: read approved summaries and export.  
System service: import snapshots and write audit events.  
Enforce authorization on server/API boundaries, not only in the UI. Every mutating action stores actor, timestamp and correlation/request ID.

**3\. PRIMARY USER FLOW**S

A. Synchronize expected stock

**1\. Select location and start import/sync, or receive a scheduled sync**.

**2\. Validate source, location, source timestamp, item ID, unit and quantity**.

**3\. Store an immutable snapshot header plus snapshot rows, or retain an immutable source-version reference if the source guarantees historical retrieval**.

**4\. Show success/partial/failure, source timestamp, import time, totals and row-level errors. Never silently promote a failed or stale import**.

**5\. Count session creation requires an explicit snapshot selection and confirms its age**.

B. Create and perform count

**1\. Select location, expected snapshot and scope: all products, category, zone/list or selected products**.

**2\. App resolves products by source product ID; optionally exact normalized name only when ID is absent and only if exactly one candidate exists**.

**3\. Operator searches/scans exact SKU/barcode or selects from assigned list; screen shows canonical product, pack tiers and count unit**.

**4\. Operator enters nonnegative quantity and count unit (default from count profile); app converts to base units and saves draft**.

**5\. Provide next/previous, search, counted/uncounted filters and progress. Save after each confirmed row; show last-saved state**.

**6\. Submit; freeze submitted row values and snapshot reference. Calculate variances. Supervisor can approve, reject with reason or request recount**.

**7\. Recount creates a new count attempt linked to the original session. Preserve prior submissions**.

C. Manual report comparison

**1\. Upload CSV/XLSX (or paste rows) and choose target location, expected snapshot or approved count, and comparison type**.

**2\. Preview the file; user maps required columns (item ID/name, quantity, unit; optional barcode/location)**.

**3\. Validate headers, values, duplicates, blanks, units and target location. Reject or quarantine ambiguous rows; never silently choose among duplicates**.

**4\. Run exact matching first: ID/barcode/SKU according to configured priority; if unavailable, normalized exact canonical name and approved alias**.

**5\. Display matched/unmatched/duplicate/invalid rows and source quantity, comparison quantity, normalized base quantities and difference**.

**6\. User confirms; save an immutable comparison-run record, input-file metadata/hash, mapping configuration, matching result, actor/time and result rows**.

**7\. Permit export and rerun with a new mapping or target as a separate run**.

**4\. MATCHING AND UNIT RULE**S

Product identity priority:  
1\) Exact stable source product ID.  
2\) Exact barcode/SKU if configured as unique for that location/catalogue.  
3\) Exact normalized canonical item name or administrator-approved alias, only if it resolves to one product and its variant/size/pack identity is not contradicted.  
No fuzzy/similarity match in MVP. Trim whitespace, collapse repeated whitespace, Unicode normalize, and case-fold for exact comparison. Do not remove meaningful digits, sizes, brand/variant tokens or units. Store original input and normalized key. If two products share the normalized key, mark ambiguous.  
Use a canonical base unit per product. Conversion table example: carton \-\> pack factor 24; pack \-\> each factor 1 (illustrative only; actual factors must be configured/approved). Prefer direct base-unit factors, or multiply the explicitly configured tier factors with decimal-safe arithmetic. Validate that factors are positive and conversions do not create fractional base units unless the product allows fractional stock.  
For count q in unit u with factor f(u) base units per u: actual\_base \= q × f(u). expected\_base \= expected\_qty × f(source\_unit). variance\_base \= actual\_base − expected\_base. Store raw quantity, unit, conversion version and calculated base value so past results remain reproducible.  
For carton and pack presentation, decompose only using approved factors. Example: if 1 carton \= 24 each and expected \= 60 each while actual \= 2 cartons, actual=48 each and variance=−12 each. This illustration must not become a default product master conversion.

**5\. DATA MODEL (SUGGESTED**)

Location: id, code, name, active.  
ProductReference: internal/source product ID, canonical name, SKU/barcode, category, active, source unit, matching keys.  
ProductAlias: alias text, normalized text, product ID, status (pending/approved/retired), creator/approver and timestamps.  
UnitDefinition: code, singular/plural label, dimension, base-unit indicator.  
ProductConversion: product ID, from-unit, to-base factor, effective-from/to, status, approved-by, version.  
StockSnapshot: ID, location ID, source name/version, source-as-of time, imported-at, status, item-count, quantity totals, error summary.  
StockSnapshotRow: snapshot ID, source product ID, raw expected quantity/unit, normalized expected base quantity, source row reference.  
CountSession: ID, location, scope, snapshot ID, status (draft/submitted/recount-requested/approved/rejected/cancelled), blind mode, created/submitted/approved metadata, parent/recount link.  
CountRow: session ID, product ID, matching method, expected source row, actual raw quantity/unit, conversion version, actual base, variance base, status (counted/not-counted/not-present), note/reason, counted-by/time.  
ReviewEvent: session/row reference, action, reason code, free-text note, reviewer and timestamp.  
ManualComparisonRun: ID, source file name/hash, mapping, location, target snapshot/count, status, creator/time.  
ManualComparisonRow: run ID, original row number/values, match outcome/method, product ID, raw quantity/unit, normalized quantity, compared quantity, variance, validation errors.  
AuditEvent: actor/service, action, entity, entity ID, timestamp, request ID, before/after summary. Avoid sensitive payloads.

**6\. FUNCTIONAL REQUIREMENT**S

FR-01 Ingest stock snapshots from source API/feed or controlled CSV adapter. Support adapter interface so the source can be selected without changing count logic.  
FR-02 Provide import validation, idempotency key, retry, partial-failure state and per-row error report.  
FR-03 Maintain source identity mapping and approved aliases; log every mapping change.  
FR-04 Configure product-specific unit conversions with effective date, approval and immutable version.  
FR-05 Start count only against an identified location and pinned snapshot; warn/block according to configured snapshot age.  
FR-06 Offer count scope selection and item search/scan; exact matching feedback is visible.  
FR-07 Accept decimal or integer quantity according to product rule, unit selection, status and optional note.  
FR-08 Save draft row-by-row and restore session after navigation/network retry; prevent accidental double submission.  
FR-09 On submit, freeze values and compute normalized actual/expected/variance. Missing rows remain uncounted; no implicit zeros.  
FR-10 Support supervisor approve/reject/recount and reason-code capture. Approved records remain immutable.  
FR-11 Show session summary, progress, uncounted items and variance exceptions.  
FR-12 Generate daily, weekly and monthly reports by location and date basis; filter by category/product/status/reason and count state.  
FR-13 Support file/pasted manual comparison with preview, column mapping, row validation and exact matching.  
FR-14 Export reports and comparison rows as CSV/XLSX; PDF may use existing project export conventions.  
FR-15 Provide audit history and source freshness/import health.

**7\. UI / SCREEN SPECIFICATIO**N

Dashboard: selected location, latest snapshot freshness, sync state, count sessions needing action, count completion, unresolved variances and links to reports. Distinguish source data from shelf-count data.  
Snapshot/import screen: start/refresh sync if authorized; display import time, source-as-of, row counts, status and downloadable errors.  
Count list: session/location/snapshot/scope/status/created-by, progress, last update and next action. Filters by location, date, status.  
Count entry: product name plus SKU/barcode and variant/pack descriptor; expected quantity if not blind; actual quantity input; count unit; converted base quantity; save indicator; note/reason; next/previous; scan/search; counted/not-counted progress. Do not overload the entry screen with report fields.  
Review screen: expected, actual, units/conversion, variance, count note, matching method, snapshot time and audit; filters to variance/uncounted/ambiguous; approve/recount/reject actions with reason.  
Manual compare wizard: upload/paste; header preview; mapping; location and target selection; validation summary; run comparison; review results; confirm/save/export.  
Reports: date range presets (today, this week, this month, custom), location, status and category filters; separate positive and negative quantities; item drill-down and export.

**8\. REPORT CALCULATION**S

For a date period P and approved count rows:  
counted\_rows \= rows with status counted or not-present according to configured zero rule.  
uncounted\_rows \= assigned scope rows with no valid count.  
positive\_variance \= sum(max(variance\_base, 0)).  
negative\_variance\_abs \= sum(max(-variance\_base, 0)).  
net\_variance \= sum(variance\_base).  
accuracy/coverage indicators must define denominator and exclude uncounted rows. Do not call net variance “total discrepancy” alone; positive and negative differences can cancel.  
Daily report groups by count submission/approval date (show which basis selected). Weekly/monthly report groups by chosen event date and location. If value reporting is enabled, variance value \= variance quantity × documented cost basis and effective date; never assume retail price equals inventory cost.  
Manual report comparison uses the selected target quantities and conversion versions. Display row-level delta and aggregate positive/negative/net totals. Exclude invalid/unmatched/duplicate rows from matched totals while separately counting them.

**9\. API / SERVICE CONTRACT (ILLUSTRATIVE**)

Use existing framework, naming and authentication. These are logical operations, not assumptions about repository routes:  
GET /locations  
GET /products?locationId=\&query=  
GET /snapshots?locationId=\&from=\&to=  
POST /snapshots/import (or source adapter trigger)  
POST /count-sessions {locationId, snapshotId, scope, blindMode}  
GET /count-sessions/{id}  
PUT /count-sessions/{id}/rows/{rowId} (draft only, idempotent)  
POST /count-sessions/{id}/submit  
POST /count-sessions/{id}/review {action, reasonCode, note}  
POST /count-sessions/{id}/recounts  
POST /comparison-runs/preview  
POST /comparison-runs  
GET /reports/inventory-reconciliation?period=\&from=\&to=\&locationId=  
GET /audit?entityType=\&entityId=  
All quantity payloads include numeric quantity and explicit unit code. Reject unknown units and invalid conversions. Validate ownership/location and state transition server-side. Use pagination and bounded date ranges.

**10\. NON-FUNCTIONAL REQUIREMENT**S

Simplicity: minimal required fields; defaults from product/count profile; reuse source data; progressive disclosure of exceptions.  
Reliability: idempotent import and save, transaction-safe submit/review, retryable network requests, backups.  
Performance: count list and report queries paginated; target initial dashboard response within 2 seconds at pilot data volume, subject to measured source/system performance.  
Security: existing authentication, least privilege, server-side authorization, HTTPS, secrets from environment/secret store, no credentials in source code.  
Auditability: all snapshot, conversion, count and approval values traceable and reproducible.  
Accessibility: keyboard-operable forms, readable labels, validation adjacent to inputs and mobile/tablet layout for store use.  
Maintainability: use existing project architecture and code conventions, migrations, typed validation and adapter boundary.

**11\. VALIDATION, ERRORS AND STAT**E

Reject negative counts unless the product type explicitly supports them. Reject missing unit, unknown product, duplicate source ID, ambiguous name, invalid conversion and impossible fractional base quantity per product rule.  
Draft can be edited by permitted user. Submitted is locked. Rejected/recount-requested creates a new editable attempt and preserves submitted attempt. Approved is immutable. Cancelled sessions remain auditable.  
When sync is stale, show source-as-of time. Admin-configured maximum age determines warning/block. If the source is unavailable, allow a count only if a supervisor explicitly accepts the last snapshot and reports mark it stale.  
Blank input means not counted; explicit zero is a valid count. “Not present” requires explicit selection and reason; its actual quantity is zero only when the business rule confirms zero.  
Manual comparison does not modify stock or approved count.

**12\. ACCEPTANCE TEST SCENARIO**S

**1\. Import expected stock of 60 each from a source snapshot. A count of 2 cartons with approved factor 24 yields actual 48, variance −12, and stores raw quantity/unit/factor version**.

**2\. A POS sale already deducted by source is reflected only in source expected stock; application adds no second deduction**.

**3\. Product ID exact match succeeds even if display name capitalization differs; matching method is recorded**.

**4\. Name-only match succeeds only when exact normalized key maps uniquely; similar spelling stays unmatched**.

**5\. Blank count stays uncounted; explicit zero is counted and variance is calculated**.

**6\. A duplicate import with same source/version does not create duplicate snapshot rows**.

**7\. A concurrent source update does not alter the snapshot pinned to a count in progress**.

**8\. Operator cannot approve; supervisor can request recount and prior submission remains visible**.

**9\. Daily, weekly and monthly summaries reconcile to the filtered item rows and show positive, negative and net totals separately**.

**10\. Manual comparison reports invalid, duplicate and unmatched rows separately and computes totals only for valid uniquely matched rows**.

**11\. A conversion changed next month does not recalculate last month’s approved count**.

**12\. A stale or failed snapshot is visibly flagged and follows configured warning/block policy**.

**13\. IMPLEMENTATION PLAN FOR CLAUDE COD**E

Phase 0 — Repository and source discovery: inspect application framework, auth, database, reporting, deployment and current inventory integration; document existing APIs and fields; do not build a duplicate stock ledger.  
Phase 1 — Domain and data migrations: location/product references, snapshot, conversion, count sessions/rows, review/audit and adapter contracts.  
Phase 2 — Exact matching and count workflow: import adapter, match outcomes, unit conversion, draft/submit/review and audit.  
Phase 3 — Reporting and manual comparison: period queries, exports, file validation and side-by-side comparison.  
Phase 4 — Hardening: permissions, stale data, retries, accessible tablet layout, monitoring, backups and operational documentation.  
For each phase, follow existing repository conventions and record implementation notes. Keep uncertain source fields behind an adapter/config mapping. Seed only demo data in development; never invent production conversions. Do not implement similarity matching or source stock write-back until explicitly added to scope.

**14\. BUILD-TIME DECISIONS TO CONFIR**M

Source application/API/export schema and authentication; location identifiers; product ID stability and barcode uniqueness; units available in source; approved carton/pack factors and effective dates; blind count preference; source snapshot freshness limit; adjustment write-back decision and approval threshold; offline requirement; costs and valuation method; expected deployment/runtime and report formats.

**END OF FSD**