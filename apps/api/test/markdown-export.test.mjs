// G2-03 专项：Markdown 导出纯函数测试。
// 覆盖 P2-M01–M08、P2-M12–M18、P2-D01–D03、P2-D05–D07 与固定 now/输入的金样。
import assert from "node:assert/strict";
import test from "node:test";
import {
  escapeMarkdownText,
  partitionMedicine,
  renderMarkdownExport,
} from "../dist/services/markdown-export.js";

const NOW = new Date("2026-12-15T08:00:00.000Z");
const DEFAULT_OPTIONS = {
  includePersonalDosage: false,
  includeArchived: false,
  includeStorageLocation: true,
  includeMatched: false,
};

function batch(overrides = {}) {
  return {
    id: "batch-1",
    lotNumber: "LOT-2026-01",
    expiry: { value: "2099-12-31", precision: "day" },
    expiryState: { state: "ok", label: "有效期至 2099-12-31" },
    quantity: 2,
    unit: "box",
    confirmedUnitsPerPackage: null,
    conversionUnit: null,
    storageLocation: "客厅药箱",
    dispositionStatus: "active",
    openedState: "unknown",
    openedAt: null,
    afterOpeningLimit: null,
    openedExpiryDate: null,
    managementExpiryDate: null,
    managementExpirySource: null,
    managementExpiryState: null,
    version: 1,
    ...overrides,
  };
}

function leaflet(overrides = {}) {
  return {
    purposeSummary: "用于缓解轻至中度疼痛。",
    packageUsageSummary: "口服，成人一次1粒。",
    contraindicationsSummary: "对本品过敏者禁用。",
    precautionsSummary: "不得超量服用。",
    source: "包装内说明书",
    reviewStatus: "user_confirmed",
    ...overrides,
  };
}

function medicine(overrides = {}) {
  return {
    id: "medicine-1",
    name: "布洛芬缓释胶囊",
    specification: "0.3g*20粒",
    manufacturer: "示例药业",
    approvalNumber: "国药准字H20000000",
    barcodeValue: null,
    activeIngredients: ["布洛芬"],
    purposeCategory: "解热镇痛",
    leaflet: leaflet(),
    batches: [batch()],
    isArchived: false,
    version: 1,
    ...overrides,
  };
}

function render(medicines, options = {}, now = NOW) {
  return renderMarkdownExport(
    medicines,
    { ...DEFAULT_OPTIONS, ...options },
    now,
  );
}

function lineContaining(markdown, needle) {
  const line = markdown.split("\n").find((candidate) => candidate.includes(needle));
  assert.ok(line, `expected a line containing ${JSON.stringify(needle)}`);
  return line;
}

test("escapeMarkdownText neutralizes Markdown syntax and flattens CRLF/LF/bare CR", () => {
  for (const character of ["]", "`", "|", "*", "_", "#", ">", "["]) {
    assert.equal(escapeMarkdownText(character), `\\${character}`);
  }
  assert.equal(escapeMarkdownText("\\"), "\\\\");
  assert.equal(escapeMarkdownText("a\r\nb"), "a b");
  assert.equal(escapeMarkdownText("a\nb"), "a b");
  assert.equal(escapeMarkdownText("a\rb"), "a b");
  assert.equal(escapeMarkdownText("a\u2028b"), "a b");
  assert.equal(escapeMarkdownText("a\u2029b"), "a b");
  assert.equal(escapeMarkdownText("  保留内容  "), "保留内容");
});

test("P2-M01 unknown expiry text is preserved readable", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "见药盒底部", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 见药盒底部（日期未记录，有效期未知）"));
});

test("P2-M02 LF and CRLF in unknown expiry become a single space", () => {
  const lf = render([
    medicine({
      batches: [batch({ expiry: { value: "第一行\n第二行", precision: "unknown" } })],
    }),
  ]);
  assert.ok(lf.includes("有效期 第一行 第二行（日期未记录，有效期未知）"));
  assert.equal(lf.includes("第一行\n第二行"), false);

  const crlf = render([
    medicine({
      batches: [batch({ expiry: { value: "第一行\r\n第二行", precision: "unknown" } })],
    }),
  ]);
  assert.ok(crlf.includes("有效期 第一行 第二行（日期未记录，有效期未知）"));
  assert.equal(crlf.includes("\r"), false);
});

