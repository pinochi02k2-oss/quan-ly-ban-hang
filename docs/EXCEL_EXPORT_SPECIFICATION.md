# Excel Export Specification

> **Authoritative document** for post-livestream consolidation outputs (Directive §9). Amounts come **only** from frozen `order_export_items` (FINANCIAL_AND_COD_RULES.md). Nothing in the exporter computes money.

## 1. Batch and version model
- **Batch:** `order_export_batches` holds one row per (tenant, livestream, consolidation run).
- **Version:** `order_export_versions` (immutable) holds `version_no`, status, `content_hash`, `calc_version`, `generated_by`, `generated_at`, `order_count`, `order_ids uuid[]`, and the source run.
- **Items:** `order_export_items` (immutable) holds one row per order, with every §9.1 field frozen as values plus `order_version`, `exception_codes[]` and `item_hash`. Since `0063` `order_version` is the `content_version` of the order, which the database raises only when something frozen here changes. A confirmation raises `version` and leaves it, so it no longer makes a waiting version out of date.
- **Files:** `export_files` holds `kind` (SHOP_SUMMARY | CARRIER_IMPORT), `carrier_code`, `template_id`, `template_version`, `storage_key`, `sha256`, `byte_size`, `generated_at` and `status`.
- **Integrity record** (directive §9.3): tenant, livestream, batch, timestamp, export version, order count, order IDs, financial calculation version, checksum, status, creator and approval status. All of these come from the version + files + approval tables.
- **Hashes:** `content_hash = sha256(canonical JSON of the ordered items)`. File checksums are SHA-256 of the exact bytes stored.

## 2. Consolidation (input to a version)
1. **Scope:** all orders with `livestream_id = X` whose status is not CANCELLED. Orders that are on hold are still included, with their exception codes.
2. **Merge proposals:** orders from the same customer with the same normalized address are proposed for merging only when policy `consolidation.merge_same_customer = true`, and a staff member must accept the proposal. Payments move with TRANSFER events (FIN L-6).
3. **Money:** each order's summary comes from `OrderFinancialCalculator` (`calc_version` recorded).
4. **Addresses:** each address is validated against the official administrative dataset (post-2025 structure) and each carrier's mapping. Results go to `address_validation_logs` (`VALID`, `NEEDS_REVIEW`, `INVALID`, plus reasons).
   - **Built in 7.2:** the bundled dataset is `vnpd-v5.2.0` (public, MIT; see `packages/db/data/admin-units/README.md`), readiness NOT_VERIFIED.
   - **Reasons:** ADDRESS_MISSING, PROVINCE_UNKNOWN, WARD_UNKNOWN, WARD_NOT_IN_PROVINCE → INVALID; DATASET_UNAVAILABLE, LEGACY_DISTRICT_CODE, ADDRESS_LINE_TOO_SHORT, CARRIER_MAPPING_MISSING → NEEDS_REVIEW.
   - Consolidation validates every order.
5. **Exception codes:** `ALREADY_SUBMITTED` (the order has a live carrier submission through another export item: listed in File A, not approvable, excluded from File B; ADR-016 D2.3, 11.B.1), `ADDRESS_INVALID`, `ADDRESS_NEEDS_REVIEW`, `PHONE_INVALID`, `PAYMENT_REVIEW_REQUIRED`, `REFUND_PENDING`, `DEPOSIT_REQUIRED_MISSING`, `STOCK_CONFLICT`, `NO_ITEMS` (the order has no line, or every line waits for stock: listed in File A, not approvable, not in File B; step 4 of 11.D), `DUPLICATE_ORDER_SUSPECTED`, `ZERO_VALUE_ORDER`.

## 3. File A — Shop Order Summary (`.xlsx`)
**Invariant X-1:** every order of the version appears **exactly once** in *All Orders*, whatever its payment status. The category sheets are filtered views. Their counts and totals reconcile to *Statistics*, and this is tested.

| Sheet | Rows | Notes |
|---|---|---|
| Tất cả đơn / All Orders | every item | primary sheet |
| Đã thanh toán đủ / Fully Paid | `payment_status = FULLY_PAID` | COD shown as 0 |
| Đơn đặt cọc / Deposit Orders | DEPOSIT_PAID, PARTIALLY_PAID | shows deposit, total paid, outstanding, COD |
| Chưa thanh toán / Unpaid | UNPAID, DEPOSIT_PENDING, PAYMENT_FAILED | |
| Lỗi địa chỉ / Address Issues | ADDRESS_INVALID or NEEDS_REVIEW | includes validation reasons |
| Cần xem xét thanh toán / Payment Review | PAYMENT_REVIEW_REQUIRED, REFUND_PENDING, REFUNDED, PARTIALLY_REFUNDED, overpayment | includes reason codes |
| Thống kê / Statistics | aggregates | counts per status, Σ merchandise, Σ verified paid, Σ outstanding, Σ COD, per-carrier counts, excluded-from-File-B list |

