import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");

/**
 * 测试替身身份：默认让所有页面共享同一个 userId/familyId，
 * 从而保持"同一用户连续操作"的既有语义；需要验证跨账号隔离的用例
 * 通过 modules 注入自己的替身来覆盖。
 */
export const TEST_SESSION_SCOPE = { userId: "test-user", familyId: "test-family" };

export function makeSessionScopeModule(scope = TEST_SESSION_SCOPE) {
  let active = scope;
  const listeners = new Set();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  return {
    readSessionScope: () => (active === null ? null : { ...active }),
    writeSessionScope: (next) => { const changed = active?.userId !== next?.userId || active?.familyId !== next?.familyId; active = next; if (changed) notify(); },
    clearSessionScope: () => { const changed = active !== null; active = null; if (changed) notify(); },
    subscribeSessionChanges: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    notifySessionChange: notify,
    scopedStorageKey: (namespace, entityId = "") =>
      active === null ? null : `${namespace}:${active.userId}:${active.familyId === "" ? "no-family" : active.familyId}:${entityId === "" ? "new" : entityId}`,
    __resetSessionScopeForTest: () => { active = null; },
  };
}

const SESSION_SCOPE_ALIAS = "session-scope";

export function loadPage(relativePath, { modules = {}, wx = {}, setTimeoutFn = setTimeout } = {}) {
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  let definition;
  const pageWx = {
    showToast() {},
    showModal(options) { options?.success?.({ confirm: true }); },
    navigateTo() {},
    redirectTo() {},
    navigateBack() {},
    reLaunch() {},
    switchTab() {},
    scanCode() {},
    requestSubscribeMessage() {},
    getSystemInfoSync() { return { statusBarHeight: 20 }; },
    getStorageSync() { return undefined; },
    setStorageSync() {},
    removeStorageSync() {},
    enableAlertBeforeUnload() {},
    disableAlertBeforeUnload() {},
    ...wx,
  };
  const exports = {};
  const module = { exports };
  const requireMock = (id) => {
    // input-validation / medicine-tags：替身只需覆盖关心的行为，
    // 未覆盖的导出（如 B02 新增的单位表）回落到真实实现，避免替身漂移。
    // 注意：必须在 hasOwn(modules, id) 之前判断，否则部分替身会提前返回。
    if (id.endsWith("input-validation")) {
      const real = loadService("services/input-validation.ts", { wx: pageWx });
      const injected = Object.hasOwn(modules, id) ? modules[id] : undefined;
      return injected === undefined ? real : { ...real, ...injected };
    }
    if (id.endsWith("photo-file-lifecycle")) return loadService("services/photo-file-lifecycle.ts", { wx: pageWx });
    if (id.endsWith("barcode-parser")) return loadService("services/barcode-parser.ts", { wx: pageWx });
    if (id.endsWith("recognition-review")) return loadService("services/recognition-review.ts", { wx: pageWx });
    if (id.endsWith("recognition-evidence-merge") && !Object.hasOwn(modules, id)) return loadService("services/recognition-evidence-merge.ts", { wx: pageWx });
    if (id.endsWith("recognition-evidence-sync") && !Object.hasOwn(modules, id)) {
      const apiModule = modules["../../services/api"] ?? {};
      const scope = modules["../../services/session-scope"] ?? modules[SESSION_SCOPE_ALIAS] ?? makeSessionScopeModule();
      return loadService("services/recognition-evidence-sync.ts", { wx: pageWx, modules: {
        "./api": { captureSessionIdentity: () => ({ token: "synthetic-page-session", generation: 1 }),
          isCurrentSession: identity => identity.token === "synthetic-page-session" && identity.generation === 1, ...apiModule },
        "./session-scope": scope,
      } });
    }
    if (id.endsWith("medicine-tags")) return loadService("services/medicine-tags.ts", { wx: pageWx });
    if (id.endsWith("/services/api") && Object.hasOwn(modules, id)) {
      // Legacy page unit tests mock network methods but not identity transport.
      // Provide stable synthetic identity only for those tests; explicit injected
      // identity actors always override this default (see phase1 regressions).
      return {
        captureSessionIdentity: () => ({ token: "synthetic-page-session", generation: 1 }),
        isCurrentSession: identity => identity.token === "synthetic-page-session" && identity.generation === 1,
        ...modules[id],
      };
    }
    if (id.endsWith(SESSION_SCOPE_ALIAS)) return { subscribeSessionChanges: () => () => {}, notifySessionChange: () => {},
      ...(modules[id] ?? modules[SESSION_SCOPE_ALIAS] ?? makeSessionScopeModule()) };
    if (Object.hasOwn(modules, id)) return modules[id];
    // B2：详情页在未触发 AI 摘要的测试里只需要模块可加载；真正调用时由测试显式注入替身。
    if (id.endsWith("ai-summary")) {
      return loadService("services/ai-summary.ts", { wx: pageWx, modules: {
        "./ai-api": { aiApi: { generateText: async () => { throw new Error("ai-api must be mocked in this AI summary test"); } } },
      } });
    }
    if (id.endsWith("/inventory")) {
      return loadService("services/inventory.ts", { wx: pageWx, modules: {
        "./quantity-units": loadService("services/quantity-units.ts", { wx: pageWx, modules: {
          "./input-validation": loadService("services/input-validation.ts", { wx: pageWx }),
        } }),
      } });
    }
    if (id.endsWith("quantity-units")) {
      return loadService("services/quantity-units.ts", { wx: pageWx, modules: {
        "./input-validation": loadService("services/input-validation.ts", { wx: pageWx }),
      } });
    }
    if (id === "../../services/ingredient-matches") return loadService("services/ingredient-matches.ts", { wx: pageWx });
    if (id.endsWith("app-update")) return loadService("services/app-update.ts", { wx: pageWx });
    if (id.endsWith("draft-guard")) return loadService("services/draft-guard.ts", { wx: pageWx });
    if (id.endsWith("temporary-share-files")) {
      const scope = modules["../../services/session-scope"] ?? modules[SESSION_SCOPE_ALIAS] ?? makeSessionScopeModule();
      return loadService("services/temporary-share-files.ts", {
        wx: pageWx, modules: { "./session-scope": scope },
      });
    }
    throw new Error(`Unexpected module import in test: ${id}`);
  };
  const sandbox = {
    exports,
    module,
    require: requireMock,
    Page(value) { definition = value; },
    wx: pageWx,
    setTimeout: setTimeoutFn,
    clearTimeout,
    console,
  };
  vm.runInNewContext(`(function(exports, require, module) { ${compiled}\n})`, sandbox)(exports, requireMock, module);
  return { definition, wx: pageWx, module: module.exports };
}

