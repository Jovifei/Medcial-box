import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// T3 第二项（320 宽 / 200% 字号）：首页窄屏大字号下的四个可读性修复回归。
// 这些断言锚定样式与文案契约，防止回退；真实微信渲染验收仍按门槛在原生/真机复核。
const root = new URL("../", import.meta.url);
const read = path => fs.readFileSync(new URL(path, root), "utf8");

test("home keeps date-like values on one line instead of per-character wrapping", () => {
  const css = read("pages/index/index.wxss");
  const rule = css.match(/\.summary-primary, \.expiry-line\s*\{([^}]+)\}/);
  assert.ok(rule, "expiry summary rule must exist");
  assert.match(css, /\.expiry-date\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(read("pages/index/index.wxml"), /<text class="expiry-date">{{line\.date}}<\/text>{{line\.suffix}}/);
  // 日期“2026-05-12”等数字串不得逐字断行：不允许 anywhere/break-all 语义。
  assert.doesNotMatch(rule[1], /overflow-wrap:\s*(anywhere|break-all)/);
  assert.doesNotMatch(rule[1], /word-break:\s*break-all/);
});

test("home filter chips stay on one line inside the horizontal scroll", () => {
  const css = read("pages/index/index.wxss");
  const base = css.match(/\.filter-chip\s*\{([^}]+)\}/);
  assert.ok(base, "filter chip rule must exist");
  assert.match(base[1], /white-space:\s*nowrap/);
  const markup = read("pages/index/index.wxml");
  assert.match(markup, /<scroll-view class="filter-scroll" scroll-x/);
});

test("home add action stays outside inventory rows and cannot obscure the safety note", () => {
  const css = read("pages/index/index.wxss");
  const markup = read("pages/index/index.wxml");
  const tools = markup.slice(markup.indexOf('class="cabinet-tools"'), markup.indexOf('<scroll-view class="filter-scroll"'));
  assert.match(tools, /class="cabinet-add"[^>]*bindtap="onTapAdd"[^>]*aria-role="button"/);
  assert.doesNotMatch(markup, /floating-add|bottom-spacer/);
  assert.match(css, /\.cabinet-tools\s*\{[^}]*flex-wrap:\s*wrap/);
  const rule = css.match(/\.cabinet-add\s*\{([^}]+)\}/);
  assert.ok(rule);
  assert.match(rule[1], /min-height:\s*48px/);
  assert.doesNotMatch(rule[1], /position:\s*(fixed|absolute)|(^|[^-])height:\s*\d+px|line-height:\s*\d+px/);
  assert.match(css, /\.page\s*\{[^}]*padding:[^;]*calc\(\s*[\d.]+em\s*\+\s*env\(safe-area-inset-bottom\)/);
});

test("home keeps the date token intact and stacks metrics at 320 wide", () => {
  const css = read("pages/index/index.wxss");
  assert.match(css, /\.expiry-date\s*\{[^}]*white-space:\s*nowrap/, "date token must not wrap");
  assert.match(css, /@media\s*\(max-width:\s*360px\)\s*\{[\s\S]*?\.medicine-summary\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    "summary metrics must stack on narrow screens");
  const markup = read("pages/index/index.wxml");
  assert.match(markup, /<text class="expiry-date">\{\{item\.expiryDate\}\}<\/text>/, "date must render in its own token");
});

test("home search placeholder fits narrow screens with large text", () => {
  const markup = read("pages/index/index.wxml");
  // 320px + 200% 下不再使用 13 字长占位；缩短后的占位仍是完整中文短语（无省略号）。
  assert.doesNotMatch(markup, /搜索药名、成分、厂家或位置/);
  const placeholder = markup.match(/placeholder="([^"]+)"/)?.[1];
  assert.ok(placeholder, "search placeholder must exist");
  assert.ok(!placeholder.includes("…"), "placeholder must not rely on ellipsis");
  // 测试断言与模板文案保持同步。
  const attention = read("test/cabinet-attention-view.test.mjs");
  assert.match(attention, new RegExp(placeholder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("entry section headers keep a 48px target at narrow widths", () => {
  const css = read("pages/medicine-edit/medicine-edit.wxss");
  assert.match(css, /\.section-toggle-row\s*\{[^}]*min-height:\s*48px/);
});

test("home keeps complex quantities below the name and directs empty inventory to the top", () => {
  const markup = read("pages/index/index.wxml");
  assert.match(markup, /右上角“录入”/);
  assert.match(markup, /item\.displayQuantity\.length > 7 \? 'separate-quantity'/);
  assert.match(read("pages/index/index.wxss"), /\.separate-quantity \.summary-primary\s*\{[^}]*flex-basis:\s*100%/);
  assert.match(read("pages/medicine-detail/medicine-detail.wxml"), /name\.length > 9 \? 'med-name-long'/);
  assert.doesNotMatch(read("pages/medicine-detail/medicine-detail.wxss").match(/\.med-name(?:-long)?\s*\{[^}]*}/g).join(""), /ellipsis|line-clamp/);
});

test("wrapped stock quantities share the short value edge before the disclosure", () => {
  const css = read("pages/index/index.wxss");
  const wrapped = css.match(/\.separate-quantity \.summary-primary\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(wrapped, /text-align:\s*right/);
  const row = css.match(/\.medicine-topline\s*\{([^}]+)\}/)?.[1] ?? "";
  const arrow = css.match(/\.medicine-topline \.disclosure\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(row, /position:\s*relative/);
  assert.match(arrow, /position:\s*absolute/);
  assert.match(arrow, /top:\s*calc\(\.675em - 4px\)/);
  const px = (rule, property) => Number(rule.match(new RegExp(property + ":\\s*(\\d+)px"))?.[1]);
  assert.equal(px(row, "padding-right") - px(arrow, "right") - px(arrow, "width"), 8);
});
