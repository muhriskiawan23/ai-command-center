import {createHash,createPublicKey,randomBytes} from 'node:crypto';
import {verifyForgeRepositoryIdentity,withForgeDraftEvidenceReader} from '../github-oauth.js';
import {authenticateForgeReceipt} from './forge-receipt-auth.js';
import {verifyForgeDraftEffect} from './forge-draft-effect.js';
import {createAutomationSessionResolver} from './automation-session.js';
import {createD1ForgeApprovalWriter} from './forge-d1-approval.js';
import {createD1ForgeAdmissionVerifier} from './forge-d1-admission.js';
import {createD1ForgeReviewedPatchStore} from './forge-d1-reviewed-patches.js';
import {draftProposal} from './forge-draft-proposal.js';
import {decodeTaskJournalRead,prepareTaskJournalRead} from './task-journal-read.js';
import {applyTaskEvent} from './task-state.js';

const prefix='/api/forge/staging/';
const accessIssuer='https://square-paper-db6e.cloudflareaccess.com';
let jwks;
async function authorizedService(request,env){
 if(!env.FORGE_ACCESS_AUD)return false;
 const proof=request.headers.get('cf-access-jwt-assertion');
 if(typeof proof!=='string'||proof.length>8192||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(proof))return false;
 try{
  const [header,body,signature]=proof.split('.');
  const decode=part=>JSON.parse(Buffer.from(part,'base64url').toString('utf8'));
  const h=decode(header),claims=decode(body),now=Math.floor(Date.now()/1000);
  if(h.alg!=='RS256'||typeof h.kid!=='string'||claims.iss!==accessIssuer||!Array.isArray(claims.aud)||
     !claims.aud.includes(env.FORGE_ACCESS_AUD)||!Number.isSafeInteger(claims.exp)||claims.exp<=now||
     !Number.isSafeInteger(claims.iat)||claims.iat>now+30||(claims.nbf!==undefined&&claims.nbf>now))return false;
  if(!jwks||jwks.expiresAt<=now||!jwks.keys.some(k=>k.kid===h.kid)){
   const response=await fetch(accessIssuer+'/cdn-cgi/access/certs',{redirect:'error',signal:AbortSignal.timeout(4000)});
   if(!response.ok)return false;
   const data=await response.json();
   if(!Array.isArray(data.keys)||data.keys.length>16)return false;
   jwks={keys:data.keys,expiresAt:now+300};
  }
  const info=jwks.keys.find(k=>k.kid===h.kid&&k.kty==='RSA');
  if(!info)return false;
  const key=await crypto.subtle.importKey('jwk',info,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,Buffer.from(signature,'base64url'),new TextEncoder().encode(header+'.'+body));
 }catch{return false;}
}

const owner='308138823';
const repo='1481415876';
const paths=['examples/greeting-review/greet.mjs','examples/greeting-review/greet.test.mjs'];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const json=(data,status)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
const reject=status=>json({error:'forge_staging_denied'},status);
const equal=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
const htmlEscape=x=>String(x).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ticketExpr=/^Bearer ([A-Za-z0-9_-]{43})$/;
const getCookie=request=>{
 const matches=(request.headers.get('cookie')??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('__Host-borai_session='));
 const token=matches.length===1?matches[0].slice('__Host-borai_session='.length):null;
 if(!token||!tokenPattern.test(token))throw Error('invalid_owner_session');
 return token;
};
const validateReview=bytes=>{
 if(!bytes)return null;
 const pairs=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes));
 if(!Array.isArray(pairs)||pairs.length!==2||pairs.some((p,i)=>!Array.isArray(p)||p.length!==2||p[0]!==paths[i]||typeof p[1]!=='string'||Buffer.byteLength(p[1])>8192))return null;
 return pairs.map(([path,content])=>({path,content}));
};
export function parseForgeExpectedRevision(value){
 if(typeof value!=='string'||!/^[1-9][0-9]{0,2}$/.test(value))return null;
 const revision=Number(value);
 return Number.isSafeInteger(revision)&&revision>=1&&revision<=510?revision:null;
}

