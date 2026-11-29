import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultMedicineRecognitionProvider, RecognitionUnavailableError } from "../dist/services/medicine-recognition.js";
import { buildServer } from "../dist/app.js";
import { FakeWechatGateway } from "../dist/auth/wechat.js";
import { createFakePool } from "./helpers/fake-pool.mjs";
import { login, membershipRow } from "./helpers/app.mjs";

const jpg = Buffer.concat([Buffer.from([255,216,255,224]), Buffer.alloc(200), Buffer.from([255,217])]).toString("base64");
const settings = {
  MEDICINE_RECOGNITION_PROVIDER: "tokenhub",
  TOKENHUB_API_KEY: "synthetic-key",
  TOKENHUB_BASE_URL: "https://cloud.synthetic.test/v1",
  TOKENHUB_MODEL: "cloud-primary",
  TOKENHUB_FALLBACK_MODEL: "cloud-secondary",
  GPU_FALLBACK_ENABLED: "true",
  GPU_FALLBACK_BASE_URL: "http://127.0.0.1:11434",
  GPU_FALLBACK_MODEL: "qwen3.5:4b",
};
async function configured(overrides, run) {
  const values = { ...settings, ...overrides };
  const old = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  try {
    for (const [key,value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key,value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
const cloud = value => new globalThis.Response(JSON.stringify({ choices:[{ message:{ content:JSON.stringify(value) }}]}));
const gpu = value => new globalThis.Response(JSON.stringify({ message:{ content:JSON.stringify(value) }}));

test("GPU fallback is enabled explicitly and cloud success never dispatches locally", async t => configured({}, async () => {
  const calls=[];
  t.mock.method(globalThis,"fetch",async url => {
    calls.push(url);
    return cloud({ leaflet:{text:"合成测试说明书"} });
  });
  const result=await createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg","leaflet");
  assert.equal(calls.length,1);assert.match(calls[0],/cloud\.synthetic/);
  assert.equal(result.requiresConfirmation,true);
  assert.equal(result.warnings.some(w=>w.includes("备用识别通道")),false);
}));

test("cloud primary and secondary unavailable dispatch exactly once to GPU with a bounded deadline", async t => configured({}, async () => {
  const calls=[],timeouts=[];
  t.mock.method(globalThis.AbortSignal,"timeout",ms => { timeouts.push(ms);return new globalThis.AbortController().signal; });
  t.mock.method(globalThis,"fetch",async (url,init) => {
    const body=JSON.parse(init.body);calls.push({url,body,headers:init.headers,redirect:init.redirect});
    if (url.includes("/chat/completions")) return new globalThis.Response("{}",{status:503});
    return gpu({leaflet:{text:"合成测试说明书，非药品。"}});
  });
  const result=await createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg","leaflet");
  assert.deepEqual(calls.map(c=>c.body.model),["cloud-primary","cloud-secondary","qwen3.5:4b"]);
  assert.match(calls[2].url,/^http:\/\/127\.0\.0\.1:11434\/api\/chat$/);
  assert.deepEqual(calls[2].body.messages[0].images,[jpg]);
  assert.equal(calls[2].headers.Authorization,undefined);
  assert.equal(calls[2].redirect,"error");
  assert.deepEqual(timeouts,[10000,10000,30000]);
  assert.ok(timeouts.reduce((a,b)=>a+b,0)<60000);
  assert.equal(result.draft.leaflet.text,"合成测试说明书，非药品。");
  assert.equal(result.requiresConfirmation,true);
  assert.ok(result.warnings.some(w=>w.includes("备用识别通道")));
}));

test("transport timeout can use GPU; malformed output and rejected images cannot", async t => {
  await configured({},async () => {
    const calls=[];
    t.mock.method(globalThis,"fetch",async url => {
      calls.push(url);
      if (url.includes("/chat/completions")) throw new globalThis.DOMException("synthetic timeout","TimeoutError");
      return gpu({name:"合成测试甲"});
    });
    const result=await createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg");
    assert.equal(calls.length,3);assert.equal(result.requiresConfirmation,true);
  });
});

for (const [label,response] of [
  ["malformed",()=>new globalThis.Response(JSON.stringify({choices:[{message:{content:"invalid-json"}}]}))],
  ["rejected image",()=>new globalThis.Response(JSON.stringify({error:{message:"invalid image"}}),{status:400})],
  ["unauthorized",()=>new globalThis.Response("{}",{status:401})],
  ["empty leaflet",()=>cloud({})],
]) test("GPU does not conceal "+label,async t => configured({},async () => {
  let count=0;
  t.mock.method(globalThis,"fetch",async () => {count++;return response();});
  const action=()=>createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg","leaflet");
  if (label==="empty leaflet") {
    const result=await action();
    assert.equal(result.requiresConfirmation,true);
    assert.ok(result.warnings.some(w=>w.includes("未能识别说明书")));
  } else await assert.rejects(action,RecognitionUnavailableError);
  assert.equal(count,1);
}));

test("disabled GPU retains old behavior and the explicit Ollama primary is never recursively wrapped",async t => {
  await configured({GPU_FALLBACK_ENABLED:"false",GPU_FALLBACK_BASE_URL:"bad-url"},async () => {
    const calls=[];
    t.mock.method(globalThis,"fetch",async url=>{calls.push(url);return new globalThis.Response("{}",{status:503});});
    await assert.rejects(()=>createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg"),RecognitionUnavailableError);
    assert.equal(calls.length,2);assert.ok(calls.every(u=>u.includes("cloud.synthetic")));
  });
  await configured({MEDICINE_RECOGNITION_PROVIDER:"ollama",OLLAMA_BASE_URL:"http://127.0.0.1:11434",OLLAMA_MODEL:"qwen3.5:4b",GPU_FALLBACK_BASE_URL:"bad-url"},async () => {
    const calls=[];
    t.mock.method(globalThis,"fetch",async url=>{calls.push(url);return gpu({name:"合成测试甲"});});
    await createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg");
    assert.equal(calls.length,1);
  });
});

test("enabled GPU refuses ambiguous or credential-bearing configuration",async () => {
  for(const config of [
    {GPU_FALLBACK_ENABLED:"yes"},
    {GPU_FALLBACK_BASE_URL:undefined},
    {GPU_FALLBACK_BASE_URL:"file:///tmp/model"},
    {GPU_FALLBACK_BASE_URL:"https://user:pass@synthetic.test"},
    {GPU_FALLBACK_BASE_URL:"http://127.0.0.1:11434?key=synthetic"},
    {GPU_FALLBACK_MODEL:" "},
  ]) await configured(config,async ()=>assert.throws(()=>createDefaultMedicineRecognitionProvider(),/GPU fallback/));
});

test("GPU-produced suggestion remains unsaved until confirmation, including total outage",async t => configured({},async () => {
  let unavailable=false;
  t.mock.method(globalThis,"fetch",async url => {
    if(url.includes("/chat/completions")||unavailable)return new globalThis.Response("{}",{status:503});
    return gpu({name:"合成测试甲",leaflet:{text:"仅供工程测试，非药品。"}});
  });
  const pool=createFakePool();
  const app=await buildServer({database:pool,logger:false,wechatGateway:new FakeWechatGateway().registerCode("js-code-1","openid-user-1"),medicineRecognitionProvider:createDefaultMedicineRecognitionProvider()});
  try {
    const token=await login(app,pool,{membership:membershipRow()});
    const request={method:"POST",url:"/api/v1/recognitions/medicine",headers:{authorization:"Bearer "+token},payload:{imageBase64:jpg,mimeType:"image/jpeg",purpose:"leaflet"}};
    const result=await app.inject(request);
    assert.equal(result.statusCode,200);assert.equal(result.json().requiresConfirmation,true);
    assert.equal(pool.callsMatching(/INSERT INTO (medicines|medicine_batches)/).length,0);
    unavailable=true;
    assert.equal((await app.inject(request)).statusCode,503);
    assert.equal(pool.callsMatching(/INSERT INTO (medicines|medicine_batches)/).length,0);
  } finally {await app.close();}
}));

test("empty GPU output retains unextracted reason and never becomes recognized content",async t => configured({},async () => {
  t.mock.method(globalThis,"fetch",async url => url.includes("/chat/completions") ? new globalThis.Response("{}",{status:503}) : gpu({}));
  const result=await createDefaultMedicineRecognitionProvider().recognize(jpg,"image/jpeg","leaflet");
  assert.equal(result.requiresConfirmation,true);
  assert.equal(result.draft.name,null);
  assert.ok(!Object.values(result.draft.leaflet ?? {}).some(Boolean));
  assert.ok(result.warnings.some(w=>w.includes("未能识别说明书")));
  assert.ok(result.warnings.some(w=>w.includes("备用识别通道")));
}));

test("known cloud HTTP rejections never dispatch GPU when their diagnostic body fails", async t => {
  for (const status of [400, 401, 403, 404, 422]) {
    for (const failure of ["timeout", "connection"]) await configured({}, async () => {
      let count = 0;
      t.mock.method(globalThis, "fetch", async () => {
        count++;
        const error = failure === "timeout"
          ? new globalThis.DOMException("synthetic diagnostic timeout", "TimeoutError")
          : new globalThis.TypeError("synthetic diagnostic connection loss");
        return new globalThis.Response(new globalThis.ReadableStream({ start(controller) { controller.error(error); } }), { status });
      });
      await assert.rejects(() => createDefaultMedicineRecognitionProvider().recognize(jpg, "image/jpeg", "leaflet"), error =>
        error instanceof RecognitionUnavailableError && error.upstreamStatus === status &&
        !["timeout", "provider_unavailable"].includes(error.reason));
      assert.equal(count, 1, `${status}/${failure} must retain the rejection without any fallback`);
    });
  }
});

test("retryable cloud HTTP failures still reach GPU when their diagnostic body fails", async t => {
  for (const status of [408, 429, 500, 504]) {
    for (const failure of ["timeout", "connection"]) await configured({}, async () => {
      let cloudCalls = 0;
      let gpuCalls = 0;
      t.mock.method(globalThis, "fetch", async url => {
        if (!url.includes("/chat/completions")) {
          gpuCalls++;
          return gpu({ leaflet: { text: "Synthetic software fixture only" } });
        }
        cloudCalls++;
        const error = failure === "timeout"
          ? new globalThis.DOMException("synthetic diagnostic timeout", "TimeoutError")
          : new globalThis.TypeError("synthetic diagnostic connection loss");
        return new globalThis.Response(new globalThis.ReadableStream({ start(controller) { controller.error(error); } }), { status });
      });
      const result = await createDefaultMedicineRecognitionProvider().recognize(jpg, "image/jpeg", "leaflet");
      assert.equal(result.requiresConfirmation, true);
      assert.equal(cloudCalls, 2);
      assert.equal(gpuCalls, 1);
    });
  }
});
