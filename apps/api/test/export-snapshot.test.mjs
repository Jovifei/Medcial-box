import assert from "node:assert/strict";
import test from "node:test";
import fontkit from "@pdf-lib/fontkit";
import { PDFDict, PDFDocument, PDFName, decodePDFRawStream } from "pdf-lib";
import { createFakePool } from "./helpers/fake-pool.mjs";
import { createTestGateway } from "./helpers/fake-wechat.mjs";
import { authHeader, batchRow, createApp, login, medicineRow, membershipRow } from "./helpers/app.mjs";

test("snapshot freezes options and data for all formats without reading inventory again", async () => {
 const pool=createFakePool(); const app=await createApp(pool,createTestGateway({"js-code-1":"openid-user-1"}));
 await login(app,pool,{membership:membershipRow()});
 pool.always(/FROM medicines WHERE family_id/,{rows:[medicineRow({name:'=危险,"药名"',population_tags:['child'],purpose_tags:['fever']})],rowCount:1});
 pool.always(/FROM medicine_batches WHERE family_id/,{rows:[batchRow({quantity:'12.5',unit:'ml',opened_state:'opened',opened_at:'2026-10-01'})],rowCount:1});
 try {
  const created=await app.inject({method:'POST',url:'/api/v1/exports/snapshot',...authHeader(),payload:{}});
  assert.equal(created.statusCode,200,created.body); const snap=created.json();
  assert.equal(snap.medicines[0].batches[0].quantity,12.5);
  assert.equal(snap.options.includePersonalDosage,false);
  assert.equal(snap.options.includeMatched,false);
  assert.equal(pool.callsMatching(/FROM dosage_notes/).length,0);
  assert.equal(pool.callsMatching(/SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY/).length,1);
  const inventoryCalls=pool.callsMatching(/FROM medicines WHERE family_id/).length;
  pool.always(/FROM medicines WHERE family_id/,{rows:[medicineRow({name:'修改后药名'})],rowCount:1});
  for(const format of ['markdown','csv','pdf']){
   const response=await app.inject({method:'POST',url:`/api/v1/exports/${format}`,...authHeader(),payload:{snapshotId:snap.snapshotId}});
   assert.equal(response.statusCode,200,response.body);
   const body=response.json();assert.equal(body.snapshotId,snap.snapshotId);assert.equal(body.generatedAt,snap.generatedAt);
   assert.equal(JSON.stringify(body).includes('修改后药名'),false);
   if(format==='markdown') { assert.ok(body.markdown.includes('已开封 2026-10-01')); assert.ok(body.markdown.includes('开封截止')); assert.ok(body.markdown.includes('管理截止')); }
   if(format==='csv'){assert.ok(body.content.startsWith('\ufeff'));assert.ok(body.content.includes('12.5'));assert.ok(body.content.includes('ml'));assert.ok(body.content.includes("'=危险"));assert.ok(body.content.includes('""药名""'));}
   if (format === 'pdf') {
    const bytes = Buffer.from(body.contentBase64, 'base64');
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const doc = await PDFDocument.load(bytes);
    assert.ok(doc.getPageCount() > 0);
    assert.equal(doc.getTitle(), '家庭药箱库存清单');

    // Text extraction can succeed even when a PDF viewer cannot draw the embedded glyphs.
    const key = PDFName.of('FontFile2');
    const descriptor = doc.context.enumerateIndirectObjects()
      .map(([, object]) => object).find(object => object instanceof PDFDict && object.has(key));
    assert.ok(descriptor, 'the Chinese font must be embedded');
    const font = fontkit.create(decodePDFRawStream(descriptor.lookup(key)).decode());
    assert.ok(font.numGlyphs > 8);
    for (let id = 1; id < font.numGlyphs; id++) {
      assert.doesNotThrow(() => font.getGlyph(id).path.commands, 'invalid embedded glyph ' + id);
    }
   }
  }
  assert.equal(pool.callsMatching(/FROM medicines WHERE family_id/).length,inventoryCalls);
  const mismatch=await app.inject({method:'POST',url:'/api/v1/exports/csv',...authHeader(),payload:{snapshotId:snap.snapshotId,includePersonalDosage:true}});
  assert.equal(mismatch.statusCode,400);
  const unknown=await app.inject({method:'POST',url:'/api/v1/exports/csv',...authHeader(),payload:{snapshotId:'unknown'}});assert.equal(unknown.statusCode,404);
 }finally{await app.close();}
});

test('snapshot expiry, identity boundary and capacity preserve immutable private data', async () => {
 const {ExportSnapshotStore}=await import('../dist/services/export-snapshot.js');
 let now=0; const store=new ExportSnapshotStore(()=>now,1); const options={includePersonalDosage:false,includeArchived:false,includeStorageLocation:true,includeMatched:false};
 const first=store.put('user','family',[],options);
 assert.equal(store.get(first.snapshotId,'other','family'),null);
 assert.equal(store.get(first.snapshotId,'user','other'),null);
 assert.ok(Object.isFrozen(first.options));
 const second=store.put('user','family',[],options); assert.equal(store.get(first.snapshotId,'user','family'),null);
 now=300000; assert.equal(store.get(second.snapshotId,'user','family'),null);
 assert.throws(()=>new ExportSnapshotStore(Date.now,0),RangeError);
});

test('CSV protects formula prefixes including controls, quotes and newlines', async () => {
 const {csvCell}=await import('../dist/services/csv-export.js');
 assert.equal(csvCell('\u0000\t=SUM(1)'), '"\'\u0000\t=SUM(1)"');
 assert.equal(csvCell('药"名\n第二行'),'"药""名\n第二行"');
 assert.equal(csvCell('普通药品'),'"普通药品"');
});

