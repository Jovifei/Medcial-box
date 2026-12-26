// G2-01 跨端语义正反例矩阵（M-01..M-22）API/导出合成验证。
// 仅新增测试文件；不改产品源码与既有断言。合成夹具来自 helpers，无真实家庭数据。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  daysUntilExpiry,
  deriveExpiryState,
  describeExpiry,
  parseExpiry,
} from "../dist/domain/expiry.js";
import {
  calculateStockStatus,
  calculateEffectiveExpiryDate,
} from "../dist/domain/medicine-inventory.js";
import {
  validateBatchInput,
  validateMedicineInput,
  validateStocktakeItemsInput,
} from "../dist/inputs.js";
import { toMedicineSummary } from "../dist/repositories/medicines.js";
import { toBatchSummary } from "../dist/repositories/batches.js";
import { renderMarkdownExport } from "../dist/services/markdown-export.js";
import { inventoryExportRows, EXPORT_COLUMNS } from "../dist/services/csv-export.js";
import { createFakePool } from "./helpers/fake-pool.mjs";
import { createTestGateway } from "./helpers/fake-wechat.mjs";
import {
  authHeader,
  batchRow,
  createApp,
  login,
  medicineRow,
  membershipRow,
  sha256hex,
} from "./helpers/app.mjs";

const OPTIONS = { includePersonalDosage: false, includeArchived: false, includeStorageLocation: true, includeMatched: false };

async function loggedInApp(pool) {
  const app = await createApp(pool, createTestGateway({ "js-code-1": "openid-user-1" }));
  await login(app, pool, { membership: membershipRow() });
  return app;
}

function summaryFor({ medicine, batch, now = new Date("2026-12-22T04:00:00Z") }) {
  const batchSummary = batch === undefined ? [] : [toBatchSummary(batchRow(batch), now)];
  return toMedicineSummary(medicineRow(medicine), batchSummary, now);
}

test("M-01 month precision never invents a day; month-only value round-trips", () => {
  assert.deepEqual(parseExpiry("2026-12"), { value: "2026-12", precision: "month" });
  const dec15 = new Date("2026-12-15T04:00:00Z");
  const inMonth = describeExpiry({ value: "2026-12", precision: "month" }, dec15);
  assert.equal(inMonth.state, "due_this_month");
  assert.equal(inMonth.label, "本月到期（2026-12）");
  assert.equal(inMonth.label.includes("31"), false, "must not fabricate 2026-12-31");
  const jan1 = new Date("2027-01-01T04:00:00Z");
  assert.equal(deriveExpiryState({ value: "2026-12", precision: "month" }, jan1), "expired");
  // 反例：月精度值不得冒充日精度。
  const claimedDay = validateBatchInput({ expiry: { value: "2026-12", precision: "day" } });
  assert.equal(claimedDay.ok, false, "YYYY-MM claimed as day must be rejected");
});

test("M-02 day precision expiring boundary: today=0 days, <=30 expiring_soon, 31 ok", () => {
  const dec13 = new Date("2026-12-13T04:00:00Z");
  const today = { value: "2026-12-13", precision: "day" };
  assert.equal(daysUntilExpiry(today, dec13), 0);
  assert.equal(deriveExpiryState(today, dec13), "expiring_soon");
  assert.equal(describeExpiry(today, dec13).label, "临期（今天到期）");
  assert.equal(daysUntilExpiry({ value: "2026-12-14", precision: "day" }, dec13), 1);
  assert.equal(deriveExpiryState({ value: "2026-12-14", precision: "day" }, dec13), "expiring_soon");
  assert.equal(deriveExpiryState({ value: "2026-12-12", precision: "day" }, dec13), "expired");
  const dec1 = new Date("2026-12-01T04:00:00Z");
  assert.equal(daysUntilExpiry({ value: "2026-12-31", precision: "day" }, dec1), 30);
  assert.equal(deriveExpiryState({ value: "2026-12-31", precision: "day" }, dec1), "expiring_soon");
  assert.equal(daysUntilExpiry({ value: "2027-01-01", precision: "day" }, dec1), 31);
  assert.equal(deriveExpiryState({ value: "2027-01-01", precision: "day" }, dec1), "ok");
});

