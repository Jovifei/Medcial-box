// MEDBOX-20261223-01 G2 缺口回归：
// F-G2-02-01 被移除成员旧导出快照 403「当前家庭权限已失效」；
// F-G2-02-02 移除成员后 sessions.active_family_id 回退；
// F-G2-02-03 畸形 memberId 400 VALIDATION_ERROR。
import assert from "node:assert/strict";
import test from "node:test";
import { createFakePool } from "./helpers/fake-pool.mjs";
import { createTestGateway } from "./helpers/fake-wechat.mjs";
import {
  FUTURE_ISO,
  batchRow,
  createApp,
  familyRow,
  medicineRow,
  membershipRow,
  scriptMultiUserSessions,
  sha256hex,
} from "./helpers/app.mjs";

const FAMILY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FAMILY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MEMBER_ID = "00000000-0000-4000-8000-000000000002";
const OWNER_TOKEN = "1".repeat(64);
const MEMBER_TOKEN = "2".repeat(64);
const STRANGER_TOKEN = "3".repeat(64);

async function threeUserApp(pool) {
  const gateway = createTestGateway({
    "js-owner": "openid-owner",
    "js-member": "openid-member",
    "js-stranger": "openid-stranger",
  });
  const sessions = scriptMultiUserSessions(pool, [
    { token: OWNER_TOKEN, userId: "user-1", openid: "openid-owner", membership: membershipRow({ id: "membership-1", role: "owner", user_id: "user-1", family_id: FAMILY_A }) },
    { token: MEMBER_TOKEN, userId: "user-2", openid: "openid-member", membership: membershipRow({ id: MEMBER_ID, role: "member", user_id: "user-2", family_id: FAMILY_A }) },
    { token: STRANGER_TOKEN, userId: "user-3", openid: "openid-stranger", membership: null },
  ]);
  const app = await createApp(pool, gateway);
  return { app, sessions };
}

const ownerHeader = () => ({ headers: { authorization: `Bearer ${OWNER_TOKEN}` } });
const memberHeader = () => ({ headers: { authorization: `Bearer ${MEMBER_TOKEN}`, "x-family-id": FAMILY_A } });
const strangerHeader = () => ({ headers: { authorization: `Bearer ${STRANGER_TOKEN}`, "x-family-id": FAMILY_A } });

function seedMedicines(pool) {
  pool.always(/FROM medicines WHERE family_id/, {
    rows: [medicineRow({ id: "m-1", name: "布洛芬缓释胶囊" })],
    rowCount: 1,
  });
  pool.always(/FROM medicine_batches WHERE family_id/, {
    rows: [batchRow({ id: "b-1", medicine_id: "m-1", quantity: 2 })],
    rowCount: 1,
  });
}

