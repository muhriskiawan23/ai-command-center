// Manual single-slot replacement only. No deploy, flag, D1 write or rollback.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
const account='1698b70193eb133044e9fb07e39b7740';
const db='d71231a9-9a04-471c-b904-d1bc843940aa';
const worker='/workers/scripts/ai-command-center';
const old=['17 * * * *'];
const desired=['* * * * *'];
const reviewedVersion='f662973e-01ea-407f-8514-fb53b68cc635';
// Existing hourly sweep runs at :17 UTC. Allow >= 5 minutes after it and
// >= 31 minutes before next :17; Cloudflare may take 15 minutes to propagate.
function safeWindow(at){const minute=new Date(at).getUTCMinutes();return minute>=22&&minute<=45;}
function delayToWindow(at){if(safeWindow(at))return 0;const d=new Date(at);d.setUTCMinutes(22,0,0);if(d.getTime()<=at)d.setUTCHours(d.getUTCHours()+1);return d.getTime()-at;}
const base={version:1,enabled:['BOR_CORE_TASKS_READ_ENABLED','BOR_CORE_JOURNAL_READ_ENABLED','BOR_CORE_JOURNAL_LIST_ENABLED','BOR_CORE_CONNECTORS_READ_ENABLED','BOR_CORE_RESEARCH_HANDOFF_ENABLED','BOR_CORE_STUDIO_REPORT_ENABLED','BOR_CORE_STUDIO_INSPECT_ENABLED','BOR_CORE_STUDIO_REPORT_STORE_ENABLED','BOR_CORE_AUTOMATIONS_ENABLED','BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED']};
const expectedProfile={version:5,base,reminders:'armed'};
function schedules(result){
  assert.ok(Array.isArray(result?.schedules));
  const list=result.schedules.map(x=>x.cron).sort();
  assert.equal(new Set(list).size,list.length);
  return list;
}
function decision(result){
  const list=schedules(result);
  if(JSON.stringify(list)===JSON.stringify(desired))return 'already';
  assert.deepEqual(list,old,'Unexpected Cron set; no change allowed');
  return 'replace';
}
function attestDeployment(d,v){
  const active=d.deployments?.[0]?.versions?.filter(x=>x.percentage>0);
  assert.equal(active?.length,1);assert.equal(active[0].percentage,100);
  assert.equal(active[0].version_id,reviewedVersion,'Reviewed shared armed deployment no longer active');
  const b=v.resources?.bindings;
  assert.equal(b.length,72);assert.equal(b.filter(x=>x.name==='DB'&&x.type==='d1'&&x.database_id===db).length,1);
  const p=b.filter(x=>x.name==='BOR_CORE_RELEASE_CONFIG'&&x.type==='plain_text');
  assert.equal(p.length,1);assert.deepEqual(JSON.parse(p[0].text),expectedProfile);
  assert.ok(!b.some(x=>['BOR_USER_REMINDERS_ENABLED','BOR_USER_REMINDER_TICK_ENABLED'].includes(x.name)));
  return active[0].version_id;
}
if(process.argv[2]==='self-test'){
  assert.equal(decision({schedules:[{cron:old[0]}]}),'replace');
  assert.equal(decision({schedules:desired.map(cron=>({cron}))}),'already');
  assert.throws(()=>decision({schedules:[]}));
  assert.throws(()=>decision({schedules:[{cron:old[0]},{cron:'0 * * * *'}]}));
  assert.throws(()=>decision({schedules:[{cron:old[0]},{cron:old[0]}]}));
  assert.throws(()=>decision({schedules:[...old,...desired].map(cron=>({cron}))}));
  const at=m=>Date.UTC(2026,11,28,14,m);
  for(let m=0;m<60;m++){assert.equal(safeWindow(at(m)),m>=22&&m<=45);const delay=delayToWindow(at(m));assert.ok(delay>=0&&delay<=37*60000);assert.ok(safeWindow(at(m)+delay));}
  assert.equal(delayToWindow(at(17)),5*60000);
  console.log('PASS: exact single-slot replacement, already-installed no-op, drift refusal and safe cutover window.');
}else{
  assert.equal(process.argv[2],'register');
  assert.equal(process.env.GITHUB_REF,'refs/heads/main');
  assert.equal(process.env.CONFIRMATION,'CONFIRM_REPLACE_BOR_CRON_ONE_SLOT');
  assert.equal(process.env.CLOUDFLARE_ACCOUNT_ID,account);
  const token=process.env.CLOUDFLARE_API_TOKEN;assert.ok(token);
  function attestMain(){
    const head=spawnSync('git',['ls-remote','origin','refs/heads/main'],{encoding:'utf8'});
    assert.equal(head.status,0);assert.equal(head.stdout.trim().split(/\s+/)[0],process.env.GITHUB_SHA);
  }
  attestMain();
  async function api(path,method='GET',body){
    const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!res.ok){let codes=[];try{const error=await res.json();codes=(error.errors||[]).map(e=>e.code).filter(Number.isSafeInteger);}catch{}throw Error('Cloudflare '+method+' failed HTTP '+res.status+'; codes '+JSON.stringify(codes)+'; stop, no retry');}
    const json=await res.json();
    if(json.success!==true||!json.result)throw Error('Cloudflare response not attested');
    return json.result;
  }
  async function snapshot(){
    const d=await api(worker+'/deployments?per_page=1');
    const id=d.deployments?.[0]?.versions?.find(x=>x.percentage===100)?.version_id;
    assert.equal(id,reviewedVersion);
    return attestDeployment(d,await api(worker+'/versions/'+id));
  }
  const version=await snapshot();
  const rows=await api('/d1/database/'+db+'/query','POST',{sql:'SELECT name FROM bor_reminder_migrations ORDER BY id'});
  assert.ok(rows.length===1&&rows[0].success===true);
  assert.deepEqual(rows[0].results,[{name:'0001_user_reminders.sql'}]);
  const before=await api(worker+'/schedules');
  const op=decision(before);
  console.log('Verified exact armed version, 72 bindings, and reminder ledger. Current Cron set: '+JSON.stringify(schedules(before)));
  if(op==='replace'){
    const delay=delayToWindow(Date.now());
    if(delay>0){
      assert.ok(delay<=37*60000);
      console.log('Waiting without production writes until '+new Date(Date.now()+delay).toISOString()+' (safe cutover window).');
      await new Promise(resolve=>setTimeout(resolve,delay+1000));
    }
    attestMain();
    assert.equal(await snapshot(),version);
    assert.equal(decision(await api(worker+'/schedules')),'replace');
    assert.ok(safeWindow(Date.now()),'Cutover outside safe window; no write');
    // Full replacement in one PUT; no separate delete, add, or retry.
    const response=await api(worker+'/schedules','PUT',desired.map(cron=>({cron})));
    assert.deepEqual(schedules(response),desired);
    console.log('Cloudflare accepted exactly one minute schedule; shared code retains hourly sweep.');
  }else console.log('Exact single minute schedule already registered; no write performed.');
  assert.deepEqual(schedules(await api(worker+'/schedules')),desired);
  assert.equal(await snapshot(),version);
  console.log('PASS: exact single minute Cron confirmed by fresh GET; armed mode, version and binding count unchanged.');
}
