// Staging-only subset of D1's PreparedStatement API, backed by libSQL Hrana HTTP v2.
// Never imported from the production entrypoint. No fallback, redirects or retries.
export const AI_JOBS_TURSO_URL = 'libsql://bor-ai-jobs-staging-muhriskiawan23.aws-ap-southeast-1.turso.io';
const endpoint = AI_JOBS_TURSO_URL.replace('libsql:', 'https:') + '/v2/pipeline';
const fail = () => new Error('ai_jobs_turso_unavailable');
const ok = step => ({type:'ok',step});
const not = cond => ({type:'not',cond});
const stmt = (sql,args=[]) => ({sql,args:args.map(encode),want_rows:true});
function encode(value) {
  if(value===null) return {type:'null'};
  if(typeof value==='string') return {type:'text',value};
  if(typeof value==='number' && Number.isFinite(value)) {
    if(Number.isInteger(value)) { if(!Number.isSafeInteger(value)) throw fail(); return {type:'integer',value:String(value)}; }
    return {type:'float',value};
  }
  throw fail();
}
function decode(v) {
  if(!v || typeof v!=='object') throw fail();
  if(v.type==='null') return null;
  if(v.type==='text' && typeof v.value==='string') return v.value;
  if(v.type==='integer' && typeof v.value==='string' && /^-?\d+$/.test(v.value)) { const n=Number(v.value); if(Number.isSafeInteger(n)) return n; }
  if(v.type==='float' && typeof v.value==='number' && Number.isFinite(v.value)) return v.value;
  throw fail();
}
function transform(r) {
  if(!r || !Array.isArray(r.cols) || !Array.isArray(r.rows) || !Number.isSafeInteger(r.affected_row_count) || r.affected_row_count<0) throw fail();
  const names=r.cols.map(c=>{if(typeof c.name!=='string') throw fail();return c.name;});
  if(new Set(names).size!==names.length) throw fail();
  const results=r.rows.map(row=>{if(!Array.isArray(row)||row.length!==names.length) throw fail(); return Object.fromEntries(names.map((name,i)=>[name,decode(row[i])]));});
  const last=Number(r.last_insert_rowid??0); if(!Number.isSafeInteger(last)) throw fail();
  return {success:true,results,meta:{changes:r.affected_row_count,last_row_id:last}};
}
export function createAiJobsTursoDB({url,token,fetcher=(...args)=>globalThis.fetch(...args),report=()=>{}}={}) {
  if(url!==AI_JOBS_TURSO_URL || typeof token!=='string' || !/^[A-Za-z0-9._-]{32,8192}$/.test(token)) throw fail();
  async function execute(stmts) {
    if(!stmts.length || stmts.length>8) throw fail();
    // Explicit transaction and condition chain. Check FK enforcement and identity before DML.
    const commands=[stmt('PRAGMA foreign_keys=ON'),stmt("SELECT CASE WHEN (SELECT foreign_keys FROM pragma_foreign_keys)=1 THEN 1 ELSE json('invalid') END"),stmt('BEGIN IMMEDIATE'),stmt("SELECT CASE WHEN EXISTS(SELECT 1 FROM ai_jobs_staging_identity WHERE marker='isolated_ai_jobs_turso_v1') THEN 1 ELSE json('invalid') END"),...stmts,stmt('COMMIT')];
    const commit=commands.length-1;
    const steps=commands.map((s,i)=>({stmt:s,...(i?{condition:ok(i-1)}:{})}));
    steps.push({stmt:stmt('ROLLBACK'),condition:{type:'and',conds:[ok(2),not(ok(commit))]}});
    let json,response,signal;
    try { signal=AbortSignal.timeout(15000); } catch { report('timeout_setup');throw fail(); }
    try {
      response=await fetcher(endpoint,{method:'POST',redirect:'manual',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({baton:null,requests:[{type:'batch',batch:{steps}},{type:'close'}]}),signal});
    } catch(e) {
      const message=typeof e?.message==='string'?e.message:'';
      report(/illegal invocation/i.test(message)?'fetch_receiver':/redirect/i.test(message)?'fetch_redirect':/dns|resolve/i.test(message)?'fetch_dns':/tls|ssl|certificate/i.test(message)?'fetch_tls':e?.name==='AbortError'||e?.name==='TimeoutError'?'fetch_timeout':e?.name==='TypeError'?'fetch_type_error':'fetch_failed');throw fail();
    }
    if(!response.ok){report(response.status>=300&&response.status<400?'fetch_redirect':response.status===401||response.status===403?'http_auth':response.status===429?'http_rate_limit':'http_error');throw fail();}
    try{json=await response.json();}catch{report('invalid_json');throw fail();}
    const [batch,close]=json?.results??[];
    if(batch?.type!=='ok'||batch.response?.type!=='batch'||close?.type!=='ok'||close.response?.type!=='close'){report('protocol_shape');throw fail();}
    const r=batch.response.result;
    if(!Array.isArray(r?.step_results)||!Array.isArray(r?.step_errors)||r.step_results.length!==steps.length||r.step_errors.length!==steps.length||r.step_errors.some(Boolean)||!r.step_results[commit]){report('transaction_rejected');throw fail();}
    return r.step_results.slice(4,commit).map(transform);
  }
  const owned=new WeakMap();
  function prepare(sql,args=[]) {
    if(typeof sql!=='string'||!sql.trim()||!/^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.test(sql)||sql.includes(';')||args.length>1000) throw fail();
    const s=stmt(sql,args);
    const handle=Object.freeze({
      bind:(...values)=>prepare(sql,values),
      all:async()=> (await execute([s]))[0],
      run:async()=> (await execute([s]))[0],
      first:async(column)=>{const row=(await execute([s]))[0].results[0];if(!row)return null;if(column===undefined)return row;if(!Object.hasOwn(row,column))throw fail();return row[column];},
    });
    owned.set(handle,s); return handle;
  }
  return Object.freeze({prepare:sql=>prepare(sql),batch:async statements=>{if(!Array.isArray(statements)||statements.some(s=>!owned.has(s)))throw fail(); return execute(statements.map(s=>owned.get(s)));}});
}