test("M-03 unknown text and impossible dates stay unknown with the printed text kept", () => {
  assert.deepEqual(parseExpiry("见药盒底部"), { value: "见药盒底部", precision: "unknown" });
  assert.deepEqual(parseExpiry("2026-02-30"), { value: "2026-02-30", precision: "unknown" });
  const unknown = describeExpiry(parseExpiry("见药盒底部"), new Date("2026-12-22T04:00:00Z"));
  assert.deepEqual(unknown, { state: "unknown", label: "有效期未知" });
  const kept = validateBatchInput({ expiry: { value: "见药盒底部", precision: "unknown" } });
  assert.equal(kept.ok, true, kept.message);
  assert.equal(kept.value.expiryValue, "见药盒底部");
  assert.equal(kept.value.expiryPrecision, "unknown");
  // 反例：未知原文/非法日历日期不得以 day 精度入库（禁止伪造日期）。
  const forgedText = validateBatchInput({ expiry: { value: "见药盒底部", precision: "day" } });
  assert.equal(forgedText.ok, false);
  const forgedDay = validateBatchInput({ expiry: { value: "2026-02-30", precision: "day" } });
  assert.equal(forgedDay.ok, false);
});

test("M-04 family timezone Asia/Shanghai decides today across UTC date boundary", () => {
  // UTC 2026-12-14 16:30 = 上海 2026-12-15 00:30
  const shanghaiAfterMidnight = new Date("2026-12-14T16:30:00Z");
  assert.equal(
    daysUntilExpiry({ value: "2026-12-15", precision: "day" }, shanghaiAfterMidnight),
    0,
    "Shanghai today is 2026-12-15 (UTC would say 1)",
  );
  assert.equal(
    deriveExpiryState({ value: "2026-12-14", precision: "day" }, shanghaiAfterMidnight),
    "expired",
    "2026-12-14 already passed in Shanghai even though UTC date is 2026-12-14",
  );
  // 月边界：UTC 2026-12-31 16:30 = 上海 2027-01-01 00:30
  assert.equal(
    deriveExpiryState({ value: "2026-12", precision: "month" }, new Date("2026-12-31T16:30:00Z")),
    "expired",
  );
  assert.equal(
    deriveExpiryState({ value: "2026-12", precision: "month" }, new Date("2026-12-31T15:30:00Z")),
    "due_this_month",
  );
});

test("M-05 null quantity is unknown, zero quantity is exhausted; never merged", () => {
  const now = new Date("2026-12-22T04:00:00Z");
  const nullMedicine = summaryFor({
    medicine: { id: "m-null", name: "未知数量药" },
    batch: { id: "b-null", medicine_id: "m-null", quantity: null, unit: "box", expiry_value: "2027-06-30", expiry_precision: "day" },
    now,
  });
  const zeroMedicine = summaryFor({
    medicine: { id: "m-zero", name: "耗尽数量药" },
    batch: { id: "b-zero", medicine_id: "m-zero", quantity: 0, unit: "box", expiry_value: "2027-06-30", expiry_precision: "day" },
    now,
  });
  const mdNull = renderMarkdownExport([nullMedicine], OPTIONS, now);
  const mdZero = renderMarkdownExport([zeroMedicine], OPTIONS, now);
  assert.ok(mdNull.includes("数量未知"));
  assert.equal(mdNull.includes("已耗尽"), false);
  assert.ok(mdNull.includes("## 在用库存"));
  assert.ok(mdZero.includes("已耗尽"));
  assert.ok(mdZero.includes("## 已耗尽"));
  assert.equal(mdZero.includes("数量未知"), false);

  const snapshot = (medicines) => ({ snapshotId: "s", generatedAt: now.toISOString(), expiresAt: now.toISOString(), options: OPTIONS, medicines });
  const qtyIndex = EXPORT_COLUMNS.indexOf("数量");
  assert.ok(qtyIndex >= 0);
  assert.equal(inventoryExportRows(snapshot([nullMedicine]))[0][qtyIndex], "未知");
  assert.equal(inventoryExportRows(snapshot([zeroMedicine]))[0][qtyIndex], "0");

  assert.equal(calculateStockStatus([{ quantity: null, unit: "box", confirmedUnitsPerPackage: null, managementExpiryDate: "2027-01-01", dispositionStatus: "active" }], { quantity: 5, unit: "box" }, now).state, "unknown");
  assert.equal(calculateStockStatus([{ quantity: 0, unit: "box", confirmedUnitsPerPackage: null, managementExpiryDate: "2027-01-01", dispositionStatus: "active" }], { quantity: 5, unit: "box" }, now).state, "exhausted");
});

