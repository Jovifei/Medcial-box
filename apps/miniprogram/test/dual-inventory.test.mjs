import test from "node:test";
import assert from "node:assert/strict";
import { loadPage, makePageContext } from "./runtime.mjs";

class ApiError extends Error {
  constructor(code, statusCode) { super(code); this.code = code; this.statusCode = statusCode; }
}

const batch = (id, place, quantity, state, unit = "box") => ({
  id, storageLocation: place, quantity, unit, version: 3, dispositionStatus: "active",
  expiry: {precision: "day", value: "2028-09-15"}, expiryState: {state},
  openedState: "unopened", lotNumber: null, confirmedUnitsPerPackage: null,
});
const medicine = {
  id: "multi", name: "合成药品", activeIngredients: ["合成成分"], specification: null,
  manufacturer: null, purposeCategory: null, leaflet: {reviewStatus: "unverified", purposeSummary: null},
  stockStatus: {state: "low"}, batches: [
    batch("q1", " 卧室 ", 0, "expired"), batch("q2", "客厅", null, "expiring_soon"),
    batch("q3", "客厅", 0.1, "ok", "ml"), batch("q4", "客厅", 0.2, "ok", "ml"),
    {...batch("old", "旧柜", 99, "expired"), dispositionStatus: "handled"},
  ],
};
const event = dataset => ({currentTarget:{dataset}});
function mount(name, overrides = {}, wx = {}) {
  const api = {
    getCurrentFamily: async () => ({family:{name:"合成测试"}}),
    listMedicines: async () => ({medicines:[medicine, {...medicine, id:"removed", isArchived:true}]}),
    getMedicine: async () => medicine,
    getCurrentStocktake: async () => ({stocktake:{id:"s", status:"open", items:[{result:"saved"}, {result:"conflict"}, {result:"pending"}]}}),
    getPendingNotifications: async () => ({items:[{id:"r", medicineId:"multi",type:"expired",message:"保留批次提示", batchId:"q1",action:"edit_batch"}]}),
    ...overrides,
  };
  const {definition} = loadPage("pages/" + name + "/" + name + ".ts", { modules:{
    "../../services/api": {api, ApiError, readToken: () => "synthetic"},
    "../../services/auth": {ensureLoggedIn: async () => {}},
  }, wx });
  return makePageContext(definition);
}

test("cabinet: group trimmed places, separate unknown and zero, and keep expansion on return", async () => {
  const calls = [];
  const home = mount("index", {}, {navigateTo: opts => calls.push(opts.url)});
  await home.refresh();
  assert.equal(home.data.filtersVisible, false);
  home.onToggleFilters();
  home.onOpenFilterPanel(event({panel:"purpose"}));
  home.onToggleFilters();
  assert.equal(home.data.filterPanel, "");
  const search = value => home.onSearchInput({detail:{value}});
  search("旧柜");
  assert.equal(home.data.items.length, 0);
  assert.ok(home.data.riskCounts.every(item => item.count === 0));
  search("合成成分");
  assert.equal(home.data.items.length, 1);
  search("卧室");
  home.onToggleLocations(event({id:"multi"}));
  const row = home.data.items[0];
  assert.equal(row.locationAction,"共 2 处");
  assert.equal(row.displayQuantity,"此处 0盒");
  assert.deepEqual(Array.from(row.locations, v => [v.place, v.quantity]),[["卧室","0盒"],["客厅","0.3毫升 + 数量未知"]]);
  assert.equal(row.expanded,true);
  assert.equal(calls.length,0);
  home.onTapMedicine(event({id:"multi"}));
  assert.deepEqual(calls,["/pages/medicine-detail/medicine-detail?id=multi"]);
  await home.refresh();
  assert.equal(home.data.keyword,"卧室");
  assert.equal(home.data.items[0].expanded,true);
  home.onToggleLocations(event({id:"multi"}));
  assert.equal(home.data.items[0].expanded,false);
});

