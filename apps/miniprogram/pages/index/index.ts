import { api, ApiError, readToken, captureSessionIdentity, isCurrentSession } from "../../services/api";
import { scopedStorageKey } from "../../services/session-scope";
import { ensureLoggedIn } from "../../services/auth";
import { PURPOSE_TAG_OPTIONS, purposeCategoryLabel } from "../../services/medicine-tags";
import { inventoryChecks, inventoryRisks, riskCounts, stockGroups, stockQuantity, type Risk } from "../../services/inventory";
import type {
  ExpiryState,
  MedicationSummary,
  PendingNotificationSummary,
} from "../../services/api-types";

interface CabinetItem {
  id: string;
  updatedAt: string;
  name: string;
  specification: string;
  purpose: string;
  quantityText: string;
  expiryText: string;
  /** 已知管理截止日期；空串表示未知，模板改用 expiryText 文案。 */
  expiryDate: string;
  /** 开封期优先时的附注文案；无则空串。 */
  expirySuffix: string;
  state: ExpiryState;
  stateClass: string;
  stateLabel: string;
  stockState: string;
  attentionLabel: string;
  attentionClass: string;
  /** 低库存阈值未配置也会返回 stockState=unknown，不能据此判断批次数量。 */
  hasUnknownQuantity: boolean;
  hasUnknownExpiry: boolean;
  isExhausted: boolean;
  needsInfo: boolean;
  searchText: string;
  isExample: boolean;
  /** 人群整理标签（展示文案，kind 用于配色：蓝=成人、绿=儿童）。 */
  populationTags: Array<{ kind: "adult" | "child"; label: string }>;
  /** 用途整理标签（展示文案，紫色）。 */
  purposeTags: string[];
  /** 卡片上最多显示 3 个标签，其余合并为 +N。 */
  displayTags: Array<{ kind: string; label: string }>;
  extraTagCount: number;
  /** 最早管理截止日期（未知为 null，排序时置末）。 */
  earliestDate: string | null;
  /** 封面照片 id（无则空串）；首页缩略图据此按需下载（S5-A）。 */
  coverPhotoId: string;
  /** 已下载到本地的封面临时路径；空串表示未加载/无封面，模板显示占位。 */
  coverPhotoPath: string;
  /** 存放位置摘要（去重后最多两处，多余合并为「等 N 处」；无则空串）。 */
  locationText: string;
  locations: Array<{ place: string; label: string; quantity: string; lines: Array<{ id: string; text: string; date: string; suffix: string }>;
    summary: ReturnType<typeof batchSummary> }>;
  otherExpiry: string;
  risks: Risk[];
  expanded: boolean;
  locationAction: string;
  displayPlace: string;
  expiryPlace: string;
  displayQuantity: string;
  /** 开封状态文案（S5-A：显式化此前静默的开封态，空串=无已开封批次）。 */
  openedText: string;
  /** 是否已归档（归档不驱动到期提醒，但首页需明确标注）。 */
  isArchived: boolean;
}

type CabinetFilter = "all" | "expiring" | "low" | "missing" | "expired" | "opened" | "archived" | "unknown" | "exhausted" | "pending" | "expiry_due" | "needs_check" | "low_stock";


function purposeText(medicine: MedicationSummary): string {
  if (medicine.purposeCategory !== null && medicine.purposeCategory !== "") {
    return purposeCategoryLabel(medicine.purposeCategory);
  }
  if (medicine.leaflet.purposeSummary !== null && medicine.leaflet.purposeSummary !== "") {
    return medicine.leaflet.purposeSummary;
  }
  return "用途待确认";
}

