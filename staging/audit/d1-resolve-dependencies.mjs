// Follow-up on exact inventory anomalies and public Preview surfaces; GET only.
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
if(process.env.GITHUB_REF!=='refs/heads/bor/push-turso-adapter-20261229'||!/^[0-9a-f]{32}$/.test(account??'')||!token)throw Error('audit_guard');
const base='https://api.cloudflare.com/client/v4/accounts/'+account;
const names=['bor-ai-commercial-billing-private-staging','bor-ai-public-policies','bor-ai-marketing-favicon-preview','bor-ai-reader-tls-compat-staging','bor-ai-answer-quality-preview','bor-ai-ci-only','bor-ai-railway-egress-probe','bor-ai-billing-staging','bor-ai-duitku-sandbox'];
const previewNames=new Set(names.slice(-3));
const missing=['7c16fff2-84b4-4fc1-b055-55823e880cb8','0744f4c0-7980-4de1-977d-d8bbd51fe395'];
const target='ab49cbe9-b7d3-4dbc-b80e-6f0620a8f5d0';
const safe=x=>typeof x==='string'&&/^[A-Za-z0-9_.-]{1,160}$/.test(x);
async function get(path){try{const r=await fetch(base+path,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(30000)});const v=await r.json().catch(()=>null);return r.ok&&v?.success?{data:v.result,info:v.result_info}:{error:r.status,code:v?.errors?.[0]?.code??null};}catch{return {error:'transport'};}}
function list(r){return Array.isArray(r.data)?r.data:Array.isArray(r.data?.items)?r.data.items:Array.isArray(r.data?.deployments)?r.data.deployments:null;}
async function all(path){const items=[];for(let p=1;p<=20;p++){const r=await get(path+'?page='+p+'&per_page=100'),a=list(r);if(!a)return {error:r.error??'shape'};items.push(...a);if(Number.isInteger(r.info?.total_pages)?p>=r.info.total_pages:a.length<100)return {items};}return {error:'page_cap'};}
function inspect(v){
 const raw=v?.bindings??v?.resources?.bindings;
 const env=v?.env;
 const a=Array.isArray(raw)?raw:env&&typeof env==='object'&&!Array.isArray(env)?Object.entries(env).map(([name,b])=>({...b,name})):null;
 return {keys:Object.keys(v??{}),bindingsShape:Array.isArray(raw)?'array':raw===null?'null':typeof raw,envShape:env&&typeof env==='object'?Object.keys(env).length:typeof env,bindingCount:a?.length??null,d1:a?.filter(b=>b.type==='d1').map(b=>b.id??b.database_id??'unknown')??[],services:a?.filter(b=>b.type==='service').map(b=>b.service??b.service_name??'unknown')??[]};
}
for(const id of missing){const r=await get('/d1/database/'+id);console.log('MISSING_D1 '+JSON.stringify({id,status:r.error??'ok',code:r.code??null,name:safe(r.data?.name)?r.data.name:null}));}
for(const name of names){
 const p='/workers/workers/'+encodeURIComponent(name),s='/workers/scripts/'+encodeURIComponent(name);
 const [settings,deploy]=await Promise.all([get(s+'/settings'),get(s+'/deployments?page=1&per_page=1')]);const current=list(deploy)?.[0]?.versions??[];
 const versions=[];for(const item of current){const r=await get(p+'/versions/'+encodeURIComponent(item.version_id));versions.push({version:item.version_id,status:r.error??'ok',...inspect(r.data)});}
 const output={name,settings:inspect(settings.data),versions};
 if(previewNames.has(name)){
  const [v,pv]=await Promise.all([all(p+'/versions'),all(p+'/previews')]);
  const refs=[],unknown=[];for(const row of v.items??[]){const i=inspect(row);if(i.bindingCount===null){const detail=await get(p+'/versions/'+encodeURIComponent(row.id));const d=inspect(detail.data);if(detail.error||d.bindingCount===null)unknown.push({version:row.id,status:detail.error??'shape',keys:d.keys});else if(d.d1.length||d.services.length)refs.push({version:row.id,d1:d.d1,services:d.services});}else if(i.d1.length||i.services.length)refs.push({version:row.id,d1:i.d1,services:i.services});}
  output.preview={versionListError:v.error??null,versionCount:v.items?.length??null,versionsWithRefs:refs,unknownVersions:unknown,namedPreviewListError:pv.error??null,namedPreviews:pv.items?.map(x=>({id:x.id,deployed:x.deployed_on!==null}))??null,coreQaReference:refs.some(x=>x.d1.includes(target)||x.services.includes('bor-ai-core-hosted-qa-20261208'))};
 }
 console.log('RESOLVED_WORKER '+JSON.stringify(output));
}
console.log('READ_ONLY_FOLLOWUP_COMPLETE');