test("P2-M03 heading marker in unknown expiry is escaped", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "# 伪造标题", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 \\# 伪造标题（日期未记录，有效期未知）"));
  assert.equal(markdown.split("\n").some((line) => line.startsWith("# 伪造标题")), false);
});

test("P2-M04 table pipe in unknown expiry is escaped", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "药|规格", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 药\\|规格（日期未记录，有效期未知）"));
  assert.equal(markdown.includes("药|规格"), false);
});

test("P2-M05 emphasis markers in unknown expiry are escaped", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "**加粗**", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 \\*\\*加粗\\*\\*（日期未记录，有效期未知）"));
  assert.equal(markdown.includes("**加粗**"), false);
  assert.equal(markdown.includes("**"), false);
});

test("P2-M06 backticks in unknown expiry are escaped", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "`反引号`", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 \\`反引号\\`（日期未记录，有效期未知）"));
});

test("P2-M07 backslashes in unknown expiry are doubled", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "C:\\药盒", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 C:\\\\药盒（日期未记录，有效期未知）"));
});

test("P2-M08 bare CR in unknown expiry becomes a space with no carriage return in output", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "A\rB", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 A B（日期未记录，有效期未知）"));
  assert.equal(markdown.includes("\r"), false);
});

test("P2-M08 combined hostile unknown expiry stays on one readable escaped line", () => {
  const raw = "第一行\n# 伪造标题|**加粗**`反引号`C:\\药盒\r尾部";
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: raw, precision: "unknown" } })],
    }),
  ]);
  const line = lineContaining(markdown, "有效期 第一行");
  assert.equal(
    line,
    "  - 批次号 LOT-2026-01：2 盒；有效期 第一行 \\# 伪造标题\\|\\*\\*加粗\\*\\*\\`反引号\\`C:\\\\药盒 尾部（日期未记录，有效期未知）；开封未记录；管理截止待补充；存放位置：客厅药箱",
  );
  assert.equal(markdown.includes("第一行\n# 伪造标题"), false);
  assert.equal(markdown.includes("\r"), false);
  assert.equal(markdown.includes("伪造标题|"), false);
});

test("P2-M12 month precision keeps YYYY-MM without inventing a day", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "2026-12", precision: "month" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 2026-12（仅到月，本月到期（2026-12））"));
  assert.equal(markdown.includes("2026-12-31"), false);
});

test("P2-M13 day precision keeps YYYY-MM-DD", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "2026-12-13", precision: "day" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 2026-12-13（到日，已过期（2026-12-13））"));
});

test("P2-M14 impossible calendar text stays unknown and never fabricates a date", () => {
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: "2026-02-30", precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes("有效期 2026-02-30（日期未记录，有效期未知）"));
  assert.equal(markdown.includes("2026-03-02"), false);
  assert.equal(markdown.includes("2026-02-28"), false);
});

test("P2-M15 Chinese text and emoji survive UTF-8 round trip without BOM", () => {
  const raw = "见药盒底部🌿有效期以药师标注为准（共十二个月）";
  const markdown = render([
    medicine({
      batches: [batch({ expiry: { value: raw, precision: "unknown" } })],
    }),
  ]);
  assert.ok(markdown.includes(raw));
  assert.equal(Buffer.from(markdown, "utf8").toString("utf8"), markdown);
  assert.equal(markdown.startsWith("\ufeff"), false);
});

test("P2-M16 medicine name and specification keep escaping", () => {
  const markdown = render([
    medicine({ name: "布|洛*芬#药", specification: "0.3g*20粒" }),
  ]);
  assert.ok(markdown.includes("### 布\\|洛\\*芬\\#药（0.3g\\*20粒）"));
  assert.equal(markdown.includes("布|洛"), false);
});

test("P2-M17 leaflet source escapes newline and table pipe", () => {
  const markdown = render([
    medicine({ leaflet: leaflet({ source: "包装\n说明|书" }) }),
  ]);
  assert.ok(markdown.includes("（来源：包装 说明\\|书）"));
  assert.equal(markdown.includes("包装\n说明"), false);
});

