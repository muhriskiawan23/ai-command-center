// Candidate internal outbox. No HTTP, provider calls, existing reminder writes
// or production schedule registration. All attempt reservations are atomic D1 writes.
import {pushClock,pushOwner} from './push-subscription.js';

export const PUSH_OUTBOX_LIMITS=Object.freeze({enqueue:16,perMinute:4,perDay:100,perOwnerDay:20,
 attempts:3,ttlMs:900000,leaseMs:60000,cleanup:32,retentionMs:172800000});
const L=PUSH_OUTBOX_LIMITS;
const check=(result,max)=>{
 if(result?.success!==true||!Array.isArray(result.results)||result.results.length>max)throw Error('push_outbox_unavailable');
 return result.results;
};
const uuid=()=>crypto.randomUUID();
// Reused in claim and preflight: a row must still represent the exact
// subscription generation and current session, an unread committed event,
// and a device opted in before that event was published.
const joins=`JOIN user_reminder_inbox i ON i.user_id=q.user_id AND i.reminder_id=q.reminder_id AND i.due_at=q.due_at
 JOIN user_push_subscriptions s ON s.id=q.subscription_id AND s.user_id=q.user_id
 JOIN sessions a ON a.token_hash=s.session_hash AND a.user_id=q.user_id`;
const active=`i.read_at IS NULL AND i.delivered_at=q.event_at
 AND s.session_hash=q.session_hash AND s.updated_at=q.subscription_updated_at
 AND s.created_at<q.event_at AND s.updated_at<q.event_at
 AND (s.expires_at IS NULL OR s.expires_at>?) AND a.expires_at>?`;
