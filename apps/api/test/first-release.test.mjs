import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildServer } from "../dist/app.js";
import { firstReleaseEnabled } from "../dist/release-profile.js";

test("first release rejects frozen operations before parsing, storage and recognition", async t => {
  assert.equal(firstReleaseEnabled("internal"), false);
  assert.equal(firstReleaseEnabled("first"), true);
  assert.throws(() => firstReleaseEnabled("frist"), /MEDBOX_RELEASE_PROFILE/);
  let touched = 0;
  const unexpected = () => { touched++; throw Error("unexpected side effect"); };
  const app = await buildServer({
    firstRelease: true, logger: false, database: { query: unexpected, withTransaction: unexpected },
    medicineRecognitionProvider: { recognize: unexpected },
  });
  t.after(() => app.close());
  for (const path of [
    "recognitions/medicine", "medicines/00000000-0000-4000-8000-000000000001/recognition-evidence",
    "care-profiles", "medication-plans", "dose-occurrences/1/confirm", "notifications/subscribe",
    "backups/preview", "backups/restore", "families/1/switch",
  ]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/" + path + "?profile=internal",
      headers: { authorization: "Bearer synthetic", "content-type": "application/json" }, payload: "{" });
    assert.equal(res.statusCode, 403, path);
    assert.equal(res.json().error.code, "FORBIDDEN");
  }
  for (const path of ["notification-preferences", "notifications/templates", "medication-plans/schedule"]) {
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/" + path })).statusCode, 403);
  }
  assert.equal(touched, 0);
});

test("first release cloud relay refuses before identity, model or usage access", async () => {
  const source = readFileSync(new URL("../../../cloudfunctions/aiRelay/index.js", import.meta.url), "utf8");
  const exports = {};
  let touched = 0;
  const unexpected = () => { touched++; throw Error("unexpected cloud call"); };
  const cloud = { init() {}, getWXContext: unexpected, ai: unexpected, database: unexpected };
  runInNewContext(source, {
    exports, process: { env: { MEDBOX_RELEASE_PROFILE: "first" } },
    require: id => id === "wx-server-sdk" ? cloud : { validateRequest: unexpected },
  });
  for (const event of [null, { messages: [{ role: "user", content: "test" }] }]) {
    assert.equal((await exports.main(event)).code, "FORBIDDEN");
  }
  assert.equal(touched, 0);
});