test("P2-M18 dosage note content escapes newline, pipe and backticks", () => {
  const markdown = render(
    [
      medicine({
        dosageNotes: [
          { userId: "user-1", isMine: true, content: "每日两次|饭后\n服用" },
          { userId: "user-2", isMine: false, content: "睡前`1片`" },
        ],
      }),
    ],
    { includePersonalDosage: true },
  );
  assert.ok(markdown.includes("- 本人：每日两次\\|饭后 服用"));
  assert.ok(markdown.includes("- 家庭成员：睡前\\`1片\\`"));
  assert.equal(markdown.includes("每日两次|饭后"), false);
});

test("P2-D01/D02 default exports only user_confirmed; matched needs includeMatched=true; unverified never renders summaries", () => {
  const confirmed = medicine({
    id: "m-confirmed",
    name: "已核对药",
    leaflet: leaflet({
      purposeSummary: "已核对用途摘要",
      reviewStatus: "user_confirmed",
    }),
  });
  const matched = medicine({
    id: "m-matched",
    name: "候选药",
    leaflet: leaflet({
      purposeSummary: "匹配用途摘要",
      reviewStatus: "matched",
    }),
  });
  const unverified = medicine({
    id: "m-unverified",
    name: "未核验药",
    leaflet: leaflet({
      purposeSummary: "未核验用途摘要",
      reviewStatus: "unverified",
    }),
  });

  const byDefault = render([confirmed, matched, unverified]);
  assert.ok(byDefault.includes("- 说明书摘要 本人已核对（来源：包装内说明书）："));
  assert.ok(byDefault.includes("已核对用途摘要"));
  assert.ok(byDefault.includes("- 说明书摘要：未核验（未对照包装内说明书核对前，不作为用药依据）"));
  assert.equal(byDefault.includes("匹配用途摘要"), false);
  assert.equal(byDefault.includes("资料匹配"), false);
  assert.equal(byDefault.includes("未核验用途摘要"), false);
  assert.equal(byDefault.includes("- 说明书摘要 资料匹配"), false);

  const withMatched = render([confirmed, matched, unverified], {
    includeMatched: true,
  });
  assert.ok(withMatched.includes("- 说明书摘要 资料匹配（来源：包装内说明书）："));
  assert.ok(withMatched.includes("匹配用途摘要"));
  assert.ok(withMatched.includes("- 说明书摘要 本人已核对（来源：包装内说明书）："));
  assert.ok(withMatched.includes("- 说明书摘要：未核验（未对照包装内说明书核对前，不作为用药依据）"));
  assert.equal(withMatched.includes("未核验用途摘要"), false);
});

test("P2-D03 default document excludes personal dosage and archived records while keeping batch storage location", () => {
  const markdown = render([
    medicine({
      dosageNotes: [
        { userId: "user-1", isMine: true, content: "默认不应出现的个人备注" },
      ],
    }),
  ]);
  assert.ok(markdown.includes("- 个人剂量备注：未包含"));
  assert.equal(markdown.includes("默认不应出现的个人备注"), false);
  assert.equal(markdown.includes("- 个人剂量备注（实际每日剂量由成员各自记录）："), false);
  assert.ok(markdown.includes("- 存放位置：已包含"));
  assert.ok(markdown.includes("存放位置：客厅药箱"));
  assert.equal(markdown.includes("## 已归档"), false);
});

test("P2-D05 includePersonalDosage=true renders only supplied visible notes with ownership labels", () => {
  const medicineWithNotes = medicine({
    dosageNotes: [
      { userId: "user-1", isMine: true, content: "本人可见备注" },
      { userId: "user-2", isMine: false, content: "家庭成员可见备注" },
    ],
  });
  const withoutNotes = render([medicineWithNotes]);
  assert.equal(withoutNotes.includes("本人可见备注"), false);
  assert.equal(withoutNotes.includes("家庭成员可见备注"), false);

  const withNotes = render([medicineWithNotes], { includePersonalDosage: true });
  assert.ok(withNotes.includes("- 个人剂量备注：已包含（仅含你有权查看的备注）"));
  assert.ok(withNotes.includes("- 本人：本人可见备注"));
  assert.ok(withNotes.includes("- 家庭成员：家庭成员可见备注"));
});

