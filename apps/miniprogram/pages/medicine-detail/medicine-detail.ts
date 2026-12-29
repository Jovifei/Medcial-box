import { stockLocations, stockQuantity } from "../../services/inventory";
import { quantityUnitShort } from "../../services/quantity-units";
import { PURPOSE_TAG_OPTIONS } from "../../services/medicine-tags";
import { api, ApiError, captureSessionIdentity, isCurrentSession } from "../../services/api";
import { ensureLoggedIn } from "../../services/auth";
import { AI_SUMMARY_DISCLAIMER, summarizeMedicine } from "../../services/ai-summary";
import {
  isStrictPositiveInteger,
  isValidExpiryValue,
  parseQuantityByUnit,
  unitAllowsDecimals,
  UNIT_VALUES,
  UNIT_LABELS as UNIT_PICKER_LABELS,
} from "../../services/input-validation";
import type {
  AfterOpeningLimitInput,
  DosageNoteSummary,
  LeafletPhotoSummary,
  MedicationBatchSummary,
  MedicationSummary,
  QuantityUnit,
  SplitBatchPayload,
} from "../../services/api-types";

const UNIT_LABELS: Record<QuantityUnit, string> = {
  tablet: "片",
  capsule: "粒",
  sachet: "袋",
  bottle: "瓶",
  tube: "支",
  box: "盒",
  blister: "板",
  ml: "毫升",
  other: "个单位",
};

interface BatchView {
  id: string;
  quantity: number | null;
  unit: QuantityUnit;
  canSplitOpen: boolean;
  maxOpenQuantity: number;
  unitShort: string;
  title: string;
  quantityText: string;
  expiryText: string;
  storageText: string;
  packageDate: string;
  place: string;
  confirmedText: string;
  state: string;
  openingText: string;
  needsOpeningInfo: boolean;
  canMarkOpened: boolean;
}

interface NoteView {
  id: string;
  ownerLabel: string;
  content: string;
  isMine: boolean;
}

interface LeafletPhotoView extends LeafletPhotoSummary {
  sourceLabel: string;
  sizeText: string;
  typeLabel: string;
}

interface MedicineDetailPageData {
  quantityOriginal: MedicationBatchSummary | null;
  quantityContext: string;
  quantityChange: string;
  quantityReentry: boolean;
  quantityPanelId: string;
  quantityKeyboardHeight: number;
  quantityPanelInput: string;
  quantityPreview: string;
  quantityPanelBusy: boolean;
  medicineId: string;
  medicineSummary: MedicationSummary | null;
  loading: boolean;
  name: string;
  specText: string;
  /** 人群/用途整理标签（R2-d）：kind 决定配色，蓝=成人、绿=儿童、紫=用途。 */
  displayTags: Array<{ kind: string; label: string }>;
  metaText: string;
  brandText: string;
  manufacturerText: string;
  leafletUsage: string;
  leafletPurpose: string;
  leafletText: string;
  leafletBadge: string;
  /** B2 试点：AI 生成的一句话说明摘要，仅作记录参考。 */
  aiSummary: string;
  aiSummaryLoading: boolean;
  aiSummaryError: string;
  aiSummaryDisclaimer: string;
  leafletPhotos: LeafletPhotoView[];
  /** 药盒封面（R2-d 剩余）：私有图片需带鉴权下载，不能直接给 <image> 远程地址。 */
  coverPhotoPath: string;
  coverPhotoLoading: boolean;
  coverPhotoError: string;
  /** 折叠区域（方案 §5.6）：说明书与来源、个人备注、低库存设置。 */
  sections: { leaflet: boolean; notes: boolean; stock: boolean };
  /** 更多操作折叠（UI重构：归档、删除、变更记录、导出）。 */
  moreExpanded: boolean;
  photoLoading: boolean;
  photoUploading: boolean;
  photoBusyId: string;
  photoError: string;
  photoStatus: string;
  batches: BatchView[];
  notes: NoteView[];
  noteInput: string;
  noteSubmitting: boolean;
  noteVisibilityLabels: string[];
  noteVisibilityIndex: number;
  thresholdEnabled: boolean;
  thresholdQuantity: string;
  thresholdUnitIndex: number;
  thresholdUnitLabels: string[];
  thresholdUnitValues: QuantityUnit[];
  stockStatusText: string;
  attentionMessages: Array<{ title: string; text: string; kind: string }>;
  summaryQuantity: string;
  summaryLocations: string;
  summaryBatches: number;
  summaryExpiry: string;
  savingThreshold: boolean;
  restockBusy: boolean;
  busyBatchId: string;
  batchRecords: MedicationBatchSummary[];
  openingSplitBatchId: string;
  openingSplitQuantity: string;
  openingSplitDate: string;
  openingSplitMode: "none" | "day" | "month" | "date";
  openingSplitModeIndex: number;
  openingSplitModeLabels: string[];
  openingSplitValue: string;
  openingSplitSource: string;
  openingSplitPreview: string;
  openingSplitError: string;
  openingSplitBusy: boolean;
}

interface DetailAction {
  medicineId: string;
  identity: ReturnType<typeof captureSessionIdentity>;
  refreshSeq: number;
  /** 备注写入可跨同页读取完成，但离页或清理私有视图后仍失效。 */
  noteSeq?: number;
}

function quantityText(batch: MedicationBatchSummary): string {
  if (batch.quantity === null) return "数量未知";
  if (batch.quantity === 0) return "已用完";
  return `${batch.quantity} ${UNIT_LABELS[batch.unit] ?? "个单位"}`;
}

const emptyQuantity = {
  quantityKeyboardHeight: 0,
  quantityPanelId: "", quantityOriginal: null as MedicationBatchSummary | null, quantityContext: "", quantityChange: "",
  quantityPanelInput: "", quantityPreview: "", quantityReentry: false,
};

function batchContext(batch: MedicationBatchSummary): string {
  const view = toBatchView(batch);
  return [view.place, view.title, view.packageDate].join(" · ");
}

function previewQuantity(batch: MedicationBatchSummary, input: string): string {
  const unit = quantityUnitShort(batch.unit);
  const original = batch.quantity === null ? "数量未知" : batch.quantity + unit;
  const parsed = parseQuantityByUnit(input.trim(), batch.unit);
  const next = !input.trim() ? "数量未知" : parsed === null ? "格式有误" : parsed + unit;
  return "原值 " + original + " → 新值 " + next;
}

function toBatchView(batch: MedicationBatchSummary): BatchView {
  const opened = batch.openedState === "opened";
  const isOpenedPrioritized = batch.managementExpirySource === "opened" && Boolean(batch.openedExpiryDate);
  const openingBasis = isOpenedPrioritized ? batch.expiry.value === null ? "（按已记录的开封期限）" : "（开封期优先，早于包装）" : "";
  const openingText = !opened ? "开封状态未记录" : batch.openedAt === null || batch.openedAt === undefined
    ? "已开封 · 日期待补充"
    : `已开封 · ${batch.openedAt}${batch.openedExpiryDate ? ` · 开封期限至 ${batch.openedExpiryDate}` : ""}${openingBasis}`;
  return {
    id: batch.id,
    quantity: batch.quantity,
    unit: batch.unit,
    canSplitOpen: batch.quantity !== null && batch.quantity > 1,
    maxOpenQuantity: batch.quantity === null ? 0 : Math.max(0, batch.quantity - 1),
    unitShort: UNIT_LABELS[batch.unit] ?? "个单位",
    title: batch.lotNumber == null ? "批次号未记录" : `批次号 ${batch.lotNumber}`,
    quantityText: quantityText(batch),
    expiryText: batch.managementExpiryState?.label ?? batch.expiryState.label,
    packageDate: batch.expiry.precision === "unknown" ? "效期未知" : batch.expiry.value || "效期未知",
    place: batch.storageLocation?.trim() || "位置未填",
    storageText: batch.storageLocation === null ? "存放位置未记录" : `存放位置：${batch.storageLocation}`,
    confirmedText:
      batch.confirmedUnitsPerPackage == null
        ? ""
        : `每包装含 ${batch.confirmedUnitsPerPackage} 个最小单位（本人已确认）`,
    state: (batch.managementExpiryState?.state ?? batch.expiryState.state) === "expiring_soon"
      ? "soon"
      : (batch.managementExpiryState?.state ?? batch.expiryState.state) === "due_this_month"
        ? "due"
        : batch.managementExpiryState?.state ?? batch.expiryState.state,
    openingText,
    needsOpeningInfo: opened && (batch.openedAt === null || batch.openedAt === undefined ||
      ((batch.afterOpeningLimit === null || batch.afterOpeningLimit === undefined) &&
        (batch.openedExpiryDate === null || batch.openedExpiryDate === undefined))),
    canMarkOpened: !opened,
  };
}