test("M-06 count units require non-negative integers; negative rejected", () => {
  for (const unit of ["tablet", "capsule", "sachet", "bottle", "tube", "box", "blister", "other"]) {
    assert.equal(validateBatchInput({ unit, quantity: 2 }).ok, true, `${unit} integer ok`);
    assert.equal(validateBatchInput({ unit, quantity: 2.5 }).ok, false, `${unit} decimal rejected`);
    assert.equal(validateBatchInput({ unit, quantity: -1 }).ok, false, `${unit} negative rejected`);
  }
  assert.equal(validateBatchInput({ unit: "tablet", quantity: 2.0 }).ok, true);
});

test("M-07 ml allows up to 3 decimals; 4 decimals rejected", () => {
  const ok = validateBatchInput({ unit: "ml", quantity: 0.125 });
  assert.equal(ok.ok, true, ok.message);
  assert.equal(ok.value.quantity, 0.125);
  assert.equal(validateBatchInput({ unit: "ml", quantity: 1.234 }).ok, true);
  assert.equal(validateBatchInput({ unit: "ml", quantity: 0.1255 }).ok, false);
  assert.equal(validateBatchInput({ unit: "ml", quantity: 1.2345 }).ok, false);
  assert.equal(validateBatchInput({ unit: "ml", quantity: -0.125 }).ok, false);
  const confirmedOk = validateBatchInput({ unit: "bottle", conversionUnit: "ml", quantity: 2, confirmedUnitsPerPackage: 12.5 });
  assert.equal(confirmedOk.ok, true, confirmedOk.message);
  assert.equal(validateBatchInput({ unit: "bottle", conversionUnit: "ml", quantity: 2, confirmedUnitsPerPackage: 12.5555 }).ok, false);
  assert.equal(validateBatchInput({ unit: "bottle", conversionUnit: "ml", quantity: 2, confirmedUnitsPerPackage: 0 }).ok, false);
});

test("M-08 conversion whitelist: box/blister/bottle targets only; invalid target 400", () => {
  const allowed = [
    ["box", "tablet"], ["box", "capsule"], ["box", "sachet"], ["box", "blister"], ["box", "bottle"], ["box", "tube"],
    ["blister", "tablet"], ["blister", "capsule"], ["bottle", "ml"],
  ];
  for (const [unit, conversionUnit] of allowed) {
    const parsed = validateBatchInput({ unit, quantity: 2, confirmedUnitsPerPackage: 10, conversionUnit });
    assert.equal(parsed.ok, true, `${unit}->${conversionUnit}: ${parsed.message}`);
  }
  const denied = [
    ["box", "ml"], ["box", "other"], ["box", "box"], ["blister", "sachet"], ["blister", "box"], ["bottle", "tablet"], ["tablet", "ml"],
  ];
  for (const [unit, conversionUnit] of denied) {
    assert.equal(validateBatchInput({ unit, quantity: 2, confirmedUnitsPerPackage: 10, conversionUnit }).ok, false, `${unit}->${conversionUnit} must be 400`);
  }
  const now = new Date("2026-12-22T04:00:00Z");
  const boxToTablet = [{ quantity: 2, unit: "box", confirmedUnitsPerPackage: 10, conversionUnit: "tablet", managementExpiryDate: "2099-12-31", dispositionStatus: "active" }];
  assert.deepEqual(calculateStockStatus(boxToTablet, { quantity: 20, unit: "tablet" }, now), { state: "low", quantity: 20, unit: "tablet" });
  assert.deepEqual(calculateStockStatus(boxToTablet, { quantity: 19, unit: "tablet" }, now), { state: "ok", quantity: 20, unit: "tablet" });
  // 未确认换算数 → 不猜测，状态 unknown。
  assert.equal(calculateStockStatus([{ ...boxToTablet[0], confirmedUnitsPerPackage: null }], { quantity: 20, unit: "tablet" }, now).state, "unknown");
});