test("P2-D06 includeStorageLocation=false omits batch locations and says omitted", () => {
  const markdown = render(
    [medicine({ batches: [batch({ storageLocation: "客厅药箱" })] })],
    { includeStorageLocation: false },
  );
  assert.ok(markdown.includes("- 存放位置：未包含"));
  assert.equal(markdown.includes("客厅药箱"), false);
  assert.equal(markdown.includes("；存放位置"), false);

  const missingLocation = render(
    [medicine({ batches: [batch({ storageLocation: null })] })],
  );
  assert.ok(missingLocation.includes("；存放位置未记录"));
});

test("P2-D07 archived records are omitted by default and only rendered when explicitly included", () => {
  const archived = medicine({
    id: "m-archived",
    name: "旧药",
    isArchived: true,
  });
  const active = medicine({ id: "m-active", name: "在用新药" });

  const byDefault = render([active, archived]);
  assert.equal(byDefault.includes("## 已归档"), false);
  assert.equal(byDefault.includes("旧药（已归档）"), false);
  assert.ok(byDefault.includes("在用新药"));

  const included = render([active, archived], { includeArchived: true });
  assert.ok(included.includes("## 已归档"));
  assert.ok(included.includes("### 旧药（已归档）"));
  assert.equal(partitionMedicine(archived), "archived");
});

test("golden: default export document is byte-stable for fixed now and input", () => {
  const markdown = render([medicine()]);
  assert.equal(
    markdown,
    [
      "# 家庭药箱库存清单",
      "",
      "> 信息仅供家庭管理参考，以说明书和医嘱为准。",
      "",
      "- 导出时间：2026-12-15T08:00:00.000Z",
      "- 药品总数：1",
      "- 个人剂量备注：未包含",
      "- 存放位置：已包含",
      "",
      "## 在用库存",
      "库存存在不等于适合服用，服用前请核对说明书并遵医嘱。",
      "",
      "### 布洛芬缓释胶囊（0.3g\\*20粒）",
      "- 生产厂家：示例药业；批准文号：国药准字H20000000；用途分类：解热镇痛",
      "- 批次：",
      "  - 批次号 LOT-2026-01：2 盒；有效期 2099-12-31（到日，有效期至 2099-12-31）；开封未记录；管理截止待补充；存放位置：客厅药箱",
      "- 说明书摘要 本人已核对（来源：包装内说明书）：",
      "  - 用途：用于缓解轻至中度疼痛。",
      "  - 用法用量：口服，成人一次1粒。",
      "  - 禁忌：对本品过敏者禁用。",
      "  - 注意事项：不得超量服用。",
      "",
    ].join("\n"),
  );
});

test("golden: unknown expiry escaping and includeMatched rendering for fixed now and input", () => {
  const markdown = render(
    [
      medicine({
        name: "未知效期药",
        specification: null,
        manufacturer: null,
        approvalNumber: null,
        purposeCategory: null,
        leaflet: leaflet({
          purposeSummary: "匹配用途摘要",
          packageUsageSummary: null,
          contraindicationsSummary: null,
          precautionsSummary: null,
          source: "公开资料库",
          reviewStatus: "matched",
        }),
        batches: [
          batch({
            expiry: { value: "见药盒\n# 底部|**注意**", precision: "unknown" },
            quantity: 1,
            unit: "tablet",
            storageLocation: null,
          }),
        ],
      }),
    ],
    { includeMatched: true, includeStorageLocation: false },
    NOW,
  );
  assert.equal(
    markdown,
    [
      "# 家庭药箱库存清单",
      "",
      "> 信息仅供家庭管理参考，以说明书和医嘱为准。",
      "",
      "- 导出时间：2026-12-15T08:00:00.000Z",
      "- 药品总数：1",
      "- 个人剂量备注：未包含",
      "- 存放位置：未包含",
      "",
      "## 日期待补充",
      "以下药品的有效期未记录，请对照包装补充后再判断能否使用。",
      "",
      "### 未知效期药",
      "- 批次：",
      "  - 批次号 LOT-2026-01：1 片；有效期 见药盒 \\# 底部\\|\\*\\*注意\\*\\*（日期未记录，有效期未知）；开封未记录；管理截止待补充",
      "- 说明书摘要 资料匹配（来源：公开资料库）：",
      "  - 用途：匹配用途摘要",
      "",
    ].join("\n"),
  );
});
