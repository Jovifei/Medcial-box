import assert from "node:assert/strict";
import test from "node:test";
import { loadPage, makePageContext } from "./runtime.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class ApiError extends Error {
  constructor(code, statusCode) {
    super("synthetic server detail");
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fixture(apiBase = "https://example.invalid") {
  const restore = deferred();
  const login = deferred();
  const routes = [];
  const { definition } = loadPage("pages/login/login.ts", {
    modules: {
      "../../services/config": { API_BASE: apiBase },
      "../../services/api": {
        api: { getAuthMe: async () => ({ family: null }) },
        ApiError,
        readToken: () => "old-token",
      },
      "../../services/auth": {
        ensureLoggedIn: () => restore.promise,
        loginWithWechat: () => login.promise,
      },
    },
    wx: { reLaunch: ({ url }) => routes.push(url) },
  });
  return { page: makePageContext(definition), restore, login, routes };
}

async function settle() { for (let i = 0; i < 10; i++) await Promise.resolve(); }

test("stale restore failure cannot show an error after the user starts WeChat login", async () => {
  const f = fixture();
  f.page.onLoad({});
  const active = f.page.onLogin();
  f.restore.reject(new Error("synthetic old restore failure"));
  await settle();
  f.login.resolve({ hasFamily: true });
  await active;
  assert.equal(f.page.data.errorMessage, "");
  assert.deepEqual(f.routes, ["/pages/index/index"]);
});

test("stale restore success cannot redirect away after a newer login succeeded", async () => {
  const f = fixture();
  f.page.onLoad({});
  const active = f.page.onLogin();
  f.login.resolve({ hasFamily: true });
  await active;
  f.restore.resolve("old-token");
  await settle();
  assert.deepEqual(f.routes, ["/pages/index/index"]);
});
for (const [code, status, message] of [
  ["UNAUTHENTICATED", 401, "登录已过期，请重新登录。"],
  ["RATE_LIMITED", 429, "操作频繁，请稍后再试。"],
  ["REQUEST_FAILED", 502, "药箱服务暂不可用，请稍后再试。"],
  ["NETWORK_ERROR", 0, "连接失败，请检查网络后重试。"],
]) {
  test(`session restore distinguishes ${code} without starting a new login`, async () => {
    const f = fixture();
    f.page.onLoad({});
    f.restore.reject(new ApiError(code, status));
    await settle();
    assert.equal(f.page.data.errorMessage, message);
    assert.deepEqual(f.routes, []);
    assert.equal(f.page.data.submitting, false);
    const retry = f.page.onLogin();
    assert.equal(f.page.data.errorMessage, "");
    f.login.resolve({ hasFamily: true });
    await retry;
    assert.deepEqual(f.routes, ["/pages/index/index"]);
  });
}

test("an interactive sign-in failure is not shown as an expired previous session", async () => {
  const f = fixture();
  const login = f.page.onLogin();
  f.login.reject(new ApiError("UNAUTHORIZED", 401));
  await login;
  assert.equal(f.page.data.errorMessage, "微信登录未完成，请重试。");
  assert.equal(f.page.data.submitting, false);
  assert.deepEqual(f.routes, []);
});

test("a service outage during interactive sign-in does not expose the server response", async () => {
  const f = fixture();
  const login = f.page.onLogin();
  f.login.reject(new ApiError("REQUEST_FAILED", 503));
  await login;
  assert.equal(f.page.data.errorMessage, "药箱服务暂不可用，请稍后再试。");
  assert.deepEqual(f.routes, []);
});

test("USB 预览登录和恢复失败时指向现有调试入口，不自动开启调试", async () => {
  for (const phase of ["restore", "login"]) {
    const f = fixture("http://127.0.0.1:1400");
    const active = phase === "restore" ? f.page.restoreSession() : f.page.onLogin();
    f[phase].reject(new ApiError("NETWORK_ERROR", 0));
    await active;
    assert.match(f.page.data.errorMessage, /USB/);
    assert.match(f.page.data.errorMessage, /我的.*版本与更新.*5 次.*当前版本.*重扫/);
    assert.doesNotMatch(f.page.data.errorMessage, /synthetic|127\.0\.0\.1|1400/);
    assert.deepEqual(f.routes, []);
  }
});

test("非本机地址及服务器已响应的错误不提示开启调试", async () => {
  for (const [base, code, status, message] of [
    ["https://127.0.0.1.example.invalid", "NETWORK_ERROR", 0, "连接失败，请检查网络后重试。"],
    ["http://127.0.0.1:1400", "REQUEST_FAILED", 502, "药箱服务暂不可用，请稍后再试。"],
    ["http://127.0.0.1:1400", "UNAUTHENTICATED", 401, "登录已过期，请重新登录。"],
  ]) {
    const f = fixture(base);
    const active = f.page.restoreSession();
    f.restore.reject(new ApiError(code, status));
    await active;
    assert.equal(f.page.data.errorMessage, message);
  }
});