function batchSummary(medicine: MedicationSummary, inCabinet: MedicationSummary["batches"]) {
  const activeExpiryStates = inCabinet.map((batch) => batch.managementExpiryState?.state ?? batch.expiryState.state);
  const severity: Record<ExpiryState, number> = { expired: 0, due_this_month: 1, expiring_soon: 2, unknown: 3, ok: 4 };
  const state = activeExpiryStates.length > 0
    ? [...activeExpiryStates].sort((left, right) => severity[left] - severity[right])[0]
    : medicine.batches.length > 0 ? "unknown" : medicine.expiryState?.state ?? "unknown";
  const dateRecords = inCabinet.flatMap((batch) => {
    // 明确的 null 表示管理日期未知；原始未知文本不能冒充截止日期。
    const date = batch.managementExpiryDate !== undefined ? batch.managementExpiryDate
      : batch.expiry.precision === "unknown" ? null : batch.expiry.value;
    if (date === null) return [];
    let sortDate = date;
    if (batch.managementExpiryDate === undefined && batch.expiry.precision === "month") {
      // 旧服务没有管理日期时按月末排序，展示仍保留包装上的月精度。
      const [year, month] = date.split("-").map(Number);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      sortDate = `${date}-${String(lastDay).padStart(2, "0")}`;
    }
    const packageMonth = batch.managementExpirySource === "package" && batch.expiry.precision === "month"
      ? batch.expiry.value : null;
    return [{ date: packageMonth ?? date, sortDate, source: batch.managementExpirySource ?? null,
      precision: packageMonth !== null ? "month" : batch.managementExpiryDate !== undefined ? "day" : batch.expiry.precision }];
  });
  dateRecords.sort((left, right) => left.sortDate.localeCompare(right.sortDate));
  const stateLabels: Record<ExpiryState, string> = {
    expired: "已过期或开封期限已到",
    due_this_month: "本月到期",
    expiring_soon: "30 天内到期",
    ok: "有效期正常",
    unknown: "有效期未知",
  };
  const openedCount = inCabinet.filter((batch) => batch.openedState === "opened").length;
  const openedText = openedCount === 0 ? "" : openedCount === 1 ? "已开封" : `已开封 · ${openedCount} 批`;
  const isExhausted = inCabinet.length > 0 && (medicine.stockStatus?.state === "exhausted" || inCabinet.every((batch) => batch.quantity === 0));
  const stockState = medicine.stockStatus?.state ?? "unknown";
  const risks = inventoryRisks(inCabinet.length ? { ...medicine, batches: inCabinet } : medicine);
  const attentionLabel = medicine.isArchived ? ""
    : risks.includes("expired") ? "已过期或开封期限已到"
    : isExhausted ? "已用完"
      : risks.includes("expiry_due") ? "临期"
        : risks.includes("low_stock") ? "库存不足" : risks.includes("needs_check") ? "待核对" : "";
  const attentionClass = state === "expired" || attentionLabel === "已用完" ? "expired" : "soon";
  return {
    risks, openedText,
    expiryText: dateRecords.length > 0
      ? (dateRecords[0].source === "opened" ? `截止：${dateRecords[0].date}（开封期优先）` : `截止：${dateRecords[0].date}`)
      : medicine.batches.length > 0 && inCabinet.length === 0 ? "批次均已处理" : inCabinet.length ? stateLabels[state] : medicine.expiryState?.label ?? "有效期未知",
    // T3 第二项：日期单独成段并禁止断行，避免 320 宽 / 200% 字号下日期逐段拆行。
    expiryDate: dateRecords.length > 0 ? dateRecords[0].date : "",
    expirySuffix: dateRecords.length > 0
      ? `${dateRecords[0].source === "opened" ? "（开封期优先）" : ""}${dateRecords[0].precision === "month" ? "（按包装月份）" : ""}`
      : "",
    state,
    stateClass: state === "due_this_month" ? "due" : state === "expiring_soon" ? "soon" : state,
    stateLabel: stateLabels[state],
    stockState,
    attentionLabel,
    attentionClass,
    hasUnknownQuantity: medicine.batches.length === 0 || inCabinet.some((batch) => batch.quantity === null),
    hasUnknownExpiry: medicine.batches.length === 0 || activeExpiryStates.includes("unknown"),
    isExhausted,
    earliestDate: dateRecords[0]?.sortDate ?? null,
  };
}

function atLocation(item: CabinetItem, keyword: string, filter: CabinetFilter): CabinetItem {
  const hits = keyword ? item.locations.filter(loc => loc.place.toLocaleLowerCase().includes(keyword)) : [];
  const first = hits.find(({ summary }) => {
    if (filter === "expiring") return summary.risks.includes("expired") || summary.risks.includes("expiry_due");
    if (filter === "low") return summary.risks.includes("low_stock");
    if (filter === "unknown") return summary.hasUnknownQuantity || summary.hasUnknownExpiry;
    if (filter === "opened") return !!summary.openedText;
    if (filter === "exhausted") return summary.isExhausted;
    return summary.risks.some(risk => risk === filter);
  }) ?? hits[0];
  const multi = item.locations.length > 1;
  const others = item.locations.filter(loc => loc !== first);
  const warning = first && others.find(loc => loc.summary.risks.includes("expired"));
  return { ...item, ...first?.summary,
    risks: first ? [...new Set(hits.flatMap(loc => loc.summary.risks))] : item.risks,
    locations: first ? [first, ...others] : item.locations,
    displayPlace: first?.label ?? item.locationText,
    expiryPlace: !first && multi && item.earliestDate
      ? item.locations.find(loc => loc.summary.earliestDate === item.earliestDate)?.label ?? ""
      : "",
    displayQuantity: (multi ? first ? "此处 " : "共 " : "") + (first?.quantity ?? item.quantityText),
    otherExpiry: warning ? warning.label + "另有已过期批次" : "",
  };
}

