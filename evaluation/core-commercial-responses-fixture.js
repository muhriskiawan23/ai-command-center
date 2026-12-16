// Offline SQLite rehearsal ONLY. Never expose this as a Worker or billing route.
// The commercial ledger remains the only customer debit authority. No cross-DB
// transaction, provider dispatch, production migration or authorization is implied.
import {createHash} from 'node:crypto';
import {calculateProviderCostMicroUsd} from '../src/credit-metering.js';
import {validateTextUsageUnits} from '../src/provider-text-usage-units.js';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=x=>Number.isSafeInteger(x)&&x>0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function createCommercialResponsesFixture(db,{verifyUsage,clock=Date.now}={}){
 if(typeof verifyUsage!=='function'||typeof clock!=='function')throw Error('fixture_config_required');
 const attested=()=>db.prepare("SELECT 1 FROM core_commercial_responses_fixture WHERE id=1 AND marker='offline-synthetic-v1'").get();
 if(!attested()||db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('fixture_database_required');
 function read(owner,op){
  if(!attested())throw Error('fixture_database_required');
  const row=db.prepare(`SELECT h.*,a.response_id,a.correlation,a.request_digest FROM dana_review_meter_hold h
   JOIN core_commercial_responses_fixture_acceptance a ON a.request_id=h.request_id
   WHERE h.request_id=? AND h.owner_id=? AND h.provider='openai' AND h.modality='text'
   AND NOT EXISTS(SELECT 1 FROM dana_review_meter_outcome o WHERE o.request_id=h.request_id)`).get(op,owner);
  if(!row)throw Error('commercial_receipt_unavailable');
  const q=JSON.parse(row.quote_json);
  if(q.provider!=='openai'||q.modality!=='text'||q.model!==row.model||q.version!==row.rate_version||q.operationKey!==op||q.requestDigest!==row.request_digest||q.maxUnitsCost!==row.max_units||!hex(row.request_digest)||!hex(row.correlation)||!/^resp_[A-Za-z0-9_-]{1,100}$/.test(row.response_id??'')||!positive(q.inputBound)||!positive(q.outputBound)||!positive(q.inputMicroUsdPerMillion)||!positive(q.outputMicroUsdPerMillion))throw Error('commercial_receipt_unverified');
  const cost=(i,o)=>calculateProviderCostMicroUsd({inputTokens:i,outputTokens:o,inputRateMicroUsdPerMillion:BigInt(q.inputMicroUsdPerMillion),outputRateMicroUsdPerMillion:BigInt(q.outputMicroUsdPerMillion)});
  if(cost(q.inputBound,q.outputBound)!==BigInt(row.max_units))throw Error('commercial_quote_invalid');
  return {row,q,cost};
 }
 return Object.freeze({async settle(owner,op){
  if(typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||typeof op!=='string'||!/^task-budget:[a-f0-9]{64}$/.test(op))throw Error('commercial_target_invalid');
  const {row,q,cost}=read(owner,op),snapshot=JSON.stringify(row);
  const binding=Object.freeze({owner,operationKey:op,responseId:row.response_id,correlation:row.correlation,requestDigest:row.request_digest,model:row.model,rateVersion:row.rate_version,inputBound:q.inputBound,outputBound:q.outputBound});
  const evidence=await verifyUsage(binding);
  if(evidence?.verified!==true||evidence.final!==true||evidence.allIn!==true||evidence.standardTextOnly!==true||evidence.providerStatus!=='completed'||!Object.keys(binding).every(k=>evidence[k]===binding[k]))throw Error('commercial_usage_unverified');
  const usage=validateTextUsageUnits(evidence.usage);
  if(!usage||usage.inputTokens<1||usage.inputTokens>q.inputBound||usage.outputTokens>q.outputBound)throw Error('commercial_usage_unverified');
  const actual=Number(cost(usage.inputTokens,usage.outputTokens)),now=clock();
  if(!positive(actual)||actual>row.max_units||!positive(now)||now<row.held_ms)throw Error('commercial_usage_unverified');
  const digest=hash(['commercial-responses-fixture-v1',binding,usage,actual]);
  db.exec('BEGIN IMMEDIATE');
  try{
   if(JSON.stringify(read(owner,op).row)!==snapshot)throw Error('commercial_binding_changed');
   const outcome=db.prepare("INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,'measured',?,?)").run(op,row.invoice_id,owner,'openai',row.response_id,actual,now);
   const proof=db.prepare('INSERT INTO core_commercial_responses_fixture_proof VALUES(?,?)').run(op,digest);
   const saved=db.prepare('SELECT units FROM dana_review_usage WHERE request_id=? AND owner_id=? AND invoice_id=?').get(op,owner,row.invoice_id);
   if(outcome.changes!==1||proof.changes!==1||saved?.units!==actual)throw Error('commercial_readback_failed');
   db.exec('COMMIT');
   return Object.freeze({status:'fixture_settled',actualMicroUsd:actual,evidenceDigest:digest,authorization:'not_granted'});
  }catch(e){db.exec('ROLLBACK');throw e;}
 }});
}
