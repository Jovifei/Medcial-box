// G2-01 跨端语义（微信小程序端）：日期精度/日历校验、数量与换算校验、单位文案、导出默认值。
import assert from "node:assert/strict";
import test from "node:test";
import { loadPage, loadService, makePageContext } from "./runtime.mjs";

const validation = loadService("services/input-validation.ts", {});
const units = loadService("services/quantity-units.ts", { modules: { "./input-validation": validation } });

test("M-01/M-03/M-04 date precision: real calendar only, month stays month, no invented day", () => {
  assert.equal(validation.isValidExpiryValue("2026-12", "month"), true);
  assert.equal(validation.isValidExpiryValue("2026-12-31", "month"), false);
  assert.equal(validation.isValidExpiryValue("2026-13", "month"), false);
  assert.equal(validation.isValidExpiryValue("2028-02-29", "day"), true);
  assert.equal(validation.isValidExpiryValue("2027-02-29", "day"), false);
  assert.equal(validation.isValidExpiryValue("2026-02-30", "day"), false);
  assert.equal(validation.isValidExpiryValue("见药盒底部", "unknown"), false, "unknown precision stores empty only");
  assert.equal(validation.isValidExpiryValue("", "unknown"), true);
  // 精度切换不伪造日期：日→月截断；月→日清空而不是补 -01。
  assert.equal(validation.expiryValueForPrecision("2027-04-21", "month"), "2027-04");
  assert.equal(validation.expiryValueForPrecision("2027-04", "day"), "");
  assert.equal(validation.expiryValueForPrecision("2027-04-21", "unknown"), "");
});

test("M-06/M-07/M-08 quantity and conversion parsing rules match API", () => {
  for (const unit of ["tablet", "capsule", "sachet", "bottle", "tube", "box", "blister", "other"]) {
    assert.equal(validation.parseQuantityByUnit("2", unit), 2, unit);
    assert.equal(validation.parseQuantityByUnit("2.5", unit), null, `${unit} rejects decimals`);
    assert.equal(validation.parseQuantityByUnit("-1", unit), null, `${unit} rejects negative`);
  }
  assert.equal(validation.parseQuantityByUnit("0", "tablet"), 0);
  assert.equal(validation.parseQuantityByUnit("12abc", "tablet"), null);
  assert.equal(validation.parseQuantityByUnit("12.5", "ml"), 12.5);
  assert.equal(validation.parseQuantityByUnit("0.125", "ml"), 0.125);
  assert.equal(validation.parseQuantityByUnit("0.1255", "ml"), null);
  assert.equal(validation.parseQuantityByUnit("-0.5", "ml"), null);
  assert.equal(validation.parseConfirmedUnitsByUnit("12.5", "ml"), 12.5);
  assert.equal(validation.parseConfirmedUnitsByUnit("12.5", "tablet"), null);
  assert.equal(validation.parseConfirmedUnitsByUnit("0", "tablet"), null);
  assert.equal(validation.unitAllowsDecimals("ml"), true);
  assert.equal(validation.unitAllowsDecimals("box"), false);
});

test("M-05/M-07 unit labels: ml/blister/other shared labels; unknown enum is not silently mapped", () => {
  assert.equal(units.quantityUnitShort("ml"), "毫升");
  assert.equal(units.quantityUnitShort("blister"), "板");
  assert.equal(units.quantityUnitShort("other"), "份");
  assert.equal(units.quantityUnitShort("carton"), "单位待核对");
  assert.equal(units.quantityUnitShort(undefined), "单位待核对");
});

test("M-18 export page defaults: personal dosage/archived off, storage location on; no matched option (P1-G10)", () => {
  const { definition } = loadPage("pages/export-preview/export-preview.ts", {
    modules: {
      "../../services/auth": { ensureLoggedIn: async () => {} },
      "../../services/api": { api: {}, ApiError: class extends Error {} },
    },
  });
  const page = makePageContext(definition);
  assert.equal(page.data.includePersonalDosage, false);
  assert.equal(page.data.includeArchived, false);
  assert.equal(page.data.includeStorageLocation, true);
  assert.equal(Object.prototype.hasOwnProperty.call(page.data, "includeMatched"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(page.data, "reviewStatus"), false);
});