test("F-G2-02-01: removed member with an old snapshot gets 403 without reading family data", async () => {
  const pool = createFakePool();
  const { app, sessions } = await threeUserApp(pool);
  try {
    seedMedicines(pool);
    const snapshot = await app.inject({
      method: "POST",
      url: "/api/v1/exports/snapshot",
      ...memberHeader(),
      payload: {},
    });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    const snapshotId = snapshot.json().snapshotId;
    assert.match(snapshotId, /^[0-9a-f-]{36}$/);

    sessions.removeMembership("user-2");
    const readsBefore = pool.callsMatching(/FROM medicines WHERE family_id/).length;

    const stale = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      ...memberHeader(),
      payload: { snapshotId },
    });
    assert.equal(stale.statusCode, 403);
    assert.equal(stale.json().error.code, "FORBIDDEN");
    assert.equal(stale.json().error.message, "当前家庭权限已失效");
    assert.equal(JSON.stringify(stale.json()).includes("布洛芬"), false, "no snapshot payload leaks");
    assert.equal(stale.json().markdown, undefined);
    assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length, readsBefore, "removed member export must not read inventory");

    // 不显式传 x-family-id 时，会话仍选中被移除家庭也应返回同一 403 文案。
    const staleImplicit = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      headers: { authorization: `Bearer ${MEMBER_TOKEN}` },
      payload: { snapshotId },
    });
    assert.equal(staleImplicit.statusCode, 403);
    assert.equal(staleImplicit.json().error.code, "FORBIDDEN");
    assert.equal(staleImplicit.json().error.message, "当前家庭权限已失效");
    assert.equal(JSON.stringify(staleImplicit.json()).includes("布洛芬"), false);
    assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length, readsBefore, "implicit rejected export must not read inventory");

    // 模拟 F-G2-02-02 回退完成后：被移除者会话 active_family_id 已回退到仍拥有的 FAMILY_B，
    // 旧快照仍属于已失去成员资格的 FAMILY_A；无论是否带 x-family-id 都必须 403。
    pool.always(/FROM sessions WHERE token_hash/, (sql, params) => {
      if (params[0] === sha256hex(MEMBER_TOKEN)) return { rows: [{ id: "session-user-2", user_id: "user-2", expires_at: FUTURE_ISO, active_family_id: FAMILY_B }], rowCount: 1 };
      if (params[0] === sha256hex(OWNER_TOKEN)) return { rows: [{ id: "session-user-1", user_id: "user-1", expires_at: FUTURE_ISO, active_family_id: FAMILY_A }], rowCount: 1 };
      if (params[0] === sha256hex(STRANGER_TOKEN)) return { rows: [{ id: "session-user-3", user_id: "user-3", expires_at: FUTURE_ISO, active_family_id: null }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    pool.always(/FROM family_members WHERE user_id/, (sql, params) => {
      if (params[0] === "user-1" && params[1] === FAMILY_A) return { rows: [membershipRow({ id: "membership-1", role: "owner", user_id: "user-1", family_id: FAMILY_A })], rowCount: 1 };
      if (params[0] === "user-2" && params[1] === FAMILY_B) return { rows: [membershipRow({ id: "membership-b", role: "owner", user_id: "user-2", family_id: FAMILY_B })], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    for (const headers of [
      { authorization: `Bearer ${MEMBER_TOKEN}`, "x-family-id": FAMILY_A },
      { authorization: `Bearer ${MEMBER_TOKEN}`, "x-family-id": FAMILY_B },
      { authorization: `Bearer ${MEMBER_TOKEN}` },
    ]) {
      const reverted = await app.inject({
        method: "POST",
        url: "/api/v1/exports/markdown",
        headers,
        payload: { snapshotId },
      });
      assert.equal(reverted.statusCode, 403, `headers=${JSON.stringify(headers)} body=${reverted.body}`);
      assert.equal(reverted.json().error.code, "FORBIDDEN");
      assert.equal(reverted.json().error.message, "当前家庭权限已失效");
      assert.equal(JSON.stringify(reverted.json()).includes("布洛芬"), false);
    }
    assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length, readsBefore, "reverted-session stale snapshot must not read inventory");

    // 未知快照 / 新导出仍维持原 404 语义。
    const unknown = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      ...memberHeader(),
      payload: { snapshotId: "00000000-0000-4000-8000-00000000dead" },
    });
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.json().error.code, "FAMILY_NOT_FOUND");
    assert.equal(unknown.json().error.message, "当前成员关系不存在");

    const fresh = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      ...memberHeader(),
      payload: {},
    });
    assert.equal(fresh.statusCode, 404);
    assert.equal(fresh.json().error.code, "FAMILY_NOT_FOUND");
    assert.equal(fresh.json().error.message, "当前成员关系不存在");

    // 无关用户即使拿到别人的 snapshotId 也只得 404，不泄露快照/家庭存在性。
    const stranger = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      ...strangerHeader(),
      payload: { snapshotId },
    });
    assert.equal(stranger.statusCode, 404);
    assert.equal(stranger.json().error.code, "FAMILY_NOT_FOUND");
    assert.equal(stranger.json().error.message, "当前成员关系不存在");
    assert.equal(JSON.stringify(stranger.json()).includes("布洛芬"), false);

    const strangerNoFamily = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      headers: { authorization: `Bearer ${STRANGER_TOKEN}` },
      payload: { snapshotId },
    });
    assert.equal(strangerNoFamily.statusCode, 404);
    assert.equal(strangerNoFamily.json().error.code, "FAMILY_NOT_FOUND");
    assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length, readsBefore, "rejected exports must not read inventory");

    // 有效成员导出不受影响。
    const validSnapshot = await app.inject({
      method: "POST",
      url: "/api/v1/exports/snapshot",
      ...ownerHeader(),
      payload: {},
    });
    assert.equal(validSnapshot.statusCode, 200);
    const validMarkdown = await app.inject({
      method: "POST",
      url: "/api/v1/exports/markdown",
      ...ownerHeader(),
      payload: { snapshotId: validSnapshot.json().snapshotId },
    });
    assert.equal(validMarkdown.statusCode, 200);
    assert.ok(validMarkdown.json().markdown.includes("布洛芬缓释胶囊"));
  } finally {
    await app.close();
  }
});

