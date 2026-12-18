// QA-only wrapper around the validated scan8 scheduler. Never a production entrypoint.
// No HTTP ingress, no provider bindings. A bounded window stops DB work even if cron cleanup fails.
import worker,{REVIEW_SCHEDULER_CRON} from '../src/core/automation/review-scheduler-worker.js';

const MAX_WINDOW_SECONDS=45*60;
export function parseQaWindow(value,now){
 if(typeof value!=='string'||!/^scan8-qa:[0-9]{10}:[0-9]{10}$/.test(value)||!Number.isSafeInteger(now))return null;
 const [,a,b]=value.split(':'),start=Number(a),end=Number(b);
 if(end<=start||end-start>MAX_WINDOW_SECONDS||now<start||now>=end)return null;
 return {start,end};
}
export function createBoundedScan8Probe({now=()=>Math.floor(Date.now()/1000),scheduler=worker,log=console.log,profile='review-single-scan8-v1'}={}){
 if(!['review-single-scan8-v1','review-single-scan8-lean-experiment','review-single-scan8-batch-experiment'].includes(profile))throw Error('invalid_qa_profile');
 return {
  async fetch(){return new Response(null,{status:404});},
  async scheduled(event,env){
   if(event?.cron!==REVIEW_SCHEDULER_CRON||typeof event.noRetry!=='function')return;
   event.noRetry();
   if(Object.keys(env).sort().join(',')!=='DB,QA_SCAN8_WINDOW')return;
   const window=parseQaWindow(env.QA_SCAN8_WINDOW,now());
   if(!window)return;
   const db=env.DB;
   if(typeof db?.prepare!=='function'||typeof db?.batch!=='function')throw Error('qa_db_unavailable');
   // A synthetic-only database must contain this explicit armed control row.
   // No schema creation or automatic fallback is allowed.
   const marker=await db.prepare("SELECT 1 AS armed FROM hosted_review_scan8_window_control WHERE id=1 AND window_start=? AND window_end=? AND unixepoch()>=? AND unixepoch()<?").bind(window.start,window.end,window.start,window.end).first();
   if(marker?.armed!==1||!parseQaWindow(env.QA_SCAN8_WINDOW,now()))return;
   let pending;
   scheduler.scheduled(event,{DB:db,BOR_REVIEW_SCHEDULER_PROFILE:profile},{waitUntil(p){if(pending!==undefined)throw Error('qa_duplicate_dispatch');pending=p;}});
   if(!pending)throw Error('qa_dispatch_missing');
   const result=await pending;
   if(!result||result.status!=='completed'&&result.status!=='busy')throw Error('qa_result_invalid');
   // Counts only. No user, workspace, task, or consent identifiers in telemetry.
   if(result.status==='completed'){
    const {scanned,created,blocked,replayed,unconfirmed}=result;
    if(![scanned,created,blocked,replayed,unconfirmed].every(x=>Number.isSafeInteger(x)&&x>=0)||scanned>8||created>1)throw Error('qa_result_invalid');
    log('review_scan8_bounded_tick',JSON.stringify({status:'completed',scanned,created,blocked,replayed,unconfirmed,windowStart:window.start,windowEnd:window.end}));
   }else log('review_scan8_bounded_tick',JSON.stringify({status:'busy',windowStart:window.start,windowEnd:window.end}));
  }
 };
}
export default createBoundedScan8Probe();