const activeArgs=at=>[at,Math.floor(at/1000)];
const rowFields='id,user_id,reminder_id,due_at,subscription_id,session_hash,subscription_updated_at,event_at,expires_at,attempts,lease_token';
const outcomes=new Set(['accepted','retry','gone','rejected','unknown','inactive','invalid_subscription']);
export function createPushOutbox(db,{now=Date.now,enabledSince,owner=null}={}){
 if(typeof db?.prepare!=='function')throw Error('push_outbox_unavailable');
 const since=pushClock(enabledSince);
 const scope=owner===null?null:pushOwner(owner),scopeArgs=[scope,scope];
 const t=()=>pushClock(now()),sql=(q,...args)=>db.prepare(q).bind(...args);
 return Object.freeze({
  async enqueue(){
   const at=t();if(since>at)return 0;
   const rows=check(await sql(`INSERT INTO user_push_outbox
     (id,user_id,reminder_id,due_at,subscription_id,session_hash,subscription_updated_at,event_at,
      expires_at,available_at,state,created_at,updated_at)
     SELECT lower(hex(randomblob(16))),i.user_id,i.reminder_id,i.due_at,s.id,s.session_hash,s.updated_at,
       i.delivered_at,i.delivered_at+?,?,'pending',?,?
     FROM user_reminder_inbox i
     JOIN user_push_subscriptions s ON s.user_id=i.user_id
     JOIN sessions a ON a.token_hash=s.session_hash AND a.user_id=i.user_id
     WHERE (? IS NULL OR i.user_id=?) AND i.read_at IS NULL AND i.delivered_at>=? AND i.delivered_at>? AND i.delivered_at<=?
       AND s.created_at<i.delivered_at AND s.updated_at<i.delivered_at
       AND (s.expires_at IS NULL OR s.expires_at>?) AND a.expires_at>?
       AND NOT EXISTS(SELECT 1 FROM user_push_outbox q WHERE q.user_id=i.user_id
         AND q.reminder_id=i.reminder_id AND q.due_at=i.due_at AND q.subscription_id=s.id)
     ORDER BY i.delivered_at,i.user_id,i.reminder_id,i.due_at,s.id LIMIT ?
     ON CONFLICT(user_id,reminder_id,due_at,subscription_id) DO NOTHING RETURNING id`,
     L.ttlMs,at,at,at,...scopeArgs,since,at-L.ttlMs,at,...activeArgs(at),L.enqueue).all(),L.enqueue);
   return rows.length;
  },
  async claim(){
   const at=t();if(since>at)return null;
   const day=Math.floor(at/86400000),minute=Math.floor(at/60000),token=uuid();
   const rows=check(await sql(`UPDATE user_push_outbox SET state='leased',lease_token=?,lease_until=?,
     attempts=attempts+1,last_attempt_at=?,updated_at=? WHERE id=(
       SELECT q.id FROM user_push_outbox q ${joins}
       WHERE (? IS NULL OR q.user_id=?) AND q.state='pending' AND q.available_at<=? AND q.expires_at>? AND q.event_at>=?
         AND q.attempts<? AND ${active}
         AND (SELECT COUNT(*) FROM user_push_attempts WHERE minute_bucket=?)<?
         AND (SELECT COUNT(*) FROM user_push_attempts WHERE day_bucket=?)<?
         AND (SELECT COUNT(*) FROM user_push_attempts WHERE day_bucket=? AND user_id=q.user_id)<?
       ORDER BY q.available_at,q.created_at,q.id LIMIT 1
     ) AND state='pending' RETURNING ${rowFields}`,
     token,at+L.leaseMs,at,at,...scopeArgs,at,at,since,L.attempts,...activeArgs(at),
     minute,L.perMinute,day,L.perDay,day,L.perOwnerDay).all(),1);
   return rows[0]??null;
  },
  async preflight(job){
   const at=t();
   return check(await sql(`SELECT q.id,q.expires_at,s.endpoint_digest,s.id AS subscription_id,
       s.user_id,s.session_hash,s.updated_at,s.provider,s.sealed
     FROM user_push_outbox q ${joins} WHERE (? IS NULL OR q.user_id=?) AND q.id=? AND q.lease_token=?
     AND q.state='leased' AND q.lease_until>? AND q.expires_at>? AND q.event_at>=? AND ${active}`,
     ...scopeArgs,job.id,job.lease_token,at,at,since,...activeArgs(at)).all(),1)[0]??null;
  },
  async settle(job,outcome){
   const at=t();
   if(!outcomes.has(outcome?.kind))throw Error('invalid_push_outcome');
   const kind=outcome.kind;
   let state='dead',reason=kind,available=at;
   if(kind==='accepted')state='accepted';
   else if(kind==='unknown')state='uncertain';
   else if(kind==='inactive')state='cancelled';
   else if(kind==='retry'){
    reason='rate_limited';
    const delay=outcome.retryAfterMs??0;
    if(!Number.isSafeInteger(delay)||delay<0)throw Error('invalid_push_outcome');
    const retryAt=at+Math.max(60000*2**(job.attempts-1),delay);
    if(job.attempts<L.attempts&&Number.isSafeInteger(retryAt)&&retryAt<job.expires_at){
     state='pending';available=retryAt;
    }
   }
   const rows=check(await sql(`UPDATE user_push_outbox SET state=?,last_outcome=?,available_at=?,
     lease_token=NULL,lease_until=NULL,updated_at=? WHERE (? IS NULL OR user_id=?) AND id=? AND state='leased' AND lease_token=?
     RETURNING id`,state,reason,available,at,...scopeArgs,job.id,job.lease_token).all(),1);
   return rows.length===1?state:null;
  },
  async retire(row){
   // Called only for an explicit gone response. Do not delete a refreshed or
   // re-bound subscription, and never erase the separate budget reservation.
   return check(await sql(`DELETE FROM user_push_subscriptions WHERE (? IS NULL OR user_id=?) AND id=? AND user_id=? AND session_hash=?
      AND updated_at=? AND sealed=? RETURNING id`,...scopeArgs,row.subscription_id,row.user_id,row.session_hash,row.updated_at,row.sealed).all(),1).length===1;
  },
  async sweep(){
   const at=t();
   // An expired lease is ambiguous: the worker might have sent before crashing.
   // Never retry it automatically (at-most-one ambiguous attempt, not exactly once).
   const uncertain=check(await sql(`UPDATE user_push_outbox SET state='uncertain',last_outcome='unknown',
     lease_token=NULL,lease_until=NULL,updated_at=? WHERE id IN(
       SELECT id FROM user_push_outbox WHERE (? IS NULL OR user_id=?) AND state='leased' AND lease_until<=? ORDER BY lease_until,id LIMIT ?
     ) RETURNING id`,at,...scopeArgs,at,L.cleanup).all(),L.cleanup).length;
   const cancelled=check(await sql(`UPDATE user_push_outbox SET state='cancelled',last_outcome='inactive',updated_at=?
     WHERE id IN(SELECT q.id FROM user_push_outbox q WHERE (? IS NULL OR q.user_id=?) AND q.state='pending' AND
       (q.expires_at<=? OR q.event_at<? OR NOT EXISTS(
          SELECT 1 FROM user_reminder_inbox i JOIN user_push_subscriptions s ON s.id=q.subscription_id AND s.user_id=q.user_id
          JOIN sessions a ON a.token_hash=s.session_hash AND a.user_id=q.user_id
          WHERE i.user_id=q.user_id AND i.reminder_id=q.reminder_id AND i.due_at=q.due_at AND ${active}))
       ORDER BY q.available_at,q.id LIMIT ?) RETURNING id`,at,...scopeArgs,at,since,...activeArgs(at),L.cleanup).all(),L.cleanup).length;
   const pruned=check(await sql(`DELETE FROM user_push_outbox WHERE id IN(
     SELECT id FROM user_push_outbox WHERE (? IS NULL OR user_id=?) AND state IN ('accepted','dead','cancelled','uncertain')
       AND updated_at<? AND expires_at<=? ORDER BY updated_at,id LIMIT ?) RETURNING id`,
     ...scopeArgs,at-L.retentionMs,at,L.cleanup).all(),L.cleanup).length;
   const attemptsPruned=check(await sql(`DELETE FROM user_push_attempts WHERE token IN(
     SELECT token FROM user_push_attempts WHERE (? IS NULL OR user_id=?) AND attempted_at<? ORDER BY attempted_at,token LIMIT ?) RETURNING token`,
     ...scopeArgs,at-L.retentionMs,L.cleanup).all(),L.cleanup).length;
   return {uncertain,cancelled,pruned,attemptsPruned};
  }
 });
}