test("risk counts agree on both pages with partial reminders and the first-release 403", async () => {
  for (const blocked of [false,true]) {
    const api = blocked ? {getPendingNotifications: async () => { throw new ApiError("FORBIDDEN",403); }} : {};
    const home = mount("index",api);
    const pending = mount("pending",api);
    await home.refresh();
    await pending.refresh();
    assert.equal(home.data.attentionMedicineCount,1);
    assert.equal(pending.data.medicineCount,1);
    assert.equal(pending.data.attentionItems.length,4);
    assert.equal(pending.data.saved,1);
    assert.equal(pending.data.total,3);
    assert.equal(pending.data.progress,33);
    for (const page of [home,pending]) assert.deepEqual(Array.from(page.data.riskCounts, r => r.count),[1,1,1,1]);
    if (!blocked) assert.equal(pending.data.attentionItems[0].message,"保留批次提示");
    for (const kind of ["expired","expiry_due","low_stock","needs_check"]) {
      home.onSelectFilter(event({kind}));
      pending.onRisk(event({kind}));
      assert.equal(home.data.items.length,1);
      assert.equal(pending.data.attentionItems.length,1);
      assert.equal(pending.data.attentionItems[0].type,kind);
      home.onSelectFilter(event({kind}));
      pending.onRisk(event({kind}));
      assert.equal(home.data.filterKind,"all");
      assert.equal(pending.data.attentionItems.length,4);
    }
  }
});

test("pending does not substitute local data for revoked inventory or an unrelated server error", async () => {
  for (const api of [
    {listMedicines: async () => { throw new ApiError("FORBIDDEN",403); }},
    {getPendingNotifications: async () => { throw new ApiError("UNAVAILABLE",503); }},
  ]) {
    const page = mount("pending",api);
    page.setData({medicineCount:9, saved:4, selectedRisk:"expired", attentionItems:[{id:"old"}]});
    await page.refresh();
    assert.ok(page.data.errorMessage);
    assert.equal(page.data.medicineCount,0);
    assert.equal(page.data.attentionItems.length,0);
    assert.equal(page.data.saved,0);
  }
});

test("detail: current totals, selected batch and cancelled live quantity preview", () => {
  const calls = [];
  const detail = mount("medicine-detail",{updateBatchQuantity: () => calls.push("write")},{navigateTo: o => calls.push(o.url)});
  detail.setData({medicineId:"multi"});
  detail.displayedMedicineId = "multi";
  detail.displayedIdentity = {token:"synthetic-page-session",generation:1};
  detail.applyData(medicine,[]);
  assert.equal(detail.data.summaryLocations,"2 处");
  assert.equal(detail.data.summaryBatches,4);
  assert.equal(detail.data.summaryQuantity,"0盒 + 0.3毫升 + 数量未知");
  detail.onAdjustQuantity(event({id:"q2"}));
  detail.onQuantityPanelInput({detail:{value:"5"}});
  assert.equal(detail.data.quantityPreview,"原值 数量未知 → 新值 5盒");
  detail.onCancelQuantityPanel();
  assert.equal(detail.data.quantityPanelId,"");
  assert.deepEqual(calls,[]);
  detail.onTapEditBatch(event({id:"q1"}));
  assert.deepEqual(calls,["/pages/batch-edit/batch-edit?medicineId=multi&batchId=q1"]);
});

test("batch: original value stays fixed, unit and validation follow edits, save once with version", async () => {
  const writes=[];
  const form=mount("batch-edit",{updateBatch:async (...args) => writes.push(args)}, {showModal:o => o.success({confirm:true})});
  form.setData({isEdit:true,medicineId:"multi",batchId:"q1"});
  await form.loadBatch("multi","q1");
  assert.equal(form.data.originalQuantity,"0盒");
  form.onFieldInput({...event({field:"quantity"}),detail:{value:"0.5"}});
  assert.equal(form.data.nextQuantity,"格式有误");
  await form.onSubmit();
  assert.equal(writes.length,0);
  form.onUnitChange({detail:{value:6}});
  assert.equal(form.data.nextQuantity,"0.5毫升");
  form.onUnknownChange({detail:{value:true}});
  assert.equal(form.data.nextQuantity,"数量未知");
  form.onUnknownChange({detail:{value:false}});
  assert.equal(form.data.originalQuantity,"0盒");
  await form.onSubmit();
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].slice(0,2),["multi","q1"]);
  assert.equal(writes[0][2].version,3);
  assert.equal(writes[0][2].quantity,0.5);
  assert.equal(writes[0][2].unit,"ml");
});