**Columns (All Orders and category sheets)** — directive §9.1, in this order:
1. STT (row no.)
2. Mã đơn / order reference
3. Khách hàng / customer name
4. Số điện thoại / phone (**text cell**, leading 0 kept)
5. Tỉnh/Thành phố / province or city
6. Quận/Huyện / district (if applicable)
7. Phường/Xã / ward
8. Địa chỉ chi tiết / detailed address
9. Sản phẩm / product names
10. Biến thể / variants
11. Số lượng / quantity
12. Tổng tiền hàng / merchandise total
13. Đã cọc (xác minh) / verified deposit
14. Tổng đã thanh toán (xác minh) / total verified paid
15. Còn lại / outstanding
16. **COD**
17. Trạng thái thanh toán / payment status (Vietnamese label + code)
18. Hình thức giao / shipping preference
19. Ghi chú giao hàng / delivery notes
20. Trạng thái địa chỉ / address validation status
21. Ngoại lệ / exception codes
22. Lý do tính tiền / financial reason codes

Multi-item orders are shown as **one row per order**, with items joined by line breaks in columns 9–11 (`A12 Đỏ/M ×2`). An optional *Order Lines* sheet lists one row per item.

**Header block:** shop name, livestream title and time, batch ID, version, generated at (Asia/Ho_Chi_Minh), calc version, content hash (first 12 characters), approval status at generation time. When `is_simulated` is set, the header shows the banner **"DỮ LIỆU MÔ PHỎNG — SIMULATED — NOT REAL"**.

## 4. File B — Carrier Import Workbook
- **Per carrier:** one file per carrier selected in the batch, built from `carrier_templates` (versioned, immutable once published). A template contains:
  - `columns[]`: header, source field, transform (e.g. `phone_e164_to_local`, `province_to_carrier_code`), required flag, max length, allowed values;
  - sheet name, header row index, date and number formats;
  - carrier-specific rules (e.g. COD max, weight required);
  - `schema_version`, `valid_from`, and the source of the template (link / sample file / carrier contact, with date).
- **Validation:** every row is validated against the template before writing. Invalid orders are **excluded from File B** and listed (with reasons) in File A *Statistics*, Excluded section. They are never silently dropped.
- **COD column:** the carrier COD column = frozen `final_cod`. Fully paid → 0 (Rule B).
- **Template changes:** they need a new template version plus a golden-file test, i.e. an expected workbook compared cell by cell.
- **Reality check:** **no carrier template is verified against a real carrier portal yet** (readiness `NOT_VERIFIED`). The templates come from carrier sample files once the founder obtains them.

## 5. Formatting and safety
- **Formula injection:** cells whose text starts with `= + - @ \t \r` are prefixed with `'`.
- **Types:** phones and references are text cells. Money cells are integer number cells with the `#,##0` format and no decimals. The values are written from strings, and conversion to an Excel number is exact for |x| < 2^53 (VND amounts are far below that; asserted).
- **Text:** Unicode NFC normalization for Vietnamese.
- **Layout:** frozen header row, autofilter, sheet protection on calculated columns (a deterrent, not security).
- **Size:** the chosen writer (ADR-012, write-excel-file 4.1.1) builds each sheet in memory before zipping. 10,000 orders take about 0.3 s and +20 MB; EXP-09 guards a time and heap budget in CI. A streaming adapter can replace it behind `ExcelWriter` if live sizes ever require it.
- **Built in 7.3:**
  - `modules/exports`: the `ExcelWriter` port with typed cells (text / multiline / money / integer);
  - `cell-safety` (formula injection, NFC, control characters, exact money);
  - header block and simulated banner, frozen header, autofilter, whole-sheet protection (sort and filter allowed).