test("M-09 tagSource accepts manual/catalog/imported, defaults manual, rejects user", () => {
  for (const tagSource of ["manual", "catalog", "imported"]) {
    const parsed = validateMedicineInput({ name: "合成药", tagSource });
    assert.equal(parsed.ok, true, parsed.message);
    assert.equal(parsed.value.tagSource, tagSource);
  }
  assert.equal(validateMedicineInput({ name: "合成药" }).value.tagSource, "manual");
  const user = validateMedicineInput({ name: "合成药", tagSource: "user" });
  assert.equal(user.ok, false);
  assert.match(user.message, /tagSource/);
  // DB CHECK 仅静态核对（隔离 PG 不可用，见报告 NOT_RUN）。
  const migration = fs.readFileSync(new URL("../db/migrations/014_medicine_tags.sql", import.meta.url), "utf8");
  assert.match(migration, /CHECK \(tag_source IN \('manual', 'catalog', 'imported'\)\)/);
});

test("M-10 medicine edit stale version returns 409 VERSION_CONFLICT and fresh retry succeeds", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.always(/FROM medicines WHERE id/, { rows: [medicineRow({ id: "m-1", version: 3 })], rowCount: 1 });
    pool.on(/UPDATE medicines SET/, { rows: [], rowCount: 0 });
    pool.on(/UPDATE medicines SET/, { rows: [medicineRow({ id: "m-1", version: 4 })], rowCount: 1 });
    pool.always(/FROM medicine_batches WHERE medicine_id/, { rows: [], rowCount: 0 });
    const stale = await app.inject({ method: "PUT", url: "/api/v1/medicines/m-1", ...authHeader(), payload: { name: "布洛芬缓释胶囊", version: 1 } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().error.code, "VERSION_CONFLICT");
    const fresh = await app.inject({ method: "PUT", url: "/api/v1/medicines/m-1", ...authHeader(), payload: { name: "布洛芬缓释胶囊", version: 3 } });
    assert.equal(fresh.statusCode, 200);
    assert.equal(fresh.json().version, 4);
  } finally {
    await app.close();
  }
});

test("M-11 stocktake submit returns per-item conflict within HTTP 200 and saves the others", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.on(/SELECT id, status, started_at FROM stocktake_sessions/, { rows: [{ id: "session-1", status: "open", started_at: "2026-12-22T00:00:00Z" }], rowCount: 1 });
    for (const result of ["pending", "pending", "saved"]) {
      pool.on(/SELECT medicine_id, result FROM stocktake_items/, { rows: [{ medicine_id: "m-1", result }], rowCount: 1 });
    }
    pool.always(/FROM medicines WHERE id = \$1 AND family_id = \$2 AND deleted_at IS NULL FOR UPDATE/, { rows: [medicineRow({ id: "m-1" })], rowCount: 1 });
    pool.on(/SELECT b\.id, b\.version, b\.quantity, b\.unit FROM medicine_batches/, { rows: [{ id: "b-saved", version: 1, quantity: 2, unit: "box" }], rowCount: 1 });
    pool.on(/SELECT b\.id, b\.version, b\.quantity, b\.unit FROM medicine_batches/, { rows: [{ id: "b-conflict", version: 2, quantity: 2, unit: "box" }], rowCount: 1 });
    pool.on(/UPDATE medicine_batches SET/, { rows: [{ version: 2 }], rowCount: 1 });
    pool.always(/UPDATE medicines SET version = version \+ 1/, { rows: [{ id: "m-1" }], rowCount: 1 });
    pool.always(/INSERT INTO audit_events/, { rows: [], rowCount: 1 });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/families/stocktakes/session-1/items",
      ...authHeader(),
      payload: { items: [
        { batchId: "b-saved", version: 1, outcome: "adjusted", quantity: 4 },
        { batchId: "b-conflict", version: 1, outcome: "empty" },
        { batchId: "b-resolved", version: 1, outcome: "empty" },
      ] },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().results, [
      { batchId: "b-saved", outcome: "saved", currentVersion: 2 },
      { batchId: "b-conflict", outcome: "conflict", currentVersion: 2 },
      { batchId: "b-resolved", outcome: "conflict" },
    ]);
    assert.equal(pool.callsMatching(/UPDATE medicine_batches SET/).length, 1);
    assert.equal(pool.callsMatching(/INSERT INTO audit_events/).length, 1);
    assert.equal(pool.callsMatching(/^ROLLBACK$/).length, 0);

    // 反例：已完成盘点再写 → 409。
    pool.on(/SELECT id, status, started_at FROM stocktake_sessions/, { rows: [{ id: "session-done", status: "completed", started_at: "2026-12-22T00:00:00Z" }], rowCount: 1 });
    const closed = await app.inject({
      method: "POST",
      url: "/api/v1/families/stocktakes/session-done/items",
      ...authHeader(),
      payload: { items: [{ batchId: "b-saved", version: 1, outcome: "unchanged" }] },
    });
    assert.equal(closed.statusCode, 409);
    assert.equal(closed.json().error.code, "VERSION_CONFLICT");
    assert.equal(validateStocktakeItemsInput({ items: [{ batchId: "b-1", version: 1, outcome: "adjusted", quantity: 1.2345 }] }).ok, false);
  } finally {
    await app.close();
  }
});