test("F-G2-02-02: removing a member locks sessions and reverts active_family_id to the earliest remaining family", async () => {
  const pool = createFakePool();
  const { app } = await threeUserApp(pool);
  try {
    pool.always(/SELECT id FROM families WHERE id = \$1 FOR UPDATE/, { rows: [{ id: FAMILY_A }], rowCount: 1 });
    pool.always(/FROM family_members WHERE id/, {
      rows: [membershipRow({ id: MEMBER_ID, role: "member", user_id: "user-2", family_id: FAMILY_A })],
      rowCount: 1,
    });
    pool.on(/DELETE FROM family_members/, { rows: [{ id: MEMBER_ID }], rowCount: 1 });
    pool.on(/ORDER BY joined_at, id LIMIT 1/, { rows: [{ family_id: FAMILY_B }], rowCount: 1 });

    const removal = await app.inject({
      method: "DELETE",
      url: `/api/v1/families/members/${MEMBER_ID}`,
      ...ownerHeader(),
    });
    assert.equal(removal.statusCode, 204, removal.body);

    const calls = pool.calls;
    const lockIndex = calls.findIndex((c) => /SELECT id FROM sessions WHERE user_id = \$1 ORDER BY id FOR UPDATE/.test(c.sql));
    const deleteIndex = calls.findIndex((c) => /DELETE FROM family_members/.test(c.sql));
    const fallbackIndex = calls.findIndex((c) => /SELECT family_id FROM family_members WHERE user_id = \$1 ORDER BY joined_at, id LIMIT 1/.test(c.sql));
    const updateIndex = calls.findIndex((c) => /UPDATE sessions SET active_family_id = \$3 WHERE user_id = \$1 AND active_family_id = \$2/.test(c.sql));
    assert.ok(lockIndex >= 0, "session rows must be locked");
    assert.ok(deleteIndex > lockIndex, "sessions locked before membership deletion");
    assert.ok(fallbackIndex > deleteIndex, "fallback reads memberships after deletion");
    assert.ok(updateIndex > fallbackIndex, "sessions updated after fallback lookup");
    assert.deepEqual(calls[lockIndex].params, ["user-2"]);
    assert.deepEqual(calls[fallbackIndex].params, ["user-2"]);
    assert.deepEqual(calls[updateIndex].params, ["user-2", FAMILY_A, FAMILY_B]);
  } finally {
    await app.close();
  }
});

test("F-G2-02-02: active_family_id reverts to NULL when the removed member has no remaining family", async () => {
  const pool = createFakePool();
  const { app } = await threeUserApp(pool);
  try {
    pool.always(/SELECT id FROM families WHERE id = \$1 FOR UPDATE/, { rows: [{ id: FAMILY_A }], rowCount: 1 });
    pool.always(/FROM family_members WHERE id/, {
      rows: [membershipRow({ id: MEMBER_ID, role: "member", user_id: "user-2", family_id: FAMILY_A })],
      rowCount: 1,
    });
    pool.on(/DELETE FROM family_members/, { rows: [{ id: MEMBER_ID }], rowCount: 1 });
    pool.on(/ORDER BY joined_at, id LIMIT 1/, { rows: [], rowCount: 0 });

    const removal = await app.inject({
      method: "DELETE",
      url: `/api/v1/families/members/${MEMBER_ID}`,
      ...ownerHeader(),
    });
    assert.equal(removal.statusCode, 204, removal.body);
    const update = pool.callsMatching(/UPDATE sessions SET active_family_id = \$3 WHERE user_id = \$1 AND active_family_id = \$2/);
    assert.equal(update.length, 1);
    assert.deepEqual(update[0].params, ["user-2", FAMILY_A, null]);
  } finally {
    await app.close();
  }
});

