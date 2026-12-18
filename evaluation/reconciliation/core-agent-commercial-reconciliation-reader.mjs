// Offline QA bindings only. Read-only observations across databases, never atomic proof.
import {classifyCommercialReconciliation} from './core-agent-commercial-reconciliation.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const opKey=x=>typeof x==='string'&&/^task-budget:[a-f0-9]{64}$/.test(x);
const status=s=>Object.freeze({status:s,dispatchAuthorized:false,debitAuthorized:false,releaseAuthorized:false,taskFinalized:false});
const stmt=(db,sql,...args)=>db.prepare(sql).bind(...args);
async function readBatch(db,queries){
 const rows=await db.batch(queries);
 if(!Array.isArray(rows)||rows.length!==queries.length||rows.some(r=>r?.success!==true||!Array.isArray(r.results)||r.results.length>1))throw Error('invalid readback');
 return rows.map(r=>r.results[0]??null);
}
export function createNativeCommercialReconciliationReader({app,commercial,rehearsal,fixtureId,clock=Date.now}={}){
 if(rehearsal!==true||app===commercial||!app?.prepare||!app?.batch||!commercial?.prepare||!commercial?.batch||!hex(fixtureId)||typeof clock!=='function')throw Error('isolated_reconciliation_required');
 async function appSnapshot(op){
  const [marker,intent,pin,measured,cancel,settlementAck,cancelAck]=await readBatch(app,[stmt(app,'SELECT fixture_id FROM bor_native_agent_fixture WHERE id=1'),...['intents','hold_pins','settlement_intents','cancel_intents','settlement_acks','cancel_acks'].map(table=>stmt(app,`SELECT * FROM core_agent_commercial_${table} WHERE operation_key=?`,op))]);
  if(marker?.fixture_id!==fixtureId)throw Error('fixture identity mismatch');
  return {intent,pin,measured,cancel,settlementAck,cancelAck};
 }
 async function commercialSnapshot(request){
  const [marker,identity,hold,outcome,usage,term]=await readBatch(commercial,[stmt(commercial,'SELECT fixture_id FROM bor_native_commercial_fixture WHERE id=1'),stmt(commercial,'SELECT service,schema_version FROM bor_commercial_identity WHERE id=1'),...['meter_hold','meter_outcome','usage'].map(table=>stmt(commercial,`SELECT * FROM dana_review_${table} WHERE request_id=?`,request)),stmt(commercial,`SELECT l.ends_ms, EXISTS(SELECT 1 FROM dana_ledger_receipt r JOIN dana_ledger_reversal v ON v.invoice_id=r.invoice_id WHERE r.owner_id=h.owner_id) AS reversed FROM dana_review_meter_hold h LEFT JOIN bor_commercial_credit_lots l ON l.order_id=h.invoice_id AND l.user_id=h.owner_id WHERE h.request_id=?`,request)]);
  if(marker?.fixture_id!==fixtureId||identity?.service!=='bor-dana-commercial-v1'||identity.schema_version!==1)throw Error('fixture identity mismatch');
  if(hold&&(!term||!Number.isSafeInteger(term.ends_ms)||![0,1].includes(term.reversed)))throw Error('missing commercial lot');
  return {hold,outcome,usage,endsMs:term?.ends_ms,reversed:term?.reversed===1};
 }
 return Object.freeze({async inspect(operationKey){
  if(!opKey(operationKey))return status('invalid_operation');
  try{
   const a=await appSnapshot(operationKey);
   if(!a.intent)return status('intent_not_found_review');
   const c=await commercialSnapshot(a.intent.request_id);
   const a2=await appSnapshot(operationKey),c2=await commercialSnapshot(a.intent.request_id);
   if(JSON.stringify(a)!==JSON.stringify(a2)||JSON.stringify(c)!==JSON.stringify(c2))return status('snapshot_changed_review');
   return classifyCommercialReconciliation({...a,...c,now:clock()});
  }catch{return status('snapshot_unavailable_review');}
 }});
}
