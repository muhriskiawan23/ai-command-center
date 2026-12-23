// Chat P0 technical budget ports. No billing, payment, provider writes or
// automatic retries. Schema/retention/production rollout remain gated by #830.
import {deriveCoreReservationBinding} from "./dispatcher-operation-identity.js";
import {applyTaskEvent} from "./task-state.js";
const id=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const digest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const amount=x=>Number.isSafeInteger(x)&&x>=0;
const keyScope="user_id=? AND workspace_id=? AND task_id=? AND operation_key=?";
const liveScope=`EXISTS(SELECT 1 FROM core_task_journals j
 JOIN core_tasks t ON t.user_id=j.user_id AND t.workspace_id=j.workspace_id AND t.id=j.task_id
 JOIN core_workspaces w ON w.user_id=j.user_id AND w.id=j.workspace_id
 JOIN sessions s ON s.user_id=w.user_id JOIN users u ON u.id=s.user_id
 WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=? AND s.token_hash=? AND s.expires_at>unixepoch()`;
const guard=liveScope+" AND j.revision=?)";
const live=liveScope+")";
const noFence="NOT EXISTS(SELECT 1 FROM core_dispatch_reconciliation r WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND (r.state='open' OR r.operation_key=?))";
const assertRows=r=>{
 if(r?.success!==true||!Array.isArray(r.results)||r.results.length>1)throw Error("budget_ack_unconfirmed");
 return r.results;
};
function assertBatch(r,n){
 if(!Array.isArray(r)||r.length!==n||!r.every(x=>x?.success===true))throw Error("budget_batch_unconfirmed");
}
export function createCoreD1BudgetPorts({db,readPorts,registry,deriveOperationIdentity,verifyReceipt}={}){
 if(typeof db?.prepare!=="function"||typeof db?.batch!=="function"||typeof readPorts?.sessionHashFor!=="function"||
   typeof registry?.registerOperation!=="function"||typeof deriveOperationIdentity!=="function"||typeof verifyReceipt!=="function")
   throw TypeError("technical_budget_unconfigured");
 async function context(args){
   const session=readPorts.sessionHashFor(args?.principal);
   if(!digest(session))throw Error("budget_session_unverified");
   const i=await deriveOperationIdentity(args);
   if(i.operationKey!==args.operationKey)throw Error("budget_operation_key_mismatch");
   const scope=[i.userId,i.workspaceId,i.taskId],keys=[...scope,i.operationKey];
   return {i,keys,scope,live:[...scope,session],fence:[...scope,session,i.expectedRevision]};
 }
 async function read(c){
   const r=assertRows(await db.prepare(`SELECT o.state AS op_state,o.identity_digest,o.binding_digest,
    h.reservation_ref,h.reserved_micro_usd,h.state AS hold_state,
    cl.claim_ref,s.settlement_ref,s.receipt_ref,s.execution_ref,s.actual_cost_micro_usd,s.outcome,s.evidence_digest,
    q.state AS reconciliation_state
    FROM core_dispatch_operations o
    LEFT JOIN core_dispatch_budget_holds h USING(user_id,workspace_id,task_id,operation_key)
    LEFT JOIN core_dispatch_claims cl USING(user_id,workspace_id,task_id,operation_key)
    LEFT JOIN core_dispatch_settlements s USING(user_id,workspace_id,task_id,operation_key)
    LEFT JOIN core_dispatch_reconciliation q USING(user_id,workspace_id,task_id,operation_key)
    WHERE o.user_id=? AND o.workspace_id=? AND o.task_id=? AND o.operation_key=? AND o.identity_digest=? AND ${live}`)
    .bind(...c.keys,c.i.identityDigest,...c.live).all());
   return r[0]??null;
 }
 function reservationFor(c){
   return Object.freeze({reserved:true,reservationRef:"hold:"+c.i.operationKey,reservedMicroUsd:c.i.maxCostMicroUsd});
 }
 async function reserveBudget(args){
   const c=await context(args),reservation=reservationFor(c),binding=await deriveCoreReservationBinding(c.i,reservation);
   await registry.registerOperation(args);
   // The INSERT trigger increments the account and pins the operation in
   // the same transaction. No available capacity => no insert/no debit.
   const r=assertRows(await db.prepare(`INSERT INTO core_dispatch_budget_holds
     (user_id,workspace_id,task_id,operation_key,binding_digest,reservation_ref,reserved_micro_usd)
     SELECT o.user_id,o.workspace_id,o.task_id,o.operation_key,?,?,?
     FROM core_dispatch_operations o JOIN core_dispatch_budget_accounts a USING(user_id,workspace_id)
     WHERE o.user_id=? AND o.workspace_id=? AND o.task_id=? AND o.operation_key=? AND o.identity_digest=?
       AND o.state='prepared' AND a.limit_micro_usd-a.held_micro_usd-a.spent_micro_usd>=?
       AND ${guard} AND ?>unixepoch() AND ${noFence}
     ON CONFLICT DO NOTHING RETURNING reservation_ref`)
     .bind(binding,reservation.reservationRef,reservation.reservedMicroUsd,...c.keys,c.i.identityDigest,
      reservation.reservedMicroUsd,...c.fence,c.i.expiresAt,...c.keys).all());
   if(r.length&&r[0].reservation_ref!==reservation.reservationRef)throw Error("budget_hold_ack_unconfirmed");
   const row=await read(c);
   if(!row)throw Error("budget_reservation_unconfirmed");
   if(row.hold_state==="held"&&row.binding_digest===binding&&row.reservation_ref===reservation.reservationRef&&
      row.reserved_micro_usd===reservation.reservedMicroUsd)return reservation;
   if(!row.hold_state&&row.op_state==="prepared")return Object.freeze({reserved:false});
   throw Error("budget_reservation_conflict");
 }
 async function verified(c,args,row){
   // An adapter's authoritative:true flag alone is not a receipt proof.
   // Inject a separate read-only provider verifier; it must bind the
   // receipt to the exact durable claim/operation and pinned pricing.
   if(!row?.claim_ref||args.claim?.claimRef!==row.claim_ref||!id(args.executionRef)||
      args.reservation?.reservationRef!==row.reservation_ref||args.reservation?.reservedMicroUsd!==row.reserved_micro_usd||
      row.binding_digest!==await deriveCoreReservationBinding(c.i,args.reservation))throw Error("budget_claim_binding_mismatch");
   const v=await verifyReceipt(Object.freeze({operationKey:c.i.operationKey,identityDigest:c.i.identityDigest,
      bindingDigest:row.binding_digest,claimRef:row.claim_ref,executionRef:args.executionRef,
      provider:args.admission.provider,model:args.admission.model,pricingVersion:args.admission.pricingVersion}));
   if(v?.authoritative!==true||v.operationKey!==c.i.operationKey||v.claimRef!==row.claim_ref||v.executionRef!==args.executionRef||
      !id(v.receiptRef)||!digest(v.evidenceDigest)||!amount(v.actualCostMicroUsd)||
      v.actualCostMicroUsd>row.reserved_micro_usd||v.actualCostMicroUsd>c.i.maxCostMicroUsd||
      !["succeeded","failed","cancelled"].includes(v.outcome))throw Error("budget_receipt_unverified_or_over_cap");
   if(args.observed&&(args.observed.authoritative!==true||args.observed.receiptRef!==v.receiptRef||
      args.observed.actualCostMicroUsd!==v.actualCostMicroUsd||args.observed.outcome!==v.outcome))throw Error("budget_receipt_observation_mismatch");
   return Object.freeze({...v});
 }
 function sameSettlement(row,v,ref){
   return row?.hold_state==="settled"&&row.settlement_ref===ref&&row.receipt_ref===v.receiptRef&&
    row.execution_ref===v.executionRef&&row.claim_ref===v.claimRef&&row.actual_cost_micro_usd===v.actualCostMicroUsd&&
    row.outcome===v.outcome&&row.evidence_digest===v.evidenceDigest;
 }
 async function settleBudget(args){
   const c=await context(args),row=await read(c),v=await verified(c,args,row);
   const settlementRef="settle:"+c.i.operationKey;
   // The receipt row, actual debit and hold settlement are atomic via trigger.
   const r=assertRows(await db.prepare(`INSERT INTO core_dispatch_settlements
    (user_id,workspace_id,task_id,operation_key,settlement_ref,receipt_ref,execution_ref,claim_ref,evidence_digest,actual_cost_micro_usd,outcome)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${guard} AND EXISTS(
     SELECT 1 FROM core_dispatch_budget_holds h JOIN core_dispatch_claims cl USING(user_id,workspace_id,task_id,operation_key)
     WHERE h.user_id=? AND h.workspace_id=? AND h.task_id=? AND h.operation_key=? AND h.state='held'
     AND h.binding_digest=? AND cl.claim_ref=?)
    ON CONFLICT DO NOTHING RETURNING settlement_ref`)
    .bind(...c.keys,settlementRef,v.receiptRef,v.executionRef,v.claimRef,v.evidenceDigest,v.actualCostMicroUsd,v.outcome,
     ...c.fence,...c.keys,row.binding_digest,v.claimRef).all());
   if(r.length&&r[0].settlement_ref!==settlementRef)throw Error("budget_settlement_ack_unconfirmed");
   if(!sameSettlement(await read(c),v,settlementRef))throw Error("budget_settlement_conflict");
   return Object.freeze({settled:true,settlementRef,receiptRef:v.receiptRef});
 }
 async function markUncertain(args){
   const c=await context(args);
   if(!id(args.reason)||typeof args.settled!=="boolean")throw Error("invalid_reconciliation_reason");
   // A revoked session cannot start/settle work, but a server-authenticated
   // in-flight request can still quarantine its exact prior operation. This
   // safety-only write grants no access and returns no task/receipt data.
   const r=assertRows(await db.prepare(`INSERT INTO core_dispatch_reconciliation
    (user_id,workspace_id,task_id,operation_key,identity_digest,reason,possibly_settled)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM core_task_journals WHERE user_id=? AND workspace_id=? AND task_id=?)
    ON CONFLICT(user_id,workspace_id,task_id,operation_key) DO UPDATE SET
      possibly_settled=max(possibly_settled,excluded.possibly_settled)
      WHERE identity_digest=excluded.identity_digest
    RETURNING operation_key`)
    .bind(...c.keys,c.i.identityDigest,args.reason,Number(args.settled),...c.scope).all());
   if(r.length!==1||r[0].operation_key!==c.i.operationKey)throw Error("reconciliation_fence_unconfirmed");
   return Object.freeze({fenced:true});
 }
 async function releaseReservation(args){
   const c=await context(args),row=await read(c);
   if(!row||row.reservation_ref!==args.reservation?.reservationRef||row.reserved_micro_usd!==args.reservation?.reservedMicroUsd||row.binding_digest!==await deriveCoreReservationBinding(c.i,args.reservation))
     throw Error("budget_release_binding_mismatch");
   // A duplicate claim has already crossed the effect boundary. Never
   // release its hold, even though this particular caller lost the claim.
   if(row.claim_ref||row.hold_state==="settled")return Object.freeze({released:false});
   const r=assertRows(await db.prepare(`UPDATE core_dispatch_budget_holds SET state='released'
    WHERE ${keyScope} AND state='held' AND ${guard}
    AND EXISTS(SELECT 1 FROM core_dispatch_operations WHERE ${keyScope} AND state='pinned')
    AND NOT EXISTS(SELECT 1 FROM core_dispatch_claims WHERE ${keyScope})
    AND ${noFence} RETURNING reservation_ref`)
    .bind(...c.keys,...c.fence,...c.keys,...c.keys,...c.keys).all());
   const latest=await read(c);
   if(latest?.hold_state==="released"&&latest.reservation_ref===row.reservation_ref)
     return Object.freeze({released:true,reservationRef:row.reservation_ref});
   if(r.length)throw Error("budget_release_ack_unconfirmed");
   return Object.freeze({released:false});
 }
 async function finishTask(args){
   const c=await context(args),row=await read(c),v=args.observed,settlement=args.settlement;
   if(!row||row.hold_state!=="settled"||settlement?.settled!==true||row.settlement_ref!==settlement.settlementRef||
      row.receipt_ref!==settlement.receiptRef||row.receipt_ref!==v?.receiptRef||row.outcome!==v.outcome||
      row.actual_cost_micro_usd!==v.actualCostMicroUsd||row.claim_ref!==args.claim?.claimRef||row.execution_ref!==args.executionRef)
      throw Error("task_finish_binding_mismatch");
   const result=Object.freeze({finished:true,receiptRef:row.receipt_ref,settlementRef:row.settlement_ref});
   if(row.op_state==="finished"){
     // A finish acknowledgement may be lost after commit, then a fresh
     // reconciliation fence can be recorded. Resolve it using the already
     // durable terminal record, never append the journal events twice.
     assertRows(await db.prepare(`UPDATE core_dispatch_reconciliation SET state='resolved',resolved_ref=?
       WHERE ${keyScope} AND state='open' AND ${live}
       AND EXISTS(SELECT 1 FROM core_dispatch_operations WHERE ${keyScope} AND state='finished')
       AND EXISTS(SELECT 1 FROM core_dispatch_settlements WHERE ${keyScope} AND settlement_ref=?)
       RETURNING resolved_ref`)
       .bind(row.settlement_ref,...c.keys,...c.live,...c.keys,...c.keys,row.settlement_ref).all());
     const confirmed=await read(c);
     if(confirmed?.op_state!=="finished"||confirmed.reconciliation_state==="open")throw Error("task_finish_unconfirmed");
     return result;
   }
   const state=await readPorts.loadTask({principal:args.principal,workspaceId:c.i.workspaceId,taskId:c.i.taskId});
   if(!state||state.revision!==c.i.expectedRevision||state.revision>510)throw Error("task_finish_stale");
   const start={type:"start",taskId:c.i.taskId,expectedRevision:state.revision,stepId:c.i.stepId,runId:row.claim_ref,admissionRef:c.i.admissionRef};
   const finish={type:"finish",taskId:c.i.taskId,expectedRevision:state.revision+1,stepId:c.i.stepId,runId:row.claim_ref,receiptRef:row.receipt_ref,outcome:row.outcome};
   const next=applyTaskEvent(applyTaskEvent(state,start),finish);
   const statements=[start,finish].map((e,i)=>db.prepare(`INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json)
     SELECT ?,?,?,?,?,? WHERE ${guard}`).bind(...c.scope,state.revision+i+1,row.claim_ref+":"+i,JSON.stringify(e),...c.fence));
   statements.push(db.prepare(`UPDATE core_task_journals SET revision=? WHERE user_id=? AND workspace_id=? AND task_id=? AND revision=? AND ${guard}`)
    .bind(next.revision,...c.scope,state.revision,...c.fence));
   const finalFence=[...c.live,next.revision];
   statements.push(db.prepare(`UPDATE core_dispatch_operations SET state='finished' WHERE ${keyScope} AND state IN ('claimed','uncertain')
    AND ${guard} AND EXISTS(SELECT 1 FROM core_dispatch_settlements WHERE ${keyScope} AND settlement_ref=?)`)
    .bind(...c.keys,...finalFence,...c.keys,row.settlement_ref));
   statements.push(db.prepare(`UPDATE core_dispatch_reconciliation SET state='resolved',resolved_ref=?
    WHERE ${keyScope} AND state='open' AND EXISTS(SELECT 1 FROM core_dispatch_operations WHERE ${keyScope} AND state='finished') AND ${guard}`)
    .bind(row.settlement_ref,...c.keys,...c.keys,...finalFence));
   statements.push(db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM core_dispatch_operations WHERE ${keyScope} AND state='finished' AND ${guard})
    AND EXISTS(SELECT 1 FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=? AND revision=? AND event_id=? AND event_json=?)
    AND EXISTS(SELECT 1 FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=? AND revision=? AND event_id=? AND event_json=?)
    THEN 1 ELSE abs(-9223372036854775808) END AS finish_guard`)
    .bind(...c.keys,...finalFence,...c.scope,state.revision+1,row.claim_ref+":0",JSON.stringify(start),
     ...c.scope,next.revision,row.claim_ref+":1",JSON.stringify(finish)));
   try{assertBatch(await db.batch(statements),statements.length);}
   catch(e){if((await read(c))?.op_state!=="finished")throw e;}
   if((await read(c))?.op_state!=="finished")throw Error("task_finish_unconfirmed");
   return result;
 }
 // Authorized read-only recovery inspection. No provider invocation or retry.
 async function inspectReconciliation(args){
   const c=await context(args);
   const r=assertRows(await db.prepare(`SELECT q.reason,q.possibly_settled,q.state,q.resolved_ref,
    o.state AS op_state,o.identity_digest,o.binding_digest,
    h.reservation_ref,h.reserved_micro_usd,h.state AS hold_state,
    cl.claim_ref,s.settlement_ref,s.receipt_ref,s.execution_ref,s.actual_cost_micro_usd,s.outcome,s.evidence_digest
    FROM core_dispatch_reconciliation q
    LEFT JOIN core_dispatch_operations o ON o.user_id=q.user_id AND o.workspace_id=q.workspace_id
      AND o.task_id=q.task_id AND o.operation_key=q.operation_key AND o.identity_digest=q.identity_digest
    LEFT JOIN core_dispatch_budget_holds h ON h.user_id=o.user_id AND h.workspace_id=o.workspace_id AND h.task_id=o.task_id AND h.operation_key=o.operation_key
    LEFT JOIN core_dispatch_claims cl ON cl.user_id=o.user_id AND cl.workspace_id=o.workspace_id AND cl.task_id=o.task_id AND cl.operation_key=o.operation_key
    LEFT JOIN core_dispatch_settlements s ON s.user_id=o.user_id AND s.workspace_id=o.workspace_id AND s.task_id=o.task_id AND s.operation_key=o.operation_key
    WHERE q.user_id=? AND q.workspace_id=? AND q.task_id=? AND q.operation_key=? AND q.identity_digest=? AND ${live}`)
    .bind(...c.keys,c.i.identityDigest,...c.live).all());
   if(!r.length)return null;
   const {reason,possibly_settled,state,resolved_ref,...operation}=r[0];
   return Object.freeze({reason,possibly_settled,state,resolved_ref,operation:operation.op_state?Object.freeze(operation):null});
 }
 // Claimed recovery uses the separately authorized verifier, not the runner.
 // An unresolved/no-claim case stays fenced; no automatic hold release.
 async function reconcileClaimed(args){
   const c=await context(args),pending=await inspectReconciliation(args),row=pending?.operation;
   if(pending?.state==="resolved"&&row?.op_state==="finished"&&pending.resolved_ref===row.settlement_ref)
     return Object.freeze({finished:true,receiptRef:row.receipt_ref,settlementRef:row.settlement_ref});
   if(pending?.state!=="open"||!row?.claim_ref)throw Error("reconciliation_claim_unavailable");
   const bound={...args,claim:{claimed:true,claimRef:row.claim_ref},reservation:{reserved:true,reservationRef:row.reservation_ref,reservedMicroUsd:row.reserved_micro_usd}};
   const v=await verified(c,bound,row);
   const settlement=await settleBudget({...bound,observed:v});
   return finishTask({...bound,observed:v,settlement});
 }
 // An explicit recovery action can close a no-claim fence. The same SQL
 // transaction proves absence of a claim, releases the hold (if any),
 // makes the operation non-dispatchable and preserves the resolution record.
 async function reconcileUnclaimed(args){
   const c=await context(args),pending=await inspectReconciliation(args);
   const proof="no-claim:"+c.i.operationKey;
   if(pending?.state==="resolved"&&pending.resolved_ref===proof)return Object.freeze({resolved:true,proof});
   if(pending?.state!=="open"||pending.operation?.claim_ref||pending.operation?.hold_state==="settled")
     throw Error("reconciliation_no_claim_unproven");
   const gate=`EXISTS(SELECT 1 FROM core_dispatch_reconciliation WHERE ${keyScope} AND identity_digest=? AND state='open')
    AND NOT EXISTS(SELECT 1 FROM core_dispatch_claims WHERE ${keyScope}) AND ${guard}`;
   const gateArgs=[...c.keys,c.i.identityDigest,...c.keys,...c.fence];
   const statements=[
     db.prepare(`UPDATE core_dispatch_budget_holds SET state='released' WHERE ${keyScope} AND state='held' AND ${gate}`)
       .bind(...c.keys,...gateArgs),
     db.prepare(`UPDATE core_dispatch_operations SET state='released' WHERE ${keyScope} AND state='prepared' AND ${gate}`)
       .bind(...c.keys,...gateArgs),
     db.prepare(`UPDATE core_dispatch_reconciliation SET state='resolved',resolved_ref=? WHERE ${keyScope} AND state='open' AND ${gate}
       AND NOT EXISTS(SELECT 1 FROM core_dispatch_budget_holds WHERE ${keyScope} AND state<>'released')
       AND NOT EXISTS(SELECT 1 FROM core_dispatch_operations WHERE ${keyScope} AND state<>'released')`)
       .bind(proof,...c.keys,...gateArgs,...c.keys,...c.keys),
     db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM core_dispatch_reconciliation WHERE ${keyScope} AND state='resolved' AND resolved_ref=? AND ${guard})
       THEN 1 ELSE abs(-9223372036854775808) END AS recovery_guard`).bind(...c.keys,proof,...c.fence)
   ];
   assertBatch(await db.batch(statements),statements.length);
   return Object.freeze({resolved:true,proof});
 }
 return Object.freeze({reserveBudget,settleBudget,releaseReservation,markUncertain,finishTask,inspectReconciliation,reconcileClaimed,reconcileUnclaimed});
}
