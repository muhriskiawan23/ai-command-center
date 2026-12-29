// Read-only Cloudflare inventory. No exports, application requests or resource mutations.
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
if(process.env.GITHUB_REF!=='refs/heads/bor/push-turso-adapter-20261229'||!/^[0-9a-f]{32}$/.test(account??'')||!token)throw Error('audit_guard');
const base='https://api.cloudflare.com/client/v4',acct='/accounts/'+account;
const problems=[];
const enc=encodeURIComponent;
const safeName=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,160}$/.test(x);
const uid=x=>typeof x==='string'&&/^[0-9a-f-]{32,36}$/i.test(x);
async function request(path,sql){
 if(!path.startsWith('/')||(sql!==undefined&&(!path.startsWith(acct+'/d1/database/')||!path.endsWith('/query')||!/^SELECT\s/i.test(sql)||/;/.test(sql))))throw Error('audit_read_only_guard');
 try{
  const response=await fetch(base+path,{method:sql===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(sql===undefined?{}:{body:JSON.stringify({sql})}),redirect:'error',signal:AbortSignal.timeout(25000)});
  const body=await response.json().catch(()=>null);
  return response.ok&&body?.success===true?{data:body.result,info:body.result_info}:{error:response.status,code:body?.errors?.[0]?.code??null};
 }catch{return {error:'transport'};}
}
const get=path=>request(acct+path);
function array(r){return Array.isArray(r?.data)?r.data:Array.isArray(r?.data?.items)?r.data.items:null;}
async function pages(path,size,tag){
 const all=[];let n=1,known=null;
 for(;n<=30;n++){
  const sep=path.includes('?')?'&':'?';const r=await request(path+sep+'page='+n+'&per_page='+size);const a=array(r);
  if(!a){problems.push({scope:tag,page:n,error:r.error??'shape',code:r.code});return null;}
  all.push(...a);
  if(Number.isInteger(r.info?.total_count))known=r.info.total_count;
  const end=Number.isInteger(r.info?.total_pages)?n>=r.info.total_pages:known!==null?all.length>=known:a.length<size;
  if(end){if(known!==null&&all.length!==known)problems.push({scope:tag,error:'count_mismatch',known,actual:all.length});return all;}
 }
 problems.push({scope:tag,error:'pagination_cap'});return null;
}
async function pool(items,fn,limit=4){let i=0;const out=Array(items.length);await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(i<items.length){const j=i++;out[j]=await fn(items[j]);}}));return out;}
// Extract only binding identities, not env values, raw responses, code, credentials or records.
function bindList(v){
 if(!Array.isArray(v))return null;
 const d1=[],service=[],unknown=[];
 for(const b of v){if(b?.type==='d1'){const id=b.id??b.database_id;if(!uid(id))unknown.push('d1_id_missing');else d1.push({name:safeName(b.name)?b.name:'unknown',id});}
 if(b?.type==='service'){const target=b.service??b.service_name??b.worker_name;if(!safeName(target))unknown.push('service_target_missing');else service.push(target);}}
 return {d1,service,unknown};
}
function pageBindings(v){
 const d1=[],service=[],unknown=[];
 if(!v||typeof v!=='object')return {d1,service,unknown:['config_missing']};
 for(const [name,b] of Object.entries(v.d1_databases??{})){const id=b?.id??b?.database_id;if(!uid(id))unknown.push('d1_id_missing');else d1.push({name:safeName(name)?name:'unknown',id});}
 for(const b of Object.values(v.services??v.service_bindings??{})){const target=b?.service??b?.service_name;if(!safeName(target))unknown.push('service_target_missing');else service.push(target);}
 return {d1,service,unknown};
}
const [dbs,legacyR,modern,projects,zones,domainsR]=await Promise.all([
 pages(acct+'/d1/database',100,'D1'),get('/workers/scripts'),pages(acct+'/workers/workers',100,'workers_modern'),pages(acct+'/pages/projects',10,'pages_projects'),pages('/zones?account.id='+account,50,'zones'),get('/workers/domains')]);
