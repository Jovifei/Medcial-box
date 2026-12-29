import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { AfterOpeningLimitInput } from "@home-medicine/contracts";
import type { InventoryExportSnapshot } from "./export-snapshot.js";
import { EXPORT_COLUMNS, inventoryExportRows } from "./csv-export.js";
import { PRECISION_LABELS, UNIT_LABELS } from "./markdown-export.js";

// Translate structured fields only. User text and machine-readable CSV values stay intact.
const labels: Record<string, Record<string, string>> = {
  单位: UNIT_LABELS,
  换算目标单位: UNIT_LABELS,
  日期精度: PRECISION_LABELS,
  标签来源: { manual: "手动", catalog: "资料库", imported: "导入" },
  库存状态: { ok: "正常", low: "低库存", exhausted: "已用完", unknown: "未知" },
  开封状态: { unopened: "未开封", opened: "已开封", unknown: "未知" },
  处理状态: { active: "在库", handled: "已处理" },
  核对状态: { unverified: "未核对", matched: "资料匹配", user_confirmed: "本人已确认" },
};

function displayValue(column: string, value: string): string {
  const values = labels[column];
  if (values && Object.hasOwn(values, value)) return values[value];
  if (column === "低库存阈值") {
    return value.replace(/[a-z]+$/, unit => displayValue("单位", unit));
  }
  if (column === "开封期限") {
    const limit = JSON.parse(value) as AfterOpeningLimitInput;
    const expiry = "date" in limit ? limit.date : `${limit.value} ${limit.unit === "month" ? "个月" : "天"}`;
    return limit.source ? `${expiry}（${limit.source}）` : expiry;
  }
  return value;
}

export function inventoryPdfRows(snapshot: InventoryExportSnapshot): string[][] {
  return inventoryExportRows(snapshot).map(row => row.flatMap((value, index) => {
    const column = EXPORT_COLUMNS[index];
    return value === "" ? [] : [`${column}：${displayValue(column, value)}`];
  }));
}

export async function renderPdfExport(snapshot: InventoryExportSnapshot): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  document.registerFontkit(fontkit);
  // Keep glyph data word-aligned. Short loca offsets in the embedded subset use two-byte units.
  const bytes = await readFile(new URL("../../assets/fonts/MedBoxSansSC-Regular.ttf", import.meta.url));
  const font = await document.embedFont(bytes, { subset: true });
  const supported = new Set(font.getCharacterSet());
  const width = 595, height = 842, margin = 40, size = 10, leading = 15;
  const wrap = (text: string): string[] => {
    const lines: string[] = [];
    for (const paragraph of text.replace(/[\r\t]/g, " ").split("\n")) {
      let line = "";
      for (const ch of paragraph) {
        const character = supported.has(ch.codePointAt(0)!) ? ch : "□";
        if (font.widthOfTextAtSize(line + character, size) > width - 2 * margin) {
          lines.push(line);
          line = "";
        }
        line += character;
      }
      lines.push(line);
    }
    return lines;
  };

  let page = document.addPage([width, height]);
  let y = height - margin;
  const nextPage = (): void => {
    page = document.addPage([width, height]);
    y = height - margin;
  };
  const draw = (line: string): void => {
    if (line) page.drawText(line, { x: margin, y, font, size });
    y -= leading;
  };
  draw("家庭药箱库存清单");
  draw(`快照时间：${snapshot.generatedAt}`);
  draw("信息仅供家庭管理参考，以说明书和医嘱为准。");
  draw(`个人剂量备注：${snapshot.options.includePersonalDosage ? "仅包含当前用户可见备注" : "未包含"}`);

  for (const fields of inventoryPdfRows(snapshot)) {
    const lines = fields.flatMap(wrap);
    // Keep ordinary batches together. Repeat the medicine on overflow for long notes.
    if (y - lines.length * leading < margin) nextPage();
    else y -= leading;
    for (const line of lines) {
      if (y < margin) {
        nextPage();
        draw("接上页");
        draw(lines[0]);
      }
      draw(line);
    }
  }
  document.setTitle("家庭药箱库存清单");
  document.setCreationDate(new Date(snapshot.generatedAt));
  return document.save();
}