test("M-12 idempotency: same key+payload yields one record; same key different payload 409", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.on(/INSERT INTO medicines/, { rows: [medicineRow({ id: "m-idem", name: "合成幂等药", version: 1 })], rowCount: 1 });
    pool.on(/INSERT INTO medicine_batches/, { rows: [batchRow({ id: "b-idem", medicine_id: "m-idem", version: 1 })], rowCount: 1 });
    const payload = { name: "合成幂等药", idempotencyKey: "g2-01-idem-key-0001", batches: [{ quantity: 1, unit: "box" }] };
    const first = await app.inject({ method: "POST", url: "/api/v1/medicines", ...authHeader(), payload });
    assert.equal(first.statusCode, 201, first.body);
    const receiptCalls = pool.callsMatching(/INSERT INTO medicine_create_receipts/);
    assert.equal(receiptCalls.length, 1);
    const storedHash = receiptCalls[0].params[3];
    const storedResponse = JSON.parse(receiptCalls[0].params[4]);
    assert.equal(storedHash, sha256hex(JSON.stringify(validateMedicineInput(payload).value)));
    pool.always(/SELECT payload_hash, response FROM medicine_create_receipts/, { rows: [{ payload_hash: storedHash, response: storedResponse }], rowCount: 1 });
    const retry = await app.inject({ method: "POST", url: "/api/v1/medicines", ...authHeader(), payload });
    assert.equal(retry.statusCode, 201, retry.body);
    assert.equal(retry.json().id, "m-idem");
    assert.equal(pool.callsMatching(/INSERT INTO medicines/).length, 1, "retry must not insert a second record");
    const changed = await app.inject({ method: "POST", url: "/api/v1/medicines", ...authHeader(), payload: { ...payload, name: "合成幂等药改名" } });
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.json().error.code, "VERSION_CONFLICT");
    assert.match(changed.json().error.message, /相同提交标识/);
    assert.equal(pool.callsMatching(/INSERT INTO medicines/).length, 1);
    const badKey = await app.inject({ method: "POST", url: "/api/v1/medicines", ...authHeader(), payload: { name: "药", idempotencyKey: "short" } });
    assert.equal(badKey.statusCode, 400);
  } finally {
    await app.close();
  }
});

test("M-13 unknown quantity is not misjudged low; zero exhausted; handled/expired excluded", () => {
  const now = new Date("2026-12-22T04:00:00Z");
  const threshold = { quantity: 5, unit: "box" };
  const b = (overrides) => ({ quantity: 1, unit: "box", confirmedUnitsPerPackage: null, managementExpiryDate: "2099-12-31", dispositionStatus: "active", ...overrides });
  assert.deepEqual(calculateStockStatus([b({ quantity: null })], threshold, now), { state: "unknown", quantity: null, unit: "box" });
  assert.deepEqual(calculateStockStatus([b({ quantity: 0 })], threshold, now), { state: "exhausted", quantity: 0, unit: "box" });
  assert.deepEqual(calculateStockStatus([b({ quantity: 5 })], threshold, now), { state: "low", quantity: 5, unit: "box" });
  assert.deepEqual(calculateStockStatus([b({ quantity: 6 })], threshold, now), { state: "ok", quantity: 6, unit: "box" });
  // 已处理/已过期批次不参与库存判断。
  assert.equal(calculateStockStatus([b({ quantity: 0, dispositionStatus: "handled" })], threshold, now).state, "unknown");
  assert.equal(calculateStockStatus([b({ quantity: 9, managementExpiryDate: "2020-01-01" })], threshold, now).state, "unknown");
});

