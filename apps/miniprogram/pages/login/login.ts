import { api, ApiError, readToken } from "../../services/api";
import { API_BASE } from "../../services/config";
import { ensureLoggedIn, loginWithWechat } from "../../services/auth";

interface LoginPageData {
  submitting: boolean;
  errorMessage: string;
}

function loginFailure(error: unknown, phase: "restore" | "login"): string {
  if (error instanceof ApiError) {
    if (error.statusCode === 401 && phase === "restore") return "登录已过期，请重新登录。";
    if (error.statusCode >= 500) return "药箱服务暂不可用，请稍后再试。";
    if (error.statusCode === 429) return "操作频繁，请稍后再试。";
    if (error.code === "NETWORK_ERROR") {
      if (/^http:\/\/127\.0\.0\.1:\d+$/.test(API_BASE)) {
        return "本机预览未连接。请检查 USB 和试用服务。如未开启调试，在「我的 → 版本与更新」连点 5 次「当前版本」，再重扫预览码。";
      }
      return "连接失败，请检查网络后重试。";
    }
  }
  return phase === "restore" ? "未能恢复登录，请重新登录。" : "微信登录未完成，请重试。";
}

function decode(value: string | undefined): string {
  if (typeof value !== "string" || value === "") return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

Page({
  data: {
    guestExpanded: false,
    submitting: false,
    errorMessage: "",
  },

  redirectPath: "",
  invitationCode: "",
  authEpoch: 0,

  onLoad(options: Record<string, string | undefined>): void {
    this.redirectPath = decode(options.redirect);
    this.invitationCode = decode(options.code).trim();
    if (readToken() !== "") void this.restoreSession();
  },

  onUnload(): void { this.authEpoch += 1; },

  onExplore(): void { this.setData({ guestExpanded: !this.data.guestExpanded }); },
  async restoreSession(): Promise<void> {
    const epoch = this.authEpoch;
    try {
      await ensureLoggedIn({ allowInteractive: false });
      if (epoch !== this.authEpoch) return;
      const me = await api.getAuthMe();
      if (epoch !== this.authEpoch) return;
      const target = this.invitationCode ? `/pages/invite/invite?code=${encodeURIComponent(this.invitationCode)}` : this.redirectPath.startsWith("/pages/") ? this.redirectPath : me.family ? "/pages/index/index" : "/pages/family-entry/family-entry";
      wx.reLaunch({ url: target });
    } catch (error) {
      if (epoch === this.authEpoch) this.setData({ errorMessage: loginFailure(error, "restore") });
    }
  },
  async onLogin(): Promise<void> {
    const data = this.data as LoginPageData;
    if (data.submitting) return;
    const epoch = ++this.authEpoch;
    this.setData({ submitting: true, errorMessage: "" });
    try {
      const session = await loginWithWechat();
      if (epoch !== this.authEpoch) return;
      const target = session.hasFamily ? "/pages/index/index" : "/pages/family-entry/family-entry";
      const path = this.invitationCode ? "/pages/invite/invite" : this.redirectPath !== "" && this.redirectPath.startsWith("/pages/") ? this.redirectPath : target;
      const separator = path.includes("?") ? "&" : "?";
      const withCode = this.invitationCode === "" ? path : `${path}${separator}code=${encodeURIComponent(this.invitationCode)}`;
      wx.reLaunch({ url: withCode });
    } catch (error) {
      if (epoch !== this.authEpoch) return;
      this.setData({ errorMessage: loginFailure(error, "login") });
    } finally {
      if (epoch === this.authEpoch) this.setData({ submitting: false });
    }
  },
});