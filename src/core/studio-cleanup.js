import {prepareChatSessionWriteFence} from './chat-session-write.js';

// Server-owned scope only. No caller-selected table or SQL identifiers.
export function prepareStudioCleanup(db,userId,conversationId=null){
 if(typeof userId!=='string'||!userId||!(conversationId===null||/^[a-zA-Z0-9-]{8,80}$/.test(conversationId)))throw Error('invalid_studio_cleanup_scope');
 const clause=conversationId===null?"user_id=? AND substr(workspace_id,1,5)='chat:'":"user_id=? AND workspace_id=?";
 const args=conversationId===null?[userId]:[userId,'chat:'+conversationId];
 return [
  db.prepare(`DELETE FROM core_tasks WHERE ${clause} AND EXISTS (SELECT 1 FROM core_studio_cleanup_pending p WHERE p.user_id=core_tasks.user_id AND p.workspace_id=core_tasks.workspace_id AND p.task_id=core_tasks.id)`).bind(...args),
  // Drain tasks first, then reclaim only queued workspaces with no remaining
  // independent artifacts, memory or automation state (including consent history).
  db.prepare(`DELETE FROM core_workspaces WHERE user_id=? AND ${conversationId===null?"substr(id,1,5)='chat:'":"id=?"}
    AND EXISTS (SELECT 1 FROM core_studio_cleanup_pending p WHERE p.user_id=core_workspaces.user_id AND p.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_tasks t WHERE t.user_id=core_workspaces.user_id AND t.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_artifacts a WHERE a.user_id=core_workspaces.user_id AND a.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_chat_workspace_memory_settings m WHERE m.user_id=core_workspaces.user_id AND m.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_automation_schedules s WHERE s.user_id=core_workspaces.user_id AND s.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_automation_consent_receipts r WHERE r.user_id=core_workspaces.user_id AND r.workspace_id=core_workspaces.id)
    AND NOT EXISTS (SELECT 1 FROM core_automation_consent_proposals p WHERE p.user_id=core_workspaces.user_id AND p.workspace_id=core_workspaces.id)`).bind(...args),
  db.prepare(`DELETE FROM core_studio_cleanup_pending WHERE ${clause} AND NOT EXISTS (SELECT 1 FROM core_tasks t WHERE t.user_id=core_studio_cleanup_pending.user_id AND t.workspace_id=core_studio_cleanup_pending.workspace_id AND t.id=core_studio_cleanup_pending.task_id)`).bind(...args),
  db.prepare(`SELECT json(CASE WHEN NOT EXISTS (SELECT 1 FROM core_studio_cleanup_pending WHERE ${clause}) THEN 'null' ELSE 'studio cleanup incomplete' END) AS cleanup_fence`).bind(...args)
 ];
}
export async function deleteConversationWithStudioCleanup(db,{userId,sessionHash,conversationId=null}){
 const fence=()=>prepareChatSessionWriteFence(db,userId,sessionHash);
 const cleanup=prepareStudioCleanup(db,userId,conversationId);
 const deletion=conversationId===null?db.prepare('DELETE FROM conversations WHERE user_id=?').bind(userId):db.prepare('DELETE FROM conversations WHERE user_id=? AND id=?').bind(userId,conversationId);
 const statements=[fence(),deletion,...cleanup,fence()];
 const results=await db.batch(statements);
 if(!Array.isArray(results)||results.length!==statements.length||!results.every(x=>x?.success===true)||!Number.isSafeInteger(results[1]?.meta?.changes)||results[1].meta.changes<0)throw Error('studio_cleanup_write_unconfirmed');
 return results[1];
}
