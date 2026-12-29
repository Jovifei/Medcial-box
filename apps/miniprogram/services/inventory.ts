import type { MedicationSummary, MedicationBatchSummary, PendingNotificationSummary } from "./api-types";
import { quantityUnitShort } from "./quantity-units";

export const riskLabels = {
  expired: "已过期", expiry_due: "临期", low_stock: "低库存", needs_check: "待核对",
};
export type Risk = keyof typeof riskLabels;
type Item = PendingNotificationSummary;
type Batch = MedicationBatchSummary;

// Count only server-confirmed saves. Conflicts and missing rows still belong to the snapshot.
export function localTimestamp(now: Date): string {
  if (Number.isNaN(now.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function stocktakeProgress(rows: ReadonlyArray<{ result: string }> = []) {
  const total = rows.length;
  const saved = rows.filter(item => item.result === "saved").length;
  return { total, saved, progress: total ? Math.floor(saved * 100 / total) : 0 };
}

export function riskCounts(rows: Array<{ id: string; risks: Risk[] }>) {
  return (Object.keys(riskLabels) as Risk[]).map(kind => ({
    kind, label: riskLabels[kind], count: rows.filter(row => row.risks.includes(kind)).length,
  }));
}

export function inventoryRisks(medicine: MedicationSummary): Risk[] {
  if (medicine.isArchived) return [];
  const active = medicine.batches.filter(b => b.dispositionStatus !== "handled");
  const states = active.map(b => (b.managementExpiryState ?? b.expiryState).state);
  const risks: Risk[] = [];
  if (states.includes("expired")) risks.push("expired");
  if (states.includes("expiring_soon") || states.includes("due_this_month")) risks.push("expiry_due");
  const stock = medicine.stockStatus?.state;
  if (active.length && (stock === "low" || stock === "exhausted" || active.every(b => b.quantity === 0))) risks.push("low_stock");
  if (!medicine.batches.length || (stock === "unknown" && medicine.lowStockThreshold != null) ||
      states.includes("unknown") || active.some(b => b.quantity == null || (b.openedState === "opened" && !b.openedExpiryDate))) {
    risks.push("needs_check");
  }
  return risks;
}

// 保留提醒中的逐批原因和操作。只补当前家庭在库药品缺失的类别。
export function inventoryChecks(medicines: MedicationSummary[], remote: Item[]) {
  const result = [...remote];
  const keys = new Set(remote.map(item => item.type + ":" + item.medicineId));
  const messages = { expired: "有已过期批次", expiry_due: "有临期批次", low_stock: "核对库存余量", needs_check: "核对余量或效期" };
  for (const medicine of medicines) {
    for (const type of inventoryRisks(medicine)) {
      const key = type + ":" + medicine.id;
      if (keys.has(key)) continue;
      keys.add(key);
      result.push({ id: "inventory:" + key, type, medicineId: medicine.id, medicineName: medicine.name,
        batchId: null, dueDate: null, message: messages[type], action: "edit_batch" });
    }
  }
  return result;
}

export function stockQuantity(batches: Batch[]): string {
  const units = new Map<Batch["unit"], number>();
  let unknown = false;
  for (const b of batches) {
    if (b.quantity == null) { unknown = true; continue; }
    // 毫升最多三位小数，逐笔按千分位累加，不跨单位换算。
    units.set(b.unit, (units.get(b.unit) ?? 0) + Math.round(b.quantity * 1000));
  }
  const parts = [...units].map(([unit, total]) => total / 1000 + quantityUnitShort(unit));
  if (unknown) parts.push("数量未知");
  return parts.join(" + ");
}

export function stockGroups(active: Batch[]) {
  const groups = new Map<string, Batch[]>();
  for (const b of active) {
    const place = b.storageLocation?.trim() ?? "";
    if (!groups.has(place)) groups.set(place, []);
    groups.get(place)!.push(b);
  }
  return groups;
}

export function stockLocations(active: Batch[]) {
  return [...stockGroups(active)].map(([place, batches]) => ({ place, label: place || "位置未填", quantity: stockQuantity(batches) }));
}