- **Storage:** tenant-prefixed key `t/{tenant_id}/exports/{batch}/{version}/{kind}-{carrier}.xlsx`. Downloads use presigned URLs valid ≤ 5 min, and every download is audited.
- **Built in 7.5:**
  - **Files:** `export.version_generated` → `GenerateExportFiles` builds File A and one File B per published carrier template from the version's frozen items only (idempotent; a version that is no longer live is skipped, and existing files of superseded versions are kept).
  - **Layouts:** pure, in `exports/domain/workbooks.ts`. File A has the 7 sheets and 22 columns above, the header block (times in Asia/Ho_Chi_Minh) and the banner when simulated. Statistics only adds frozen values with `Money`.
  - **File B rules:** an order is excluded when the calculator blocks it, when it has an exception (other than ZERO_VALUE_ORDER), when a required template field is empty or too long, or when COD is above the template's `codMax`. Exclusions are listed with their reasons in File A Statistics, and `export_files.excluded_count` records them.
  - **Template:** `carrier_templates` (global, versioned) holds only `GENERIC_CARRIER` v1, our own layout, readiness NOT_VERIFIED. Real carrier templates wait for the founder's sample files (Phase 8).
  - **Storage (deviation, interim):** bytes live in PostgreSQL `stored_files` (RLS, write-once) behind the `FileStore` port, keyed as above. Without an object store there are no presigned URLs yet: `GET /export-files/{id}/download` streams the bytes after re-checking the SHA-256, returns it in `X-Content-SHA256`, sends `Cache-Control: no-store`, and audits `export.file_downloaded`. An S3-compatible adapter with presigned URLs replaces it before production.
  - **API:** `GET /export-versions/{id}/files`, `POST /export-versions/{id}/files` (manual retry, idempotent), `GET /export-files/{id}/download`.

## 6. Staleness and regeneration
**Built in 7.4:**
- **Generation:** `consolidation.completed` creates one batch per run with v1.
- **Hashes:** `content_hash` = SHA-256 of the canonical (order id, item hash) list. `item_hash` covers the frozen row, the money, address result, exception codes and the order's content version (`order_version`, §1).
- **Invalidation:** order and ledger events (`order.*`, `payment.*`) re-check the current version of the order's livestream; `policy.activated` re-checks all versions. If the live hash moved, the version becomes STALE with the cause, and v(n+1) is generated at once (the old one becomes SUPERSEDED). Unchanged versions are left alone.
- **Cost of a check (since 2026-12-22):** a check rebuilds the whole livestream from live data, so it also notices changes that send no event for the order. It reads each kind of data once for all orders: the number of statements is the same for 1 order and for 2,000 (EXP-14, LOAD-03).
- **Locks (since 2026-12-22):** a new version is read from orders that are locked first, by ascending id, and stay locked until it is stored. An edit or a payment of such an order waits; what was written to it before is in the version (EXP-15, EXP-16). An order added meanwhile is not, and starts a check of its own. No audit record is written before these locks, and each batch has its own transaction (ADR-016 §6, DL-1 and DL-2; EXP-17, EXP-18).

A version becomes **STALE** when any included order's data or financial summary changes, or a new order joins the livestream scope (see ORDER_APPROVAL_WORKFLOW §6).
- **Regeneration** creates v(n+1) and marks vn SUPERSEDED. Old files are retained as the audit reference.
- **Explicit reconciliation:** a manager may instead accept a **reconciliation** for a non-financial change (e.g. delivery-note text). This creates v(n+1) carrying the change, and v(n+1) still needs a decision. An approved version is never edited in place.