export function loadService(relativePath, { modules = {}, wx = {} } = {}) {
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  const exports = {};
  const module = { exports };
  const requireMock = (id) => {
    if (Object.hasOwn(modules, id)) return modules[id];
    if (id.endsWith(SESSION_SCOPE_ALIAS)) return modules[SESSION_SCOPE_ALIAS] ?? makeSessionScopeModule();
    if (id.endsWith("draft-guard")) return loadService("services/draft-guard.ts", { wx: serviceWx });
    throw new Error(`Unexpected service import in test: ${id}`);
  };
  const serviceWx = { showModal(options) { options?.success?.({ confirm: true }); }, ...wx };
  const sandbox = { exports, module, require: requireMock, wx: serviceWx, console };
  vm.runInNewContext(`(function(exports, require, module) { ${compiled}\n})`, sandbox)(exports, requireMock, module);
  return module.exports;
}

export function makePageContext(definition, overrides = {}) {
  const context = {
    ...definition,
    data: structuredClone(definition.data),
    calls: [],
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.replaceAll("]", "").split(/[.[]/).filter(Boolean);
        let target = this.data;
        for (const part of parts.slice(0, -1)) target = target[part];
        target[parts.at(-1)] = value;
      }
      this.calls.push(patch);
    },
    ...overrides,
  };
  return context;
}

export function loadApi({ wx = {}, baseUrl = "https://medicine.test", modules = {} } = {}) {
  const filename = path.join(root, "services/api.ts");
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  const requests = [];
  const apiWx = {
    getStorageSync() { return "test-token"; },
    setStorageSync() {},
    removeStorageSync() {},
    request(options) {
      requests.push(options);
      options.success({ statusCode: 200, data: { approved: true } });
    },
    ...wx,
  };
  const exports = {};
  const module = { exports };
  const requireMock = (id) => {
    if (Object.hasOwn(modules, id)) return modules[id];
    if (id === "./config") return { API_BASE: baseUrl };
    if (id === "./session-scope") return sessionScope;
    throw new Error(`Unexpected API import in test: ${id}`);
  };
  const sessionScope = loadService("services/session-scope.ts", { wx: apiWx });
  const sandbox = { exports, module, require: requireMock, wx: apiWx, console };
  vm.runInNewContext(`(function(exports, require, module) { ${compiled}\n})`, sandbox)(exports, requireMock, module);
  return { ...module.exports, requests, wx: apiWx };
}
