// Server-only fixed lab runtime. No HTTP route, credential storage, model
// calls, or production authority. Operator owns DB and token resolver.
import {randomUUID} from 'node:crypto';
import {makeDraftPublisher} from './draft-publisher.mjs';
import {makeGitHubLabAdapter,digestReviewedFiles} from './github-lab-adapter.mjs';
const repo='muhriskiawan23/bor-ai-coding-lab',repoId='1481415876',actor='308138823';
const id=x=>typeof x==='string'&&/^[a-z0-9-]{1,64}$/.test(x);
const ref=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0;
export const authoritySchema=`
CREATE TABLE IF NOT EXISTS forge_lab_sessions (
 ref TEXT PRIMARY KEY, actor TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN(0,1))
);
CREATE TABLE IF NOT EXISTS forge_lab_reviews (
 id TEXT PRIMARY KEY, session_ref TEXT NOT NULL REFERENCES forge_lab_sessions(ref),
 actor TEXT NOT NULL, repository_id TEXT NOT NULL, base_sha TEXT NOT NULL,
 patch_digest TEXT NOT NULL, files_json TEXT NOT NULL CHECK(json_valid(files_json)), expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS forge_lab_approvals (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES forge_lab_reviews(id),
 session_ref TEXT NOT NULL REFERENCES forge_lab_sessions(ref),
 base_sha TEXT NOT NULL, patch_digest TEXT NOT NULL,
 expires_at INTEGER NOT NULL, consumed_by TEXT UNIQUE,
 outcome TEXT CHECK(outcome IN('verified_draft','reconciliation_required')),
 result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
 CHECK((outcome IS NULL AND result_json IS NULL) OR (consumed_by IS NOT NULL AND outcome IS NOT NULL AND result_json IS NOT NULL))
);
`;
const exact=(row,session)=>row?.actor===session.githubUserId&&row?.session_ref===session.sessionRef;
export function createForgeLabAuthority(db,{now=Date.now}={}){
 if(typeof db?.prepare!=='function'||typeof now!=='function')throw Error('authority_not_configured');
 const clock=()=>{const t=now();if(!time(t))throw Error('invalid_clock');return t};
 const active=session=>session?.authenticated===true&&session.githubUserId===actor&&ref(session.sessionRef)&&Boolean(
  db.prepare('SELECT 1 AS ok FROM forge_lab_sessions WHERE ref=? AND actor=? AND revoked=0 AND expires_at>?').get(session.sessionRef,actor,clock()));
 const run=(session,runId)=>{
  if(!active(session)||!id(runId))return null;
  const row=db.prepare('SELECT * FROM forge_lab_reviews WHERE id=? AND session_ref=? AND actor=? AND repository_id=? AND expires_at>?').get(runId,session.sessionRef,actor,repoId,clock());
  if(!exact(row,session)||!sha(row.base_sha))return null;
  let files;
  try{files=JSON.parse(row.files_json);if(digestReviewedFiles(files)!==row.patch_digest)return null;}catch{return null;}
  return {row,files};
 };
 const reviewed=(session,runId)=>{
  const r=run(session,runId);
  return r?{id:runId,githubUserId:actor,repositoryId:repoId,repository:repo,task:'english-greeting',passed:true,reviewed:true,baseSha:r.row.base_sha,patchDigest:r.row.patch_digest,expiresAt:r.row.expires_at}:null;
 };
 // These methods belong exclusively to trusted server code. Never expose
 // a client-supplied session, review result or approval as authority.
 return Object.freeze({
  registerSession(sessionRef,expiresAt){
   if(!ref(sessionRef)||!time(expiresAt)||expiresAt<=clock())throw Error('invalid_session');
   db.prepare('INSERT INTO forge_lab_sessions(ref,actor,expires_at) VALUES(?,?,?)').run(sessionRef,actor,expiresAt);
   return Object.freeze({authenticated:true,githubUserId:actor,sessionRef});
  },
  revoke(session){
   if(session?.githubUserId!==actor||!ref(session.sessionRef))throw Error('invalid_session');
   return Number(db.prepare('UPDATE forge_lab_sessions SET revoked=1 WHERE ref=? AND actor=? AND revoked=0').run(session.sessionRef,actor).changes)===1;
  },
  recordReviewedRun(session,{runId,baseSha,files,passed,reviewed:confirmed,expiresAt}={}){
   if(!active(session)||!id(runId)||!sha(baseSha)||passed!==true||confirmed!==true||!time(expiresAt)||expiresAt<=clock())throw Error('invalid_review');
   const snapshot=files.map(f=>({path:f.path,content:f.content})),digest=digestReviewedFiles(snapshot);
   const result=db.prepare(`INSERT INTO forge_lab_reviews(id,session_ref,actor,repository_id,base_sha,patch_digest,files_json,expires_at)
     SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM forge_lab_sessions WHERE ref=? AND actor=? AND revoked=0 AND expires_at>?)`).run(runId,session.sessionRef,actor,repoId,baseSha,digest,JSON.stringify(snapshot),expiresAt,session.sessionRef,actor,clock());
   if(Number(result.changes)!==1)throw Error('review_not_recorded');
   return digest;
  },
  recordExplicitApproval(session,{approvalId,runId,baseSha,patchDigest,confirmed,expiresAt}={}){
   const r=run(session,runId),at=clock();
   if(!r||!id(approvalId)||confirmed!==true||baseSha!==r.row.base_sha||patchDigest!==r.row.patch_digest||!time(expiresAt)||expiresAt<=at||expiresAt>r.row.expires_at)throw Error('invalid_approval');
   const result=db.prepare(`INSERT INTO forge_lab_approvals(id,run_id,session_ref,base_sha,patch_digest,expires_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM forge_lab_sessions WHERE ref=? AND actor=? AND revoked=0 AND expires_at>?)
    AND EXISTS(SELECT 1 FROM forge_lab_reviews WHERE id=? AND session_ref=? AND base_sha=? AND patch_digest=? AND expires_at>?)`).run(approvalId,runId,session.sessionRef,baseSha,patchDigest,expiresAt,session.sessionRef,actor,at,runId,session.sessionRef,baseSha,patchDigest,at);
   if(Number(result.changes)!==1)throw Error('approval_not_recorded');
  },
  async publish(session,{runId,approvalId,getToken,fetcher,authorizeCore}={}){
   // New attempt ID per invocation; old consumed approvals never grant a
   // new request. A timeout or partial external write keeps the approval used.
   if(!active(session)||!id(runId)||!id(approvalId)||typeof getToken!=='function')return {ok:false,phase:'authorization'};
   const admitted=Object.freeze({...session}),attempt=randomUUID();
   let granted=false;
   const bound=()=>Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='forge_core_receipt_bindings'").get()&&db.prepare('SELECT 1 FROM forge_core_receipt_bindings WHERE approval_id=?').get(approvalId));
   const coreActive=async()=>{
    const linked=bound();
    if(!linked)return authorizeCore===undefined;
    return typeof authorizeCore==='function'&&await authorizeCore()===true&&bound();
   };
   const stillActive=()=>active(admitted)&&session.authenticated===true&&session.githubUserId===admitted.githubUserId&&session.sessionRef===admitted.sessionRef;
   const approved=()=>{
    const r=run(admitted,runId);
    if(!r||!stillActive())return false;
    return Boolean(db.prepare('SELECT 1 AS ok FROM forge_lab_approvals WHERE id=? AND run_id=? AND session_ref=? AND base_sha=? AND patch_digest=? AND consumed_by=? AND expires_at>?').get(approvalId,runId,admitted.sessionRef,r.row.base_sha,r.row.patch_digest,attempt,clock()));
   };
   const adapter=makeGitHubLabAdapter({
    getToken:()=>getToken(Object.freeze({githubUserId:actor,repositoryId:repoId,sessionRef:admitted.sessionRef})),
    loadReviewedFiles:async target=>target===runId&&approved()?run(admitted,runId)?.files:null,
    authorizeRequest:async ({method})=>await coreActive()&&stillActive()&&Boolean(run(admitted,runId))&&(method==='GET'&&!granted||approved()),
    ...(fetcher?{fetcher}:{})
   });
   const publisher=makeDraftPublisher({
    github:adapter,now:clock,sessionIsCurrent:async s=>await coreActive()&&s.sessionRef===admitted.sessionRef&&stillActive()&&(!granted||approved()),
    loadReviewedRun:async target=>target===runId?reviewed(admitted,runId):null,
    consumeApproval:async (key,intent)=>{
     if(key!==approvalId||intent.runId!==runId||intent.githubUserId!==actor||intent.repositoryId!==repoId||intent.sessionRef!==admitted.sessionRef||intent.action!=='create-draft-pr'||!stillActive())return false;
     if(!await coreActive()||!stillActive()||bound()!==(typeof authorizeCore==='function'))return false;
     const at=clock();
     const result=db.prepare(`UPDATE forge_lab_approvals SET consumed_by=? WHERE id=? AND run_id=? AND session_ref=? AND base_sha=? AND patch_digest=? AND consumed_by IS NULL AND expires_at>?
      AND EXISTS(SELECT 1 FROM forge_lab_sessions WHERE ref=? AND actor=? AND revoked=0 AND expires_at>?)
      AND EXISTS(SELECT 1 FROM forge_lab_reviews WHERE id=? AND session_ref=? AND base_sha=? AND patch_digest=? AND expires_at>?)`).run(attempt,key,runId,admitted.sessionRef,intent.baseSha,intent.patchDigest,at,admitted.sessionRef,actor,at,runId,admitted.sessionRef,intent.baseSha,intent.patchDigest,at);
     granted=Number(result.changes)===1;return granted;
    }
   });
   const result=await publisher({session:admitted,runId,approvalId});
   if(!granted)return result;
   // Preserve ambiguous outcomes; a process crash before this update leaves
   // a consumed approval without a result, also requiring reconciliation.
   // No automatic retry, branch deletion, new approval or commercial debit.
   const outcome=result.ok===true?'verified_draft':'reconciliation_required';
   try{
    const stored=db.prepare('UPDATE forge_lab_approvals SET outcome=?,result_json=? WHERE id=? AND consumed_by=? AND outcome IS NULL').run(outcome,JSON.stringify(result),approvalId,attempt);
    if(Number(stored.changes)!==1)return {ok:false,phase:'reconciliation',partial:true};
   }catch{return {ok:false,phase:'reconciliation',partial:true};}
   return result;
  }
 });
}