test("M-14 stocktake snapshot selects active unarchived non-deleted batches only", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.on(/INSERT INTO stocktake_sessions/, { rows: [{ id: "session-new", status: "open", started_at: "2026-12-22T00:00:00Z" }], rowCount: 1 });
    const response = await app.inject({ method: "POST", url: "/api/v1/families/stocktakes", ...authHeader(), payload: {} });
    assert.equal(response.statusCode, 201, response.body);
    assert.equal(response.json().stocktake.id, "session-new");
    const insert = pool.callsMatching(/INSERT INTO stocktake_items/)[0];
    assert.ok(insert, "stocktake items snapshot query must run");
    assert.match(insert.sql, /b\.deleted_at IS NULL/);
    assert.match(insert.sql, /b\.disposition_status = 'active'/);
    assert.match(insert.sql, /m\.deleted_at IS NULL/);
    assert.match(insert.sql, /m\.is_archived = FALSE/);
  } finally {
    await app.close();
  }
});

test("M-15 archive is idempotent 204, default list excludes archived, missing 404", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.on(/UPDATE medicines SET is_archived/, { rows: [{ id: "m-1" }], rowCount: 1 });
    pool.on(/UPDATE medicines SET is_archived/, { rows: [], rowCount: 0 });
    pool.on(/UPDATE medicines SET is_archived/, { rows: [], rowCount: 0 });
    pool.on(/FROM medicines WHERE id/, { rows: [medicineRow({ id: "m-1", is_archived: true })], rowCount: 1 });
    pool.on(/FROM medicines WHERE id/, { rows: [], rowCount: 0 });
    pool.always(/FROM medicine_batches WHERE family_id/, { rows: [], rowCount: 0 });
    const first = await app.inject({ method: "DELETE", url: "/api/v1/medicines/m-1", ...authHeader() });
    assert.equal(first.statusCode, 204);
    const second = await app.inject({ method: "DELETE", url: "/api/v1/medicines/m-1", ...authHeader() });
    assert.equal(second.statusCode, 204);
    const missing = await app.inject({ method: "DELETE", url: "/api/v1/medicines/m-missing", ...authHeader() });
    assert.equal(missing.statusCode, 404);

    pool.on(/FROM medicines WHERE family_id/, { rows: [], rowCount: 0 });
    const list = await app.inject({ method: "GET", url: "/api/v1/medicines", ...authHeader() });
    assert.equal(list.statusCode, 200);
    assert.match(pool.callsMatching(/FROM medicines WHERE family_id/)[0].sql, /AND is_archived = FALSE/);
  } finally {
    await app.close();
  }
});

test("M-16 trash restore enforces 30 days and medicine-before-batch", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.on(/UPDATE medicines SET deleted_at = NULL/, { rows: [{ id: "m-1" }], rowCount: 1 });
    const ok = await app.inject({ method: "POST", url: "/api/v1/trash/medicine/m-1/restore", ...authHeader() });
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(ok.json(), { restored: true, type: "medicine", id: "m-1" });
    assert.match(pool.callsMatching(/UPDATE medicines SET deleted_at = NULL/)[0].sql, /interval '30 days'/);

    // 批次所属药品被移入回收站/未恢复 → 409，且不恢复批次。
    pool.on(/SELECT medicine_id, deleted_at FROM medicine_batches/, { rows: [{ medicine_id: "m-1", deleted_at: new Date().toISOString() }], rowCount: 1 });
    pool.on(/FROM medicines WHERE id[\s\S]*FOR UPDATE/, { rows: [], rowCount: 0 });
    const blocked = await app.inject({ method: "POST", url: "/api/v1/trash/batch/b-1/restore", ...authHeader() });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error.code, "VERSION_CONFLICT");
    assert.equal(blocked.json().error.message, "请先恢复所属药品");
    assert.equal(pool.callsMatching(/UPDATE medicine_batches SET deleted_at = NULL/).length, 0);

    // 超过 30 天：药品与批次均 404。
    pool.on(/UPDATE medicines SET deleted_at = NULL/, { rows: [], rowCount: 0 });
    const expiredMedicine = await app.inject({ method: "POST", url: "/api/v1/trash/medicine/m-old/restore", ...authHeader() });
    assert.equal(expiredMedicine.statusCode, 404);
    pool.on(/SELECT medicine_id, deleted_at FROM medicine_batches/, { rows: [{ medicine_id: "m-1", deleted_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }], rowCount: 1 });
    const expiredBatch = await app.inject({ method: "POST", url: "/api/v1/trash/batch/b-old/restore", ...authHeader() });
    assert.equal(expiredBatch.statusCode, 404);

    const trash = await app.inject({ method: "GET", url: "/api/v1/trash", ...authHeader() });
    assert.equal(trash.statusCode, 200);
    const trashSql = pool.callsMatching(/SELECT 'medicine'::text AS type/)[0].sql;
    assert.match(trashSql, /m\.deleted_at > now\(\) - interval '30 days'/);
    assert.match(trashSql, /b\.deleted_at > now\(\) - interval '30 days'/);
    assert.match(trashSql, /m\.deleted_at IS NULL/);
  } finally {
    await app.close();
  }
});

