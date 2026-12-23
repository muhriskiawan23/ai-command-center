// Request-scoped D1 operation registry and claim ports. No runner/provider,
// billing hold creation, reconciliation, route, or production migration here.
// The budget adapter must execute prepareReservationPin's statements together
// with its own durable hold/account mutation inside ONE D1 batch.
import {deriveCoreReservationBinding} from "./dispatcher-operation-identity.js";
const token=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const ref=x=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const guard=`EXISTS(SELECT 1 FROM core_task_journals j
 JOIN core_tasks t ON t.user_id=j.user_id AND t.workspace_id=j.workspace_id AND t.id=j.task_id
 JOIN core_workspaces w ON w.user_id=t.user_id AND w.id=t.workspace_id
 JOIN sessions s ON s.user_id=w.user_id JOIN users u ON u.id=s.user_id
 WHERE j.user_id=? AND j.workspace_id=? AND j.task_id=? AND j.revision=?
 AND s.token_hash=? AND s.expires_at>unixepoch() AND ?>unixepoch())`;
const scope="user_id=? AND workspace_id=? AND task_id=? AND operation_key=? AND identity_digest=?";
const pin="binding_digest=? AND reservation_ref=? AND reserved_micro_usd=?";
const noReconciliation="NOT EXISTS(SELECT 1 FROM core_dispatch_reconciliation r WHERE r.user_id=? AND r.workspace_id=? AND r.task_id=? AND r.state='open')";
function resultRows(result){
 if(result?.success!==true||!Array.isArray(result.results)||result.results.length>1)
   throw Error("dispatch_registry_ack_unconfirmed");
 return result.results;
}
export function createCoreD1Registry({db,readPorts,deriveOperationIdentity}={}){
 if(typeof db?.prepare!=="function"||typeof readPorts?.sessionHashFor!=="function"||
    typeof deriveOperationIdentity!=="function")
   throw new TypeError("dispatch_registry_unconfigured");
 async function context(args){
   const sessionHash=readPorts.sessionHashFor(args?.principal);
   if(!token(sessionHash))throw Error("dispatch_session_unverified");
   const identity=await deriveOperationIdentity(args);
   // Never accept a caller's operation key as authority; recompute it using
   // server key material and the admission returned by trusted policy.
   if(identity.operationKey!==args.operationKey)throw Error("dispatch_operation_key_mismatch");
   const {userId,workspaceId,taskId,operationKey,identityDigest,expectedRevision,expiresAt}=identity;
   return {identity,keys:[userId,workspaceId,taskId,operationKey,identityDigest],
     fence:[userId,workspaceId,taskId,expectedRevision,sessionHash,expiresAt]};
 }
 async function find(c){
   const rows=resultRows(await db.prepare(`SELECT state,binding_digest,reservation_ref,reserved_micro_usd,intent_ref
     FROM core_dispatch_operations WHERE ${scope} AND ${guard}`).bind(...c.keys,...c.fence).all());
   return rows[0]??null;
 }
 async function registerOperation(args){
   const c=await context(args),i=c.identity;
   const rows=resultRows(await db.prepare(`INSERT INTO core_dispatch_operations
     (user_id,workspace_id,task_id,operation_key,identity_digest,step_id,action,expected_revision,admission_ref,admission_expires_at,max_cost_micro_usd,state)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,'prepared' WHERE ${guard}
     ON CONFLICT DO NOTHING RETURNING operation_key`)
     .bind(...c.keys,i.stepId,i.action,i.expectedRevision,i.admissionRef,i.expiresAt,i.maxCostMicroUsd,...c.fence).all());
   if(rows.length===1&&rows[0].operation_key!==i.operationKey)throw Error("dispatch_registry_ack_unconfirmed");
   const existing=await find(c);
   if(!existing)throw Error("dispatch_registry_conflict_or_stale");
   return Object.freeze({registered:true,created:rows.length===1,state:existing.state,identityDigest:i.identityDigest});
 }
 async function prepareReservationPin(args){
   const c=await context(args),binding=await deriveCoreReservationBinding(c.identity,args.reservation);
   const fields=[binding,args.reservation.reservationRef,args.reservation.reservedMicroUsd];
   return Object.freeze([
     db.prepare(`UPDATE core_dispatch_operations SET binding_digest=?,reservation_ref=?,reserved_micro_usd=?,state='pinned'
       WHERE ${scope} AND state='prepared' AND ${guard}`).bind(...fields,...c.keys,...c.fence),
     // A zero-row update is only acceptable for the exact same immutable pin.
     // Throw INSIDE the future budget batch to roll back inconsistent holds.
     db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM core_dispatch_operations
       WHERE ${scope} AND state='pinned' AND ${pin} AND ${guard})
       THEN 1 ELSE abs(-9223372036854775808) END AS pin_guard`).bind(...c.keys,...fields,...c.fence)
   ]);
 }
 async function persistDispatchIntent(args){
   const c=await context(args),binding=await deriveCoreReservationBinding(c.identity,args.reservation);
   const intentRef="intent:"+crypto.randomUUID();
   const rows=resultRows(await db.prepare(`UPDATE core_dispatch_operations SET state='intent',intent_ref=?
     WHERE ${scope} AND state='pinned' AND ${pin} AND ${guard}
     AND ${noReconciliation}
     AND NOT EXISTS(SELECT 1 FROM core_dispatch_operations active
       WHERE active.user_id=? AND active.workspace_id=? AND active.task_id=?
       AND active.state IN ('intent','claimed','uncertain'))
     RETURNING intent_ref`)
     .bind(intentRef,...c.keys,binding,args.reservation.reservationRef,args.reservation.reservedMicroUsd,
       ...c.fence,...c.keys.slice(0,3),...c.keys.slice(0,3)).all());
   // Never reissue a previously persisted attempt token; an earlier caller
   // may have received its acknowledgement. Unknown outcomes are reconciled.
   if(rows.length!==1||rows[0].intent_ref!==intentRef)throw Error("dispatch_intent_unconfirmed");
   return Object.freeze({persisted:true,intentRef});
 }
 async function claimDispatch(args){
   const c=await context(args),binding=await deriveCoreReservationBinding(c.identity,args.reservation);
   const intentRef=args.intent?.intentRef;
   if(args.intent?.persisted!==true||!ref(intentRef))throw Error("dispatch_intent_invalid");
   const claimRef="claim:"+crypto.randomUUID();
   const rows=resultRows(await db.prepare(`INSERT INTO core_dispatch_claims(user_id,workspace_id,task_id,operation_key,claim_ref,intent_ref)
     SELECT user_id,workspace_id,task_id,operation_key,?,intent_ref FROM core_dispatch_operations
     WHERE ${scope} AND state='intent' AND ${pin} AND intent_ref=? AND ${guard} AND ${noReconciliation}
     ON CONFLICT DO NOTHING RETURNING claim_ref`)
     .bind(claimRef,...c.keys,binding,args.reservation.reservationRef,args.reservation.reservedMicroUsd,intentRef,...c.fence,...c.keys.slice(0,3)).all());
   if(rows.length===1){
     if(rows[0].claim_ref!==claimRef)throw Error("dispatch_claim_ack_unconfirmed");
     return Object.freeze({claimed:true,claimRef});
   }
   // Only an exact durable duplicate is a confirmed loser. Stale revision,
   // expired authorization, wrong pin, or any other mismatch stays ambiguous.
   const existing=await find(c);
   if(existing?.state==="claimed"&&existing.intent_ref===intentRef&&
      existing.binding_digest===binding&&existing.reservation_ref===args.reservation.reservationRef&&
      existing.reserved_micro_usd===args.reservation.reservedMicroUsd)
      return Object.freeze({claimed:false});
   throw Error("dispatch_claim_unconfirmed");
 }
 return Object.freeze({registerOperation,prepareReservationPin,persistDispatchIntent,claimDispatch});
}
