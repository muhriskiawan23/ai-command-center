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
   ) AND NOT EXISTS (
    SELECT 1 FROM messages WHERE user_id=? AND idempotency_key=? COLLATE NOCASE
   )
   ON CONFLICT(user_id,request_id) DO NOTHING RETURNING request_id`)
   .bind(userId,requestId.toLowerCase(),sessionHash,userId,userId,requestId.toLowerCase()).first();
  return {status:row?.request_id===requestId.toLowerCase()?'claimed':'held'};
 }catch{return {status:'unavailable'};}
}

// Read only the local evidence classification, never the answer or prompt.
// UUID identity is case-insensitive, including historical keys. Multiple
// historical case variants are ambiguous and must never imply a saved answer.
// An absent local record is NOT proof that a provider was never contacted.
export async function readCoreChatAttemptStatus(db,{userId,requestId}={}){
 if(!db?.prepare||typeof userId!=='string'||!userId||typeof requestId!=='string'||!uuid.test(requestId))throw Error('invalid_attempt_scope');
 const row=await db.prepare(`WITH matched AS (
   SELECT id,conversation_id,user_id,role FROM messages
   WHERE user_id=?1 AND idempotency_key=?2 COLLATE NOCASE
   ORDER BY id LIMIT 2
 )
 SELECT CASE
   WHEN (SELECT COUNT(*) FROM matched)>1 THEN 'held'
   WHEN EXISTS (SELECT 1 FROM matched u JOIN messages a
     ON a.id=(SELECT MIN(n.id) FROM messages n WHERE n.user_id=u.user_id
       AND n.conversation_id=u.conversation_id AND n.id>u.id)
     WHERE u.role='user' AND a.role='assistant' AND length(a.content)>0) THEN 'saved'
   WHEN EXISTS (SELECT 1 FROM matched) OR EXISTS (
     SELECT 1 FROM core_chat_attempt_claims WHERE user_id=?1 AND request_id=?2
   ) THEN 'held'
   ELSE 'not_found' END AS status`)
   .bind(userId,requestId.toLowerCase()).first();
 if(!['saved','held','not_found'].includes(row?.status))throw Error('attempt_status_unavailable');
 return Object.freeze({status:row.status,providerOutcomeVerified:false,executionAuthorized:false});
}
