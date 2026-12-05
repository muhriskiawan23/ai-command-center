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
export function createAutomationSessionResolver(db,{now=()=>Math.floor(Date.now()/1000)}={}){
 if(typeof db?.prepare!=='function'||typeof now!=='function')throw Error('automation_session_unconfigured');
 return async function resolve(request){
  if(!(request instanceof Request)||request.method!=='POST')return null;
  const url=new URL(request.url);
  if(url.protocol!=='https:'||request.headers.get('Origin')!==url.origin)return null;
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
  return Object.freeze({kind:'user',subjectId:row.subject_id,sessionRef,expiresAt:row.expires_at});
 };
}
