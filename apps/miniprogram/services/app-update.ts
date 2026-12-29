/**
 * 应用版本与小程序更新（R2-e / R4 更新链路）：
 * - APP_VERSION 由发布流程维护，"我的 → 版本与更新"展示；
 * - watchForUpdates 使用 wx.getUpdateManager：新版本就绪后提示用户重启，
 *   每个版本只提示一次（按版本号记 storage），不静默重启——
 *   重启前若有未保存草稿，给出「保存并重启 / 放弃草稿并重启 / 稍后」三选，
 *   保存失败则延期更新（R14），不把"提示先保存"当成保存措施；
 * - 功能介绍（release notes）每个版本只自动弹一次，"版本与更新"可再次查看；
 *   每次最多展示三项重点改进，不写营销话术。
 */

import { clearDirtyDraft, peekDirtyDraft } from "./draft-guard";

export const APP_VERSION = "1.2.5";

export interface ReleaseNote {
  version: string;
  date: string;
  summary?: string;
  items: string[];
}

/** 新版本重点改进：只列用户能直接感知的变化，最多三项。 */
export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: "1.2.5",
    summary: "数量和有效期更易核对，盘点时可避免重复保存。",
    date: "2026-11-18",
    items: ["数量与效期显示更准确：单位统一中文，未知单位标注待核对；月精度效期标注按包装月份；「已用完」口径统一。", "计划与盘点交互完善：全部筛选空态更准确、盘点保存有禁用状态、详情余量弹层可点遮罩关闭。"],
  },
  {
    version: "1.2.4",
    date: "2026-11-18",
    items: ["药品详情新增 AI 说明摘要，可主动生成并标注「AI 生成，请以说明书为准」。", "药品拍照识别切换云端视觉模型，识别结果仍需人工核对后才入档。", "保留首页大字号/窄屏可读性修复与刷新失败保留库存。"],
  },
  {
    version: "1.2.3",
    date: "2026-11-17",
    items: ["大字号和窄屏下首页更易读：日期不再拆行，余量与效期上下排列，筛选按钮不折行，搜索提示完整显示。", "首页刷新失败时保留上次读取的库存并提示重试。"],
  },
  {
    version: "1.2.2",
    date: "2026-11-17",
    items: ["首页刷新失败时保留上次读取的库存并提示重试，不再清空已加载的药箱列表。"],
  },
  {
    version: "1.2.1",
    date: "2026-11-08",
    items: ["安卓 App 全部页面接入苹果风玻璃导航栏，药品详情操作菜单改为 iOS 操作单。", "全局深色模式与字号三档（小/标准/大）保持一致体验。", "统一卡片圆角、页边距与标题字号，视觉更整齐。"],
  },
  {
    version: "1.2.0",
    date: "2026-11-07",
    items: ["安卓 App 苹果风改版：毛玻璃导航、紧凑首页列表、新增家庭设置与提醒通知设置页。", "新增字号三档（小/标准/大），在「我的→字体大小」切换，全局生效，适配不同人群。", "家庭设置支持盘点频率、成员转让与移出；提醒时间与渠道可随时调整。"],
  },
  {
    version: "1.1.3",
    date: "2026-10-31",
    items: ["首页筛选和药品卡片信息层级更清晰。", "录入页在大字号和窄屏下更容易核对与保存。", "离线 QA 继续拒绝未审核的界面标签和原生能力。"],
  },
  {
    version: "1.1.1",
    date: "2026-10-27",
    items: [
      "药箱、用药计划和我的三个入口更清晰，家庭操作集中到家庭管理。",
      "录入和详情突出照片、库存与有效期，多个识别结果可逐图核对。",
      "识别后只展开需要核对的资料，低频字段、首页状态筛选和来源备份范围收纳清楚。",
    ],
  },
  {
    version: "1.0.6",
    date: "2026-10-25",
    items: [
      "拍照扫码只生成待核对候选；追溯码自动提取前段商品码查询，序列号不混入批号。",
      "导出与候选输出中文用途标签（含抗感染），按规格预填袋/支/粒等单位，尊重人工选择。",
      "家庭入口改为先选家庭一键进入，创建与邀请收起为次要入口；保存后自动清理未完成草稿。",
    ],
  },
  {
    version: "1.0.5",
    date: "2026-10-15",
    items: [
      "补拍保留原照片，保存全部图片，可选择最新正面作为封面。",
      "扫码保留原码，区分不支持的码与无匹配资料，联网查询前明确提示。",
      "加强资料查询重试、照片草稿恢复和上线前回归验证。",
    ],
  },
  {
    version: "1.0.4",
    date: "2026-10-13",
    items: [
      "底部入口保持单行居中，编辑时可保留草稿后返回药箱。",
      "提高库存和效期文字可读性，开封期限注明实际计算依据。",
      "药品用途由本人核对，资料查询区分未配置、服务失败和无匹配。",
    ],
  },
  {
    version: "1.0.3",
    date: "2026-10-07",
    items: [
      "统一药品录入与日期选择，照片草稿失败时可继续恢复。",
      "药箱归档、低库存、未知库存与待补资料筛选口径统一。",
      "加强账号切换、网络失败与发布包安全边界。",
    ],
  },
  {
    version: "0.2.0-s0s1r1",
    date: "2026-10-01",
    items: [
      "新增用药计划：照护对象、每日时间点、今日安排与服用确认，纠正会保留操作历史。",
      "数量支持毫升（最多三位小数）与“板”，切换单位不再自动换算旧数字。",
      "药箱首页支持按人群与用途组合筛选，并按有效期或名称排序。",
    ],
  },
];