async function parse(request){
 const reader=request.body?.getReader();
 if(!reader)throw Error('request_body_required');
 const chunks=[];
 let length=0;
 try{
  for(;;){
   const {value,done}=await reader.read();
   if(done)break;
   length+=value.byteLength;
   if(length>12000){void reader.cancel().catch(()=>{});throw Error('request_too_large');}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 const text=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks));
 if(request.headers.get('content-type')==='application/json')return JSON.parse(text);
 if(request.headers.get('content-type')==='application/x-www-form-urlencoded'){
  const p=new URLSearchParams(text);
  if(p.size!==new Set(p.keys()).size)throw Error('duplicate_form_fields');
  const expectedRevision=parseForgeExpectedRevision(p.get('expectedRevision'));
  if(expectedRevision===null)throw Error('invalid_expected_revision');
  return {...Object.fromEntries(p),expectedRevision};
 }
 throw Error('invalid_request_type');
}
async function runnerReady(env){
 const response=await env.FORGE_RUNNER.fetch('http://forge.internal/internal/core/forge/draft',{
  method:'POST',redirect:'manual',signal:AbortSignal.timeout(6000),
  headers:{'Content-Type':'application/json'},body:'{}'
 });
 return !response.redirected&&response.status===403&&(await response.json())?.error==='authorization_required';
}
function pinTicket(db,{request,principal,binding,expires}){
 const ticket=randomBytes(32).toString('base64url');
 const statement=db.prepare(`INSERT INTO core_forge_dispatch_tickets(ticket_hash,session_ref,owner_token_hash,user_id,workspace_id,task_id,run_id,expires_at)
    VALUES(?,?,?,?,?,?,?,?)`).bind(hash(ticket),crypto.randomUUID(),hash(getCookie(request)),principal.subjectId,binding.workspaceId,binding.taskId,binding.runId,expires);
 return {ticket,statement};
}
async function completeDraft(db,binding,receipt){
 const scope={userId:binding.userId,workspaceId:binding.workspaceId,taskId:binding.taskId};
 const keys=[scope.userId,scope.workspaceId,scope.taskId];
 const state=decodeTaskJournalRead(await prepareTaskJournalRead(db,scope).all(),scope.taskId);
 if(!state)throw Error('forge_journal_missing');
 const event={taskId:scope.taskId,expectedRevision:state.revision,type:'finish',stepId:binding.stepId,runId:binding.runId,receiptRef:receipt.receiptRef,outcome:'succeeded'};
 const end=applyTaskEvent(state,event).revision;
 const guard=(sql,...args)=>db.prepare(`SELECT json(CASE WHEN (${sql}) THEN 'null' ELSE 'forge completion conflict' END)`).bind(...args);
 const where='user_id=? AND workspace_id=? AND task_id=?';
 const evidence=hash(JSON.stringify(['forge-staging-draft-v1',binding.actionDigest,receipt.receiptRef,receipt.headSha,receipt.pullRequest]));
 const results=await db.batch([
  guard('EXISTS(SELECT 1 FROM core_task_journals WHERE '+where+' AND revision=?) AND EXISTS(SELECT 1 FROM core_forge_draft_admissions WHERE '+where+' AND run_id=? AND start_revision=? AND finish_revision IS NULL)',...keys,state.revision,...keys,binding.runId,state.revision),
  db.prepare('INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,?,?,?)').bind(...keys,end,crypto.randomUUID(),JSON.stringify(event)),
  db.prepare('UPDATE core_forge_draft_admissions SET finish_revision=?,receipt_ref=?,verified_head_sha=?,verified_pr_number=?,evidence_digest=?,evidence_observed_at=? WHERE '+where+' AND run_id=? AND finish_revision IS NULL')
   .bind(end,receipt.receiptRef,receipt.headSha,receipt.pullRequest,evidence,Date.now(),...keys,binding.runId),
  db.prepare('UPDATE core_task_journals SET revision=? WHERE '+where+' AND revision=?').bind(end,...keys,state.revision)
 ]);
 if(!results.every(x=>x.success===true)||results[2].meta.changes!==1||results[3].meta.changes!==1)throw Error('forge_completion_unconfirmed');
 return evidence;
}

