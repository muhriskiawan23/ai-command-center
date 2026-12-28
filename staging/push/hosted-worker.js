// Dedicated hosted pilot: only synthetic owner, staging-only D1 and push/reminder
// endpoints. No AI, payments, Library, production identity or Cron registration.
import app from '../../src/index.js';
const owner='bor-push-pilot';
const cookie='__Host-borai_session';
const encoder=new TextEncoder();
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const deny=()=>json({error:'not_available'},404);
const origin=(request,url)=>request.headers.get('Origin')===url.origin&&request.headers.get('Sec-Fetch-Site')!=='cross-site';
const html=(body)=>new Response(body,{headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'}});
const layout=body=>'<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BOR AI · Push staging</title><style>body{font:16px system-ui;max-width:520px;margin:40px auto;padding:20px;background:#10131a;color:#eee}input,button{display:block;font:inherit;padding:12px;margin:12px 0;max-width:100%;box-sizing:border-box}a{color:#a9bfff}</style><h1>BOR AI · Push staging</h1><p>Akun uji terisolasi. Jangan gunakan data produksi atau rahasia pribadi.</p>'+body+'</html>';
async function session(request,env){
 const token=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1);
 if(!token||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 return env.DB.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?').bind(await sha(token),owner,Math.floor(Date.now()/1000)).first();
}
async function pilotReady(env,url){
 if(env.BOR_PUSH_STAGING_ONLY!=='isolated_pilot_v1'||url.origin!==env.BOR_PUSH_STAGING_ORIGIN||url.protocol!=='https:'||!env.DB||env.AI||env.BOR_LIBRARY_BUCKET||env.BOR_CORE_RELEASE_CONFIG)return false;
 try{return (await env.DB.prepare("SELECT marker FROM bor_push_staging_identity WHERE marker='isolated_push_pilot_v1'").first())?.marker==='isolated_push_pilot_v1';}catch{return false;}
}
const allowedApi=/^\/api\/(?:config|auth\/(?:me|logout)|reminders(?:\/[a-z]+)?|push\/[a-z]+)$/;
export default {async fetch(request,env){
 const url=new URL(request.url);
 if(!await pilotReady(env,url))return deny();
 if(url.pathname==='/pilot-login'){
  if(request.method==='GET')return html(layout('<form method="post"><label for="access">Kode akses staging</label><input id="access" name="access" type="password" required autocomplete="off" maxlength="128"><button>Masuk</button></form>'));
  if(request.method!=='POST'||!origin(request,url))return deny();
  const limited=await env.CHAT_LIMITER?.limit({key:'push-pilot-login-global'});
  if(limited?.success!==true)return json({error:'rate_limited'},429);
  if(!/^[A-Za-z0-9_-]{43,128}$/.test(env.BOR_PUSH_STAGING_ACCESS??''))return json({error:'pilot_not_configured'},503);
  if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type')||''))return deny();
  let body='';
  try{
   const reader=request.body?.getReader();if(!reader)return deny();
   let size=0;const decoder=new TextDecoder('utf-8',{fatal:true});
   while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>512){await reader.cancel();return deny();}body+=decoder.decode(value,{stream:true});}
   body+=decoder.decode();
  }catch{return deny();}
  const supplied=new URLSearchParams(body).get('access')??'';
  if(!/^[A-Za-z0-9_-]{43,128}$/.test(supplied))return deny();
  const a=await sha(supplied),b=await sha(env.BOR_PUSH_STAGING_ACCESS);
  let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  if(diff)return json({error:'invalid_access'},401);
  const now=Math.floor(Date.now()/1000),token=b64(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
   env.DB.prepare('INSERT OR IGNORE INTO users(id,email,name,created_at,updated_at) VALUES(?,?,?,?,?)').bind(owner,'pilot@example.invalid','Push pilot',now,now),
   env.DB.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now),
   env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').bind(await sha(token),owner,now+86400,now)
  ]);
  return new Response(null,{status:303,headers:{Location:'/', 'Set-Cookie':cookie+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400','Cache-Control':'no-store'}});
 }
 if(url.pathname==='/pilot-tick'){
  if(!await session(request,env))return json({error:'auth_required'},401);
  if(request.method==='GET')return html(layout('<form method="post"><button>Jalankan tick sekarang</button></form><p>Jalankan setelah jadwal reminder jatuh tempo. Tidak menambahkan Cron.</p><a href="/">Kembali ke BOR AI</a>'));
  if(request.method!=='POST'||!origin(request,url))return deny();
  if((await env.CHAT_LIMITER?.limit({key:'push-pilot-tick'}))?.success!==true)return json({error:'rate_limited'},429);
  const pending=[];
  try{
   await app.scheduled({cron:'* * * * *',scheduledTime:Date.now()},env,{waitUntil:p=>pending.push(p)});
   await Promise.all(pending);
   const stats=(await env.DB.prepare('SELECT state,COUNT(*) AS count FROM user_push_outbox WHERE user_id=? GROUP BY state').bind(owner).all()).results;
   return json({tick:'complete',outbox:stats});
  }catch{return json({error:'tick_failed'},503);}
 }
 if(url.pathname==='/pilot-health'&&request.method==='GET')return json({pilot:'isolated',cron:false,ai:false,accessConfigured:/^[A-Za-z0-9_-]{43,128}$/.test(env.BOR_PUSH_STAGING_ACCESS??'')});
 if(url.pathname==='/api/conversations'&&request.method==='GET'&&await session(request,env))return json({conversations:[],hasMore:false});
 if(url.pathname.startsWith('/api/')){
  if(!allowedApi.test(url.pathname))return deny();
  if(url.pathname!=='/api/auth/me'&&url.pathname!=='/api/config'&&!await session(request,env))return json({error:'auth_required'},401);
  return app.fetch(request,env);
 }
 // Strict static asset allowlist; no arbitrary production HTML/API routes.
 if(!['GET','HEAD'].includes(request.method)||!(url.pathname==='/'||url.pathname==='/index.html'||/^\/[a-zA-Z0-9_-]+\.(?:js|css|svg|png|ico|webmanifest)$/.test(url.pathname)))return deny();
 if(url.pathname==='/'||url.pathname==='/index.html'){
  if(!await session(request,env))return new Response(null,{status:303,headers:{Location:'/pilot-login','Cache-Control':'no-store'}});
  return app.fetch(request,env);
 }
 return env.ASSETS.fetch(request);
}};