test('DEC-02 leaflet boundary is enforced in frozen snapshots and includes matched only when requested', async () => {
 const pool=createFakePool(); const app=await createApp(pool,createTestGateway({"js-code-1":"openid-user-1"}));
 await login(app,pool,{membership:membershipRow()});
 pool.always(/FROM medicines WHERE family_id/,{rows:[
  medicineRow({id:'m-confirmed',name:'已核对药',leaflet_purpose_summary:'已核对用途摘要',leaflet_source:'包装内说明书',leaflet_review_status:'user_confirmed'}),
  medicineRow({id:'m-matched',name:'候选药',leaflet_purpose_summary:'匹配用途摘要',leaflet_source:'公开资料库',leaflet_review_status:'matched'}),
  medicineRow({id:'m-unverified',name:'未核验药',leaflet_purpose_summary:'未核验用途摘要',leaflet_source:'用户录入',leaflet_review_status:'unverified'}),
 ],rowCount:3});
 pool.always(/FROM medicine_batches WHERE family_id/,{rows:[
  batchRow({id:'b-confirmed',medicine_id:'m-confirmed'}),
  batchRow({id:'b-matched',medicine_id:'m-matched'}),
  batchRow({id:'b-unverified',medicine_id:'m-unverified'}),
 ],rowCount:3});
 try {
  const defaultResponse=await app.inject({method:'POST',url:'/api/v1/exports/snapshot',...authHeader(),payload:{}});
  assert.equal(defaultResponse.statusCode,200,defaultResponse.body);
  const defaultSnap=defaultResponse.json();
  assert.equal(defaultSnap.options.includeMatched,false);
  const defaultById=Object.fromEntries(defaultSnap.medicines.map((medicine)=>[medicine.id,medicine]));
  assert.equal(defaultById['m-confirmed'].leaflet.purposeSummary,'已核对用途摘要');
  assert.equal(defaultById['m-confirmed'].leaflet.source,'包装内说明书');
  assert.equal(defaultById['m-matched'].leaflet.reviewStatus,'matched');
  assert.equal(defaultById['m-matched'].leaflet.purposeSummary,null);
  assert.equal(defaultById['m-matched'].leaflet.packageUsageSummary,null);
  assert.equal(defaultById['m-matched'].leaflet.contraindicationsSummary,null);
  assert.equal(defaultById['m-matched'].leaflet.precautionsSummary,null);
  assert.equal(defaultById['m-matched'].leaflet.source,null);
  assert.equal(defaultById['m-unverified'].leaflet.reviewStatus,'unverified');
  assert.equal(defaultById['m-unverified'].leaflet.purposeSummary,null);
  assert.equal(defaultById['m-unverified'].leaflet.source,null);
  assert.equal(JSON.stringify(defaultSnap).includes('匹配用途摘要'),false);
  assert.equal(JSON.stringify(defaultSnap).includes('未核验用途摘要'),false);
  assert.equal(JSON.stringify(defaultSnap).includes('公开资料库'),false);
  assert.equal(JSON.stringify(defaultSnap).includes('用户录入'),false);

  const defaultMarkdown=await app.inject({method:'POST',url:'/api/v1/exports/markdown',...authHeader(),payload:{snapshotId:defaultSnap.snapshotId}});
  assert.equal(defaultMarkdown.statusCode,200,defaultMarkdown.body);
  assert.equal(defaultMarkdown.json().markdown.includes('匹配用途摘要'),false);
  assert.equal(defaultMarkdown.json().markdown.includes('未核验用途摘要'),false);

  const matchedResponse=await app.inject({method:'POST',url:'/api/v1/exports/snapshot',...authHeader(),payload:{includeMatched:true}});
  assert.equal(matchedResponse.statusCode,200,matchedResponse.body);
  const matchedSnap=matchedResponse.json();
  assert.equal(matchedSnap.options.includeMatched,true);
  const matchedById=Object.fromEntries(matchedSnap.medicines.map((medicine)=>[medicine.id,medicine]));
  assert.equal(matchedById['m-matched'].leaflet.purposeSummary,'匹配用途摘要');
  assert.equal(matchedById['m-matched'].leaflet.source,'公开资料库');
  assert.equal(matchedById['m-unverified'].leaflet.purposeSummary,null);
  assert.equal(matchedById['m-unverified'].leaflet.source,null);
  assert.equal(matchedById['m-confirmed'].leaflet.purposeSummary,'已核对用途摘要');

  const matchedMarkdown=await app.inject({method:'POST',url:'/api/v1/exports/markdown',...authHeader(),payload:{snapshotId:matchedSnap.snapshotId,includeMatched:true}});
  assert.equal(matchedMarkdown.statusCode,200,matchedMarkdown.body);
  assert.ok(matchedMarkdown.json().markdown.includes('说明书摘要 资料匹配（来源：公开资料库）：'));
  assert.ok(matchedMarkdown.json().markdown.includes('匹配用途摘要'));
  assert.equal(matchedMarkdown.json().markdown.includes('未核验用途摘要'),false);

  const oldSnapshotWithNewOption=await app.inject({method:'POST',url:'/api/v1/exports/markdown',...authHeader(),payload:{snapshotId:defaultSnap.snapshotId,includeMatched:true}});
  assert.equal(oldSnapshotWithNewOption.statusCode,400);
  assert.equal(oldSnapshotWithNewOption.json().error.message,'选项已变化，请重新生成导出快照');
  const unknownSnapshot=await app.inject({method:'POST',url:'/api/v1/exports/markdown',...authHeader(),payload:{snapshotId:'missing'}});
  assert.equal(unknownSnapshot.statusCode,404);
 } finally { await app.close(); }
});