test("F-G2-02-02: after removal fallback, GET /families/current resolves the remaining family instead of 404", async () => {
  const pool = createFakePool();
  const { app } = await threeUserApp(pool);
  try {
    pool.always(/SELECT id FROM families WHERE id = \$1 FOR UPDATE/, { rows: [{ id: FAMILY_A }], rowCount: 1 });
    pool.always(/FROM family_members WHERE id/, {
      rows: [membershipRow({ id: MEMBER_ID, role: "member", user_id: "user-2", family_id: FAMILY_A })],
      rowCount: 1,
    });
    pool.on(/DELETE FROM family_members/, { rows: [{ id: MEMBER_ID }], rowCount: 1 });
    pool.on(/ORDER BY joined_at, id LIMIT 1/, { rows: [{ family_id: FAMILY_B }], rowCount: 1 });
    const removal = await app.inject({
      method: "DELETE",
      url: `/api/v1/families/members/${MEMBER_ID}`,
      ...ownerHeader(),
    });
    assert.equal(removal.statusCode, 204, removal.body);
    const update = pool.callsMatching(/UPDATE sessions SET active_family_id = \$3 WHERE user_id = \$1 AND active_family_id = \$2/)[0];
    assert.equal(update.params[2], FAMILY_B);

    // 模拟移除事务提交后的持久状态：被移除者会话已回退到剩余家庭 FAMILY_B。
    pool.always(/FROM sessions WHERE token_hash/, (sql, params) => params[0] === sha256hex(MEMBER_TOKEN)
      ? {
          rows: [{ id: "session-user-2", user_id: "user-2", expires_at: FUTURE_ISO, active_family_id: update.params[2] }],
          rowCount: 1,
        }
      : { rows: [], rowCount: 0 });
    pool.always(/FROM family_members WHERE user_id/, (sql, params) => params[0] === "user-2" && params[1] === FAMILY_B
      ? {
          rows: [membershipRow({ id: "membership-b", role: "owner", user_id: "user-2", family_id: FAMILY_B })],
          rowCount: 1,
        }
      : { rows: [], rowCount: 0 });
    pool.always(/FROM families WHERE id/, {
      rows: [familyRow({ id: FAMILY_B, name: "剩余家庭" })],
      rowCount: 1,
    });
    pool.always(/FROM family_members fm/, (sql, params) => params[0] === FAMILY_B
      ? {
          rows: [membershipRow({ id: "membership-b", role: "owner", user_id: "user-2", family_id: FAMILY_B, nickname: null })],
          rowCount: 1,
        }
      : { rows: [], rowCount: 0 });

    const current = await app.inject({
      method: "GET",
      url: "/api/v1/families/current",
      headers: { authorization: `Bearer ${MEMBER_TOKEN}` },
    });
    assert.equal(current.statusCode, 200, current.body);
    assert.equal(current.json().family.id, FAMILY_B);
    assert.equal(current.json().family.members[0].isSelf, true);
  } finally {
    await app.close();
  }
});

test("F-G2-02-03: malformed memberId returns 400 VALIDATION_ERROR instead of 500", async () => {
  const pool = createFakePool();
  const { app } = await threeUserApp(pool);
  try {
    for (const [method, url] of [
      ["DELETE", "/api/v1/families/members/not-a-uuid"],
      ["POST", "/api/v1/families/members/not-a-uuid/transfer-ownership"],
    ]) {
      const response = await app.inject({ method, url, ...ownerHeader() });
      assert.equal(response.statusCode, 400, `${method} ${url}: ${response.body}`);
      assert.equal(response.json().error.code, "VALIDATION_ERROR");
      assert.equal(response.json().error.message, "成员标识格式不正确");
    }
    assert.equal(pool.callsMatching(/FOR UPDATE/).length, 0, "malformed ids never start a transaction query");
    assert.equal(pool.callsMatching(/DELETE FROM family_members/).length, 0);
  } finally {
    await app.close();
  }
});