## 7. Import (tracking codes from a carrier portal, the manual fallback)
- Upload a carrier result file → parse it against the template's import mapping.
- Match rows by our order reference (client order code) → create `carrier_batch_results` with `source = MANUAL_IMPORT`. This is only possible for items that are APPROVED and not yet submitted.
- Unmatched or duplicate rows go to review. The import is audited, and the uploaded file and its checksum are retained.
- **Built in 8.5:**
  - **Endpoint:** `POST /export-versions/{id}/carrier-results/import` (`shipments.dispatch`, Idempotency-Key) with `{carrierCode, filename, csv}`. The format is GENERIC_CSV: header row first; columns matched without accents or case; "Mã đơn hàng" (our order reference, as in File B) and "Mã vận đơn" are required, "Tiền thu hộ (COD)" is optional.
  - **Version:** it must be current, with an effective approving decision, and APPROVED, PARTIALLY_APPROVED or PARTIALLY_SUBMITTED.
  - **Row outcomes:** MATCHED (approved and not yet submitted), UNKNOWN_ORDER_REF, NOT_APPROVED, ALREADY_SUBMITTED, DUPLICATE_IN_FILE, WAYBILL_IN_USE, INVALID_ROW. Only MATCHED rows are applied.
  - **Matched rows** become `carrier_batch_results` with source MANUAL_IMPORT, SUCCEEDED and no shipping account. The DB-4/DB-6 trigger checks them, and a different COD reported by the portal is flagged CARRIER_COD_MISMATCH. The version moves to SUBMITTED or PARTIALLY_SUBMITTED, and shipments follow.
  - **If nothing matches**, the import is still recorded and the version is unchanged.
  - **Order of the rows (since 2026-12-23, while R-13 is off; with R-13 on no row is created):** a stored row takes a share lock on its order, so the matched rows are stored by ascending order id, not in the order of the file (ADR-016 R-05, EXP-19). The answer lists them by line of the file.
  - **Records:** the file is kept (stored_files) with its SHA-256 and is refused if imported again (`FILE_ALREADY_IMPORTED`). `GET .../carrier-results/imports` lists the imports and their rows.
  - **Tracking:** a shipment from an import has no tracking feed here (no account).
- **Since Phase 11 step 11.B.5 (ADR-016 O-36, O-39, O-40, O-42):** an operator, or a member who has an active operator assignment in the shop, is refused `403 OPERATOR_NOT_ALLOWED`; while the shop has an effective `shipments.dispatch` authorization (active and not expired, a future start included, whether or not an operator is assigned), every import is refused `403 IDENTITY_UNVERIFIED`. Both refusals write nothing but the audit record `carrier.import_refused`. The import takes the shop's authorization lock first, so a concurrent grant, re-grant or revocation is serialised with it (a database trigger re-checks the rule when the import row is written).
- **Since Phase 11 step 11.B.4 (R-13 switch, off today):** once R-13 is switched on, an import into a version whose channel is `API` is refused `409 VERSION_CHANNEL_API`. While it is off, every version has a NULL channel and the import works as described here (TRN-02). **Since 11.B.7:** while R-13 is on, a version with no channel is refused `409 VERSION_CHANNEL_NOT_FILE_B` (the File B start comes first), and a FILE_B version goes through the completion path of ADR-016 OD-7. Each line completes the existing `MANUAL_SUBMITTING` placeholder of its item (by order reference, with an unused waybill), once; no row is created; other lines are listed for review; placeholders not in the file stay `MANUAL_SUBMITTING` and a later file completes them. The path does not require the version to be current or its approval effective; a STALE or SUPERSEDED version keeps its status and no approval is restored; the current version becomes SUBMITTED when no placeholder is left. A file of another carrier than the start's is refused `409 CARRIER_CODE_MISMATCH`. The completed row records the import (`completed_import_id`, migration 0047). The audit records `path: FILE_B_COMPLETION` and whether the approval was still effective; a late result runs the post-submission COD check once its shipment exists.
- **Since Phase 11 step 11.B.1 (ADR-016 D2.2, PC-2; ONE-12):** a row whose order already has a live carrier submission through another export item (an API dispatch or an import of another version, any status but FAILED_FINAL) is not recorded. It is listed for review with outcome ALREADY_SUBMITTED and the detail `ORDER_ALREADY_SUBMITTED: the order has a live <source> submission (<status>) through another export item`, and audited one by one as `shipping.import_row_refused`. If such a submission commits between that check and the insert, the unique index refuses the insert and the whole import rolls back with `409 ORDER_ALREADY_SUBMITTED`. Nothing of that import is recorded (so `FILE_ALREADY_IMPORTED` does not apply): the same file can be imported again, and that import lists the row for review and applies the others.

## 8. Tests
- EXP-01: X-1 partition invariant.
- EXP-02: fully paid present, COD 0 (COD-09).
- EXP-03: deposit COD correct (COD-10).
- EXP-04: golden file per template.
- EXP-05: formula-injection cases.
- EXP-06: phone leading zero preserved.
- EXP-07: checksum stored = bytes in storage.
- EXP-08: change after generation → STALE.
- EXP-09: 10,000-order streaming under a memory budget.
- EXP-10: an invalid row is excluded and listed.
- EXP-11: the simulated banner is present.
- EXP-12: import matches only approved items.
- EXP-13: the frozen content of a fixed set of orders, and its hash, stay exactly what they are.
- EXP-14: a check takes the same number of statements for one order and for many.
- EXP-19: an import stores its rows by ascending order id.