function toCabinetItem(medicine: MedicationSummary): CabinetItem {
  // B23：在库口径 = 未处置批次（含已过期但尚未处理的待处理项）。
  // 已处置（handled）批次保留在详情/历史中，但不再驱动卡片日期、状态与提醒。
  const inCabinet = medicine.batches.filter((batch) => batch.dispositionStatus !== "handled");
  const places = [...stockGroups(inCabinet)].map(([place, batches]) => {
    const summary = batchSummary(medicine, batches);
    const lines = batches.map(batch => {
      const part = batches.length === 1 ? summary : batchSummary(medicine, [batch]);
      const text = [stockQuantity([batch]), part.state === "ok" ? "" : part.stateLabel].filter(Boolean).join(" · ");
      return { id: batch.id, text, date: part.expiryDate, suffix: part.expirySuffix };
    });
    return { place, label: place || "位置未填", quantity: stockQuantity(batches), summary, lines };
  });
  const locations = places.map(p => p.place).filter(Boolean);
  const locationText = places.slice(0, 2).map(p => p.label).join(" / ") +
    (places.length > 2 ? ` 等 ${places.length} 处` : "");
  return {
    id: medicine.id,
    updatedAt: medicine.createdAt ?? medicine.updatedAt ?? "",
    name: medicine.name,
    specification: medicine.specification ?? "规格未记录",
    purpose: purposeText(medicine),
    quantityText: inCabinet.length ? stockQuantity(inCabinet) : medicine.batches.length ? "批次均已处理" : "暂无批次记录",
    ...batchSummary(medicine, inCabinet),
    locations: places, otherExpiry: "",
    locationAction: locations.length === places.length ? "共 " + locations.length + " 处" : "查看位置",
    expanded: false, displayPlace: "", displayQuantity: "", expiryPlace: "",
    needsInfo: medicine.specification === null || medicine.manufacturer === null ||
      medicine.activeIngredients.length === 0 || medicine.leaflet.reviewStatus === "unverified",
    searchText: [medicine.name, medicine.specification, medicine.manufacturer,
      medicine.approvalNumber, ...medicine.activeIngredients,
      ...locations]
      .filter((value): value is string => typeof value === "string")
      .join(" ").toLocaleLowerCase(),
    isExample: false,
    populationTags: medicine.populationTags?.map((tag) => ({ kind: tag, label: tag === "adult" ? "成人" : "儿童" })) ?? [],
    purposeTags: (medicine.purposeTags ?? []).map((tag) => PURPOSE_TAG_LABELS[tag] ?? tag),
    displayTags: [],
    extraTagCount: 0,
    coverPhotoId: medicine.coverPhotoId ?? "",
    coverPhotoPath: "",
    locationText,
    isArchived: medicine.isArchived === true,
  };
}

const PURPOSE_TAG_LABELS: Record<string, string> = Object.fromEntries(PURPOSE_TAG_OPTIONS.map((item) => [item.kind, item.label]));

/** R17：筛选标签在 TS 里预计算选中态，模板只读取字段，不在 WXML 里调用 indexOf。 */
const POPULATION_CHIPS: Array<{ value: string; label: string }> = [
  { value: "adult", label: "成人" }, { value: "child", label: "儿童" },
];
const PURPOSE_CHIPS = PURPOSE_TAG_OPTIONS.map((item) => ({ value: item.label, label: item.label }));
interface FilterChip { value: string; label: string; selected: boolean; }
function chipOptions(base: Array<{ value: string; label: string }>, selected: string[]): FilterChip[] {
  return base.map((chip) => ({ ...chip, selected: selected.includes(chip.value) }));
}

function withDisplayTags(item: CabinetItem): CabinetItem {
  const merged = [
    ...item.purposeTags.map((label) => ({ kind: "purpose", label })),
  ];
  return { ...item, displayTags: merged.slice(0, 1), extraTagCount: 0 };
}