test("location search scopes date, risk and filter counts but shows the other expired place", async () => {
  const old = {...batch("old","卧室",1,"expired"),managementExpiryDate:"2026-01-01"};
  const good = {...batch("new","客厅",6,"ok"),managementExpiryDate:"2028-12-01"};
  const multi = {...medicine, stockStatus:{state:"ok"},batches:[good,old]};
  const home = mount("index", {listMedicines:async()=>({medicines:[multi]}),getPendingNotifications:async()=>({items:[]})});
  await home.refresh();
  const combined = home.data.items[0];
  assert.equal(combined.displayPlace,"客厅 / 卧室");
  assert.equal(combined.displayQuantity,"共 7盒");
  assert.equal(combined.expiryDate,"2026-01-01");
  assert.equal(combined.expiryPlace,"卧室");
  home.onSearchInput({detail:{value:"客厅"}});
  home.onToggleLocations(event({id:"multi"}));
  const row=home.data.items[0];
  assert.equal(row.expiryDate,"2028-12-01");
  assert.equal(row.displayQuantity,"此处 6盒");
  assert.equal(row.displayPlace,"客厅");
  assert.equal(row.expiryPlace,"");
  assert.equal(row.attentionLabel,"");
  assert.match(row.otherExpiry,/卧室.*过期/);
  assert.equal(row.locations[0].place,"客厅");
  assert.match(row.locations[1].lines[0].text,/1盒.*已过期/);
  assert.equal(row.locations[1].lines[0].date,"2026-01-01");
  assert.equal(home.data.riskCounts[0].count,0);
  assert.equal(home.data.expiringCount + home.data.expiredCount,0);
  home.onSelectFilter(event({kind:"expired"}));
  assert.equal(home.data.items.length,0);
  home.onSearchInput({detail:{value:"卧室"}});
  assert.equal(home.data.items[0].displayQuantity,"此处 1盒");
  assert.equal(home.data.expiredCount,1);
  home.onSelectFilter(event({kind:"expired"}));
  home.onSearchInput({detail:{value:"不存在"}});
  assert.equal(home.data.missingInfoCount,0);
  assert.equal(home.data.lowStockCount,0);
});

test("same place separates expiry by batch and does not borrow a date for an unknown batch", async () => {
  const first={...batch("a","卧室",2,"expired"), managementExpiryDate:"2026-01-01"};
  const second={...batch("b","卧室",4,"ok"), managementExpiryDate:"2028-12-01"};
  const other={...batch("c","玄关",1,"unknown"),managementExpiryDate:null};
  const item={...medicine,expiryState:{state:"expired",label:"已过期"},batches:[first,second,other]};
  const home=mount("index",{listMedicines:async()=>({medicines:[item]})});
  await home.refresh();
  home.onSearchInput({detail:{value:"卧室"}});
  const row=home.data.items[0];
  assert.equal(row.displayQuantity,"此处 6盒");
  assert.equal(row.displayPlace,"卧室");
  assert.equal(row.expiryPlace,"");
  assert.match(row.locations[0].lines[0].text,/2盒.*已过期/);
  assert.equal(row.locations[0].lines[0].date,"2026-01-01");
  assert.equal(row.locations[0].lines[1].text,"4盒");
  assert.equal(row.locations[0].lines[1].date,"2028-12-01");
  assert.equal(row.locations[1].lines[0].date,"");
  assert.match(row.locations[1].lines[0].text,/有效期未知/);
  home.onSearchInput({detail:{value:"玄关"}});
  assert.equal(home.data.items[0].expiryText,"有效期未知");
  assert.equal(home.data.items[0].expiryDate,"");
});