export async function handleForgeStaging(request,env){
 const url=new URL(request.url);
 if(!url.pathname.startsWith(prefix))return null;
 if(url.origin!=='https://v3-staging.getborai.com'||env.BOR_FORGE_STAGING_ENABLED!=='true'||!env.FORGE_RUNNER?.fetch||!env.DB||!env.FORGE_RECEIPT_PUBLIC_SPKI||!env.FORGE_RECEIPT_KEY_ID)return reject(404);
 const store=createD1ForgeReviewedPatchStore(env.DB);
 const identity=(principal,intent)=>verifyForgeRepositoryIdentity({id:principal.subjectId},env,intent);
 const op=url.pathname.slice(prefix.length);
 try{
  if(op==='runner'){
   if(request.method!=='POST'||!await authorizedService(request,env))return reject(403);
   const ticket=ticketExpr.exec(request.headers.get('authorization')??'')?.[1];
   if(!ticket)return reject(403);
   const x=await parse(request);
   const find=()=>env.DB.prepare(`SELECT t.session_ref,t.user_id,t.expires_at,d.admission_json
     FROM core_forge_dispatch_tickets t JOIN core_forge_draft_admissions d ON d.user_id=t.user_id AND d.workspace_id=t.workspace_id AND d.task_id=t.task_id AND d.run_id=t.run_id
     JOIN sessions s ON s.token_hash=t.owner_token_hash AND s.user_id=t.user_id
     JOIN github_connections g ON g.user_id=t.user_id AND g.github_user_id=? AND g.access_token_expires_at>unixepoch()+60
     WHERE t.ticket_hash=? AND t.expires_at>? AND s.created_at<=unixepoch() AND s.expires_at>unixepoch() AND d.finish_revision IS NULL`)
    .bind(Number(owner),hash(ticket),Date.now()).first();
   const live=await find();
   if(!live)return reject(403);
   const binding=JSON.parse(live.admission_json);
   if(x.op!=='resolve'&&(x.op!=='verify'||x.sessionRef!==live.session_ref||!equal(x.binding,binding)))return reject(403);
   const session=Object.freeze({authenticated:true,githubUserId:owner,sessionRef:live.session_ref});
   const verifier=createD1ForgeAdmissionVerifier(env.DB,{
    authenticateSession:async candidate=>{
     const current=await find();
     if(!equal(live,current)||candidate.sessionRef!==live.session_ref)return null;
     const proof=await identity({subjectId:current.user_id},binding);
     return proof.verified===true?{...proof,sessionRef:live.session_ref}:null;
    },
    readArtifactBytes:store.readArtifactBytes,requireSealedPatch:true
   });
   if(!await verifier(binding,session))return reject(403);
   if(x.op==='verify')return json({verified:true,sessionRef:live.session_ref,expiresAt:live.expires_at},200);
   const patch=await env.DB.prepare(`SELECT p.artifact_id,p.artifact_version FROM core_forge_reviewed_patches p
     WHERE p.user_id=? AND p.workspace_id=? AND p.task_id=? AND p.step_id=? AND p.digest=? LIMIT 2`)
    .bind(binding.userId,binding.workspaceId,binding.taskId,binding.stepId,binding.patchDigest).all();
   if(patch?.success!==true||patch.results?.length!==1)return reject(409);
   const first=patch.results[0];
   const files=validateReview(await store.readArtifactBytes({userId:binding.userId,workspaceId:binding.workspaceId,artifactId:first.artifact_id,version:first.artifact_version,digest:binding.patchDigest,maxBytes:180000}));
   if(!files||!equal(live,await find()))return reject(409);
   return json({verified:true,sessionRef:live.session_ref,expiresAt:live.expires_at,binding,files},200);
  }

  if(op==='review'&&request.method==='GET'){
   const {searchParams}=url;
   const workspaceId=searchParams.get('workspaceId'),taskId=searchParams.get('taskId'),stepId=searchParams.get('stepId'),expectedRevision=parseForgeExpectedRevision(searchParams.get('expectedRevision'));
   if(![workspaceId,taskId,stepId].every(id)||expectedRevision===null)return reject(400);
   // This GET only renders review. The native same-origin POST is fenced again.
   const check=new Request(url,{method:'POST',headers:{Origin:url.origin,Cookie:request.headers.get('cookie')??''}});
   const principal=await createAutomationSessionResolver(env.DB)(check);
   if(!principal)return reject(401);
   const artifact=await store.loadReviewedArtifact(principal,{userId:principal.subjectId,workspaceId,taskId,stepId,expectedRevision,maxBytes:180000});
   if(!artifact)return reject(404);
   const target={githubUserId:owner,appId:'6034232',installationId:'188450461',repositoryId:repo,baseRef:'refs/heads/main',baseSha:artifact.baseSha,patchDigest:artifact.digest};
   const reviewIdentity=await identity(principal,target);
   if(reviewIdentity.verified!==true)return json({error:'forge_staging_denied',stage:reviewIdentity.reason??'identity_unavailable'},403);
   const proposal=draftProposal({userId:principal.subjectId,workspaceId,taskId},stepId,target);
   const files=validateReview(artifact.bytes);
   if(!files)return reject(400);
   if(!await runnerReady(env))return json({error:'forge_runner_unreachable'},503);
   const hidden=Object.entries({workspaceId,taskId,stepId,expectedRevision,confirmation:'approve'}).map(([k,value])=>'<input type="hidden" name="'+k+'" value="'+htmlEscape(value)+'">').join('');
   return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>BOR Forge staging</title><h1>Review BOR Forge staging</h1><p>Satu draft PR di repo privat BOR Forge Lab. Commit basis '+htmlEscape(artifact.baseSha)+'.</p>'+files.map(f=>'<h2>'+htmlEscape(f.path)+'</h2><pre>'+htmlEscape(f.content)+'</pre>').join('')+'<p>Digest persetujuan <code>'+proposal.actionDigest+'</code></p><form method="post" action="'+prefix+'approve">'+hidden+'<label>Masukkan digest <input name="actionDigest" required pattern="[a-f0-9]{64}"></label> <button>Setujui satu draft PR</button></form>',{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'"}});
  }

  if(op!=='approve'||request.method!=='POST')return reject(404);
  if(request.headers.get('origin')!==url.origin)return reject(403);
  const input=await parse(request);
  if(!await runnerReady(env))return json({error:'forge_runner_unreachable'},503);
  const writer=createD1ForgeApprovalWriter(env.DB,{loadReviewedArtifact:store.loadReviewedArtifact,verifyRepositoryIdentity:identity,prepareDispatch:pinTicket});
  const dispatched=await writer(request,input);
  if(!dispatched?.ticket)return reject(409);
  const {binding,ticket}=dispatched;
  const result=await env.FORGE_RUNNER.fetch('http://forge.internal/internal/core/forge/draft',{
   method:'POST',redirect:'manual',signal:AbortSignal.timeout(115000),headers:{Authorization:'Bearer '+ticket,'Content-Type':'application/json'},body:JSON.stringify(binding)
  });
  if((result.status!==201&&result.status!==200)||result.redirected)return json({error:'forge_publication_unconfirmed',approvalRef:binding.approvalRef},409);
  const envelope=(await result.json())?.receipt;
  const proof=authenticateForgeReceipt(envelope,{issuer:'forge-hosted-staging',audience:'bor-core-hosted-staging',keyId:env.FORGE_RECEIPT_KEY_ID,
    publicKey:createPublicKey({key:Buffer.from(env.FORGE_RECEIPT_PUBLIC_SPKI,'base64'),format:'der',type:'spki'}),now:Date.now()});
  if(!proof||proof.outcome!=='draft_verified'||!equal(binding,Object.fromEntries(Object.keys(binding).map(k=>[k,proof[k]]))))return json({error:'forge_receipt_unconfirmed',approvalRef:binding.approvalRef},409);
  const verified=await withForgeDraftEvidenceReader({id:binding.userId},env,binding,proof,paths,verifyForgeDraftEffect);
  if(!verified)return json({error:'forge_github_readback_unconfirmed',approvalRef:binding.approvalRef},409);
  const digest=await completeDraft(env.DB,binding,proof);
  return json({draft:true,merged:false,pr:proof.pullRequest,head:proof.headSha,evidenceDigest:digest,receipt:envelope},201);
 }catch{return reject(409);}
}
