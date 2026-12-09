// Read-only UAT evidence checker. Never equate local rows with provider attestation.
const expected=[['CreateOrderRedirect','2005400'],['CreateOrderInconsistentRequest','4045418'],['CreateOrderInvalidFieldFormat','4005401'],['CreateOrderInvalidMandatoryField','4005402'],['CreateOrderUnauthorized','4015400']];
const id=(x,n)=>typeof x==='string'&&x.length>0&&x.length<=n&&/^[A-Za-z0-9._-]+$/.test(x);
const validTime=x=>Number.isSafeInteger(x)&&x>=0&&x<253402275600000;
function report(state,cases=[]){return Object.freeze({state,passedCases:cases.filter(x=>x.passed).length,totalCases:5,cases:Object.freeze(cases),providerAttested:false,officialUatPassed:false,authorization:'not_granted'});}
export function inspectEvidence(run,rows){
 if(!Array.isArray(rows)||rows.length>5)return report('invalid');
 if(run==null)return report(rows.length===0?'not_started':'invalid');
 if(run.slot!==1||!id(run.run_id,64)||!validTime(run.started_ms)||!['claimed','complete','review'].includes(run.state))return report('invalid');
 const seen=new Set(),cases=[];
 for(let i=0;i<rows.length;i++){
  const r=rows[i], [name,code]=expected[i];
  if(!r||r.seq!==i+1||r.run_id!==run.run_id||r.name!==name||r.expected!==code||!id(r.reference,25)||!['claimed','passed','review'].includes(r.state))return report('invalid');
  if(i===1?r.reference!==rows[0].reference:seen.has(r.reference))return report('invalid');seen.add(r.reference);
  if(r.state==='passed'&&(r.http_status!==Number(code.slice(0,3))||r.response_code!==code))return report('invalid');
  if(r.state==='claimed'&&(r.http_status!==null||r.response_code!==null))return report('invalid');
  if(r.state==='review'&&(r.http_status!==null&&(!Number.isInteger(r.http_status)||r.http_status<100||r.http_status>599)||r.response_code!==null&&(typeof r.response_code!=='string'||!/^\d{7}$/.test(r.response_code))))return report('invalid');
  if(i<rows.length-1&&r.state!=='passed')return report('invalid');
  cases.push(Object.freeze({name,passed:r.state==='passed',state:r.state}));
 }
 const complete=cases.length===5&&cases.every(x=>x.passed);
 if(run.state==='complete')return complete?report('recorded_complete',cases):report('invalid');
 return report('review_required',cases);
}
export async function readEvidence(db){
 try{
  // Single SQLite statement provides a consistent snapshot; LIMIT detects unexpected rows.
  const q=await db.prepare("SELECT (SELECT json_object('slot',slot,'run_id',run_id,'started_ms',started_ms,'state',state) FROM dana_uat_run_v1 WHERE slot=1) AS run_json, (SELECT json_group_array(json_object('seq',seq,'run_id',run_id,'name',name,'reference',reference,'expected',expected,'state',state,'http_status',http_status,'response_code',response_code)) FROM (SELECT * FROM dana_uat_case_v1 ORDER BY seq LIMIT 6)) AS cases_json").first();
  if(!q||typeof q.cases_json!=='string'||q.cases_json.length>10000||q.run_json!==null&&(typeof q.run_json!=='string'||q.run_json.length>1000))return report('unavailable');
  return inspectEvidence(q.run_json===null?null:JSON.parse(q.run_json),JSON.parse(q.cases_json));
 }catch{return report('unavailable');}
}
