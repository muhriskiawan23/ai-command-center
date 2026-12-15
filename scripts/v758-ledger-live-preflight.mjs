// Read-only Cloudflare evidence collection. No deploy, schema change or provider dispatch.
import { expectedCommercialSchema, assertCommercialLedgerPromotion } from './commercial-ledger-promotion-preflight.mjs';
import { prepareV758LedgerBinding, verifyV758LedgerBinding } from './v758-ledger-binding-preflight.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const ledger='802872fb-25a6-4275-a9c7-08c1a2a744e2';
const staging='bor-ai-commercial-billing-private-staging';
const production='ai-command-center';
const dark='bf95756d-dff1-4861-b469-20bae22f045b';
const bound='9c0cef7b-e21d-4723-8a96-b205440088ef';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ok=(condition,label)=>{if(!condition)throw Error(label);};
// Never include request URLs, provider messages, SQL, identifiers or credential values.
const stages=new Set(['configuration','production-baseline','d1-inventory','d1-schema','d1-counts','d1-identity','worker-inventory','worker-settings','staging-deployment','staging-version','staging-subdomain','staging-schedules','custom-domains','zone-inventory','zone-routes','ledger-validation','binding-plan','production-recheck','unknown']);
export function safeDiagnostic(stage,error){
 const status=error?.safeHttpStatus;
 return {stage:stages.has(stage)?stage:'unknown',kind:Number.isInteger(status)&&status>=100&&status<=599?'http':error?.safeKind==='api'?'api':error?.safeKind==='network'?'network':'validation',...(Number.isInteger(status)&&status>=100&&status<=599?{httpStatus:status}:{})};
}
function endpointStage(path,body){
 const p=path.split('?')[0];
 if(p.endsWith('/query'))return body?.sql?.startsWith('SELECT type,name,sql')||body?.sql?.startsWith('SELECT count(*) AS n FROM sqlite_schema')?'d1-schema':body?.sql?.startsWith('SELECT id,service,')?'d1-identity':'d1-counts';
 if(p.endsWith('/d1/database'))return 'd1-inventory';
 if(p.endsWith('/workers/scripts'))return 'worker-inventory';
 if(p.endsWith('/settings'))return 'worker-settings';
 if(p.endsWith('/workers/domains'))return 'custom-domains';
 if(p==='/zones')return 'zone-inventory';
 if(p.endsWith('/workers/routes'))return 'zone-routes';
 if(p.includes('/'+staging+'/')){
  if(p.endsWith('/deployments'))return 'staging-deployment';
  if(p.includes('/versions/'))return 'staging-version';
  if(p.endsWith('/subdomain'))return 'staging-subdomain';
  if(p.endsWith('/schedules'))return 'staging-schedules';
 }
 return 'production-baseline';
}
export function createReadOnlyRequester({account,token,zoneRoutesToken,fetchImpl=fetch,onStage=()=>{}}){
 return async(method,path,body)=>{
  onStage(endpointStage(path,body));
  ok(method==='GET'||(method==='POST'&&path==='/accounts/'+account+'/d1/database/'+ledger+'/query'&&typeof body?.sql==='string'&&body.sql.startsWith('SELECT ')&&!body.sql.includes(';')),'read-only method guard');
  // A separate least-privilege token is used only for the exact read-only routes endpoint.
  const routesOnly=method==='GET'&&/^\/zones\/[a-f0-9]{32}\/workers\/routes$/.test(path);
  const credential=routesOnly&&zoneRoutesToken?zoneRoutesToken:token;
  let r;
  try{r=await fetchImpl('https://api.cloudflare.com/client/v4'+path,{method,headers:{Authorization:'Bearer '+credential,Accept:'application/json','Content-Type':'application/json'},body:method==='POST'?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(20000)});}catch{throw Object.assign(Error('request failed'),{safeKind:'network'});}
  if(!r.ok)throw Object.assign(Error('request failed'),{safeHttpStatus:r.status});
  let json;
  try{json=await r.json();}catch{throw Object.assign(Error('invalid response'),{safeKind:'api'});}
  if(json.success!==true)throw Object.assign(Error('request refused'),{safeKind:'api'});
  return json;
 };
}
function rows(value,label){
 ok(Array.isArray(value),label);return value;
}
function complete(response,items,label){
 const info=response.result_info;
 // D1 and Domains omit total_pages; require a consistent complete first page.
 ok(info?.page===1&&info.total_count===items.length&&
  (info.total_pages===1||(info.total_pages===undefined&&Number.isInteger(info.per_page)&&info.per_page>=items.length))&&
  (info.count===undefined||info.count===items.length),label);
 return items;
}
export async function collectLedgerEvidence({request,account,onStage=()=>{},postBinding=false}){
 ok(typeof request==='function'&&/^[0-9a-f]{32}$/.test(account),'read-only collector configuration');
 const root='/accounts/'+account;
 const get=async path=>(await request('GET',path)).result;
 const query=async sql=>{
  const r=await request('POST',root+'/d1/database/'+ledger+'/query',{sql});
  const result=rows(r.result,'D1 response');
  ok(result.length===1&&result[0].success===true,'D1 read failed');
  return rows(result[0].results,'D1 rows');
 };
 const db=await request('GET',root+'/d1/database?per_page=100');
 const databases=complete(db,rows(db.result,'D1 inventory'),'incomplete D1 inventory');
 ok(databases.length===10&&databases.filter(d=>d.uuid===ledger&&d.name==='bor-ai-commercial-billing-staging').length===1,'ledger inventory mismatch');
 const schema=[];
 for(let offset=0;offset<128;offset+=8){
  const page=await query("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name != '_cf_KV' ORDER BY type,name LIMIT 8 OFFSET "+offset);
  schema.push(...page);
  if(page.length<8)break;
 }
 ok(schema.length===127&&(await query("SELECT count(*) AS n FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name != '_cf_KV'"))[0]?.n===127,'incomplete schema inventory');
 const tables=expectedCommercialSchema().filter(x=>x.type==='table'&&!x.name.startsWith('sqlite_')&&!x.name.startsWith('_cf_')).map(x=>x.name);
 const counts={};
 for(let i=0;i<tables.length;i+=5){
  const names=tables.slice(i,i+5);
  ok(names.every(n=>/^[a-z][a-z0-9_]+$/.test(n)),'invalid schema table');
  const result=await query('SELECT '+names.map(n=>'(SELECT count(*) FROM '+n+') AS '+n).join(', '));
  ok(result.length===1,'count response');
  for(const n of names)counts[n]=result[0][n];
 }
 const identity=await query('SELECT id,service,schema_version FROM bor_commercial_identity');
 const listing=await request('GET',root+'/workers/scripts?per_page=100');
 const workers=rows(listing.result,'worker inventory');
 // Workers list may omit pagination metadata; pin exact expected count and reject any duplicate.
 if(listing.result_info)complete(listing,workers,'incomplete Worker inventory');
 const expectedCount=postBinding?28:27;
 ok(workers.length===expectedCount&&new Set(workers.map(w=>w.id)).size===expectedCount&&workers.some(w=>w.id===staging)&&workers.some(w=>w.id===production),'unexpected Worker inventory');
 const workerBindings=[];
 for(const w of workers){
  ok(/^[a-zA-Z0-9_-]+$/.test(w.id),'invalid Worker name');
  const prefix=root+'/workers/scripts/'+w.id;
  // Legacy settings can reflect the newest uploaded version, not the
  // deployed one. Inspect all traffic-serving versions in post-binding mode.
  let bindings;
  if(postBinding){
   const traffic=(await get(prefix+'/deployments?per_page=1'))?.deployments?.[0]?.versions;
   ok(Array.isArray(traffic)&&traffic.length>0&&traffic.every(v=>uuid.test(v.version_id??'')&&Number.isFinite(v.percentage)&&v.percentage>=0)&&traffic.reduce((n,v)=>n+v.percentage,0)===100,'active Worker version inventory missing');
   const active=traffic.filter(v=>v.percentage>0);
   const versions=await Promise.all(active.map(v=>get(prefix+'/versions/'+v.version_id)));
   ok(versions.every((v,i)=>v.id===active[i].version_id),'active Worker version drift');
   bindings=versions.flatMap(v=>rows(v.resources?.bindings,'active Worker bindings'));
   const recheck=(await get(prefix+'/deployments?per_page=1'))?.deployments?.[0]?.versions;
   ok(JSON.stringify(traffic)===JSON.stringify(recheck),'active Worker traffic changed');
  }else{
   bindings=(await get(prefix+'/settings'))?.bindings;
  }
  const ids=rows(bindings,'Worker binding inventory').filter(b=>b.type==='d1').map(b=>b.database_id??b.id);
  ok(ids.every(id=>uuid.test(id)),'invalid D1 binding');
  workerBindings.push({name:w.id,databaseIds:ids});
 }
 const prefix=root+'/workers/scripts/'+staging;
 const active=(await get(prefix+'/deployments?per_page=1'))?.deployments?.[0]?.versions;
 ok(Array.isArray(active)&&active.length===1&&active[0].percentage===100&&active[0].version_id==='825814e7-13e1-48be-b56b-51535772a43d','staging version drift');
 const version=await get(prefix+'/versions/'+active[0].version_id);
 const subdomain=await get(prefix+'/subdomain');
 const schedules=await get(prefix+'/schedules');
 const domainsResponse=await request('GET',root+'/workers/domains');
 const domains=complete(domainsResponse,rows(domainsResponse.result,'custom domains inventory'),'incomplete custom domains inventory');
 const zonesResponse=await request('GET','/zones?account.id='+account+'&per_page=50');
 const zones=complete(zonesResponse,rows(zonesResponse.result,'zone inventory'),'incomplete zone inventory');
 ok(zones.length===1&&zones[0].name==='getborai.com'&&/^[a-f0-9]{32}$/.test(zones[0].id),'zone inventory mismatch');
 const routes=rows(await get('/zones/'+zones[0].id+'/workers/routes'),'route inventory');
 const quarantine={name:staging,versionId:version.id,bindingCount:rows(version.resources?.bindings,'staging bindings').length,
  workersDev:subdomain.enabled,previews:subdomain.previews_enabled,
  schedules:rows(schedules?.schedules??schedules,'staging schedules').length,
  routes:routes.filter(x=>x.script===staging).length+domains.filter(x=>x.service===staging).length};
 const evidence={schema,counts,identity,workerBindings,quarantine};
 onStage('ledger-validation');
 const result=assertCommercialLedgerPromotion(evidence,{postBinding});
 return {evidence,result};
}
export async function planLiveLedgerBinding({request,account,source,onStage=()=>{}}){
 const root='/accounts/'+account+'/workers/scripts/'+production;
 const get=async path=>(await request('GET',root+path)).result;
 const deployment=(await get('/deployments?per_page=1'))?.deployments?.[0];
 const active=deployment?.versions?.[0]?.version_id;
 ok(uuid.test(active??''),'active version unavailable');
 const version=await get('/versions/'+active);
 const versions=await get('/versions?per_page=1');
 ok((versions?.items??versions?.versions??versions)?.[0]?.id===dark,'latest version drift');
 const latest=await get('/versions/'+dark);
 const subdomain=await get('/subdomain');
 ok(subdomain?.enabled===true&&subdomain?.previews_enabled===false,'production subdomain drift');
 const {evidence,result}=await collectLedgerEvidence({request,account,onStage});
 onStage('binding-plan');
 const plan=prepareV758LedgerBinding({source,snapshot:{deployment,version},latest,evidence});
 // Recheck deployment/versions after the bounded metadata collection.
 onStage('production-recheck');
 const end=(await get('/deployments?per_page=1'))?.deployments?.[0];
 const endVersions=await get('/versions?per_page=1');
 ok(JSON.stringify(end?.versions)===JSON.stringify(deployment.versions)&&(endVersions?.items??endVersions?.versions??endVersions)?.[0]?.id===dark,'production changed during preflight');
 return {activeVersion:version.id,latestVersion:latest.id,expectedBindingCount:plan.expectedBindingCount,
  ledgerSchemaSha256:result.schemaSha256,objects:result.objects,tables:result.tables,workers:result.workers,
  authorized:false,pending:result.pending};
}
// Verify the modern inventory independently of legacy script enumeration.
export async function verifyModernV759Evidence({request,account,legacyNames}){
 const root='/accounts/'+account+'/workers/workers';
 const listPath=root+'?page=1&per_page=100';
 const initial=await request('GET',listPath);
 const modern=complete(initial,rows(initial.result,'modern Worker inventory'),'incomplete modern Worker inventory');
 ok(modern.length===29&&new Set(modern.map(w=>w.name)).size===29&&new Set(modern.map(w=>w.id)).size===29,'modern inventory drift');
 ok(Array.isArray(legacyNames)&&legacyNames.length===28&&new Set(legacyNames).size===28&&legacyNames.every(n=>modern.some(w=>w.name===n)),'legacy/modern inventory mismatch');
 const extra=modern.filter(w=>!legacyNames.includes(w.name));
 const emptyId='66be30ac6aed4521be9a0c0e53e1a08b';
 ok(extra.length===1&&extra[0].id===emptyId&&extra[0].name==='bor-ai-python-analysis'&&extra[0].deployed_on===null,'unexpected modern-only Worker');
 const p=root+'/'+emptyId;
 const get=async path=>(await request('GET',path)).result;
 const container=await get(p);
 ok(container.id===emptyId&&container.name===extra[0].name&&container.deployed_on===null&&container.subdomain?.enabled===false&&container.subdomain?.previews_enabled===false,'modern-only container drift');
 const refs=await get(p+'/references');
 const expectedRefs=['workers','domains','dispatch_namespace_outbounds','durable_objects','queues'];
 ok(refs.id===emptyId&&refs.name===container.name&&Object.keys(refs.references??{}).length===expectedRefs.length&&expectedRefs.every(k=>Array.isArray(refs.references[k])&&refs.references[k].length===0),'modern-only container references');
 const history=await request('GET',p+'/versions?page=1&per_page=100');
 ok(complete(history,rows(history.result,'modern-only version inventory'),'incomplete modern-only versions').length===0,'unexpected modern-only version');
 const prod=modern.find(w=>w.name===production);
 ok(prod?.id==='67f8e31e57a4460d8ce6cbf87f9c4b24','modern production identity');
 const moduleDigest='6147f18cafd30b68623739bc346398baee6c14cfea3aef9f38fba4c55987c8cf';
 for(const id of [dark,bound]){
  const v=await get(root+'/'+prod.id+'/versions/'+id+'?include=modules');
  ok(v.id===id&&v.main_module==='index.js'&&Array.isArray(v.modules)&&v.modules.length===1,'exact module inventory');
  const mod=v.modules[0];
  ok(mod.name==='index.js'&&mod.content_type==='application/javascript+module'&&typeof mod.content_base64==='string'&&mod.content_base64.length===1467548,'module metadata mismatch');
  const bytes=Buffer.from(mod.content_base64,'base64');
  ok(bytes.length===1100659&&bytes.toString('base64')===mod.content_base64&&createHash('sha256').update(bytes).digest('hex')===moduleDigest,'exact module digest mismatch');
 }
 const final=await request('GET',listPath);
 const end=complete(final,rows(final.result,'modern recheck'),'incomplete modern recheck');
 const identity=items=>items.map(w=>[w.id,w.name,w.deployed_on]).sort((a,b)=>a[0].localeCompare(b[0]));
 ok(JSON.stringify(identity(modern))===JSON.stringify(identity(end)),'modern inventory changed during verification');
 return {modernWorkers:29,undeployedContainers:1,moduleSha256:moduleDigest,moduleBytes:1100659,authorized:false};
}
// Explicit post-binding mode: verifies the exact inactive v759 delta. Never
// changes a binding or authorizes traffic. Both inventory APIs must agree.
export async function verifyLiveV759Binding({request,account,onStage=()=>{}}){
 const root='/accounts/'+account+'/workers/scripts/'+production;
 const get=async path=>(await request('GET',root+path)).result;
 const deployment=(await get('/deployments?per_page=1'))?.deployments?.[0];
 const active=deployment?.versions?.[0]?.version_id;
 ok(uuid.test(active??''),'active version unavailable');
 const version=await get('/versions/'+active);
 const latest=await get('/versions?per_page=1');
 ok((latest?.items??latest?.versions??latest)?.[0]?.id===bound,'latest v759 drift');
 const previous=await get('/versions/'+dark);
 const candidate=await get('/versions/'+bound);
 ok(candidate?.id===bound&&candidate.number===759&&candidate.annotations?.['workers/message']==='inactive-ledger-binding-only-from-v758; live-preflight-49497143260','exact v759 required');
 const subdomain=await get('/subdomain');
 ok(subdomain?.enabled===true&&subdomain?.previews_enabled===false,'production subdomain drift');
 const {evidence,result}=await collectLedgerEvidence({request,account,onStage,postBinding:true});
 const modern=await verifyModernV759Evidence({request,account,legacyNames:evidence.workerBindings.map(w=>w.name)});
 onStage('production-recheck');
 const currentDeployment=(await get('/deployments?per_page=1'))?.deployments?.[0];
 const endVersions=await get('/versions?per_page=1');
 ok((endVersions?.items??endVersions?.versions??endVersions)?.[0]?.id===bound,'latest v759 changed');
 const verified=verifyV758LedgerBinding({snapshot:{deployment,version},latest:previous,candidate,currentDeployment});
 return {activeVersion:version.id,latestVersion:candidate.id,...verified,ledgerSchemaSha256:result.schemaSha256,objects:result.objects,tables:result.tables,workers:result.workers,...modern,inventoryScope:'legacy-and-modern',pending:result.pending};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let stage='configuration';
 const onStage=value=>{stage=value;};
 try{
  const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
  ok(/^[a-f0-9]{32}$/.test(account??'')&&token,'credentials unavailable');
  const request=createReadOnlyRequester({account,token,zoneRoutesToken:process.env.CLOUDFLARE_ZONE_ROUTES_READ_TOKEN,onStage});
  const source=JSON.parse(readFileSync('wrangler.jsonc','utf8'));
  ok(process.argv.length===2||process.argv.length===3&&process.argv[2]==='--verify-v759','invalid preflight mode');
  console.log(JSON.stringify(process.argv[2]==='--verify-v759'?await verifyLiveV759Binding({request,account,onStage}):await planLiveLedgerBinding({request,account,source,onStage})));
 }catch(error){
  console.error(JSON.stringify({event:'live_ledger_preflight_failed',...safeDiagnostic(stage,error)}));
  process.exitCode=1;
 }
}
