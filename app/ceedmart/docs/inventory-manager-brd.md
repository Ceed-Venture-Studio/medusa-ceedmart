**CEEDMART INVENTORY MANAGER**  
*Business Requirements Document (BRD)*  
*Version 1.0 \| 18 November 2026 \| Prepared for implementation with Claude Code*

**1\. PURPOS**E

Define a simple inventory control and reconciliation application that uses Ceedmart’s existing POS and online sales inventory as the expected-stock source, then compares that expectation with physical stock counted on shelves. The application should reduce repeated typing, surface discrepancies quickly, and produce daily, weekly and monthly reports.

**2\. BUSINESS CONTEX**T

Ceedmart already has a system that tracks inventory movements from point-of-sale and online sales. The new manager must complement that system. It must not create a second sales ledger or subtract POS/online sales a second time. Its central task is to show expected stock at a chosen time, collect actual shelf counts, calculate variances, capture explanations and provide useful reports.  
The current reconciliation work has emphasized exact product matches. This first release should use exact matching against the established product/item identity and prioritize packaged goods whose stock is counted in cartons and packs, with an explicitly defined number of saleable units in each carton or pack. Similarity-based matching for unmatched names belongs to a later phase and must require human confirmation.

**3\. BUSINESS OBJECTIVES AND SUCCESS MEASURE**S

• Reduce manual entry by importing/reusing product catalogue, stock balances and sales-adjusted expected quantities from the existing system.  
• Complete a physical count and reconciliation with item selection, barcode/identifier scan where available, and counted quantity entry.  
• Provide traceable expected-versus-actual comparisons and explainable variances.  
• Support daily, weekly and monthly summaries with drill-down to item, location, count session and source data.  
• Allow comparison of a manually prepared report or count file against system-generated expected stock.  
• Preserve who counted, reviewed and approved each reconciliation and when.  
Suggested pilot measures: share of active items matched automatically by exact identity; time to complete a count; percentage of counted rows without manual item search; number and value of unresolved variances; and time to prepare period reports. Baseline and targets are set with operations during rollout.

**4\. USERS AND RESPONSIBILITIE**S

Store/count operator: starts an assigned count, enters shelf quantities, records unit condition and submits.  
Store manager/supervisor: reviews exceptions, requests recounts, records reason codes and approves or rejects a count.  
Inventory/operations administrator: maintains locations, item aliases, unit conversions and access; resolves integration issues.  
Owner/finance/report viewer: views and exports approved reports and compares manual reports.  
System/integration service: imports product, stock snapshot and sales-adjusted balance data; records synchronization status.

**5\. SCOP**E

MVP includes:  
• One or more stock locations; count sessions by location, date/time and selected product set.  
• Read-only integration to the current inventory system for product catalogue and expected on-hand balances (including stock already adjusted for POS and online sales).  
• Exact item matching using stable product ID first; normalized exact item name only as a fallback when IDs are unavailable. Matching result and source are visible.  
• Product pack hierarchy and approved conversion factors, such as units per pack and packs per carton, with counts captured in the configured unit and converted consistently to base units.  
• Shelf-count entry, draft/save, resume, submit, supervisor review, recount and approval.  
• Expected quantity, actual quantity and variance in base units; optional display in carton/pack/remainder form.  
• Daily, weekly and monthly reporting; filters, item-level detail and CSV/XLSX/PDF export where supported.  
• Manual report comparison by uploaded spreadsheet/CSV or pasted rows, with column mapping, exact matching, validation preview and comparison results.  
• Audit log, role-based access, import status and error handling.  
Later phase: fuzzy/similarity suggestions for unmatched item names; automated write-back to source stock; purchase receiving, transfers, wastage, adjustment ledger, multi-company accounting and forecasting unless already provided by the existing system.

**6\. TARGET BUSINESS WORKFLO**W

1\) At the start of a count, the application imports or reads an expected-stock snapshot for the selected location and records its source and effective time.  
2\) The operator chooses a count list (all items, category, aisle/zone, cycle-count list or exception list). The app pre-fills item identity and pack conversions.  
3\) The operator counts the physical shelf stock and enters quantities using the item’s configured count unit. Scanning an item code should select the exact item where supported.  
4\) The app saves each row and shows completion state. It may show expected stock during count only if the business elects blind counting; see open decisions.  
5\) On submission, the app calculates differences, highlights zero, positive and negative variances, and prevents silent unit conversion or ambiguous duplicate matching.  
6\) The supervisor reviews discrepancies, records a reason or requests recount, then approves the reconciliation.  
7\) Approved reconciliations feed period reports. A manual report can be uploaded and compared as a separate comparison run with its own audit trail.

**7\. BUSINESS REQUIREMENT**S

