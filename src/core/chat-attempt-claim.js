// Candidate-only persistent one-shot admission. No network, receipt, payment,
// raw prompt or session token persistence. Claims do not prove dispatch.
// Retain ambiguous claims; never automatically clear or redispatch.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function claimCoreChatAttempt(db,{userId,requestId,sessionHash}={}){
 if(!db?.prepare||typeof userId!=='string'||!userId||typeof requestId!=='string'||!uuid.test(requestId)||
   typeof sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(sessionHash))return {status:'unavailable'};
 try{
  const row=await db.prepare(`INSERT INTO core_chat_attempt_claims(user_id,request_id,claimed_at)
   SELECT ?,?,unixepoch() WHERE EXISTS (
    SELECT 1 FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>unixepoch()
   )
   ON CONFLICT(user_id,request_id) DO NOTHING RETURNING request_id`)
   .bind(userId,requestId.toLowerCase(),sessionHash,userId).first();
  return {status:row?.request_id===requestId.toLowerCase()?'claimed':'held'};
 }catch{return {status:'unavailable'};}
}

// Read only the local evidence classification, never the answer or prompt.
// Exact legacy keys remain valid; newly normalized keys can also be located.
// An absent local record is NOT proof that a provider was never contacted.
export async function readCoreChatAttemptStatus(db,{userId,requestId}={}){
 if(!db?.prepare||typeof userId!=='string'||!userId||typeof requestId!=='string'||!uuid.test(requestId))throw Error('invalid_attempt_scope');
 const row=await db.prepare(`WITH matched AS (
   SELECT id,conversation_id,user_id FROM messages
   WHERE user_id=?1 AND role='user' AND idempotency_key IN (?2,?3)
   ORDER BY CASE WHEN idempotency_key=?2 THEN 0 ELSE 1 END LIMIT 1
 )
 SELECT CASE
   WHEN EXISTS (SELECT 1 FROM matched u JOIN messages a
     ON a.id=(SELECT MIN(n.id) FROM messages n WHERE n.user_id=u.user_id
       AND n.conversation_id=u.conversation_id AND n.id>u.id)
     WHERE a.role='assistant' AND length(a.content)>0) THEN 'saved'
   WHEN EXISTS (SELECT 1 FROM matched) OR EXISTS (
     SELECT 1 FROM core_chat_attempt_claims WHERE user_id=?1 AND request_id=?3
   ) THEN 'held'
   ELSE 'not_found' END AS status`)
   .bind(userId,requestId,requestId.toLowerCase()).first();
 if(!['saved','held','not_found'].includes(row?.status))throw Error('attempt_status_unavailable');
 return Object.freeze({status:row.status,providerOutcomeVerified:false,executionAuthorized:false});
}
