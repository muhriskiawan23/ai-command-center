// Candidate server-only principal resolver for the zero-cost automation pilot.
// Uses the existing sessions schema; no login changes, route, or session creation.
// Recovery sessions deliberately remain outside this pilot.
const COOKIE='__Host-borai_session';
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>=0&&x<=253402300799;
async function hash(value){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
function createSessionLookup(db,now){
 if(typeof db?.prepare!=='function'||typeof now!=='function')throw Error('automation_session_unconfigured');
 return async function resolve(request){
  if(!(request instanceof Request)||request.method!=='POST')return null;
  const url=new URL(request.url);
  if(url.protocol!=='https:'||request.headers.get('Origin')!==url.origin)return null;
  // Match the main application's Fetch Metadata defense in depth. Missing
  // metadata remains compatible with trusted non-browser callers.
  if(request.headers.get('Sec-Fetch-Site')==='cross-site')return null;
  const cookies=(request.headers.get('Cookie')||'').split(';').map(x=>x.trim());
  const matches=cookies.filter(x=>x.split('=',1)[0].trim()===COOKIE);
  if(matches.length!==1)return null;
  const token=matches[0].slice(COOKIE.length+1);
  if(!tokenPattern.test(token)||!matches[0].startsWith(COOKIE+'='))return null;
  const tokenHash=await hash(token),at=now();
  if(!time(at))throw Error('invalid_server_clock');
  const row=await db.prepare('SELECT users.id AS subject_id,sessions.created_at,sessions.expires_at FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires_at>? AND sessions.created_at<=?').bind(tokenHash,at,at).first();
  if(!row||!id(row.subject_id)||!time(row.created_at)||!time(row.expires_at)||row.created_at>at||row.expires_at<=at)return null;
  // Domain-separated reference; never return raw cookie or stored token hash.
  const sessionRef='automation-session:'+await hash(JSON.stringify([1,tokenHash,row.subject_id,row.created_at,row.expires_at]));
  const checkedAt=now();
  if(!time(checkedAt)||checkedAt<at||checkedAt>=row.expires_at)return null;
  const principal=Object.freeze({kind:'user',subjectId:row.subject_id,sessionRef,expiresAt:row.expires_at});
  return {principal,tokenHash,createdAt:row.created_at,checkedAt};
 };
}
// Read-only resolver preserves its original public contract.
export function createAutomationSessionResolver(db,{now=()=>Math.floor(Date.now()/1000)}={}){
 const lookup=createSessionLookup(db,now);
 return async request=>(await lookup(request))?.principal??null;
}
function hasGuardColumn(result,key){
 return Array.isArray(result?.results)&&result.results.length===1&&
  Object.prototype.hasOwnProperty.call(result.results[0]||{},key);
}
function hasGuardValue(result,key){
 return result?.success===true&&hasGuardColumn(result,key)&&result.results[0][key]===1;
}
// Trusted server code only. Guard both ends of each atomic write batch with
// the exact session row and the database clock. Never expose the session hash.
// The callback must be a server-selected operation, not client-provided code.
export function createAutomationSessionWriteBoundary(db,{now=()=>Math.floor(Date.now()/1000),expectedPrincipal}={}){
 if(typeof db?.batch!=='function')throw Error('automation_session_unconfigured');
 const lookup=createSessionLookup(db,now);
 // A trusted route may pin the principal it admitted before asynchronous work.
 // Direct offline adapters without an admission stage retain the old contract.
 const admitted=expectedPrincipal===undefined?null:Object.freeze({...expectedPrincipal});
 if(admitted!==null&&(admitted.kind!=='user'||!id(admitted.subjectId)||
    typeof admitted.sessionRef!=='string'||!/^automation-session:[a-f0-9]{64}$/.test(admitted.sessionRef)||
    !time(admitted.expiresAt)))throw Error('invalid_admitted_principal');
 return async (request,operation)=>{
  if(typeof operation!=='function')throw Error('invalid_session_operation');
  const session=await lookup(request);
  if(!session)return null;
  const {principal,tokenHash,createdAt,checkedAt}=session;
  if(admitted&&(principal.kind!==admitted.kind||principal.subjectId!==admitted.subjectId||
    principal.sessionRef!==admitted.sessionRef||principal.expiresAt!==admitted.expiresAt))return null;
  const guard=()=>db.prepare(`SELECT CASE WHEN EXISTS (
   SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
   WHERE s.token_hash=? AND s.user_id=? AND s.created_at=? AND s.expires_at=?
   AND unixepoch()>=? AND s.created_at<=unixepoch() AND s.expires_at>unixepoch()
  ) THEN 1 ELSE abs(-9223372036854775808) END AS session_guard`).bind(tokenHash,principal.subjectId,createdAt,principal.expiresAt,checkedAt);
  let used=false;
  const fenced=Object.freeze({prepare:sql=>db.prepare(sql),async batch(items){
   if(used||!Array.isArray(items)||items.length<1||items.length>12)throw Error('invalid_session_batch');
   used=true;
   const result=await db.batch([guard(),...items,guard()]);
   if(!Array.isArray(result)||result.length!==items.length+2||
      !result.every(x=>x?.success===true)||
      !hasGuardValue(result[0],"session_guard")||
      !hasGuardValue(result[result.length-1],"session_guard")||
      !result.every((entry,index)=>index===0||index===result.length-1||
        !hasGuardColumn(entry,"social_guard")||hasGuardValue(entry,"social_guard")))
     throw Error('session_write_unconfirmed');
   return result.slice(1,-1);
  }});
  return operation(principal,fenced);
 };
}
