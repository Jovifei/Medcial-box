import { api, ApiError, captureSessionIdentity, isCurrentSession } from "../../services/api";
import { ensureLoggedIn } from "../../services/auth";
import { parseQuantityByUnit } from "../../services/input-validation";
import { localTimestamp, stocktakeProgress } from "../../services/inventory";
import { quantityUnitShort } from "../../services/quantity-units";
import type { QuantityUnit, StocktakeItemInput, StocktakeSession } from "../../services/api-types";

type Outcome = StocktakeItemInput["outcome"];
interface StocktakeViewItem {
  batchId: string;
  version: number;
  medicineId: string;
  medicineName: string;
  storageLocation: string;
  quantity: number | null;
  unit: string;
  unitLabel: string;
  outcome: Outcome;
  outcomeIndex: number;
  adjustedQuantity: string;
  result: "pending" | "saved" | "conflict" | "not_found";
  resultLabel: string;
}

interface StocktakePageData {
  stocktake: StocktakeSession | null;
  startedLabel: string;
  guideOpen: boolean;
  items: StocktakeViewItem[];
  saved: number;
  total: number;
  progress: number;
  loading: boolean;
  submitting: boolean;
  errorMessage: string;
  outcomeLabels: string[];
  outcomeValues: Outcome[];
}