BR-01 Expected stock comes from the existing system and is linked to location and as-of time.  
BR-02 Source sales already reflected in expected stock must not be deducted again.  
BR-03 Match an item by stable source product ID whenever available.  
BR-04 If a source ID is unavailable, use conservative exact matching after safe normalization (trim leading/trailing and repeated spaces, case-fold, standardize Unicode). Do not treat similar spellings, different sizes or different variants as exact matches.  
BR-05 Unmatched and multiply matched products remain exceptions; no silent automatic selection.  
BR-06 Each item may define a base unit and approved pack tiers, for example 1 carton \= N packs and 1 pack \= M saleable units. Conversion values are explicit, effective-dated and reviewable.  
BR-07 Convert all entered and expected quantities to the same base unit before variance calculation.  
BR-08 Allow a partial count. Mark uncounted items as not counted; never interpret blank as zero.  
BR-09 Save draft entries and support safe resume without losing data.  
BR-10 Retain expected snapshot, count values, conversions, matching decision, user and timestamps for audit.  
BR-11 Reports must identify location, period, snapshot time, count completion, approval state, filters and generation time.  
BR-12 Manual comparison must preview input, map columns, validate units and matching before creating results.  
BR-13 Users must be able to distinguish source-system inventory from physical count and approved adjustments.  
BR-14 Export results in a format usable for review and bookkeeping.  
BR-15 Failed imports or stale expected data must be clearly flagged; users cannot mistake stale data for a current snapshot.

**8\. REPORTING REQUIREMENT**S

Daily: counts created/submitted/approved; items counted and remaining; total positive/negative/net variance by base quantity and, where a reliable cost is supplied, value; top exceptions; stale or failed imports.  
Weekly/monthly: same metrics aggregated by day and location, trends and repeat variances, with item/category drill-down.  
Manual comparison: source report versus selected expected snapshot or approved count; match status; source quantity, system quantity, difference; unit/conversion; invalid, duplicate and unmatched rows; overall reconciliation totals.  
Reports must state the calculation basis. Net variance is not a substitute for separate positive and negative totals, because they may offset.

**9\. BUSINESS RULES AND DEFINITION**S

Expected quantity: on-hand quantity supplied by the source system at the recorded snapshot time.  
Actual shelf quantity: physical quantity counted for the selected count scope and expressed in configured units.  
Variance: actual base quantity minus expected base quantity. Positive means more physically counted; negative means less.  
Count unit: the pack tier selected for entry (unit, pack, carton, etc.). Base unit: smallest tracked saleable stock unit used for calculations.  
Carton/pack conversion is valid only when the item’s conversion is configured and approved. No conversion is inferred from a product description.  
A count is “complete” only when every item in its assigned scope is counted or explicitly marked not present/not applicable with a reason. A partial count is clearly labelled partial.  
An approved count is an immutable historical record. Corrections are made by a new recount/adjustment event, not by rewriting approved values.  
Expected-stock changes after snapshot time do not mutate the pinned count baseline. Reports show snapshot time and may compare against a refreshed snapshot only as a separate comparison.  
The application reports discrepancies; whether approved variances update the source inventory is a separate controlled decision.

**10\. DATA, INTEGRATION AND CONTROL REQUIREMENT**S

Required source fields: product ID; name; barcode/SKU when available; category; location ID; expected quantity; source unit; as-of timestamp; source record/version; optional unit cost. Integration should be read-only for MVP. Pull API, event feed, or controlled CSV import may be selected after source system inspection.  
Imports must be repeat-safe (idempotent) and provide imported time, source time, row counts, rejected rows and errors. Duplicate source product IDs, invalid units and negative quantities are handled by explicit rules and surfaced.  
Protect user and business data with authentication, role checks, least privilege, encrypted transport and backups according to the host system’s standards. Do not store payment credentials or unnecessary customer data.

**11\. ACCEPTANCE CRITERI**A

• A count session can pin a location-specific expected snapshot and display its time/source.  
• A user can enter a carton/pack count; the app converts it using the approved factor and displays the equivalent base quantity.  
• A 2-carton count with 24 base units per carton produces 48 base units; the displayed variance compares 48 with expected base units.  
• Exact stable-ID matches are automatic. Name-only exact matches are transparent. Similar but non-identical names are left for review.  
• Blank counts remain uncounted and do not become zero.  
• POS/online sales already reflected in the imported expected balance are not applied a second time.  
• Count submission produces item-level positive/negative variance and preserves baseline and audit data.  
• A supervisor can request recount or approve; approval state appears in reports.  
• Daily, weekly and monthly reports can be filtered by location/date/status and exported.  
• Manual report upload provides a preview, configurable field mapping, validation errors and a side-by-side comparison before saving.  
• Failed/stale imports are visible and cannot be represented as current.  
• A later source-system change does not alter prior approved reconciliation results.

**12\. ASSUMPTIONS, RISKS AND DEPENDENCIE**S

The existing system is the system of record for sales movements and current expected stock. The exact integration method and availability of stable product IDs remain to be confirmed. Product aliases and carton/pack definitions need operational approval. Stock can move during a physical count; a snapshot time and count window are therefore mandatory. Costs may be absent or not comparable, so value variances are optional. Network loss may occur during store counts; offline support is not assumed until confirmed.

**13\. OPEN BUSINESS DECISION**S

Confirm source system API/export and the authoritative expected-stock field; location/branch model; whether counts are blind (hide expected until submitted); who can approve variances and at what threshold; whether approved counts ever write adjustments back to the existing system and through what approval; item cost basis for value reporting; count cadence and cut-off; offline/mobile requirements; report export formats; and official item pack conversion ownership.

**END OF BRD**