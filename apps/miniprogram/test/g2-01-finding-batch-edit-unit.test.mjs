// FINDING G2-01-F01：微信批次编辑 buildPayload 的数量校验读取 conversionUnitIndex，
// 而非实际单位 unitIndex（batch-edit.ts:328）。期望与 API/Flutter/medicine-edit 一致：
// ml 允许 ≤3 位小数、计件单位必须整数。这里断言正确期望，当前实现会失败。
import assert from "node:assert/strict";
import test from "node:test";
import { loadPage, makePageContext } from "./runtime.mjs";

function batchEditPage() {
  const { definition } = loadPage("pages/batch-edit/batch-edit.ts", {
    modules: {
      "../../services/auth": { ensureLoggedIn: async () => {} },
      "../../services/api": { api: {}, ApiError: class extends Error {} },
    },
  });
  const page = makePageContext(definition);
  page.data.precisionIndex = 2; // unknown expiry so only quantity validation is exercised
  return page;
}

test("M-07 F-G201-F01: 微信批次编辑按实际单位 ml 接受 12.5", () => {
  const page = batchEditPage();
  page.data.unitIndex = 6; // UNIT_VALUES: ml
  page.data.conversionUnitIndex = 0; // default tablet (unrelated to quantity unit)
  page.data.quantity = "12.5";
  const built = page.buildPayload();
  assert.equal(built.error, null, `unexpected error: ${built.error}`);
  assert.ok(built.payload);
  assert.equal(built.payload.quantity, 12.5);
  assert.equal(built.payload.unit, "ml");
});

test("M-06 F-G201-F01: 微信批次编辑按实际计件单位 bottle 拒绝 1.5", () => {
  const page = batchEditPage();
  page.data.unitIndex = 3; // UNIT_VALUES: bottle (count unit)
  page.data.conversionUnitIndex = 6; // ml conversion target currently switches validation branch
  page.data.quantity = "1.5";
  const built = page.buildPayload();
  assert.equal(built.payload, null, "count unit bottle must reject decimal quantity");
  assert.match(built.error, /整数/);
});
