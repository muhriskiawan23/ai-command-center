// Strictly bounded read-only audit: no raw records, export, write or deploy.
const account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN;
if(process.env.GITHUB_REF!=='refs/heads/bor/push-turso-adapter-20261229'||!/^[0-9a-f]{32}$/.test(account??'')||!token)throw Error('audit_guard');
const candidates=new Map([
 ['bor-ai-midtrans-sandbox','43faa878-2009-453c-a643-60c361b47a4b'],
 ['bor-ai-commercial-billing-staging','802872fb-25a6-4275-a9c7-08c1a2a744e2'],
 ['bor-core-phase-one-qa-9d3f38f8','c91e1f6f-f787-4016-b0d5-ec1a6f58865e'],
 ['bor-ai-dana-sandbox-v2','ed5c502e-41dd-4273-89a6-89ccbe615521'],
 ['bor-ai-v3-isolated-staging-20261130','b3df3d18-d572-428d-bce5-c1442a71f90f'],
 ['bor-ai-recovery-stage-20261128','b31dc935-ad1d-44c0-8839-e7e804ba77bd'],
 ['bor-ai-luna-staging','9a95595b-4e69-422f-89f5-58fed3a4e07f'],
]);
const base='https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database';
const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
async function request(path,sql){if(sql!==undefined&&(!/^SELECT\s/.test(sql)||sql.includes(';')))throw Error('read_only_guard');const r=await fetch(base+path,{headers,method:sql===undefined?'GET':'POST',...(sql===undefined?{}:{body:JSON.stringify({sql})}),redirect:'error',signal:AbortSignal.timeout(20000)});const j=await r.json();if(!r.ok||!j.success)throw Error('http_'+r.status);return j.result;}
const inventory=await request('?per_page=100');if(!Array.isArray(inventory)||inventory.length!==9||[...candidates].some(([name,id])=>!inventory.some(d=>d.name===name&&d.uuid===id)))throw Error('inventory_changed');
for(const [name,id] of candidates){try{
 const query=async sql=>{const r=await request('/'+id+'/query',sql);if(r?.[0]?.success!==true||!Array.isArray(r[0].results))throw Error('query_failed');return r[0].results;};
 const schema=await query("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name LIMIT 101");
 if(schema.length>100||schema.some(r=>!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(r.name)))throw Error('schema_cap_or_name');
 const counts={};for(const {name:t} of schema){const r=await query('SELECT COUNT(*) AS n FROM (SELECT 1 FROM "'+t+'" LIMIT 1001)');const n=r[0]?.n;if(!Number.isInteger(n)||n<0||n>1001)throw Error('count_shape');counts[t]=n===1001?'1000+':n;}
 let users=null;if('users' in counts){const cols=await query("SELECT name FROM pragma_table_info('users')");if(cols.some(c=>c.name==='email')){const r=await query("SELECT COUNT(*) AS sampled, SUM(CASE WHEN lower(email) LIKE '%@example.invalid' OR lower(email) LIKE '%@example.test' OR lower(email) LIKE '%@example.com' THEN 1 ELSE 0 END) AS example_domain FROM (SELECT email FROM users LIMIT 1001)");users=r[0];}}
 console.log('CANDIDATE '+JSON.stringify({name,id,tableCount:schema.length,counts,users,classification:'unverified_no_export'}));
 }catch(e){console.log('CANDIDATE_ERROR '+JSON.stringify({name,error:/^(http_\d+|schema_cap_or_name|query_failed|count_shape)$/.test(e.message)?e.message:'transport_or_shape'}));process.exitCode=1;}}