interface IndexPageData {
  riskCounts: ReturnType<typeof riskCounts>;
  expandedIds: string[];
  stageLabel: string;
  isExample: boolean;
  isFiltered: boolean;
  hasActiveFilters: boolean;
  cabinetCount: number;
  expiringCount: number;
  expiredCount: number;
  pendingCount: number;
  attentionMedicineCount: number;
  attentionMedicineIds: string[];
  attentionStocktake: boolean;
  attentionUnavailable: boolean;
  lowStockCount: number;
  missingInfoCount: number;
  keyword: string;
  searchRevision: number;
  filterKind: CabinetFilter;
  filterLabel: string;
  filterSummary: string;
  filters: Array<{ id: CabinetFilter; label: string; count: number }>;
  selectedPopulations: string[];
  selectedPurposes: string[];
  populationChips: FilterChip[];
  purposeChips: FilterChip[];
  sortKey: string;
  sortLabels: string[];
  sortIndex: number;
  familyName: string;
  items: CabinetItem[];
  itemGroups: Array<{ title: string; items: CabinetItem[] }>;
  allItems: CabinetItem[];
  loading: boolean;
  errorMessage: string;
  /** 刷新失败但仍在展示上次读取的库存（M1：不清空已加载列表）。 */
  errorStale: boolean;
  highlightedId: string;
  savedMessage: string;
  filterPanel: string;
  statusMoreExpanded: boolean;
}

