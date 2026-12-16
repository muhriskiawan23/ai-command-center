// Offline two-database rehearsal. Ledger is authoritative; projection never debits
// credits, marks a task succeeded, or authorizes another provider request.
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const positive=x=>Number.isSafeInteger(x)&&x>0;
export function reconcileCommercialResponsesFixture(ledger,journal,owner,operationKey){
 if(ledger===journal||typeof owner!=='string'||!/^\d{6,64}$/.test(owner)||typeof operationKey!=='string'||!/^task-budget:[a-f0-9]{64}$/.test(operationKey))throw Error('projection_target_invalid');
 if(!ledger.prepare("SELECT 1 FROM core_commercial_responses_fixture WHERE id=1 AND marker='offline-synthetic-v1'").get()||!journal.prepare("SELECT 1 FROM core_commercial_projection_fixture WHERE id=1 AND marker='offline-synthetic-v1'").get())throw Error('projection_fixture_required');
 const result=status=>Object.freeze({status,authorization:'not_granted'});
 const source=()=>ledger.prepare(`SELECT h.owner_id,h.request_id,h.model,h.rate_version,h.max_units,h.quote_json,
  a.response_id,a.correlation,a.request_digest,o.units,o.final_ms,p.digest
  FROM dana_review_meter_hold h JOIN core_commercial_responses_fixture_acceptance a USING(request_id)
  JOIN dana_review_meter_outcome o USING(request_id) JOIN core_commercial_responses_fixture_proof p USING(request_id)
  JOIN dana_review_usage u USING(request_id)
  WHERE h.owner_id=? AND h.request_id=? AND h.provider='openai' AND h.modality='text'
  AND o.owner_id=h.owner_id AND o.invoice_id=h.invoice_id AND o.provider=h.provider AND o.kind='measured'
  AND o.receipt_id=a.response_id AND o.final_ms>=h.held_ms AND u.owner_id=h.owner_id
  AND u.invoice_id=h.invoice_id AND u.units=o.units AND u.used_ms=o.final_ms`).get(owner,operationKey);
 const row=source();if(!row)return result('settlement_unavailable');
 const q=JSON.parse(row.quote_json);
 if(!positive(row.units)||row.units>row.max_units||!hex(row.digest)||!hex(row.correlation)||!hex(row.request_digest)||!/^resp_[A-Za-z0-9_-]{1,100}$/.test(row.response_id)||q.operationKey!==operationKey||q.requestDigest!==row.request_digest||q.model!==row.model||q.version!==row.rate_version||q.maxUnitsCost!==row.max_units)return result('settlement_unverified');
 const pin=JSON.stringify([owner,operationKey,row.model,row.rate_version,row.request_digest,row.correlation,row.response_id,row.max_units]);
 const evidence=JSON.stringify([pin,row.digest,row.units,row.final_ms]);
 journal.exec('BEGIN IMMEDIATE');
 try{
  const expected=journal.prepare('SELECT binding FROM core_commercial_projection_intents WHERE owner_id=? AND operation_key=?').get(owner,operationKey);
  if(expected?.binding!==pin){journal.exec('COMMIT');return result('projection_binding_mismatch');}
  if(JSON.stringify(source())!==JSON.stringify(row))throw Error('projection_source_changed');
  const prior=journal.prepare('SELECT owner_id,evidence FROM core_commercial_projection_receipts WHERE operation_key=?').get(operationKey);
  if(prior){if(prior.owner_id!==owner||prior.evidence!==evidence)throw Error('projection_conflict');journal.exec('COMMIT');return result('already_projected');}
  const write=journal.prepare('INSERT INTO core_commercial_projection_receipts VALUES(?,?,?)').run(operationKey,owner,evidence);
  if(write.changes!==1)throw Error('projection_write_failed');
  journal.exec('COMMIT');return result('settlement_projected');
 }catch(e){journal.exec('ROLLBACK');throw e;}
}