test("M-17 archive restore route is absent (NOT_FOUND) — P1-G05 gap", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    for (const path of ["/api/v1/medicines/m-1/unarchive", "/api/v1/medicines/m-1/restore"]) {
      const response = await app.inject({ method: "POST", url: path, ...authHeader(), payload: {} });
      assert.equal(response.statusCode, 404, `${path} should not exist`);
    }
    assert.equal(pool.callsMatching(/UPDATE medicines SET is_archived = FALSE/).length, 0);
  } finally {
    await app.close();
  }
});

test("M-18 export defaults exclude personal dosage/archived and include location from batches", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.always(/FROM medicines WHERE family_id/, { rows: [medicineRow({ id: "m-1" })], rowCount: 1 });
    pool.always(/FROM medicine_batches WHERE family_id/, { rows: [batchRow({ id: "b-1", medicine_id: "m-1", storage_location: "客厅药箱" })], rowCount: 1 });
    const snapshot = await app.inject({ method: "POST", url: "/api/v1/exports/snapshot", ...authHeader(), payload: {} });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    const body = snapshot.json();
    assert.deepEqual(body.options, OPTIONS);
    assert.equal(body.medicines[0].batches[0].storageLocation, "客厅药箱");
    assert.match(pool.callsMatching(/FROM medicines WHERE family_id/)[0].sql, /AND is_archived = FALSE/);
    assert.equal(pool.callsMatching(/FROM dosage_notes/).length, 0);
    assert.equal(pool.callsMatching(/REPEATABLE READ READ ONLY/).length, 1);

    const withoutLocation = await app.inject({ method: "POST", url: "/api/v1/exports/snapshot", ...authHeader(), payload: { includeStorageLocation: false } });
    assert.equal(withoutLocation.statusCode, 200, withoutLocation.body);
    assert.equal(withoutLocation.json().options.includeStorageLocation, false);
    assert.equal(withoutLocation.json().medicines[0].batches[0].storageLocation, null);
  } finally {
    await app.close();
  }
});

test("M-19 DEC-02: matched summaries require opt-in and unverified summaries stay hidden", async () => {
  const now = new Date("2026-12-22T04:00:00Z");
  const matched = summaryFor({
    medicine: { id: "m-matched", name: "样例甲", leaflet_review_status: "matched", leaflet_purpose_summary: "甲摘要标记" },
    batch: { id: "b-1", medicine_id: "m-matched", quantity: 1 },
    now,
  });
  const mdMatched = renderMarkdownExport([matched], OPTIONS, now);
  assert.doesNotMatch(mdMatched, /说明书摘要 资料匹配|甲摘要标记/);
  const optIn = { ...OPTIONS, includeMatched: true };
  const mdOptIn = renderMarkdownExport([matched], optIn, now);
  assert.match(mdOptIn, /说明书摘要 资料匹配/);
  assert.match(mdOptIn, /甲摘要标记/);
  const unverified = summaryFor({
    medicine: { id: "m-unverified", name: "样例乙", leaflet_review_status: "unverified", leaflet_purpose_summary: "乙摘要标记" },
    batch: { id: "b-2", medicine_id: "m-unverified", quantity: 1 },
    now,
  });
  for (const options of [OPTIONS, optIn]) {
    const md = renderMarkdownExport([unverified], options, now);
    assert.match(md, /说明书摘要：未核验/);
    assert.doesNotMatch(md, /乙摘要标记/);
  }

  // P1-G12：未知选项键未被拒绝（现状登记）。
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.always(/FROM medicines WHERE family_id/, { rows: [], rowCount: 0 });
    pool.always(/FROM medicine_batches WHERE family_id/, { rows: [], rowCount: 0 });
    const unknownKey = await app.inject({ method: "POST", url: "/api/v1/exports/markdown", ...authHeader(), payload: { onlyUserConfirmed: true } });
    assert.equal(unknownKey.statusCode, 200, "unknown option key is currently ignored, not rejected");
  } finally {
    await app.close();
  }
});