function leafletDescription(medicine: MedicationSummary): { text: string; badge: string } {
  const leaflet = medicine.leaflet;
  const parts: string[] = [];
  const push = (title: string, value: string | null): void => {
    if (value !== null && value !== "") parts.push(`${title}：${value}`);
  };
  push("用途", leaflet.purposeSummary);
  push("用法用量", leaflet.packageUsageSummary);
  push("禁忌", leaflet.contraindicationsSummary);
  push("注意事项", leaflet.precautionsSummary);
  const source = leaflet.source === null ? "" : `（来源：${leaflet.source}）`;
  const status = leaflet.reviewStatus === "unverified" ? "未核验" : leaflet.reviewStatus === "user_confirmed" ? "本人已核对" : "资料匹配";
  const summary = parts.length === 0 ? "暂无摘要内容。" : `${parts.join("；")}。`;
  const text = `${status}${source}：${summary}${leaflet.reviewStatus === "unverified" ? "未对照实物说明书前，不作为用药依据。" : "具体以实物说明书及医生或药师指导为准。"}`;
  return { text, badge: status };
}

function toNoteView(note: DosageNoteSummary): NoteView {
  return {
    id: note.id,
    ownerLabel: note.isMine ? "本人" : "家庭成员",
    content: note.content,
    isMine: note.isMine,
  };
}

const PURPOSE_TAG_LABELS: Record<string, string> = Object.fromEntries(PURPOSE_TAG_OPTIONS.map((item) => [item.kind, item.label]));

/** 详情页标签行：蓝=成人、绿=儿童、紫=用途；不作为适龄或适应症判断。 */
function buildDisplayTags(medicine: MedicationSummary): Array<{ kind: string; label: string }> {
  return [
    ...(medicine.populationTags ?? []).map((tag) => ({ kind: tag === "adult" ? "pop-adult" : "pop-child", label: tag === "adult" ? "成人" : "儿童" })),
    ...(medicine.purposeTags ?? []).map((tag) => ({ kind: "purpose", label: PURPOSE_TAG_LABELS[tag] ?? tag })),
  ];
}

function toLeafletPhotoView(photo: LeafletPhotoSummary): LeafletPhotoView {
  const sourceLabels: Record<string, string> = { package_leaflet: "包装内说明书" };
  const size = photo.sizeBytes < 1024 * 1024
    ? `${Math.max(1, Math.round(photo.sizeBytes / 1024))} KB`
    : `${(photo.sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  return {
    ...photo,
    sourceLabel: sourceLabels[photo.source] ?? "家庭成员补拍",
    sizeText: size,
    typeLabel: photo.contentType === "image/png" ? "PNG" : "JPEG",
  };
}

function isUserCancelled(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errMsg" in error &&
    String((error as { errMsg: unknown }).errMsg).includes("cancel");
}

function showError(error: unknown): void {
  const message = error instanceof ApiError ? error.message : "操作失败，请稍后重试";
  wx.showToast({ title: message, icon: "none", duration: 2800 });
}

function shanghaiToday(): string {
  const today = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}-${String(today.getUTCDate()).padStart(2, "0")}`;
}