Page({
  data: {
    stocktake: null as StocktakeSession | null,
    startedLabel: "",
    guideOpen: false,
    items: [] as StocktakeViewItem[],
    ...stocktakeProgress(),
    loading: true,
    submitting: false,
    errorMessage: "",
    outcomeLabels: ["暂不核对", "数量没变化", "修改余量", "已用完", "已处理"],
    outcomeValues: ["deferred", "unchanged", "adjusted", "empty", "handled"] as Outcome[],
  },
  requestSeq: 0,
  displayedIdentity: null as ReturnType<typeof captureSessionIdentity> | null,
  onToggleGuide(): void { this.setData({ guideOpen: !this.data.guideOpen }); },
  onShow(): void { void this.refresh(); },
  onHide(): void { ++this.requestSeq; },
  onUnload(): void { ++this.requestSeq; },
  onPullDownRefresh(): void { void this.refresh().finally(() => wx.stopPullDownRefresh()); },

  async refresh(): Promise<void> {
    const seq = ++this.requestSeq;
    let identity = captureSessionIdentity();
    const shown = this.displayedIdentity;
    if (shown === null || shown.generation !== identity.generation || shown.token !== identity.token) {
      this.displayedIdentity = identity;
      this.setData({ stocktake: null, startedLabel: "", items: [], ...stocktakeProgress(), submitting: false, errorMessage: "" });
    }
    const current = (): boolean => seq === this.requestSeq && isCurrentSession(identity);
    this.setData({ loading: true, errorMessage: "" });
    const acceptFailure = (error: unknown): boolean => {
      if (seq !== this.requestSeq) return false;
      if (isCurrentSession(identity)) return true;
      if (error instanceof ApiError && error.invalidatedSession && isCurrentSession(error.invalidatedSession)) {
        identity = error.invalidatedSession;
        return true;
      }
      return false;
    };
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!current()) return;
      const result = await api.getCurrentStocktake();
      if (!current()) return;
      const session = result.stocktake;
      if (session === null) {
        if (current()) this.applySession(null);
        return;
      }
      const conflicted = session.items.filter((item) => item.result === "conflict");
      if (conflicted.length === 0) {
        if (current()) this.applySession(session);
        return;
      }
      const medicineIds = [...new Set(conflicted.map((item) => item.medicineId))];
      const latestMedicines = await Promise.all(medicineIds.map(async (medicineId) => {
        try {
          return { medicineId, medicine: await api.getMedicine(medicineId) };
        } catch (error) {
          if (error instanceof ApiError && error.statusCode === 404) return { medicineId, medicine: null };
          throw error;
        }
      }));
      const medicinesById = new Map(latestMedicines.map((entry) => [entry.medicineId, entry.medicine]));
      const refreshedSession: StocktakeSession = {
        ...session,
        items: session.items.map((item) => {
          if (item.result !== "conflict") return item;
          const medicine = medicinesById.get(item.medicineId);
          const batch = medicine?.batches.find((entry) => entry.id === item.batchId);
          if (batch === undefined) return { ...item, result: "not_found" as const };
          return { ...item, version: batch.version, quantity: batch.quantity, unit: batch.unit, storageLocation: batch.storageLocation };
        }),
      };
      if (current()) this.applySession(refreshedSession);
    } catch (error) {
      if (!acceptFailure(error)) return;
      if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
        this.setData({ stocktake: null, startedLabel: "", items: [], ...stocktakeProgress(), submitting: false, loading: false });
        wx.reLaunch({ url: "/pages/login/login" });
        return;
      }
      if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
        this.setData({ stocktake: null, startedLabel: "", items: [], ...stocktakeProgress(), submitting: false, loading: false });
        wx.reLaunch({ url: "/pages/family-entry/family-entry" });
        return;
      }
      this.setData({ errorMessage: error instanceof ApiError ? error.message : "暂时无法读取盘点" });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },

  applySession(stocktake: StocktakeSession | null): void {
    this.displayedIdentity = captureSessionIdentity();
    const previousSession = (this.data as StocktakePageData).stocktake;
    const previous = previousSession?.id === stocktake?.id
      ? new Map((this.data as StocktakePageData).items.map((item) => [item.batchId, item]))
      : new Map<string, StocktakeViewItem>();
    const items = stocktake?.items.map((item) => ({
      batchId: item.batchId,
      version: item.version,
      medicineId: item.medicineId,
      medicineName: item.medicineName,
      storageLocation: item.storageLocation?.trim() || "位置未填",
      quantity: item.quantity,
      unit: item.unit,
      unitLabel: quantityUnitShort(item.unit),
      outcome: "deferred" as Outcome,
      outcomeIndex: 0,
      adjustedQuantity: item.quantity === null ? "" : String(item.quantity),
      result: item.result,
      resultLabel: item.result === "conflict"
        ? `家人已修改此批次；当前数量：${item.quantity === null ? "未知" : `${item.quantity} ${quantityUnitShort(item.unit)}`}，请重新核对。`
        : item.result === "not_found" ? "批次已删除或不可见。"
          : item.result === "saved" ? "已保存" : "",
      // 一样的盘点会话/批次及版本才复用用户尚未提交的选择。
      ...(item.result === "pending" && previous.get(item.batchId)?.result === "pending" &&
        previous.get(item.batchId)?.version === item.version &&
        previous.get(item.batchId)?.quantity === item.quantity &&
        previous.get(item.batchId)?.unit === item.unit ? {
          outcome: previous.get(item.batchId)!.outcome,
          outcomeIndex: previous.get(item.batchId)!.outcomeIndex,
          adjustedQuantity: previous.get(item.batchId)!.adjustedQuantity,
        } : {}),
    })) ?? [];
    const startedLabel = stocktake?.startedAt ? localTimestamp(new Date(stocktake.startedAt)) : "";
    this.setData({ stocktake, startedLabel, items, ...stocktakeProgress(items) });
  },

  async onStart(): Promise<void> {
    if (this.data.submitting) return;
    const identity = captureSessionIdentity();
    this.setData({ submitting: true });
    try {
      await ensureLoggedIn();
      if (!isCurrentSession(identity)) return;
      const result = await api.startStocktake();
      if (isCurrentSession(identity)) this.applySession(result.stocktake);
    } catch (error) {
      if (isCurrentSession(identity)) wx.showToast({ title: error instanceof ApiError ? error.message : "无法开始盘点", icon: "none" });
    } finally {
      if (isCurrentSession(identity)) this.setData({ submitting: false });
    }
  },

  onOutcomeChange(event: { currentTarget: { dataset: { index?: string } }; detail: { value: string | number } }): void {
    const index = Number(event.currentTarget.dataset.index);
    const items = [...(this.data.items as StocktakeViewItem[])];
    const value = Number(event.detail.value);
    if (this.data.submitting || !items[index] || items[index].result === "saved" || items[index].result === "not_found") return;
    items[index] = { ...items[index], outcome: this.data.outcomeValues[value] ?? "deferred", outcomeIndex: value, result: "pending", resultLabel: "" };
    this.setData({ items });
  },

  onQuantityInput(event: { currentTarget: { dataset: { index?: string } }; detail: { value: string } }): void {
    const index = Number(event.currentTarget.dataset.index);
    const items = [...(this.data.items as StocktakeViewItem[])];
    if (this.data.submitting || !items[index] || items[index].result === "saved" || items[index].result === "not_found") return;
    items[index] = { ...items[index], adjustedQuantity: event.detail.value, outcome: "adjusted", outcomeIndex: 2, result: "pending", resultLabel: "" };
    this.setData({ items });
  },

  async onSubmit(): Promise<void> {
    const data = this.data as StocktakePageData;
    const session = data.stocktake;
    if (session === null || data.submitting) return;
    if (data.items.some((item) => item.result === "conflict")) {
      wx.showToast({ title: "请先重新选择冲突批次的盘点结果", icon: "none" });
      return;
    }
    const payload: StocktakeItemInput[] = [];
    for (const item of data.items.filter((entry) => entry.result !== "saved" && entry.result !== "not_found")) {
      let quantity: number | null | undefined;
      if (item.outcome === "adjusted") {
        const parsed = parseQuantityByUnit(item.adjustedQuantity, item.unit as QuantityUnit);
        if (parsed === null) {
          wx.showToast({ title: `请填写“${item.medicineName}”的真实余量`, icon: "none" });
          return;
        }
        quantity = parsed;
      } else if (item.outcome === "empty") {
        quantity = 0;
      }
      payload.push({ batchId: item.batchId, version: item.version, outcome: item.outcome, ...(quantity !== undefined ? { quantity } : {}) });
    }
    const identity = captureSessionIdentity();
    this.setData({ submitting: true });
    try {
      await ensureLoggedIn();
      if (!isCurrentSession(identity)) return;
      const result = payload.length ? await api.submitStocktakeItems(session.id, payload) : { results: [] };
      if (!isCurrentSession(identity)) return;
      const conflicts = result.results.filter((item) => item.outcome !== "saved");
      if (conflicts.length > 0) {
        await this.refresh();
        if (!isCurrentSession(identity)) return;
        if ((this.data.items as StocktakeViewItem[]).some(item => item.result === "conflict" || item.result === "not_found")) {
          this.setData({ errorMessage: "批次已变更，请查看标记项。其余项目已保存。" });
        } else {
          wx.showToast({ title: "已同步家人保存的结果，请核对后完成", icon: "none" });
        }
        return;
      }
      const completed = await api.completeStocktake(session.id);
      if (!isCurrentSession(identity)) return;
      wx.showToast({ title: completed.completed ? "盘点已完成" : "盘点结果已保存", icon: "success" });
      await this.refresh();
    } catch (error) {
      if (isCurrentSession(identity)) wx.showToast({ title: error instanceof ApiError ? error.message : "盘点保存失败，请重试", icon: "none" });
    } finally {
      if (isCurrentSession(identity)) this.setData({ submitting: false });
    }
  },
});