Page({
  data: {
    riskCounts: riskCounts([]), expandedIds: [] as string[],
    stageLabel: "药箱首页",
    isExample: false,
    isFiltered: false,
    hasActiveFilters: false,
    cabinetCount: 0,
    expiringCount: 0,
    expiredCount: 0,
    pendingCount: 0,
    attentionMedicineCount: 0,
    attentionMedicineIds: [] as string[],
    attentionStocktake: false,
    attentionUnavailable: false,
    lowStockCount: 0,
    missingInfoCount: 0,
    keyword: "",
    searchRevision: 0,
    filterKind: "all" as CabinetFilter,
    filterLabel: "全部",
    filterSummary: "全部",
    filters: [] as Array<{ id: CabinetFilter; label: string; count: number }>,
    /** 人群多选：空数组 = 不筛选；同维度任一匹配即命中。 */
    selectedPopulations: [] as string[],
    /** 用途多选：空数组 = 不筛选；同维度任一匹配即命中。 */
    selectedPurposes: [] as string[],
    populationChips: chipOptions(POPULATION_CHIPS, []),
    purposeChips: chipOptions(PURPOSE_CHIPS, []),
    /** 排序：最早管理截止升序（默认）/降序/名称；未知日期始终置末。 */
    sortKey: "deadline_asc",
    sortLabels: ["最早截止在前", "最早截止在后", "名称 A-Z", "最近添加"],
    sortIndex: 0,
    familyName: "",
    items: [] as CabinetItem[],
    itemGroups: [] as Array<{ title: string; items: CabinetItem[] }>,
    allItems: [] as CabinetItem[],
    loading: true,
    errorMessage: "",
    errorStale: false,
    highlightedId: "",
    savedMessage: "",
    filterPanel: "",
    statusMoreExpanded: false,
    filtersVisible: false,
  },

  redirecting: false,

  /** 缩略图代次：每次新的 loadCovers 自增，令此刻仍在途的旧下载回写作废（对齐 R10/R11 纪律）。 */
  coverToken: 0,
  refreshSeq: 0,
  displayedIdentity: null as ReturnType<typeof captureSessionIdentity> | null,
  coverCacheOwner: "",
  /** coverPhotoId → 本地临时路径缓存，只能用于捕获到的家庭范围。 */
  coverCache: null as Map<string, string> | null,

  onHide() { ++this.refreshSeq; ++this.coverToken; },
  onUnload() { ++this.refreshSeq; ++this.coverToken; this.coverCache = null; },
  onShow() {
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh().then(() => wx.stopPullDownRefresh());
  },

  clearPrivateView(): void {
    ++this.coverToken;
    this.coverCacheOwner = "";
    this.coverCache = null;
    this.setData({ allItems: [], items: [], itemGroups: [], expandedIds: [], riskCounts: riskCounts([]), cabinetCount: 0, familyName: "", errorMessage: "", errorStale: false, loading: true,
      highlightedId: "", savedMessage: "",
      expiredCount: 0, expiringCount: 0, lowStockCount: 0, missingInfoCount: 0, pendingCount: 0,
      attentionMedicineCount: 0, attentionMedicineIds: [], attentionStocktake: false, attentionUnavailable: false });
  },

  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    ++this.coverToken; // 新列表必须使上一轮封面下载失效。
    this.setData({ loading: true, errorMessage: "", errorStale: false });
    let identity = captureSessionIdentity();
    const shown = this.displayedIdentity;
    if (shown === null || shown.generation !== identity.generation || shown.token !== identity.token) {
      this.displayedIdentity = identity;
      this.coverCacheOwner = "";
      this.coverCache = null;
      this.setData({ allItems: [], items: [], itemGroups: [], expandedIds: [], riskCounts: riskCounts([]), cabinetCount: 0, familyName: "", errorMessage: "", errorStale: false,
        expiredCount: 0, expiringCount: 0, lowStockCount: 0, missingInfoCount: 0, pendingCount: 0,
        attentionMedicineCount: 0, attentionMedicineIds: [], attentionStocktake: false, attentionUnavailable: false });
    }
    // M1：刷新失败时若已有当前家庭的列表，保留旧库存并提示，不清空展示。
    const retainedList = (this.data as IndexPageData).allItems.length > 0;
    const current = (): boolean => seq === this.refreshSeq && isCurrentSession(identity);
    if (readToken() === "") {
      if (current() && !this.redirecting) {
        this.redirecting = true;
        wx.reLaunch({ url: "/pages/login/login" });
      }
      return;
    }
    this.redirecting = false;
    const acceptFailure = (error: unknown): boolean => {
      if (seq !== this.refreshSeq) return false;
      if (isCurrentSession(identity)) return true;
      if (error instanceof ApiError && error.invalidatedSession && isCurrentSession(error.invalidatedSession)) {
        identity = error.invalidatedSession;
        return true;
      }
      return false;
    };
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
    } catch (error) {
      if (!acceptFailure(error)) return;
      if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
        this.clearPrivateView();
        wx.reLaunch({ url: "/pages/login/login" });
        return;
      }
      if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
        this.clearPrivateView();
        wx.reLaunch({ url: "/pages/family-entry/family-entry" });
        return;
      }
      this.showUnavailable(error, retainedList);
      return;
    }
    if (!current()) return;
    try {
      const family = await api.getCurrentFamily();
      if (!current()) return;
      // 首页需要支持已归档筛选，默认视图仍只展示未归档药品。
      const list = await api.listMedicines(true);
      if (!current()) return;
      const owner = scopedStorageKey("cabinet-cover-cache") ?? "";
      if (owner !== this.coverCacheOwner) {
        this.coverCacheOwner = owner;
        this.coverCache = null;
      }
      this.applyMedicines(list.medicines, family.family.name);
      void this.loadCovers();
      if (typeof api.getPendingNotifications === "function") {
        try {
          const pending = await api.getPendingNotifications();
          if (!current()) return;
          this.applyAttention(inventoryChecks(list.medicines, pending.items));
        } catch (error) {
          if (!acceptFailure(error)) return;
          if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
            this.clearPrivateView();
            wx.reLaunch({ url: "/pages/login/login" });
            return;
          }
          if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
            this.clearPrivateView();
            wx.reLaunch({ url: "/pages/family-entry/family-entry" });
            return;
          }
          if (error instanceof ApiError && error.statusCode === 403 && error.code === "FORBIDDEN") {
            this.applyAttention(inventoryChecks(list.medicines, []));
            return;
          }
          this.setData({ attentionMedicineCount: 0, attentionMedicineIds: [], attentionStocktake: false,
            pendingCount: 0, attentionUnavailable: true });
          this.applyFilter();
        }
      }
    } catch (error) {
      if (!acceptFailure(error)) return;
      if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
        this.clearPrivateView();
        wx.reLaunch({ url: "/pages/login/login" });
        return;
      }
      if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
        this.clearPrivateView();
        wx.reLaunch({ url: "/pages/family-entry/family-entry" });
        return;
      }
      this.showUnavailable(error, retainedList);
    }
  },

  applyMedicines(medicines: MedicationSummary[], familyName: string): void {
    const allItems = medicines.map(toCabinetItem);
    this.setData({ isExample: false, familyName, allItems, loading: false, errorMessage: "", errorStale: false, stageLabel: "药箱首页" });
    const highlightKey = scopedStorageKey("cabinet-saved-highlight");
    let id: string | undefined;
    try {
      if (highlightKey) {
        id = wx.getStorageSync(highlightKey) as string | undefined;
        if (id) wx.removeStorageSync(highlightKey);
      }
    } catch {
      // 高亮是纯展示增强；本地存储不可用不能阻断首页数据。
    }
    if (id) this.setData({ highlightedId: id });
    this.applyFilter();
    if (id) this.setData({ savedMessage: this.data.items.some((item) => item.id === id) ? "已添加，药品在下方突出显示；可继续添加或点开查看。" : "已保存，当前筛选未显示；可点击查看，筛选保持原样。" });
  },

  applyAttention(items: PendingNotificationSummary[]): void {
    const actionable = items.filter((item) => item.type !== "leaflet_missing");
    const ids = [...new Set(actionable.map((item) => item.medicineId).filter((id): id is string => typeof id === "string" && id !== ""))];
    this.setData({ attentionMedicineIds: ids, attentionMedicineCount: ids.length, pendingCount: ids.length,
      attentionStocktake: actionable.some((item) => item.type === "stocktake_due" && item.medicineId === null),
      attentionUnavailable: false });
    this.applyFilter();
  },

  /**
   * 首页缩略图（S5-A）：私有封面接口需带 Bearer，<image> 无法直接带头，
   * 复用详情的 downloadLeafletPhoto 下载到本地临时路径再展示。
   * - 按 coverPhotoId 缓存，切 tab 回前台不重复下载；
   * - coverToken 代次守卫：新一次刷新会令此刻仍在途的旧下载回写作废（对齐 R10/R11）；
   * - 任何失败都保持占位、不影响列表其余内容。
   */
  async loadCovers(): Promise<void> {
    if (typeof api.downloadLeafletPhoto !== "function") return;
    const initial = this.data as IndexPageData;
    const targets = initial.allItems.filter((item) => item.coverPhotoId !== "" && item.coverPhotoPath === "");
    if (targets.length === 0) return;
    const cache = this.coverCache ?? (this.coverCache = new Map<string, string>());
    const token = (this.coverToken += 1);
    const identity = captureSessionIdentity();
    const current = (): boolean => token === this.coverToken && isCurrentSession(identity);
    const resolved = new Map<string, string>();
    for (const item of targets.slice(0, 60)) {
      if (!current()) return;
      const cached = cache.get(item.coverPhotoId);
      if (cached !== undefined) {
        resolved.set(item.id, cached);
        continue;
      }
      try {
        const tempFilePath = await api.downloadLeafletPhoto(item.id, item.coverPhotoId);
        if (!current()) return;
        if (typeof tempFilePath === "string" && tempFilePath !== "") {
          cache.set(item.coverPhotoId, tempFilePath);
          resolved.set(item.id, tempFilePath);
        }
      } catch {
        if (!current()) return;
      }
    }
    if (!current() || resolved.size === 0) return;
    const latestData = this.data as IndexPageData;
    const allItems = latestData.allItems.map((entry) => {
      const path = resolved.get(entry.id);
      return path === undefined ? entry : { ...entry, coverPhotoPath: path };
    });
    this.setData({ allItems });
    this.applyFilter();
  },

  showUnavailable(error: unknown, retainLoadedList = false): void {
    const message = error instanceof ApiError ? error.message : "服务暂时不可用，请稍后重试";
    // M1：已加载过当前家庭的库存时，刷新失败只降级提示；旧列表与计数保持可读。
    if (retainLoadedList && (this.data as IndexPageData).allItems.length > 0) {
      this.setData({
        stageLabel: "暂时无法更新",
        loading: false,
        errorStale: true,
        errorMessage: message,
      });
      return;
    }
    this.setData({
      stageLabel: "暂时无法连接",
      loading: false,
      isExample: false,
      familyName: "",
      allItems: [],
      items: [],
      itemGroups: [], expandedIds: [], riskCounts: riskCounts([]),
      cabinetCount: 0,
      expiredCount: 0,
      expiringCount: 0,
      lowStockCount: 0,
      missingInfoCount: 0,
      pendingCount: 0,
      attentionMedicineCount: 0,
      attentionMedicineIds: [],
      attentionStocktake: false,
      attentionUnavailable: false,
      errorMessage: message,
      errorStale: false,
    });
  },

  applyFilter(searchText?: string): void {
    const data = this.data as IndexPageData;
    const rawKeyword = searchText ?? data.keyword;
    const keyword = rawKeyword.trim().toLocaleLowerCase();
    const matches = data.allItems.filter((item) => {
      const matchesKeyword = keyword === "" || item.searchText.includes(keyword);
      const matchesArchive = data.filterKind === "archived" ? item.isArchived : !item.isArchived;
      // 人群/用途多选：同一维度任选匹配（some），不同维度需同时满足。
      const matchesPopulation = data.selectedPopulations.length === 0 ||
        item.populationTags.some((tag) => data.selectedPopulations.includes(tag.kind));
      const matchesPurpose = data.selectedPurposes.length === 0 ||
        item.purposeTags.some((label) => data.selectedPurposes.includes(label));
      return matchesKeyword && matchesArchive && matchesPopulation && matchesPurpose;
    }).map(item => atLocation(item, keyword, data.filterKind));
    const expiredCount = matches.filter(item => item.risks.includes("expired")).length;
    const expiringCount = matches.filter(item => item.risks.includes("expiry_due") && !item.risks.includes("expired")).length;
    const lowStockCount = matches.filter(item => item.risks.includes("low_stock")).length;
    const missingInfoCount = matches.filter(item => item.needsInfo).length;
    const filtered = matches.filter(item => {
      switch (data.filterKind) {
        case "archived":
        case "all": return true;
        case "expiring": return item.risks.includes("expired") || item.risks.includes("expiry_due");
        case "low": return item.risks.includes("low_stock");
        case "missing": return item.needsInfo;
        case "opened": return item.openedText !== "";
        case "unknown": return item.hasUnknownQuantity || item.hasUnknownExpiry;
        case "exhausted": return item.isExhausted;
        case "pending": return data.attentionMedicineIds.includes(item.id);
        default: return item.risks.includes(data.filterKind);
      }
    });
    const items = filtered.map(item => ({
      ...withDisplayTags(item), expanded: data.expandedIds.includes(item.id),
    })).sort((left, right) => {
      if (data.sortKey === "recent") return right.updatedAt.localeCompare(left.updatedAt);
      if (data.sortKey === "name") return left.name.localeCompare(right.name, "zh-Hans-CN");
      // B19：未知日期两种方向都置末；已知日期按方向比较，同日期保持稳定排序。
      if (left.earliestDate === null && right.earliestDate === null) return 0;
      if (left.earliestDate === null) return 1;
      if (right.earliestDate === null) return -1;
      const compared = left.earliestDate.localeCompare(right.earliestDate);
      return data.sortKey === "deadline_desc" ? -compared : compared;
    });
    const tagFiltersActive = data.selectedPopulations.length > 0 || data.selectedPurposes.length > 0 || data.sortKey !== "deadline_asc";
    const labels: Record<CabinetFilter, string> = { all: "全部", expiring: "临期/过期", expired: "已过期", low: "库存不足", missing: "资料完善建议", opened: "已开封", archived: "已归档", unknown: "数量/日期未知", exhausted: "已用完", pending: "需关注", expiry_due: "临期", low_stock: "低库存", needs_check: "待核对" };
    const populations = POPULATION_CHIPS.filter((chip) => data.selectedPopulations.includes(chip.value)).map((chip) => chip.label);
    const summary = [labels[data.filterKind], ...populations, ...data.selectedPurposes, data.sortLabels[data.sortIndex]].join(" · ");
    const hasActiveFilters = data.filterKind !== "all" || tagFiltersActive;
    const isFiltered = keyword !== "" || hasActiveFilters;
    const itemGroups = items.length === 0 ? [] : isFiltered
      ? [{ title: "筛选结果", items }]
      : [
        { title: "需要关注", items: items.filter((item) => item.attentionLabel !== "") },
        { title: "其他库存", items: items.filter((item) => item.attentionLabel === "") },
      ].filter((group) => group.items.length > 0);
    this.setData({ keyword: rawKeyword, expiredCount, expiringCount, lowStockCount, missingInfoCount,
      filters: [
        { id: "expiring", label: "临期 / 过期", count: expiredCount + expiringCount },
        { id: "low", label: "库存不足", count: lowStockCount },
        { id: "missing", label: "待补资料", count: missingInfoCount },
      ],
      items, itemGroups, riskCounts: riskCounts(matches), cabinetCount: data.allItems.filter((item) => !item.isArchived).length,
      filterLabel: labels[data.filterKind], filterSummary: summary, hasActiveFilters,
      isFiltered });
  },

  onTogglePopulation(event: { currentTarget: { dataset: { value?: string } } }): void {
    const value = event.currentTarget.dataset.value;
    if (!value) return;
    const current = (this.data as IndexPageData).selectedPopulations;
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    this.setData({ selectedPopulations: next });
    this.syncFilterChips();
    this.applyFilter();
  },

  onTogglePurpose(event: { currentTarget: { dataset: { value?: string } } }): void {
    const value = event.currentTarget.dataset.value;
    if (!value) return;
    const current = (this.data as IndexPageData).selectedPurposes;
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    this.setData({ selectedPurposes: next });
    this.syncFilterChips();
    this.applyFilter();
  },

  /** R17：把选中态算进标签数组，模板只读取 item.selected，不在 WXML 里调用方法。 */
  syncFilterChips(): void {
    const data = this.data as IndexPageData;
    this.setData({
      populationChips: chipOptions(POPULATION_CHIPS, data.selectedPopulations),
      purposeChips: chipOptions(PURPOSE_CHIPS, data.selectedPurposes),
    });
  },

  onSortChange(event: { detail: { value: string | number } }): void {
    const value = String(event.detail.value).trim();
    const index = Number(value);
    const keys = ["deadline_asc", "deadline_desc", "name", "recent"];
    if (value === "" || !Number.isInteger(index) || index < 0 || index >= keys.length) return;
    this.setData({ sortIndex: index, sortKey: keys[index] ?? "deadline_asc" });
    this.applyFilter();
  },

  onSelectFilter(event: { currentTarget: { dataset: { kind?: CabinetFilter } } }): void {
    const selected = event.currentTarget.dataset.kind;
    if (!selected) return;
    const current = (this.data as IndexPageData).filterKind;
    this.setData({ filterKind: current === selected ? "all" : selected, filterPanel: "" });
    this.applyFilter();
  },

  onToggleFilters(): void {
    this.setData({ filtersVisible: !this.data.filtersVisible, filterPanel: "" });
  },

  onOpenFilterPanel(event: { currentTarget: { dataset: { panel?: string } } }): void {
    const panel = event.currentTarget.dataset.panel ?? "";
    this.setData({ filterPanel: this.data.filterPanel === panel ? "" : panel,
      ...(panel !== "status" ? { statusMoreExpanded: false } : {}) });
  },
  onToggleStatusMore(): void {
    this.setData({ statusMoreExpanded: !this.data.statusMoreExpanded });
  },
  onViewSaved(): void { if (this.data.highlightedId) wx.navigateTo({ url: `/pages/medicine-detail/medicine-detail?id=${this.data.highlightedId}` }); },
  onClearSearch(): void {
    this.setData({ keyword: "", searchRevision: this.data.searchRevision + 1 });
    this.applyFilter();
  },

  onClearFilters(): void {
    this.setData({ filterKind: "all", selectedPopulations: [], selectedPurposes: [], sortKey: "deadline_asc", sortIndex: 0,
      filterPanel: "", statusMoreExpanded: false });
    this.syncFilterChips();
    this.applyFilter();
  },

  /** 空结果的一次恢复动作；普通“重置筛选”仍保留用户输入的搜索词。 */
  onResetSearch(): void {
    this.setData({ keyword: "", searchRevision: this.data.searchRevision + 1 });
    this.onClearFilters();
  },

  onCloseFilterPanel(): void { this.setData({ filterPanel: "" }); },

  onSearchInput(event: { detail: { value: string }; currentTarget?: { dataset: { revision?: number } } }): void {
    // 仅显式清空时换掉输入框，忽略上一轮输入框迟到的事件。
    const revision = event.currentTarget?.dataset.revision;
    if (revision !== undefined && Number(revision) !== this.data.searchRevision) return;
    // 输入、确认和失焦共享原生值，每个不同的值只提交一次结果。
    const value = event.detail.value;
    if (typeof value === "string" && value !== this.data.keyword) this.applyFilter(value);
  },

  onToggleLocations(event: { currentTarget: { dataset: { id?: string } } }): void {
    const id = event.currentTarget.dataset.id;
    if (!id || !this.data.items.some(item => item.id === id && item.locations.length > 1)) return;
    const ids = this.data.expandedIds;
    this.setData({ expandedIds: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] });
    this.applyFilter();
  },

  onTapMedicine(event: { currentTarget: { dataset: { id?: string } } }): void {
    const id = event.currentTarget.dataset.id;
    if (!id || id.startsWith("example-")) return;
    wx.navigateTo({ url: `/pages/medicine-detail/medicine-detail?id=${id}` });
  },

  onTapAdd(): void {
    wx.navigateTo({ url: "/pages/medicine-edit/medicine-edit" });
  },

  onOpenAttention(): void { wx.switchTab({ url: "/pages/pending/pending" }); },

  onTapFamily(): void {
    wx.navigateTo({ url: "/pages/family-settings/family-settings" });
  },

  onRetry(): void {
    this.refresh();
  },
});
