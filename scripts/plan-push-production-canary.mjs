// Read-only production evidence. No D1 write, Worker upload, deployment or binding changes.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
const need=(ok,label)=>{if(!ok)throw Error(label)};
const hash=x=>createHash('sha256').update(x).digest('hex');
need(process.env.GITHUB_REF==='refs/heads/bor/push-production-owner-canary-20261229'&&account==='1698b70193eb133044e9fb07e39b7740'&&token,'guard');
const worker='/workers/scripts/ai-command-center',database='/d1/database/d71231a9-9a04-471c-b904-d1bc843940aa';
const dbid='d71231a9-9a04-471c-b904-d1bc843940aa';
async function api(path,body){
 if(body)need(path===database+'/query'&&/^SELECT /.test(body.sql)&&!body.sql.includes(';'),'readonly_guard');
 const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!res.ok)throw Error('remote_http_'+res.status);
 const j=await res.json();need(j.success===true&&j.result,'remote_response');return j.result;
}
async function read(sql,params=[]){
 const out=await api(database+'/query',{sql,params});
 need(Array.isArray(out)&&out.length===1&&out[0].success===true&&Array.isArray(out[0].results),'read_failed');return out[0].results;
}
async function version(){
 const d=await api(worker+'/deployments?page=1&per_page=1');
 const v=d.deployments?.[0]?.versions;
 need(v?.length===1&&v[0].percentage===100,'active_version_not_attested');return v[0].version_id;
}
const active=await version();
const [v,cron,meta,workers]=await Promise.all([api(worker+'/versions/'+active),api(worker+'/schedules'),api(database),api('/workers/scripts')]);
const bindings=v.resources?.bindings;
need(Array.isArray(bindings)&&bindings.some(b=>b.name==='DB'&&b.type==='d1'&&b.database_id===dbid),'live_binding_mismatch');
need(meta.uuid===dbid&&meta.name==='bor-ai-chat','database_identity');
need(Array.isArray(cron.schedules)&&cron.schedules.length===1&&cron.schedules[0].cron==='* * * * *','unexpected_cron');
need(!bindings.some(b=>b.name==='BOR_PUSH_SERVICE'||b.name.startsWith('BOR_PUSH_')||b.name.startsWith('BOR_USER_PUSH_')),'push_already_configured');
need(Array.isArray(workers)&&!workers.some(w=>w.id==='bor-ai-push-private-live'),'private_worker_already_exists');
const owner=bindings.find(b=>b.name==='BOR_FEEDBACK_REPORT_OWNER_ID'&&b.type==='plain_text')?.text;
need(typeof owner==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(owner),'owner_config_unavailable');
need((await read('SELECT COUNT(*) AS n FROM users WHERE id=?',[owner]))[0]?.n===1,'owner_unavailable');
const schema=await read("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name");
need(schema.some(x=>x.type==='table'&&x.name==='user_reminder_inbox')&&schema.some(x=>x.type==='table'&&x.name==='sessions'),'required_schema_missing');
need(!schema.some(x=>x.name.startsWith('user_push_')||x.name==='bor_push_migrations'),'push_schema_present');
need((await read('SELECT COUNT(*) AS n FROM pragma_foreign_key_check'))[0]?.n===0,'foreign_key_check_failed');
const bookmark=(await api(database+'/time_travel/bookmark')).bookmark;
need(typeof bookmark==='string'&&/^[0-9a-f-]{30,100}$/i.test(bookmark),'recovery_bookmark_unavailable');
need(await version()===active,'worker_drift');
console.log(JSON.stringify({phase:'PLAN_READ_ONLY',activeVersion:active,bindingCount:bindings.length,cron:cron.schedules.map(x=>x.cron),ownerAttested:true,privateWorkerAbsent:true,pushSchemaAbsent:true,foreignKeyViolations:0,schemaFingerprint:hash(JSON.stringify(schema)),bookmarkFingerprint:hash(bookmark).slice(0,16),candidateSQL:['0001_push_subscriptions.sql','0002_push_outbox.sql'].map(name=>({name,sha256:hash(readFileSync('staging/push/'+name))}))}));
console.log('HOLD: bookmark fingerprint is not recovery attestation. No changes performed.');