const legacy=array(legacyR),domains=array(domainsR);
if(!legacy)problems.push({scope:'workers_legacy',error:legacyR.error??'shape'});if(!domains)problems.push({scope:'worker_domains',error:domainsR.error??'shape'});
const names=new Map();for(const w of modern??[])if(safeName(w.name))names.set(w.name,{modern:w});else problems.push({scope:'modern_worker',error:'invalid_name'});
for(const w of legacy??[])if(safeName(w.id))names.set(w.id,{...names.get(w.id),legacy:w});else problems.push({scope:'legacy_worker',error:'invalid_name'});
const routeLists=await pool(zones??[],async z=>{if(!uid(z.id))return {error:'zone_id'};const r=await request('/zones/'+enc(z.id)+'/workers/routes');const a=array(r);return a?{zone:safeName(z.name)?z.name:'unknown',routes:a.filter(x=>safeName(x.script)).map(x=>x.script)}:{zone:safeName(z.name)?z.name:'unknown',error:r.error??'shape'};});
for(const r of routeLists)if(r.error)problems.push({scope:'zone_routes',zone:r.zone,error:r.error});
const workerRows=await pool([...names.entries()],async ([name,w])=>{
 const path='/workers/scripts/'+enc(name), modernPath='/workers/workers/'+enc(w.modern?.id??name);
 const [settings,deployment,sub,cron]=await Promise.all([get(path+'/settings'),get(path+'/deployments?page=1&per_page=1'),get(path+'/subdomain'),get(path+'/schedules')]);
 const b=bindList(settings.data?.bindings), active=array(deployment)??(Array.isArray(deployment.data?.deployments)?deployment.data.deployments:null);
 const versionRows=[];let lifecycle='deployed_or_unknown'; let undeployedLatest=null;
 if(w.modern?.deployed_on===null&&!w.legacy){
  lifecycle='never_deployed';const latest=await get(modernPath+'/versions/latest');
  undeployedLatest={status:latest.error??'ok',bindings:bindList(latest.data?.bindings),versionPresent:!!latest.data?.id};
 }
 for(const version of active?.[0]?.versions??[]){if(!uid(version.version_id)){versionRows.push({error:'version_id'});continue;}const result=await get(modernPath+'/versions/'+enc(version.version_id));const bindings=bindList(result.data?.bindings??result.data?.resources?.bindings);versionRows.push({id:version.version_id,percentage:version.percentage,bindings,error:result.error??(bindings?null:'shape')});}
 // If previews enabled, versions outside active deployment can be reachable; record as a blocker instead of assuming safety.
 const details={name,lifecycle,legacy:!!w.legacy,modern:!!w.modern,bindings:b,settingsError:b?null:settings.error??'shape',activeVersions:versionRows,activeDeploymentError:active?null:deployment.error??'shape',undeployedLatest,workersDev:sub.data?.enabled??null,previews:sub.data?.previews_enabled??null,ingressError:sub.error??null,cronCount:Array.isArray(cron.data?.schedules)?cron.data.schedules.length:null,cronError:cron.error??null,customDomains:domains?domains.filter(x=>(x.service??x.service_name)===name).length:null,zoneRoutes:zones?routeLists.reduce((n,r)=>n+(r.routes??[]).filter(x=>x===name).length,0):null};
 return details;
});
const pageRows=await pool(projects??[],async p=>{
 if(!safeName(p.name))return {name:'unknown',error:'project_name'};const path='/pages/projects/'+enc(p.name),detail=await get(path);
 const data=detail.data??p, configs=data.deployment_configs??{};
 const deployments=await pages(acct+path+'/deployments',25,'pages_deployments:'+p.name);
 // Project configs cover future production/preview deployments. Inspect historical deployment config/bindings,
 // including current production and preview aliases; absence of config is an explicit unknown.
 const checked=await pool(deployments??[],async d=>{if(!uid(d.id))return {error:'deployment_id'};const x=await get(path+'/deployments/'+enc(d.id));const config=x.data?.deployment_config??d.deployment_config;
 return {id:d.id,environment:x.data?.environment??d.environment??null,status:x.error??'ok',config:config?pageBindings(config):null,aliases:Array.isArray(x.data?.aliases??d.aliases)?(x.data?.aliases??d.aliases).length:null};},3);
 return {name:p.name,detailError:detail.error??null,production:pageBindings(configs.production),preview:pageBindings(configs.preview),deployments:checked,deploymentCount:deployments?.length??null};
});
const knownLive='bor-ai-chat';
const dbRows=await pool(dbs??[],async d=>{
 const name=d.name,id=d.uuid??d.id;if(!safeName(name)||!uid(id))return {error:'database_identity'};
 const attached=[];
 for(const w of workerRows){for(const [scope,b] of [['settings',w.bindings],...w.activeVersions.map(v=>['active_version',v.bindings]),['undeployed_latest',w.undeployedLatest?.bindings]])if(b?.d1?.some(x=>x.id===id))attached.push({worker:w.name,scope});}
 const linkedPages=[];for(const p of pageRows){for(const [scope,b] of [['production',p.production],['preview',p.preview],...p.deployments?.map(v=>['deployment',v.config])??[]])if(b?.d1?.some(x=>x.id===id))linkedPages.push({page:p.name,scope});}
 const out={name,id,attached,linkedPages,classification:name===knownLive?'live_keep':'unverified_candidate'};
 // Do not query live D1, or any unlabelled database. Only bounded aggregate counts on QA-like names.
 if(name===knownLive||!/(?:qa|staging|sandbox|preview|test|pilot)/i.test(name))return out;
 const query=async sql=>{const r=await request(acct+'/d1/database/'+id+'/query',sql);return r.data?.[0]?.success===true?r.data[0].results:null;};
 const tables=await query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name LIMIT 100");
 if(!Array.isArray(tables)){out.dataReview='schema_unavailable';return out;}
 const tableNames=tables.map(t=>t.name);out.tables=tableNames.length;
 if(tableNames.includes('users')){
  const cols=await query("SELECT name FROM pragma_table_info('users')");
  if(cols?.some(c=>c.name==='email')){
   const r=await query("SELECT COUNT(*) AS sampled, SUM(CASE WHEN lower(email) LIKE '%@example.invalid' OR lower(email) LIKE '%@example.test' OR lower(email) LIKE '%@example.com' THEN 1 ELSE 0 END) AS example_domain FROM (SELECT email FROM users LIMIT 101)");
   out.usersSample=r?.[0]??null;
  }else out.usersSample='email_column_unverified';
 }
 if(tableNames.includes('sessions'))out.sessionsSample=(await query('SELECT COUNT(*) AS sampled FROM (SELECT 1 FROM sessions LIMIT 101)'))?.[0]?.sampled??null;
 out.dataReview='bounded_metadata_only';return out;
});
console.log('AUDIT_SUMMARY '+JSON.stringify({d1Count:dbs?.length??null,legacyWorkers:legacy?.length??null,modernWorkers:modern?.length??null,uniqueWorkers:names.size,modernOnly:workerRows.filter(w=>!w.legacy).map(w=>({name:w.name,lifecycle:w.lifecycle,latest:w.undeployedLatest})),legacyOnly:workerRows.filter(w=>!w.modern).map(w=>w.name),pages:projects?.length??null,zones:zones?.length??null,routeLists,problems}));
for(const w of workerRows)console.log('AUDIT_WORKER '+JSON.stringify(w));
for(const p of pageRows)console.log('AUDIT_PAGES '+JSON.stringify(p));
for(const d of dbRows)console.log('AUDIT_D1 '+JSON.stringify(d));
console.log('AUDIT_COMPLETE_READ_ONLY no mutation or deployment performed; unverified results are blockers, never automatic deletion approval.');
