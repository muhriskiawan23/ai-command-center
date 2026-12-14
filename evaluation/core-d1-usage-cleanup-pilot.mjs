// Disposable synthetic D1 pilot ONLY; never import from the application Worker.
import {sweepHistoricalUsage} from '../src/core/usage-cleanup.js';
const label='bor-core-cleanup-4b2d50b4';
const cutoff='2000-01-03';
const old='2000-01-01';
const global='provider:openai:backup:text:global:micro-usd';
const pool=global+':pool:user';
const account=n=>pool+':account:'+n.toString(16).padStart(64,'0');
const retained=Object.freeze([global,pool,account(1),account(2),'pilot:marker:1','pilot:marker:2']);
const expected=Object.freeze([...retained,...Array.from({length:130},(_,i)=>'pilot:old:'+i),'pilot:young']);
const requireOk=(value,reason)=>{if(!value)throw Error(reason);};
const metric=n=>Number.isSafeInteger(n)&&n>=0;
const rows=async stmt=>{const result=await stmt.all();requireOk(result?.success===true&&Array.isArray(result.results),'pilot_read_unconfirmed');return result.results;};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// Trusted operator must first verify a new, empty dedicated database and apply
// the fixture. Never point this adapter at an existing staging or production DB.
// No model, fetch, external write or schema mutation is performed by this pilot.
export async function runUsageCleanupPilot(db,{expectedLabel,mode}={}){
 requireOk(expectedLabel===label&&mode==='disposable-synthetic'&&typeof db?.batch==='function','pilot_not_authorized');
 const marker=await rows(db.prepare('SELECT label FROM core_usage_cleanup_pilot_marker LIMIT 2'));
 requireOk(marker.length===1&&marker[0].label===label,'pilot_marker_mismatch');
 const before=await rows(db.prepare('SELECT day,subject,units,updated_at FROM daily_usage ORDER BY subject LIMIT 138'));
 const expectedBefore=expected.map(subject=>({day:subject==='pilot:young'?'2000-01-04':old,subject,units:1,updated_at:1})).sort((a,b)=>a.subject<b.subject?-1:1);
 requireOk(same(before.map(({day,subject,units,updated_at})=>({day,subject,units,updated_at})),expectedBefore),'pilot_fixture_mismatch');
 const cursor=await rows(db.prepare('SELECT singleton,scan_start,scan_end FROM core_usage_cleanup_cursor LIMIT 2'));
 requireOk(cursor.length===1&&cursor[0].singleton===1&&cursor[0].scan_start===null&&cursor[0].scan_end===null,'pilot_cursor_not_fresh');
 // Challenge actual batch atomicity with a known constraint failure after both
 // sweep statements. The fixture marker is unique; re-inserting it must fail.
 // A preflight failure is not an excuse to run a normal sweep.
 let rejected=false;
 try{
  await sweepHistoricalUsage({prepare:sql=>db.prepare(sql),async batch(stmts){
   return db.batch([...stmts,db.prepare('INSERT INTO core_usage_cleanup_pilot_marker VALUES(?)').bind(label)]);
  }},cutoff);
 }catch{rejected=true;}
 requireOk(rejected,'pilot_rollback_challenge_not_rejected');
 const afterFailure=await rows(db.prepare('SELECT day,subject,units,updated_at FROM daily_usage ORDER BY subject LIMIT 138'));
 const cursorAfterFailure=await rows(db.prepare('SELECT singleton,scan_start,scan_end FROM core_usage_cleanup_cursor LIMIT 2'));
 requireOk(same(afterFailure,before)&&same(cursorAfterFailure,cursor),'pilot_rollback_failed');
 const records=[];
 // Capture real D1 metadata without replacing the sweep SQL or batch semantics.
 const measured={prepare:sql=>db.prepare(sql),async batch(stmts){
  requireOk(stmts.length===2,'pilot_statement_budget');
  const result=await db.batch(stmts);
  requireOk(Array.isArray(result)&&result.length===2,'pilot_batch_unconfirmed');
  records.push(result.map(r=>({success:r?.success===true,changes:r?.meta?.changes??null,rowsRead:r?.meta?.rows_read??null,rowsWritten:r?.meta?.rows_written??null,durationMs:r?.meta?.duration??null})));
  return result;
 }};
 const deleted=[];
 // Four steps: two pages, wrap, then rescan the protected remainder.
 for(let i=0;i<4;i++)deleted.push((await sweepHistoricalUsage(measured,cutoff)).deleted);
 const after=await rows(db.prepare('SELECT day,subject,units,updated_at FROM daily_usage ORDER BY subject LIMIT 138'));
 const expectedAfter=expectedBefore.filter(r=>retained.includes(r.subject)||r.subject==='pilot:young');
 requireOk(same(after.map(({day,subject,units,updated_at})=>({day,subject,units,updated_at})),expectedAfter)&&deleted.reduce((a,b)=>a+b,0)===130,'pilot_retention_failed');
 const metaComplete=records.every(batch=>batch.every(r=>r.success&&metric(r.rowsRead)&&metric(r.rowsWritten)&&typeof r.durationMs==='number'&&Number.isFinite(r.durationMs)&&r.durationMs>=0));
 // Local shims may supply synthetic metadata. Only the operator's verified
 // hosted execution can establish actual Cloudflare provenance and limits.
 return Object.freeze({label,status:'synthetic_invariants_passed',deleted,statementCount:17,rollbackChallengePassed:true,metadataComplete:metaComplete,measurements:records,hostedCapacityVerified:false});
}
