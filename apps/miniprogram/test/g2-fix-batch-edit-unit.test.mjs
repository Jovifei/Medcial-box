// MEDBOX-20261223-01 / F-G201-01：批次编辑的数量校验必须按“数量单位”(unitIndex)
// 而不是换算单位(conversionUnitIndex)判断 ml 小数 / 计件整数。
import assert from "node:assert/strict";
import test from "node:test";
import { loadPage, makePageContext } from "./runtime.mjs";

function batchPage(overrides = {}) {
  const { definition } = loadPage("pages/batch-edit/batch-edit.ts", {
    modules: {
      "../../services/api": { api: {}, ApiError: class ApiError extends Error {} },
      "../../services/auth": { ensureLoggedIn: async () => {} },
    },
  });
  return makePageContext(definition, {
    data: { ...structuredClone(definition.data), ...overrides },
  });
}

// UNIT_VALUES = [tablet, capsule, sachet, bottle, box, blister, ml, other, tube]
const TABLET = 0;
const BOTTLE = 3;
const ML = 6;

test("F-G201-01: ml quantity allows up to 3 decimals even when conversion unit is tablet", () => {
  const page = batchPage({
    quantity: "12.5",
    unitIndex: ML,
    conversionUnitIndex: TABLET,
    confirmedUnits: "100",
  });
  const { payload, error } = page.buildPayload();
  assert.equal(error, null);
  assert.equal(payload.unit, "ml");
  assert.equal(payload.quantity, 12.5);
  assert.equal(payload.conversionUnit, "tablet");
  assert.equal(payload.confirmedUnitsPerPackage, 100);
});

test("F-G201-01: ml quantity rejects more than 3 decimal places", () => {
  const page = batchPage({
    quantity: "0.1255",
    unitIndex: ML,
    conversionUnitIndex: TABLET,
  });
  const { payload, error } = page.buildPayload();
  assert.equal(payload, null);
  assert.match(error, /最多 3 位小数/);
});

test("F-G201-01: counted quantity rejects decimals even when conversion unit is ml", () => {
  const page = batchPage({
    quantity: "1.5",
    unitIndex: BOTTLE,
    conversionUnitIndex: ML,
    confirmedUnits: "100",
  });
  const { payload, error } = page.buildPayload();
  assert.equal(payload, null);
  assert.match(error, /整数/);
});

test("F-G201-01: counted integer quantity passes with ml conversion unit", () => {
  const page = batchPage({
    quantity: "3",
    unitIndex: BOTTLE,
    conversionUnitIndex: ML,
    confirmedUnits: "12.5",
  });
  const { payload, error } = page.buildPayload();
  assert.equal(error, null);
  assert.equal(payload.unit, "bottle");
  assert.equal(payload.quantity, 3);
  assert.equal(payload.conversionUnit, "ml");
  assert.equal(payload.confirmedUnitsPerPackage, 12.5);
});