Page({
  data: {
    ...emptyQuantity,
    quantityPanelBusy: false,
    medicineId: "",
    medicineSummary: null as MedicationSummary | null,
    loading: true,
    name: "",
    specText: "",
    displayTags: [] as Array<{ kind: string; label: string }>,
    metaText: "",
    brandText: "",
    manufacturerText: "",
    leafletUsage: "",
    leafletPurpose: "",
    leafletText: "",
    leafletBadge: "",
    aiSummary: "",
    aiSummaryLoading: false,
    aiSummaryError: "",
    aiSummaryDisclaimer: AI_SUMMARY_DISCLAIMER,
    leafletPhotos: [] as LeafletPhotoView[],
    coverPhotoPath: "",
    coverPhotoLoading: false,
    coverPhotoError: "",
    sections: { leaflet: false, notes: false, stock: false },
    moreExpanded: false,
    photoLoading: false,
    photoUploading: false,
    photoBusyId: "",
    photoError: "",
    photoStatus: "",
    batches: [] as BatchView[],
    notes: [] as NoteView[],
    noteInput: "",
    noteSubmitting: false,
    noteVisibilityLabels: ["仅本人可见", "全家可见"],
    noteVisibilityIndex: 0,
    thresholdEnabled: false,
    thresholdQuantity: "",
    thresholdUnitIndex: 4,
    // R07：阈值单位复用共享单位表（含板/毫升），与整体录入、批次编辑同一处维护，
    // 避免详情阈值把 10ml 误回读成 index0“片”、保存后变 10 tablet。
    thresholdUnitLabels: UNIT_PICKER_LABELS,
    thresholdUnitValues: UNIT_VALUES,
    stockStatusText: "库存待核对",
    attentionMessages: [] as Array<{ title: string; text: string; kind: string }>,
    summaryQuantity: "", summaryLocations: "", summaryBatches: 0,
    summaryExpiry: "",
    savingThreshold: false,
    restockBusy: false,
    busyBatchId: "",
    batchRecords: [] as MedicationBatchSummary[],
    openingSplitBatchId: "",
    openingSplitQuantity: "1",
    openingSplitDate: "",
    openingSplitMode: "none" as MedicineDetailPageData["openingSplitMode"],
    openingSplitModeIndex: 0,
    openingSplitModeLabels: ["不记录", "开封后天数", "开封后月数", "指定截止日期"],
    openingSplitValue: "",
    openingSplitSource: "",
    openingSplitPreview: "",
    openingSplitError: "",
    openingSplitBusy: false,
  },

  onLoad(options: { id?: string }): void {
    if (!options.id) {
      wx.showToast({ title: "缺少药品参数", icon: "none" });
      setTimeout(() => wx.navigateBack(), 900);
      return;
    }
    this.setData({ medicineId: options.id });
  },

  refreshSeq: 0,
  displayedIdentity: null as ReturnType<typeof captureSessionIdentity> | null,
  displayedMedicineId: "",
  noteActionSeq: 0,
  aiSummarySeq: 0,
  photoSeq: 0,
  photoActionSeq: 0,
  coverSeq: 0,
  onHide(): void {
    ++this.refreshSeq; ++this.photoSeq; ++this.coverSeq; ++this.noteActionSeq; ++this.aiSummarySeq;
    this.setData({ noteSubmitting: false, quantityKeyboardHeight: 0 });
  },
  onUnload(): void {
    ++this.refreshSeq; ++this.photoSeq; ++this.coverSeq; ++this.photoActionSeq; ++this.noteActionSeq; ++this.aiSummarySeq;
    this.setData({ noteSubmitting: false });
  },
  onShow(): void {
    if ((this.data as MedicineDetailPageData).medicineId !== "") {
      void this.refresh();
    }
  },

  clearPrivateView(): void {
    ++this.refreshSeq; ++this.photoSeq; ++this.coverSeq; ++this.photoActionSeq; ++this.noteActionSeq; ++this.aiSummarySeq;
    this.setData({ medicineSummary: null, name: "", specText: "", displayTags: [], metaText: "",
      leafletText: "", leafletBadge: "", aiSummary: "", aiSummaryLoading: false, aiSummaryError: "", leafletPhotos: [], batches: [], batchRecords: [],
      notes: [], noteInput: "", noteSubmitting: false, noteVisibilityIndex: 0, stockStatusText: "", thresholdEnabled: false,
      attentionMessages: [], summaryQuantity: "", summaryLocations: "", summaryBatches: 0, summaryExpiry: "",
      thresholdQuantity: "", thresholdUnitIndex: 4, savingThreshold: false, restockBusy: false, busyBatchId: "",
      ...emptyQuantity, quantityPanelBusy: false,
      coverPhotoPath: "", photoError: "", coverPhotoError: "", photoLoading: false,
      coverPhotoLoading: false, photoStatus: "", photoUploading: false, photoBusyId: "", openingSplitBatchId: "", openingSplitPreview: "",
      openingSplitQuantity: "1", openingSplitDate: "", openingSplitMode: "none", openingSplitModeIndex: 0,
      openingSplitValue: "", openingSplitSource: "", openingSplitError: "", openingSplitBusy: false,
      brandText: "", manufacturerText: "", leafletUsage: "", leafletPurpose: "",
      loading: false });
  },

  async refresh(): Promise<void> {
    const medicineId = (this.data as MedicineDetailPageData).medicineId;
    let identity = captureSessionIdentity();
    const shown = this.displayedIdentity;
    if (shown === null || shown.generation !== identity.generation || shown.token !== identity.token ||
        this.displayedMedicineId !== medicineId) {
      this.displayedIdentity = identity;
      this.displayedMedicineId = medicineId;
      // 已离开原家庭或已换药品：清理旧详情在内存中的完整展示投影，不动原数据。
      this.clearPrivateView();
    }
    const seq = ++this.refreshSeq;
    const current = (): boolean => seq === this.refreshSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    // 普通写操作仍由原读取序号拒绝；备注写入单独归属，不能因同页刷新提前解锁。
    this.setData({ loading: true, savingThreshold: false, restockBusy: false,
      busyBatchId: "", quantityPanelBusy: false, openingSplitBusy: false });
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
      if (!current()) return;
      const medicine = await api.getMedicine(medicineId);
      if (!current()) return;
      const notes = await api.listDosageNotes(medicineId);
      if (!current()) return;
      this.applyData(medicine, notes.notes);
      await Promise.all([this.refreshLeafletPhotos(), this.refreshCoverPhoto()]);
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
      showError(error);
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },

  applyData(medicine: MedicationSummary, notes: DosageNoteSummary[]): void {
    const metaParts: string[] = [];
    if (medicine.approvalNumber !== null) metaParts.push(`批准文号：${medicine.approvalNumber}`);
    if (medicine.activeIngredients.length > 0) {
      metaParts.push(`成分：${medicine.activeIngredients.join("、")}`);
    }
    const leaflet = leafletDescription(medicine);
    const threshold = medicine.lowStockThreshold ?? null;
    const stockLabel: Record<string, string> = {
      ok: "库存充足",
      low: "库存不足",
      unknown: "库存待核对",
      exhausted: "已用完",
    };
    const activeBatches = medicine.batches.filter((batch) => batch.dispositionStatus !== "handled");
    const states = activeBatches.map((batch) => batch.managementExpiryState?.state ?? batch.expiryState.state);
    const isExhausted = activeBatches.length > 0 && activeBatches.every((batch) => batch.quantity === 0);
    const attentionMessages: Array<{ title: string; text: string; kind: string }> = [];
    if (!medicine.isArchived && states.includes("expired")) {
      attentionMessages.push({ title: "已过期", text: "有库存已过期或开封期限已到，请查看批次记录。", kind: "danger" });
    } else if (!medicine.isArchived && (states.includes("due_this_month") || states.includes("expiring_soon"))) {
      attentionMessages.push({ title: "临期", text: "有库存接近管理截止日期，请查看批次记录。", kind: "warning" });
    }
    if (!medicine.isArchived && isExhausted) {
      attentionMessages.push({ title: "已用完", text: "当前在库批次的余量均为零。", kind: "danger" });
    } else if (!medicine.isArchived && activeBatches.length > 0 && medicine.stockStatus?.state === "low") {
      const stock = medicine.stockStatus;
      const explanation = threshold !== null && stock.quantity !== null && stock.unit !== null && stock.unit === threshold.unit
        ? `当前 ${stock.quantity}${UNIT_LABELS[stock.unit]}，已达到或低于 ${threshold.quantity}${UNIT_LABELS[threshold.unit]} 的提醒阈值。`
        : "库存已达到提醒条件，请查看批次和低库存设置。";
      attentionMessages.push({ title: "库存不足", text: explanation, kind: "warning" });
    }
    const summaryQuantity = activeBatches.length === 0 ? "暂无在库批次" : stockQuantity(activeBatches);
    const locations = stockLocations(activeBatches);
    const count = locations.filter(location => location.place).length;
    const expiryDates = activeBatches.flatMap((batch) => {
      const date = batch.managementExpiryDate !== undefined
        ? batch.managementExpiryDate
        : batch.expiry.precision === "unknown" ? null : batch.expiry.value;
      if (date === null) return [];
      const monthOnly = batch.expiry.precision === "month" && batch.expiry.value !== null &&
        (batch.managementExpiryDate === undefined || batch.managementExpirySource === "package");
      const [year, month] = date.split("-").map(Number);
      const sortDate = monthOnly && batch.managementExpiryDate === undefined
        ? `${date}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}` : date;
      const suffix = monthOnly ? "（按包装月份）" : batch.managementExpirySource === "opened" ? "（开封期优先）" : "";
      return [{ sortDate, label: `${monthOnly ? batch.expiry.value : date}${suffix}` }];
    }).sort((left, right) => left.sortDate.localeCompare(right.sortDate));
    // 刷新详情不能把尚未确认的版本交给旧草稿。
    const original = this.data.quantityOriginal;
    const latest = original && activeBatches.find(batch => batch.id === original.id);
    const unavailable = original && (!latest || medicine.isArchived);
    if (unavailable) wx.showToast({ title: "这份库存已不可修改", icon: "none" });
    this.setData({
      ...(unavailable ? emptyQuantity : {
        quantityChange: latest && latest.version !== original?.version
          ? "库存已更新 · " + batchContext(latest) + " · " + quantityText(latest) : "",
      }),
      medicineSummary: medicine,
      name: medicine.name,
      specText: medicine.specification ?? "规格未记录",
      displayTags: buildDisplayTags(medicine),
      brandText: medicine.brand ? `品牌：${medicine.brand}` : "",
      manufacturerText: medicine.manufacturer ? `厂家：${medicine.manufacturer}` : "",
      leafletUsage: medicine.leaflet.packageUsageSummary ?? "",
      leafletPurpose: medicine.leaflet.purposeSummary ?? "",
      metaText: metaParts.length === 0 ? "暂无补充资料" : metaParts.join("；"),
      leafletText: leaflet.text,
      leafletBadge: leaflet.badge,
      aiSummary: "",
      aiSummaryLoading: false,
      aiSummaryError: "",
      batches: medicine.batches.map(toBatchView),
      batchRecords: medicine.batches,
      notes: notes.map(toNoteView),
      thresholdEnabled: threshold !== null,
      thresholdQuantity: threshold === null ? "" : String(threshold.quantity),
      thresholdUnitIndex: threshold === null ? 4 : Math.max(0, UNIT_VALUES.indexOf(threshold.unit)),
      stockStatusText: stockLabel[medicine.stockStatus?.state ?? "unknown"] ?? "库存待核对",
      attentionMessages,
      summaryQuantity,
      summaryBatches: activeBatches.length,
      summaryLocations: count ? count + " 处" + (locations.length > count ? " + 未填" : "") : "未填写",
      summaryExpiry: expiryDates[0]?.label ?? "日期未知",
    });
  },

  /** B2 试点：用户主动生成一句话说明摘要；失败保留可重试的错误态，不自动调用。 */
  async onGenerateAiSummary(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    if (data.aiSummaryLoading) return;
    const medicine = data.medicineSummary;
    if (medicine === null) {
      this.setData({ aiSummaryError: "药品资料尚未加载，请稍后重试" });
      return;
    }
    const seq = ++this.aiSummarySeq;
    this.setData({ aiSummaryLoading: true, aiSummaryError: "" });
    try {
      const summary = await summarizeMedicine(medicine);
      if (seq !== this.aiSummarySeq) return;
      this.setData({ aiSummary: summary, aiSummaryLoading: false, aiSummaryError: "" });
    } catch (error) {
      if (seq !== this.aiSummarySeq) return;
      const message = error !== null && typeof error === "object" &&
        typeof (error as { message?: unknown }).message === "string" && (error as { message: string }).message !== ""
        ? (error as { message: string }).message
        : "AI 摘要暂不可用，请稍后重试";
      this.setData({ aiSummaryLoading: false, aiSummaryError: message });
    }
  },

  async refreshLeafletPhotos(): Promise<void> {
    const medicineId = (this.data as MedicineDetailPageData).medicineId;
    if (medicineId === "") return;
    const seq = ++this.photoSeq;
    const identity = captureSessionIdentity();
    const current = (): boolean => seq === this.photoSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    this.setData({ photoLoading: true, photoError: "" });
    try {
      await ensureLoggedIn();
      if (!current()) return;
      const result = await api.listLeafletPhotos(medicineId);
      if (current()) this.setData({ leafletPhotos: result.photos.map(toLeafletPhotoView) });
    } catch (error) {
      if (current()) {
        const message = error instanceof ApiError ? error.message : "暂时无法读取说明书照片";
        this.setData({ leafletPhotos: [], photoError: message });
      }
    } finally {
      if (current()) this.setData({ photoLoading: false });
    }
  },

  onPreviewCover(): void {
    const data = this.data as MedicineDetailPageData;
    const path = data.coverPhotoPath;
    if (!path || this.displayedIdentity === null) return;
    if (this.displayedMedicineId !== data.medicineId || !isCurrentSession(this.displayedIdentity)) { this.clearPrivateView(); return; }
    wx.previewImage({ current: path, urls: [path] });
  },

  photoActionMatchesView(medicineId: string): boolean {
    if (this.displayedIdentity === null || (this.displayedMedicineId === medicineId && isCurrentSession(this.displayedIdentity))) return true;
    this.clearPrivateView();
    return false;
  },

  captureDetailAction(): DetailAction | null {
    const data = this.data as MedicineDetailPageData;
    if (data.medicineId === "" || !this.photoActionMatchesView(data.medicineId)) return null;
    if (this.displayedIdentity === null || data.medicineSummary === null) return null;
    return { medicineId: data.medicineId, identity: this.displayedIdentity, refreshSeq: this.refreshSeq };
  },

  detailActionOwnsView(action: DetailAction): boolean {
    const ownsSequence = action.noteSeq === undefined
      ? action.refreshSeq === this.refreshSeq : action.noteSeq === this.noteActionSeq;
    return ownsSequence && this.displayedIdentity === action.identity &&
      (this.data as MedicineDetailPageData).medicineId === action.medicineId;
  },

  detailActionIsCurrent(action: DetailAction): boolean {
    if (!this.detailActionOwnsView(action)) return false;
    if (isCurrentSession(action.identity)) return true;
    // 只清理此操作仍拥有的旧页面；新家庭、新药品或重新打开的页面不受旧回调影响。
    this.clearPrivateView();
    return false;
  },

  acceptDetailActionFailure(action: DetailAction, error: unknown): boolean {
    if (!this.detailActionOwnsView(action)) return false;
    const current = isCurrentSession(action.identity);
    const ownInvalidation = error instanceof ApiError && error.invalidatedSession !== undefined &&
      isCurrentSession(error.invalidatedSession);
    if (!current && !ownInvalidation) { this.clearPrivateView(); return false; }
    // 本次认证/写请求确认失效时沿用详情刷新已有的恢复路线；旧请求不能导航新页面。
    if (error instanceof ApiError && (error.statusCode === 401 || error.code === "UNAUTHENTICATED")) {
      this.clearPrivateView();
      wx.reLaunch({ url: "/pages/login/login" });
      return false;
    }
    if (error instanceof ApiError && (error.code === "SESSION_SCOPE_CHANGED" || error.code === "FAMILY_NOT_FOUND")) {
      this.clearPrivateView();
      wx.reLaunch({ url: "/pages/family-entry/family-entry" });
      return false;
    }
    if (!current) { this.clearPrivateView(); return false; }
    return true;
  },

  /**
   * 药盒封面：私有图片接口需要 Bearer 鉴权，<image> 无法直接带 header，
   * 因此用 wx.downloadFile 带授权头下载到本地临时文件再展示；
   * 失败时只提示，不影响详情其余内容。
   */
  async refreshCoverPhoto(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const medicineId = data.medicineId;
    const coverId = data.medicineSummary?.coverPhotoId ?? null;
    const seq = ++this.coverSeq;
    const identity = captureSessionIdentity();
    const current = (): boolean => seq === this.coverSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    if (medicineId === "" || coverId === null || coverId === undefined || coverId === "") {
      if (current()) this.setData({ coverPhotoPath: "", coverPhotoError: "", coverPhotoLoading: false });
      return;
    }
    this.setData({ coverPhotoLoading: true, coverPhotoError: "" });
    try {
      await ensureLoggedIn();
      if (!current()) return;
      const tempFilePath = await api.downloadLeafletPhoto(medicineId, coverId);
      if (current()) this.setData({ coverPhotoPath: tempFilePath, coverPhotoLoading: false });
    } catch (error) {
      if (current()) {
        const message = error instanceof ApiError ? error.message : "封面图片读取失败";
        this.setData({ coverPhotoPath: "", coverPhotoError: message, coverPhotoLoading: false });
      }
    }
  },

  async onAddLeafletPhoto(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    if (data.medicineId === "" || data.photoUploading || data.photoBusyId !== "") return;
    if (!this.photoActionMatchesView(data.medicineId)) return;
    const medicineId = data.medicineId;
    const identity = captureSessionIdentity();
    const actionSeq = ++this.photoActionSeq;
    const current = (): boolean => actionSeq === this.photoActionSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    const mediaApi = wx as unknown as {
      showActionSheet?: (options: { itemList: string[]; success: (result: { tapIndex: number }) => void; fail: (error: unknown) => void }) => void;
      chooseMedia?: (options: { count: number; mediaType: string[]; sourceType: string[]; sizeType: string[]; success: (result: { tempFiles: Array<{ tempFilePath: string; size: number }> }) => void; fail: (error: unknown) => void }) => void;
    };
    if (typeof mediaApi.showActionSheet !== "function" || typeof mediaApi.chooseMedia !== "function") {
      this.setData({ photoError: "当前微信版本不支持拍摄或选择照片，请升级微信后重试。" });
      return;
    }
    this.setData({ photoUploading: true, photoError: "", photoStatus: "正在选择照片…" });
    try {
      const sourceIndex = await new Promise<number | null>((resolve) => mediaApi.showActionSheet?.({
        itemList: ["拍摄说明书", "从相册选择"],
        success: (result) => resolve(result.tapIndex),
        fail: () => resolve(null),
      }));
      if (!current()) return;
      if (sourceIndex === null) return;
      if (sourceIndex !== 0 && sourceIndex !== 1) return;
      const source = sourceIndex === 0 ? "camera" : "album";
      const selection = await new Promise<{ tempFiles: Array<{ tempFilePath: string; size: number }> }>((resolve, reject) => mediaApi.chooseMedia?.({
        count: 1,
        mediaType: ["image"],
        sourceType: [source],
        sizeType: ["compressed"],
        success: resolve,
        fail: reject,
      }));
      if (!current()) return;
      const file = selection.tempFiles[0];
      if (!file) {
        this.setData({ photoStatus: "没有选择照片；图片未上传。" });
        return;
      }
      if (!Number.isFinite(file.size) || file.size <= 0 || file.size > 6 * 1024 * 1024) {
        this.setData({ photoError: "照片需为 6 MB 以内的有效 JPEG 或 PNG，请压缩后重试。", photoStatus: "" });
        return;
      }
      const imageBase64 = await new Promise<string>((resolve, reject) => wx.getFileSystemManager().readFile({
        filePath: file.tempFilePath,
        encoding: "base64",
        success: (result) => resolve(String(result.data)),
        fail: reject,
      }));
      if (!current()) return;
      const mimeType = imageBase64.startsWith("/9j/") ? "image/jpeg" :
        imageBase64.startsWith("iVBORw0KGgo") ? "image/png" : null;
      if (mimeType === null) {
        this.setData({ photoError: "这张照片不是支持的 JPEG 或 PNG 格式，图片未上传。", photoStatus: "" });
        return;
      }
      this.setData({ photoStatus: "请确认是否上传这张照片。" });
      const confirmed = await new Promise<boolean>((resolve) => wx.showModal({
        title: "上传说明书照片",
        content: "所选照片将保存到当前家庭药箱的私有图片空间，家庭成员可查看；不会自动发送给识别模型或联网资料服务。是否上传？",
        confirmText: "上传照片",
        cancelText: "暂不上传",
        success: (result) => resolve(result.confirm),
        fail: () => resolve(false),
      }));
      if (!current()) return;
      if (!confirmed) {
        this.setData({ photoStatus: "已取消上传；照片仍只在本机，未上传。" });
        return;
      }
      this.setData({ photoStatus: "正在上传说明书照片到家庭私有图片空间…" });
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!current()) return;
      await api.uploadLeafletPhoto(medicineId, imageBase64, mimeType, "package_leaflet");
      if (!current()) return;
      this.setData({ photoStatus: "说明书照片已保存到家庭私有图片空间。" });
      await this.refreshLeafletPhotos();
    } catch (error) {
      if (!current()) return;
      if (isUserCancelled(error)) {
        this.setData({ photoStatus: "已取消选择；照片未上传。" });
        return;
      }
      const message = error instanceof ApiError ? error.message : "说明书照片上传失败，请稍后重试。";
      this.setData({ photoError: message, photoStatus: "" });
    } finally {
      if (current()) this.setData({ photoUploading: false });
      else if (actionSeq === this.photoActionSeq && !isCurrentSession(identity) && (this.data as MedicineDetailPageData).medicineId === medicineId) this.clearPrivateView();
    }
  },

  async onPreviewLeafletPhoto(event: { currentTarget: { dataset: { id?: string } } }): Promise<void> {
    const photoId = event.currentTarget.dataset.id;
    const data = this.data as MedicineDetailPageData;
    if (!photoId || data.photoBusyId !== "" || data.photoUploading) return;
    if (!this.photoActionMatchesView(data.medicineId)) return;
    const medicineId = data.medicineId;
    const identity = captureSessionIdentity();
    const actionSeq = ++this.photoActionSeq;
    const current = (): boolean => actionSeq === this.photoActionSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    this.setData({ photoBusyId: photoId, photoError: "" });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!current()) return;
      const localPath = await api.downloadLeafletPhoto(medicineId, photoId);
      if (!current()) return;
      await new Promise<void>((resolve, reject) => wx.previewImage({
        current: localPath,
        urls: [localPath],
        success: () => resolve(),
        fail: reject,
      }));
    } catch (error) {
      if (!current()) return;
      if (isUserCancelled(error)) return;
      this.setData({ photoError: error instanceof ApiError ? error.message : "说明书照片预览失败，请重试。" });
    } finally {
      if (current()) this.setData({ photoBusyId: "" });
      else if (actionSeq === this.photoActionSeq && !isCurrentSession(identity) && (this.data as MedicineDetailPageData).medicineId === medicineId) this.clearPrivateView();
    }
  },

  async onDeleteLeafletPhoto(event: { currentTarget: { dataset: { id?: string } } }): Promise<void> {
    const photoId = event.currentTarget.dataset.id;
    const data = this.data as MedicineDetailPageData;
    const photo = data.leafletPhotos.find((item) => item.id === photoId);
    if (!photoId || photo === undefined || data.photoBusyId !== "" || data.photoUploading) return;
    if (!this.photoActionMatchesView(data.medicineId)) return;
    const medicineId = data.medicineId;
    const identity = captureSessionIdentity();
    const actionSeq = ++this.photoActionSeq;
    const current = (): boolean => actionSeq === this.photoActionSeq && isCurrentSession(identity) &&
      (this.data as MedicineDetailPageData).medicineId === medicineId;
    const confirmed = await new Promise<boolean>((resolve) => wx.showModal({
      title: "移除说明书照片",
      content: "移除后已保存的资料和库存保留，但这张原图将不可查看。确定移除？",
      success: (result) => resolve(result.confirm),
      fail: () => resolve(false),
    }));
    if (!current()) {
      if (actionSeq === this.photoActionSeq && !isCurrentSession(identity) && (this.data as MedicineDetailPageData).medicineId === medicineId) this.clearPrivateView();
      return;
    }
    if (!confirmed) return;
    this.setData({ photoBusyId: photoId, photoError: "" });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!current()) return;
      await api.deleteLeafletPhoto(medicineId, photoId);
      if (!current()) return;
      this.setData({ photoStatus: "说明书照片已移除。" });
      await this.refreshLeafletPhotos();
    } catch (error) {
      if (current()) this.setData({ photoError: error instanceof ApiError ? error.message : "说明书照片移除失败，请重试。" });
    } finally {
      if (current()) this.setData({ photoBusyId: "" });
      else if (actionSeq === this.photoActionSeq && !isCurrentSession(identity) && (this.data as MedicineDetailPageData).medicineId === medicineId) this.clearPrivateView();
    }
  },

  onThresholdToggle(event: { detail: { value: boolean } }): void {
    if (this.data.savingThreshold || this.data.loading) return;
    this.setData({ thresholdEnabled: event.detail.value });
  },

  onThresholdQuantityInput(event: { detail: { value: string } }): void {
    if (this.data.savingThreshold || this.data.loading) return;
    this.setData({ thresholdQuantity: event.detail.value });
  },

  onThresholdUnitChange(event: { detail: { value: string | number } }): void {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    if (action === null || data.savingThreshold || data.loading) return;
    const nextIndex = Number(event.detail.value);
    const nextUnit = UNIT_VALUES[nextIndex];
    const currentUnit = UNIT_VALUES[data.thresholdUnitIndex];
    if (nextUnit === undefined || nextUnit === currentUnit) return;
    // 切单位守卫（与整体录入/批次编辑一致）：数字不自动换算，已填值时由用户确认。
    if (data.thresholdQuantity.trim() === "") {
      this.setData({ thresholdUnitIndex: nextIndex });
      return;
    }
    wx.showModal({
      title: "切换单位",
      content: "单位不会自动换算已填的数字。例如把 10 毫升改成 10 片，保存后仍是 10。请核对后再保存。",
      confirmText: "仍要切换",
      cancelText: "保持原单位",
      success: (result) => {
        if (this.detailActionIsCurrent(action) && !this.data.savingThreshold && !this.data.loading && result.confirm) this.setData({ thresholdUnitIndex: nextIndex });
      },
    });
  },

  async onSaveThreshold(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    const medicine = data.medicineSummary;
    if (action === null || medicine === null || data.savingThreshold || data.loading) return;
    let lowStockThreshold: { quantity: number; unit: QuantityUnit } | null = null;
    if (data.thresholdEnabled) {
      // R07：按所选单位解析——毫升允许最多 3 位小数，计件单位仍要求非负整数；
      // 关闭开关＝未知（null），开启且填 0＝阈值为 0，两者语义分开。
      const unit = data.thresholdUnitValues[data.thresholdUnitIndex] ?? "box";
      const parsed = parseQuantityByUnit(data.thresholdQuantity, unit);
      if (parsed === null) {
        wx.showToast({
          title: unitAllowsDecimals(unit) ? "阈值需填写不小于 0 的数字（最多 3 位小数）" : "阈值需填写不小于 0 的整数",
          icon: "none",
        });
        return;
      }
      lowStockThreshold = { quantity: parsed, unit };
    }
    this.setData({ savingThreshold: true });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.updateLowStockThreshold(action.medicineId, { lowStockThreshold, version: medicine.version });
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "库存提醒已保存", icon: "success" });
      this.setData({ savingThreshold: false });
      await this.refresh();
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ savingThreshold: false });
    }
  },

  async onAddToRestock(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    const medicine = data.medicineSummary;
    if (action === null || medicine === null || data.restockBusy) return;
    const threshold = medicine.lowStockThreshold ?? null;
    const unit = threshold?.unit ?? medicine.batches[0]?.unit ?? "box";
    this.setData({ restockBusy: true });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.createRestockItem({
        medicineId: action.medicineId,
        desiredQuantity: threshold?.quantity ?? null,
        unit,
      });
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "已加入补货清单", icon: "success" });
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ restockBusy: false });
    }
  },

  updateOpeningSplitPreview(quantityText: string, batchId: string): void {
    const batch = (this.data as MedicineDetailPageData).batchRecords.find((item) => item.id === batchId);
    const measured = batch !== undefined && unitAllowsDecimals(batch.unit);
    // 计件单位至少要有 2 个才能拆出 1 个；毫升只要余量为正即可继续拆分。
    if (batch === undefined || batch.quantity === null || batch.quantity <= (measured ? 0 : 1)) {
      this.setData({ openingSplitPreview: "", openingSplitError: "此批次数量不足以拆分。" });
      return;
    }
    const unitLabel = UNIT_LABELS[batch.unit] ?? "个单位";
    const openedQuantity = parseQuantityByUnit(quantityText, batch.unit);
    if (openedQuantity === null || openedQuantity <= 0) {
      this.setData({
        openingSplitPreview: "",
        openingSplitError: measured
          ? "开封数量需为大于 0 的毫升数（最多 3 位小数）。"
          : "开封数量必须是 1 到 " + (batch.quantity - 1) + " 之间的整数。",
      });
      return;
    }
    if (openedQuantity >= batch.quantity) {
      this.setData({ openingSplitPreview: "", openingSplitError: "开封数量需小于当前余量 " + batch.quantity + unitLabel + "，须保留正余量。" });
      return;
    }
    const remaining = Math.round((batch.quantity - openedQuantity) * 1000) / 1000;
    this.setData({
      openingSplitPreview: "本次开封 " + openedQuantity + unitLabel + "；未开封余量 " + remaining + unitLabel,
      openingSplitError: "",
    });
  },

  onSplitQuantityInput(event: { detail: { value: string } }): void {
    const data = this.data as MedicineDetailPageData;
    if (data.openingSplitBusy) return;
    const value = event.detail.value;
    this.setData({ openingSplitQuantity: value });
    this.updateOpeningSplitPreview(value, data.openingSplitBatchId);
  },

  onSplitDateChange(event: { detail: { value: string } }): void {
    if ((this.data as MedicineDetailPageData).openingSplitBusy) return;
    this.setData({ openingSplitDate: event.detail.value });
  },

  onSplitLimitModeChange(event: { detail: { value: string | number } }): void {
    if ((this.data as MedicineDetailPageData).openingSplitBusy) return;
    const index = Number(event.detail.value);
    const mode = (["none", "day", "month", "date"] as const)[index] ?? "none";
    this.setData({
      openingSplitMode: mode,
      openingSplitModeIndex: index,
      openingSplitValue: mode === "none" ? "" : this.data.openingSplitValue,
      openingSplitError: "",
    });
  },

  onSplitLimitValueInput(event: { detail: { value: string } }): void {
    if ((this.data as MedicineDetailPageData).openingSplitBusy) return;
    this.setData({ openingSplitValue: event.detail.value, openingSplitError: "" });
  },

  onSplitLimitSourceInput(event: { detail: { value: string } }): void {
    if ((this.data as MedicineDetailPageData).openingSplitBusy) return;
    this.setData({ openingSplitSource: event.detail.value });
  },

  onCancelOpenSplit(): void {
    if ((this.data as MedicineDetailPageData).openingSplitBusy) return;
    this.setData({ openingSplitBatchId: "", openingSplitError: "", openingSplitPreview: "" });
  },

  async onConfirmOpenSplit(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    if (action === null || data.openingSplitBusy || data.openingSplitBatchId === "") return;
    const batch = data.batchRecords.find((item) => item.id === data.openingSplitBatchId);
    const measured = batch !== undefined && unitAllowsDecimals(batch.unit);
    if (batch === undefined || batch.quantity === null || batch.quantity <= (measured ? 0 : 1) || batch.openedState !== "unopened") {
      this.setData({ openingSplitError: "批次信息已变化或未确认未开封，请刷新后重新核对。" });
      return;
    }
    const openedQuantity = parseQuantityByUnit(data.openingSplitQuantity, batch.unit);
    if (openedQuantity === null || openedQuantity <= 0 || openedQuantity >= batch.quantity) {
      this.setData({
        openingSplitError: measured
          ? "开封数量需为大于 0 且小于当前余量 " + batch.quantity + " 的毫升数（最多 3 位小数）。"
          : "开封数量需为 1 到 " + (batch.quantity - 1) + " 之间的整数，至少保留 1 个未开封单位。",
      });
      wx.showToast({ title: "请核对开封数量", icon: "none" });
      return;
    }
    if (!isValidExpiryValue(data.openingSplitDate, "day")) {
      this.setData({ openingSplitError: "请选择有效的开封日期。" });
      wx.showToast({ title: "请选择有效开封日期", icon: "none" });
      return;
    }

    let afterOpeningLimit: AfterOpeningLimitInput | undefined;
    const source = data.openingSplitSource.trim() === "" ? null : data.openingSplitSource.trim();
    if (data.openingSplitMode === "day" || data.openingSplitMode === "month") {
      if (!isStrictPositiveInteger(data.openingSplitValue)) {
        this.setData({ openingSplitError: "开封后期限需填写正整数；不清楚时可选择“不记录”。" });
        wx.showToast({ title: "请核对开封后期限", icon: "none" });
        return;
      }
      afterOpeningLimit = { value: Number(data.openingSplitValue), unit: data.openingSplitMode, source };
    } else if (data.openingSplitMode === "date") {
      if (!isValidExpiryValue(data.openingSplitValue, "day")) {
        this.setData({ openingSplitError: "开封后截止日期需为真实日期 YYYY-MM-DD。" });
        wx.showToast({ title: "请核对开封后截止日期", icon: "none" });
        return;
      }
      afterOpeningLimit = { date: data.openingSplitValue, source };
    }

    const payload: SplitBatchPayload = {
      version: batch.version,
      openedQuantity,
      openedAt: data.openingSplitDate,
      ...(afterOpeningLimit !== undefined ? { afterOpeningLimit } : {}),
      confirmed: true,
    };
    this.setData({ openingSplitBusy: true, openingSplitError: "" });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      const result = await api.openSplitBatch(action.medicineId, batch.id, payload);
      if (!this.detailActionIsCurrent(action)) return;
      const unit = UNIT_LABELS[result.openedBatch.unit] ?? "个单位";
      wx.showToast({
        title: "已开封 " + result.openedBatch.quantity + unit + "，余量 " + (result.remainingBatch?.quantity ?? 0) + unit,
        icon: "success",
      });
      this.setData({ openingSplitBatchId: "", openingSplitPreview: "", openingSplitBusy: false });
      await this.refresh();
    } catch (error) {
      if (!this.acceptDetailActionFailure(action, error)) return;
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
        this.setData({ openingSplitBatchId: "", openingSplitPreview: "" });
        await new Promise<void>((resolve) => wx.showModal({
          title: "库存已被修改",
          content: "拆分未完成，库存没有改变。正在重新读取最新批次，请核对数量后再试。",
          showCancel: false,
          success: () => resolve(),
          fail: () => resolve(),
        }));
        if (!this.detailActionIsCurrent(action)) return;
        this.setData({ openingSplitBusy: false });
        await this.refresh();
      } else {
        const message = error instanceof ApiError ? error.message : "批次拆分失败，请稍后重试。";
        this.setData({ openingSplitError: message });
        showError(error);
      }
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ openingSplitBusy: false });
    }
  },

  async onMarkOpened(event: { currentTarget: { dataset: { id?: string } } }): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    if (action === null) return;
    const batchId = event.currentTarget.dataset.id;
    const batch = data.batchRecords.find((item) => item.id === batchId);
    if (batch === undefined || batch.openedState === "opened" || data.busyBatchId !== "" || data.openingSplitBusy || data.openingSplitBatchId !== "") return;
    if (batch.quantity === 0) {
      wx.showToast({ title: "此批次数量为 0，请先核对库存。", icon: "none" });
      return;
    }
    if (batch.quantity !== null && batch.quantity > 1 && batch.openedState === "unopened") {
      const splitDate = shanghaiToday();
      this.setData({
        openingSplitBatchId: batch.id,
        openingSplitQuantity: "1",
        openingSplitDate: splitDate,
        openingSplitMode: "none",
        openingSplitModeIndex: 0,
        openingSplitValue: "",
        openingSplitSource: "",
        openingSplitError: "",
        openingSplitPreview: "",
      });
      this.updateOpeningSplitPreview("1", batch.id);
      return;
    }
    const openedAt = shanghaiToday();
    const confirmed = await new Promise<boolean>((resolve) => wx.showModal({
      title: "标记为已开封",
      content: batch.quantity !== null && batch.quantity > 1
        ? "当前开封状态未确认是未开封，将整条库存记录标记为今天（" + openedAt + "）开封，不会自动拆分数量。"
        : "将批次记录为今天（" + openedAt + "）开封。开封后的期限需根据说明书或包装自行核对。",
      success: (result) => resolve(result.confirm),
      fail: () => resolve(false),
    }));
    if (!this.detailActionIsCurrent(action) || !confirmed) return;
    this.setData({ busyBatchId: batch.id });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.updateBatch(action.medicineId, batch.id, {
        lotNumber: batch.lotNumber,
        expiry: batch.expiry,
        quantity: batch.quantity,
        unit: batch.unit,
        confirmedUnitsPerPackage: batch.confirmedUnitsPerPackage,
        storageLocation: batch.storageLocation,
        openedState: "opened",
        openedAt,
        afterOpeningLimit: batch.afterOpeningLimit ?? null,
        version: batch.version,
      });
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "已记录开封日期", icon: "success" });
      this.setData({ busyBatchId: "" });
      await this.refresh();
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ busyBatchId: "" });
    }
  },

  onTapEditMedicine(): void {
    const id = (this.data as MedicineDetailPageData).medicineId;
    wx.navigateTo({ url: `/pages/medicine-edit/medicine-edit?id=${id}` });
  },

  onTapMedicinePhotos(): void {
    const id = (this.data as MedicineDetailPageData).medicineId;
    if (id) wx.navigateTo({ url: `/pages/medicine-photos/medicine-photos?id=${encodeURIComponent(id)}` });
  },

  onTapAddBatch(): void {
    const id = (this.data as MedicineDetailPageData).medicineId;
    wx.navigateTo({ url: `/pages/batch-edit/batch-edit?medicineId=${id}` });
  },

  onAdjustQuantity(event: { currentTarget: { dataset: { id?: string } } }): void {
    if (this.captureDetailAction() === null) return;
    const batch = this.data.medicineSummary?.batches.find((item) => item.id === event.currentTarget.dataset.id);
    if (!batch || batch.dispositionStatus === "handled" || this.data.medicineSummary?.isArchived) return;
    const input = batch.quantity === null ? "" : String(batch.quantity);
    this.setData({ ...emptyQuantity, quantityPanelId: batch.id, quantityOriginal: { ...batch },
      quantityContext: batchContext(batch), quantityPanelInput: input, quantityPreview: previewQuantity(batch, input) });
  },
  onReviewQuantity(): void {
    if (!this.captureDetailAction() || this.data.quantityPanelBusy || !this.data.quantityChange || this.data.loading) return;
    const batch = this.data.medicineSummary?.batches.find(item => item.id === this.data.quantityPanelId);
    if (!batch || batch.dispositionStatus === "handled" || this.data.medicineSummary?.isArchived) return;
    const reenter = this.data.quantityReentry || batch.unit !== this.data.quantityOriginal?.unit;
    const input = reenter ? "" : this.data.quantityPanelInput;
    this.setData({ quantityOriginal: { ...batch }, quantityChange: "", quantityContext: batchContext(batch),
      quantityReentry: reenter, quantityPanelInput: input, quantityPreview: previewQuantity(batch, input) });
  },
  onQuantityKeyboard(event: { type: string; detail?: { height?: number } }): void {
    if (!this.data.quantityPanelId) return;
    const height = event.type === "blur" ? 0 : event.detail?.height;
    if (typeof height === "number" && Number.isFinite(height) && height >= 0 && height !== this.data.quantityKeyboardHeight) {
      this.setData({ quantityKeyboardHeight: height });
    }
  },
  onQuantityPanelInput(event: { detail: { value: string } }): void {
    const batch = this.data.quantityOriginal;
    this.setData({ quantityPanelInput: event.detail.value, quantityReentry: false,
      quantityPreview: batch ? previewQuantity(batch, event.detail.value) : "" });
  },
  onCancelQuantityPanel(): void { if (!this.data.quantityPanelBusy) this.setData({ ...emptyQuantity }); },
  onTapQuantityMask(): void {
    if (this.data.quantityPanelBusy) return;
    const batch = this.data.quantityOriginal;
    const current = batch && batch.quantity !== null ? String(batch.quantity) : "";
    if (this.data.quantityPanelInput.trim() !== current) {
      wx.showToast({ title: "请先取消或保存", icon: "none" });
      return;
    }
    this.onCancelQuantityPanel();
  },
  noop(): void {},
  async onSaveQuantityPanel(): Promise<void> {
    const action = this.captureDetailAction();
    if (action === null || this.data.quantityPanelBusy || this.data.quantityChange || this.data.quantityReentry) return;
    const batch = this.data.quantityOriginal;
    if (!batch || batch.id !== this.data.quantityPanelId) return;
    const input = this.data.quantityPanelInput;
    const raw = input.trim();
    const quantity = raw === "" ? null : parseQuantityByUnit(raw, batch.unit);
    if (raw !== "" && quantity === null) { wx.showToast({ title: batch.unit === "ml" ? "毫升允许最多3位小数" : "计件数量需为非负整数", icon: "none" }); return; }
    this.setData({ quantityPanelBusy: true });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.updateBatchQuantity(action.medicineId, batch.id, { quantity, version: batch.version });
      if (!this.detailActionIsCurrent(action)) return;
      // 只收起本次提交的输入；等待回执时新输入的余量或新面板继续留给用户保存。
      if (this.data.quantityPanelId === batch.id && this.data.quantityPanelInput === input) {
        this.setData({ ...emptyQuantity });
      }
      this.setData({ quantityPanelBusy: false });
      await this.refresh();
    } catch (error) {
      if (!this.acceptDetailActionFailure(action, error)) return;
      if (error instanceof ApiError && error.statusCode === 409) {
        wx.showToast({ title: "库存已变动，请重新核对", icon: "none" });
        await this.refresh();
      } else {
        wx.showToast({ title: error instanceof ApiError ? error.message : "余量未保存，请重试", icon: "none" });
      }
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ quantityPanelBusy: false });
    }
  },
  onTapEditBatch(event: { currentTarget: { dataset: { id?: string } } }): void {
    const batchId = event.currentTarget.dataset.id;
    const medicineId = (this.data as MedicineDetailPageData).medicineId;
    if (!batchId) return;
    wx.navigateTo({ url: `/pages/batch-edit/batch-edit?medicineId=${medicineId}&batchId=${batchId}` });
  },

  onTapExport(): void {
    wx.navigateTo({ url: "/pages/export-preview/export-preview" });
  },

  /**
   * 只带入药品身份（ID 与名称）：剂量和时间必须由用户自己填写，
   * 不做任何自动推导。
   * 内部用药计划保留独立创建页。
   */
  onTapCreatePlan(): void {
    const data = this.data as MedicineDetailPageData;
    const id = data.medicineId;
    if (id === "") return;
    const name = encodeURIComponent(data.medicineSummary?.name ?? data.name);
    wx.navigateTo({ url: `/pages/plan-create/plan-create?medicineId=${id}&medicineName=${name}` });
  },

  onToggleSection(event: { currentTarget: { dataset: { section?: string } } }): void {
    const section = event.currentTarget.dataset.section;
    if (section !== "leaflet" && section !== "notes" && section !== "stock") return;
    const sections = (this.data as MedicineDetailPageData).sections;
    this.setData({ [`sections.${section}`]: !sections[section] });
  },

  onToggleMore(): void {
    const expanded = !this.data.moreExpanded;
    this.setData({ moreExpanded: expanded }, () => {
      if (expanded && typeof wx.pageScrollTo === "function") wx.pageScrollTo({ selector: "#more-actions", duration: 200 });
    });
  },

  async onDeleteMedicine(): Promise<void> {
    const action = this.captureDetailAction();
    if (action === null) return;
    const confirmation = await new Promise<boolean>((resolve) => {
      wx.showModal({
        title: "删除药品",
        content: "删除后进入最近删除，30 天内可在“我的 → 最近删除”恢复。确定删除？",
        success: (result) => resolve(result.confirm),
        fail: () => resolve(false),
      });
    });
    if (!this.detailActionIsCurrent(action) || !confirmation) return;
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.deleteMedicine(action.medicineId);
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "已删除", icon: "success" });
      setTimeout(() => { if (this.detailActionIsCurrent(action)) wx.navigateBack(); }, 700);
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    }
  },

  onTapAudit(): void {
    wx.navigateTo({ url: "/pages/audit/audit" });
  },

  onNoteInput(event: { detail: { value: string } }): void {
    this.setData({ noteInput: event.detail.value });
  },

  onNoteVisibilityChange(event: { detail: { value: string | number } }): void {
    this.setData({ noteVisibilityIndex: Number(event.detail.value) });
  },

  async onSubmitNote(): Promise<void> {
    const data = this.data as MedicineDetailPageData;
    const action = this.captureDetailAction();
    if (action === null || data.noteSubmitting) return;
    const input = data.noteInput;
    const visibilityIndex = data.noteVisibilityIndex;
    const content = input.trim();
    if (content === "") {
      wx.showToast({ title: "备注内容不能为空", icon: "none" });
      return;
    }
    const visibility = visibilityIndex === 1 ? "family" : "private";
    action.noteSeq = ++this.noteActionSeq;
    this.setData({ noteSubmitting: true });
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.createDosageNote(action.medicineId, { content, visibility });
      if (!this.detailActionIsCurrent(action)) return;
      if (this.data.noteInput === input && this.data.noteVisibilityIndex === visibilityIndex) {
        this.setData({ noteInput: "" });
      }
      this.setData({ noteSubmitting: false });
      wx.showToast({ title: "备注已添加", icon: "success" });
      await this.refresh();
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    } finally {
      if (this.detailActionIsCurrent(action)) this.setData({ noteSubmitting: false });
    }
  },

  async onDeleteNote(event: { currentTarget: { dataset: { id?: string } } }): Promise<void> {
    const noteId = event.currentTarget.dataset.id;
    const action = this.captureDetailAction();
    if (action === null || !noteId) return;
    const confirmation = await new Promise<boolean>((resolve) => {
      wx.showModal({
        title: "删除备注",
        content: "确定删除这条个人剂量备注？",
        success: (result) => resolve(result.confirm),
        fail: () => resolve(false),
      });
    });
    if (!this.detailActionIsCurrent(action) || !confirmation) return;
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.deleteDosageNote(action.medicineId, noteId);
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "已删除", icon: "success" });
      await this.refresh();
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    }
  },

  async onArchiveMedicine(): Promise<void> {
    const action = this.captureDetailAction();
    if (action === null) return;
    const confirmation = await new Promise<boolean>((resolve) => {
      wx.showModal({
        title: "归档药品",
        content: "归档后药品不进入默认列表与导出（可在导出时显式包含）。确定归档？",
        success: (result) => resolve(result.confirm),
        fail: () => resolve(false),
      });
    });
    if (!this.detailActionIsCurrent(action) || !confirmation) return;
    try {
      await ensureLoggedIn({ allowInteractive: false, rejectScopeChange: true });
      if (!this.detailActionIsCurrent(action)) return;
      await api.archiveMedicine(action.medicineId);
      if (!this.detailActionIsCurrent(action)) return;
      wx.showToast({ title: "已归档", icon: "success" });
      setTimeout(() => { if (this.detailActionIsCurrent(action)) wx.navigateBack(); }, 800);
    } catch (error) {
      if (this.acceptDetailActionFailure(action, error)) showError(error);
    }
  },
});
