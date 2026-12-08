// Offline synthetic proof only. A signed fixture is not an authentic provider invoice.
// The caller must pin a trusted public key out of band; never take it from a statement.
import {inspectSyntheticProviderDispatchWindow} from './billing-provider-settlement-offline.js';
const encoder=new TextEncoder();
const keys=['kind','providerKind','periodStartMs','periodEndMs','dispatches','billedMicroUsd','currency','timeBasis','statementId'];
export function syntheticStatementBytes(statement){
  if(!statement||typeof statement!=='object'||Array.isArray(statement)||
    Object.keys(statement).length!==keys.length||keys.some(k=>!Object.hasOwn(statement,k))||
    statement.kind!=='synthetic-provider-aggregate-v1'||statement.currency!=='USD'||statement.timeBasis!=='dispatch_utc_ms'||
    !['openai-chat-completions','cloudflare-workers-ai'].includes(statement.providerKind)||
    !Number.isSafeInteger(statement.periodStartMs)||statement.periodStartMs<0||
    !Number.isSafeInteger(statement.periodEndMs)||statement.periodEndMs<=statement.periodStartMs||
    statement.periodEndMs-statement.periodStartMs>31*86400000||
    !Number.isSafeInteger(statement.dispatches)||statement.dispatches<0||statement.dispatches>500||
    typeof statement.billedMicroUsd!=='string'||!/^(0|[1-9][0-9]{0,17})$/.test(statement.billedMicroUsd)||
    typeof statement.statementId!=='string'||!/^[A-Za-z0-9_-]{10,100}$/.test(statement.statementId))
    throw new TypeError('invalid synthetic aggregate statement');
  return encoder.encode(JSON.stringify(keys.map(k=>statement[k])));
}
const result=fields=>Object.freeze({...fields,synthetic:true,providerInvoiceVerified:false,
  perAttemptInvoiceReconciled:false,financialActionAuthorized:false,holdReleaseAuthorized:false,reviewRequired:true});
export async function inspectSignedSyntheticStatement(db,{statement,signature,trustedPublicKey}={}){
  const bytes=syntheticStatementBytes(statement);
  // Capture scope before any asynchronous work; mutable caller input cannot
  // change the database query after signature verification begins.
  const scope=Object.freeze(JSON.parse(new TextDecoder().decode(bytes)));
  if(!(signature instanceof Uint8Array)||signature.length!==64||
     !trustedPublicKey||trustedPublicKey.type!=='public'||trustedPublicKey.algorithm?.name!=='ECDSA'||
     trustedPublicKey.algorithm?.namedCurve!=='P-256'||!trustedPublicKey.usages.includes('verify'))
    throw new TypeError('invalid pinned synthetic verifier');
  const sig=new Uint8Array(signature);
  let verified=false;
  try{verified=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},trustedPublicKey,sig,bytes);}catch{}
  if(!verified)return result({signatureVerified:false,aggregateMatches:false,reason:'synthetic_signature_invalid'});
  const [,providerKind,startMs,endMs,dispatches,billedMicroUsd]=scope;
  const snapshot=await inspectSyntheticProviderDispatchWindow(db,{providerKind,startMs,endMs});
  const comparable=snapshot.complete&&snapshot.dispatches>0&&snapshot.unresolved===0&&snapshot.inconsistent===0&&snapshot.settled===snapshot.dispatches;
  const matches=comparable&&snapshot.dispatches===dispatches&&snapshot.estimatedCostMicroUsd===billedMicroUsd;
  return result({signatureVerified:true,aggregateMatches:matches,dispatchWindowComplete:snapshot.complete,
    dispatches:snapshot.dispatches,settled:snapshot.settled,unresolved:snapshot.unresolved,inconsistent:snapshot.inconsistent,
    estimatedCostMicroUsd:snapshot.estimatedCostMicroUsd,statementMicroUsd:billedMicroUsd,
    reason:!comparable?'synthetic_window_incomplete_or_unresolved':!matches?'synthetic_aggregate_mismatch':'synthetic_match_not_provider_invoice'});
}