test("location dates keep package month and opened precedence on their own batch", async () => {
  const month = { ...batch("month", "书房长位置名抽屉", 2, "ok"),
    expiry: { precision: "month", value: "2028-02" },
    managementExpiryDate: "2028-02-29", managementExpirySource: "package" };
  const opened = { ...batch("opened", "书房长位置名抽屉", 1, "expired"),
    managementExpiryDate: "2026-01-20", managementExpirySource: "opened" };
  const item = { ...medicine, batches: [month, opened, batch("third", "门口", 2, "ok")] };
  const home = mount("index", { listMedicines: async () => ({ medicines: [item] }) });
  await home.refresh();
  home.onToggleLocations(event({ id: "multi" }));
  const [a, b] = home.data.items[0].locations[0].lines;
  assert.equal(a.id, "month");
  assert.equal(a.date, "2028-02");
  assert.equal(a.suffix, "（按包装月份）");
  assert.equal(b.id, "opened");
  assert.equal(b.date, "2026-01-20");
  assert.equal(b.suffix, "（开封期优先）");
  assert.match(b.text, /已过期/);
});

test("multi-place total includes the unlabelled stock and identifies its earlier date", async () => {
  const old = { ...batch("old", null, 1, "expired"), managementExpiryDate: "2026-01-01" };
  const good = { ...batch("new", "客厅", 6, "ok"), managementExpiryDate: "2028-12-01" };
  const multi = { ...medicine, batches: [good, old] };
  const home = mount("index", { listMedicines: async () => ({ medicines: [multi] }),
    getPendingNotifications: async () => ({ items: [] }) });
  await home.refresh();
  const row = home.data.items[0];
  assert.equal(row.displayPlace, "客厅 / 位置未填");
  assert.equal(row.expiryPlace, "位置未填");
  assert.equal(row.displayQuantity, "共 7盒");
});

test("attention filter counts distinct medicines, survives refresh and uses a numeric local timestamp", async () => {
  const other = { ...medicine, id: "other", stockStatus: { state: "ok" }, batches: [batch("b", "柜", null, "ok")] };
  let reminders = [1, 2].map(n => ({ id: "r" + n, medicineId: "multi", batchId: "b" + n, type: "expired" }));
  const page = mount("pending", {
    listMedicines: async () => ({ medicines: [medicine, other] }),
    getPendingNotifications: async () => ({ items: reminders }),
  });
  await page.refresh();
  assert.equal(page.data.medicineCount, 2);
  page.onRisk(event({ kind: "expired" }));
  assert.equal(page.data.attentionItems.length, 2);
  assert.equal(page.data.selectedCount, 1);
  reminders = [...reminders, { id: "r3", medicineId: "other", type: "expired" }];
  await page.refresh();
  assert.equal(page.data.selectedCount, 2);
  assert.match(page.data.lastUpdated, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  page.onRisk(event({ kind: "expired" }));
  assert.equal(page.data.selectedRisk, "");
  assert.equal(page.data.medicineCount, 2);
});

test("stocktake progress counts only saved rows and clears on a scope change", () => {
  const page = mount("stocktake");
  const items = ["saved","conflict","not_found","pending"].map((result, index) => ({
    ...batch("b"+index, "卧室", 1, "ok"), medicineId:"m", medicineName:"合成药品", batchId:"b"+index, result,
  }));
  page.applySession({id:"s",status:"open",items});
  const read = () => [page.data.saved,page.data.total,page.data.progress];
  assert.deepEqual(read(), [1,4,25]);
  page.applySession({id:"s",status:"open",items:items.slice(0,3)});
  assert.deepEqual(read(), [1,3,33]);
  page.applySession(null);
  assert.deepEqual(read(), [0,0,0]);
});

test("stocktake shows local start time and toggling the guide preserves the session", () => {
  const page = mount("stocktake");
  const startedAt = new Date(2026, 9, 1, 8, 5).toISOString();
  const session = {id: "s", status: "open", items: [], startedAt};
  page.applySession(session);
  assert.equal(page.data.startedLabel, "2026-10-01 08:05");
  assert.equal(page.data.guideOpen, false);
  page.onToggleGuide();
  assert.equal(page.data.guideOpen, true);
  assert.equal(page.data.stocktake.startedAt, startedAt);
  page.onToggleGuide();
  assert.equal(page.data.guideOpen, false);
  page.applySession({ ...session, startedAt: "invalid" });
  assert.equal(page.data.startedLabel, "");
  page.applySession(session);
  page.applySession(null);
  assert.equal(page.data.startedLabel, "");
});
