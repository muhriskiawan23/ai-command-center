// QA-only bounded discovery; observations are not authorization or atomic proof.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const req=x=>typeof x==='string'&&/^agent:[a-f0-9]{64}$/.test(x);
const flags={dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false};
export function createOrphanHoldScanner({app,commercial,rehearsal,fixtureId}={}){
 if(rehearsal!==true||app===commercial||!app?.prepare||!app?.batch||!commercial?.prepare||!commercial?.batch||!hex(fixtureId))throw Error('isolated_orphan_scan_required');
 const stmt=(db,s,...a)=>db.prepare(s).bind(...a);
 async function batch(db,queries){const r=await db.batch(queries);if(!Array.isArray(r)||r.length!==queries.length||r.some(x=>x?.success!==true||!Array.isArray(x.results)))throw Error('bad readback');return r.map(x=>x.results);}
 async function snapshot(after,limit){
  const [marker,identity,holds]=await batch(commercial,[stmt(commercial,'SELECT fixture_id FROM bor_native_commercial_fixture WHERE id=1'),stmt(commercial,'SELECT service,schema_version FROM bor_commercial_identity WHERE id=1'),stmt(commercial,`SELECT h.request_id,h.invoice_id,h.owner_id FROM dana_review_meter_hold h WHERE h.request_id>? AND h.request_id GLOB 'agent:*' AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id) ORDER BY h.request_id LIMIT ?`,after,limit+1)]);
  if(marker.length!==1||marker[0].fixture_id!==fixtureId||identity.length!==1||identity[0].service!=='bor-dana-commercial-v1'||identity[0].schema_version!==1||holds.length>limit+1||holds.some((h,i)=>!req(h.request_id)||h.request_id<=(i?holds[i-1].request_id:after)))throw Error('invalid commercial snapshot');
  const [am,...matches]=await batch(app,[stmt(app,'SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1'),...holds.slice(0,limit).map(h=>stmt(app,'SELECT i.operation_key,i.user_id,p.invoice_id FROM core_agent_commercial_intents i LEFT JOIN core_agent_commercial_hold_pins p USING(operation_key) WHERE i.request_id=?',h.request_id))]);
  if(am.length!==1||am[0].fixture_id!==fixtureId||matches.some(x=>x.length>1))throw Error('invalid application snapshot');
  return {holds,matches};
 }
 return Object.freeze({async scanPage({after='',limit=20}={}){
  if((after!==''&&!req(after))||!Number.isInteger(limit)||limit<1||limit>50)return {status:'invalid_page',items:[],next:null,...flags};
  try{const a=await snapshot(after,limit),b=await snapshot(after,limit);if(JSON.stringify(a)!==JSON.stringify(b))return {status:'snapshot_changed_review',items:[],next:after,...flags};
   const items=a.holds.slice(0,limit).map((h,i)=>{const m=a.matches[i][0];return {requestId:h.request_id,status:!m?'orphan_hold_review':m.user_id!==h.owner_id||(m.invoice_id&&m.invoice_id!==h.invoice_id)?'evidence_conflict':!m.invoice_id?'unpinned_hold_review':'linked_hold_review',...flags};});
   return {status:'page_observed',items,next:a.holds.length>limit?items.at(-1).requestId:null,...flags};
  }catch{return {status:'snapshot_unavailable_review',items:[],next:after,...flags};}
 }});
}