const UPDATE_PROMPT_KEY = "update:prompted-version";
const RELEASE_NOTES_KEY = "update:release-notes-version";

export function currentReleaseNote(): ReleaseNote | null {
  return RELEASE_NOTES.find((note) => note.version === APP_VERSION) ?? null;
}

export function releaseNotesSeen(): boolean {
  try {
    return String(wx.getStorageSync(RELEASE_NOTES_KEY) ?? "") === APP_VERSION;
  } catch {
    return false;
  }
}

export function markReleaseNotesSeen(): void {
  try {
    wx.setStorageSync(RELEASE_NOTES_KEY, APP_VERSION);
  } catch {
    // 本地存储不可用时静默：最坏情况是本版本再次展示一次。
  }
}

/**
 * 新版本首次进入时展示功能介绍（最多三项），每个版本仅一次。
 * 与安装更新提示分开：这里只做介绍，不打断未保存的录入。
 */
export function showReleaseNotesIfNeeded(): boolean {
  const note = currentReleaseNote();
  if (note === null || releaseNotesSeen()) return false;
  markReleaseNotesSeen();
  if (typeof wx.showModal !== "function") return false;
  wx.showModal({
    title: `版本 ${note.version} 更新`,
    content: note.summary ?? note.items.slice(0, 3).join("\n"),
    showCancel: false,
    confirmText: "知道了",
  });
  return true;
}

export function watchForUpdates(): void {
  if (typeof wx === "undefined" || typeof wx.getUpdateManager !== "function") {
    // 开发者工具与部分环境没有该 API；直接返回，不影响启动。
    return;
  }
  const manager = wx.getUpdateManager();
  manager.onUpdateReady(() => {
    const prompted = readPromptedVersion();
    if (prompted === APP_VERSION) return;
    markPrompted(APP_VERSION);
    wx.showModal({
      title: "新版本已就绪",
      content: `新版本（${APP_VERSION}）已下载完成。重启会关闭当前页面；如正在填写计划或药品信息，请先处理未保存的草稿。`,
      confirmText: "处理并重启",
      cancelText: "稍后",
      success: (result) => {
        if (result.confirm) void confirmRestart(manager);
      },
    });
  });
  manager.onUpdateFailed(() => {
    wx.showToast({ title: "新版本下载失败，可删除小程序后重新打开", icon: "none", duration: 3000 });
  });
}

/**
 * 重启前处理未保存草稿（R14）：有脏草稿时给出「保存并重启 / 放弃草稿并重启 / 稍后」三选；
 * 保存失败则延期更新（不重启），把选择权交回用户。无草稿时直接重启。
 */
async function confirmRestart(manager: { applyUpdate: () => void }): Promise<void> {
  const draft = peekDirtyDraft();
  if (draft === null) {
    manager.applyUpdate();
    return;
  }
  if (typeof wx.showActionSheet !== "function") {
    // 极少数环境没有 action sheet：退回二选一，默认不重启以保护草稿。
    wx.showModal({
      title: "有未保存的草稿",
      content: `${draft.label}重启会丢失它。是否放弃草稿并重启？`,
      confirmText: "放弃并重启",
      cancelText: "稍后",
      success: (result) => {
        if (result.confirm) {
          clearDirtyDraft();
          manager.applyUpdate();
        }
      },
    });
    return;
  }
  wx.showActionSheet({
    itemList: ["保存并重启", "放弃草稿并重启", "稍后再说"],
    success: async (choice) => {
      const tapIndex = choice.tapIndex;
      if (tapIndex === 2) return; // 稍后再说：继续编辑，不重启。
      if (tapIndex === 1) {
        clearDirtyDraft();
        manager.applyUpdate();
        return;
      }
      try {
        await draft.save();
        clearDirtyDraft();
        manager.applyUpdate();
      } catch {
        wx.showToast({ title: "保存失败，已延期更新；请稍后重试或手动保存", icon: "none", duration: 3000 });
      }
    },
    fail: () => {
      // 用户取消 action sheet：视为"稍后再说"，不重启。
    },
  });
}

function readPromptedVersion(): string {
  try {
    return String(wx.getStorageSync(UPDATE_PROMPT_KEY) ?? "");
  } catch {
    return "";
  }
}

function markPrompted(version: string): void {
  try {
    wx.setStorageSync(UPDATE_PROMPT_KEY, version);
  } catch {
    // 本地存储不可用时静默：最坏情况是本版本再次提示一次。
  }
}