test("M-20 batch location is authoritative; medicine has no location field to override", () => {
  const now = new Date("2026-12-22T04:00:00Z");
  const batch = toBatchSummary(batchRow({ id: "b-1", medicine_id: "m-1", storage_location: "客厅药箱" }), now);
  const summary = toMedicineSummary(medicineRow({ id: "m-1", name: "位置药" }), [batch], now);
  assert.equal(summary.batches[0].storageLocation, "客厅药箱");
  assert.equal(Object.prototype.hasOwnProperty.call(summary, "storageLocation"), false, "medicine-level location field does not exist (P1-G01)");
  const parsed = validateMedicineInput({ name: "位置药", storageLocation: "卧室" });
  assert.equal(parsed.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, "storageLocation"), false);
  const md = renderMarkdownExport([summary], OPTIONS, now);
  assert.ok(md.includes("存放位置：客厅药箱"));
});

test("M-21 export snapshot: same options reuse; changed options 400; expired/unknown 404", async () => {
  const pool = createFakePool();
  const app = await loggedInApp(pool);
  try {
    pool.always(/FROM medicines WHERE family_id/, { rows: [medicineRow({ id: "m-1" })], rowCount: 1 });
    pool.always(/FROM medicine_batches WHERE family_id/, { rows: [batchRow({ id: "b-1", medicine_id: "m-1", quantity: 2, unit: "box" })], rowCount: 1 });
    const snapshot = await app.inject({ method: "POST", url: "/api/v1/exports/snapshot", ...authHeader(), payload: {} });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    const snap = snapshot.json();
    const readsBefore = pool.callsMatching(/FROM medicines WHERE family_id/).length;

    const csv = await app.inject({ method: "POST", url: "/api/v1/exports/csv", ...authHeader(), payload: { snapshotId: snap.snapshotId } });
    assert.equal(csv.statusCode, 200, csv.body);
    assert.ok(csv.json().content.startsWith("\ufeff"));
    assert.ok(csv.json().content.includes("药品"));
    assert.equal(csv.json().snapshotId, snap.snapshotId);
    const md = await app.inject({ method: "POST", url: "/api/v1/exports/markdown", ...authHeader(), payload: { snapshotId: snap.snapshotId } });
    assert.equal(md.statusCode, 200, md.body);
    assert.equal(md.json().generatedAt, snap.generatedAt);
    assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length, readsBefore, "snapshot reuse must not re-read inventory");

    const changed = await app.inject({ method: "POST", url: "/api/v1/exports/csv", ...authHeader(), payload: { snapshotId: snap.snapshotId, includeArchived: true } });
    assert.equal(changed.statusCode, 400);
    assert.equal(changed.json().error.code, "VALIDATION_ERROR");
    assert.match(changed.json().error.message, /选项已变化/);
    const unknown = await app.inject({ method: "POST", url: "/api/v1/exports/csv", ...authHeader(), payload: { snapshotId: "unknown-snapshot" } });
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.json().error.code, "NOT_FOUND");
  } finally {
    await app.close();
  }
});

test("M-22 export timestamp is UTC ISO with Z (P1-G07 gap, product timezone undecided)", () => {
  const now = new Date("2026-12-22T16:30:00Z");
  const md = renderMarkdownExport([], OPTIONS, now);
  assert.ok(md.includes("导出时间：2026-12-22T16:30:00.000Z"), "current implementation emits UTC");
  assert.equal(md.includes("+08:00"), false);
  assert.equal(md.includes("2026-12-23"), false, "Shanghai date would be 2026-12-23 00:30; not used");
});

test("M-08/M-02 cross-check: effective management expiry derives from package month and opened limit", () => {
  assert.deepEqual(
    calculateEffectiveExpiryDate({ value: "2026-12", precision: "month" }, null),
    { date: "2026-12-31", source: "package" },
  );
  assert.deepEqual(
    calculateEffectiveExpiryDate({ value: "2027-06-30", precision: "day" }, "2026-12-20"),
    { date: "2026-12-20", source: "opened" },
  );
});
