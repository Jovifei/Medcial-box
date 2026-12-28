import { api, ApiError, captureSessionIdentity, isCurrentSession } from "../../services/api";
import { ensureLoggedIn } from "../../services/auth";
import { inventoryChecks, riskCounts, type Risk } from "../../services/inventory";
import type { PendingNotificationSummary } from "../../services/api-types";

function showError(error: unknown): string {
  return error instanceof ApiError ? error.message : "暂时无法读取待处理事项";
}

function emptyAttention() {
  return {
    items: [] as PendingNotificationSummary[], attentionItems: [] as PendingNotificationSummary[],
    suggestionItems: [] as PendingNotificationSummary[], suggestionsExpanded: false, lastUpdated: "",
    selectedRisk: "" as Risk | "", selectedCount: 0, riskCounts: riskCounts([]), medicineCount: 0, due: false,
    continuing: false, total: 0, saved: 0, progress: 0,
  };
}

function selection(items: PendingNotificationSummary[], selectedRisk: Risk | "", counts: ReturnType<typeof riskCounts>) {
  const attentionItems = items.filter(item => item.type !== "leaflet_missing" && item.type !== "stocktake_due" &&
    (!selectedRisk || item.type === selectedRisk));
  return { selectedRisk, attentionItems, selectedCount: counts.find(row => row.kind === selectedRisk)?.count ?? 0 };
}

function localTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

Page({
  data: { loading: true, ...emptyAttention(), errorMessage: "" },
  requestSeq: 0,
  displayedIdentity: null as ReturnType<typeof captureSessionIdentity> | null,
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
      this.setData({ ...emptyAttention(), errorMessage: "" });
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
      const [inventory, reminders, session] = await Promise.all([
        api.listMedicines(),
        api.getPendingNotifications().catch((error: unknown) => {
          if (error instanceof ApiError && error.statusCode === 403 && error.code === "FORBIDDEN") return { items: [] };
          throw error;
        }),
        api.getCurrentStocktake(),
      ]);
      if (!current()) return;
      const items = inventoryChecks(inventory.medicines, reminders.items);
      const groups = new Map<string, Risk[]>();
      for (const item of items) {
        if (!item.medicineId || item.type === "leaflet_missing" || item.type === "stocktake_due") continue;
        if (!groups.has(item.medicineId)) groups.set(item.medicineId, []);
        groups.get(item.medicineId)!.push(item.type);
      }
      const open = session.stocktake?.status === "open" ? session.stocktake : null;
      const total = open?.items.length ?? 0;
      const saved = open?.items.filter(item => item.result === "saved").length ?? 0;
      const counts = riskCounts([...groups].map(([id, risks]) => ({ id, risks })));
      this.setData({ items, medicineCount: groups.size, riskCounts: counts,
        ...selection(items, this.data.selectedRisk, counts),
        suggestionItems: items.filter(item => item.type === "leaflet_missing"),
        due: items.some(item => item.type === "stocktake_due"), continuing: open !== null, total, saved,
        progress: total ? Math.floor(saved * 100 / total) : 0,
        lastUpdated: localTimestamp(new Date()) });
    } catch (error) {
      if (!acceptFailure(error)) return;
      if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
        this.setData({ ...emptyAttention(), loading: false });
        wx.reLaunch({ url: "/pages/login/login" });
        return;
      }
      if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
        this.setData({ ...emptyAttention(), loading: false });
        wx.reLaunch({ url: "/pages/family-entry/family-entry" });
        return;
      }
      this.setData({ ...emptyAttention(), errorMessage: showError(error) });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },

  onRisk(event: { currentTarget: { dataset: { kind: Risk } } }): void {
    const { kind } = event.currentTarget.dataset;
    const selectedRisk = this.data.selectedRisk === kind ? "" : kind;
    this.setData(selection(this.data.items, selectedRisk, this.data.riskCounts));
  },

  onHandle(event: { currentTarget: { dataset: { id?: string; batchId?: string; action?: string } } }): void {
    const { id, batchId, action } = event.currentTarget.dataset;
    if (action === "stocktake") {
      wx.navigateTo({ url: "/pages/stocktake/stocktake" });
    } else if (action === "restock") {
      wx.navigateTo({ url: "/pages/restock/restock" });
    } else if (action === "edit_batch" && id && batchId) {
      wx.navigateTo({ url: `/pages/batch-edit/batch-edit?medicineId=${encodeURIComponent(id)}&batchId=${encodeURIComponent(batchId)}` });
    } else if (id) {
      wx.navigateTo({ url: `/pages/medicine-detail/medicine-detail?id=${encodeURIComponent(id)}` });
    }
  },

  onRetry(): void { void this.refresh(); },
  onToggleSuggestions(): void { this.setData({ suggestionsExpanded: !this.data.suggestionsExpanded }); },
});
