// Offline-testable lifecycle for an owner-authorized, isolated DANA QA session.
// No Cloudflare credentials or network by default; operator supplies a trusted adapter.
import { randomBytes, createHash } from 'node:crypto';
import { verifyHosted, verifyDisabledCallbacks } from './prove-dana-worker-d1-hosted.mjs';

export const baseline = Object.freeze({
  worker:'bor-ai-dana-sandbox',
  version:'8ee59d16-8a13-45b9-bd18-b71099896346',
  database:'ed5c502e-41dd-4273-89a6-89ccbe615521',
  secret:'DANA_SANDBOX_QA_TOKEN_SHA256'
});
const requireCheck=(ok,label)=>{if(!ok)throw new Error(label)};
const exactBaseline=s=>s?.worker===baseline.worker && s?.version===baseline.version &&
  s?.traffic===100 && s?.database===baseline.database && s?.bindingCount===1 &&
  Array.isArray(s?.secrets) && s.secrets.length===0 && s?.previewEnabled===false &&
  s?.logpush===false && s?.tailConsumers===0 && s?.loggingVerified===true;

export async function runQaLifecycle({adapter,authorized=false,fetcher}={}){
  requireCheck(authorized===true,'Owner authorization required');
  requireCheck(adapter && typeof fetcher==='function','Trusted adapter and HTTPS runner required');
  requireCheck(exactBaseline(await adapter.inspect()),'Baseline or logging gate mismatch');
  await verifyHosted({fetcher});
  const token=randomBytes(32).toString('hex');
  const digest=createHash('sha256').update(token).digest('hex');
  let proof=false, cleaned=false;
  // The adapter must reconcile ambiguous writes and refuse concurrent modifications.
  // Cleanup is required even if installation throws after applying a mutation.
  try{
    await adapter.installDigest({name:baseline.secret,digest});
    requireCheck(await adapter.confirmScopedDigest()===true,'Temporary scope mismatch');
    const result=await verifyHosted({fetcher,token,authenticated:true});
    requireCheck(result.authenticatedD1 && result.queryRejected && !result.paymentEnabled,'Readiness proof failed');
    await verifyDisabledCallbacks({fetcher});
    proof=true;
  }finally{
    try{
      await adapter.restoreBaseline();
      requireCheck(exactBaseline(await adapter.inspect()),'Restored baseline mismatch');
      await verifyHosted({fetcher});
      const revoked=await fetcher('https://bor-ai-dana-sandbox.muhriskiawan23.workers.dev/internal/d1-readiness',{
        method:'GET',redirect:'error',cache:'no-store',headers:{authorization:'Bearer '+token},
        signal:AbortSignal.timeout(10000)
      });
      requireCheck(revoked.status===404,'Old QA bearer still accepted');
      cleaned=true;
    }catch{
      throw new Error('QA CLEANUP UNVERIFIED: stop and reconcile sandbox state');
    }
  }
  return {authenticatedD1:proof,queryRejected:proof,callbacksDisabled:proof,baselineRestored:cleaned,oldTokenRevoked:cleaned,paymentEnabled:false};
}
