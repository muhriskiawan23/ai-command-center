// Request-scoped D1 read ports for the Core Dispatcher. This module is not
// an HTTP handler, a write adapter, or permission to dispatch a provider.
// The Worker supplies its existing trusted getSession / activeChatSessionHash
// equivalents, bound to the actual HTTP request, never to client JSON.
import {decodeTaskJournalRead,prepareAuthorizedTaskJournalRead} from "./task-journal-read.js";

const id=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const hash=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);

export function createCoreD1ReadPorts({db,httpRequest,resolveSession,resolveSessionHash}={}){
 if(typeof db?.prepare!=="function"||!(httpRequest instanceof Request)||
    typeof resolveSession!=="function"||typeof resolveSessionHash!=="function")
   throw new TypeError("core_d1_read_ports_unconfigured");
 const sessions=new WeakMap();
 async function sessionActive(subjectId,sessionHash){
   const row=await db.prepare(`SELECT 1 AS allowed FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.user_id=? AND s.token_hash=? AND s.expires_at>unixepoch()`).bind(subjectId,sessionHash).first();
   return row?.allowed===1;
 }
 async function authenticate(){
   const user=await resolveSession(httpRequest);
   if(!id(user?.id))return null;
   const subjectId=user.id,sessionHash=await resolveSessionHash(httpRequest,subjectId);
   if(!hash(sessionHash)||!await sessionActive(subjectId,sessionHash))return null;
   const principal=Object.freeze({kind:"user",subjectId});
   sessions.set(principal,sessionHash);
   return principal;
 }
 async function authorizeWorkspace({principal,workspaceId}={}){
   const sessionHash=sessions.get(principal);
   if(!sessionHash||!id(workspaceId))return false;
   const row=await db.prepare(`SELECT 1 AS allowed FROM core_workspaces w
     JOIN sessions s ON s.user_id=w.user_id JOIN users u ON u.id=s.user_id
     WHERE w.user_id=? AND w.id=? AND s.token_hash=? AND s.expires_at>unixepoch()`)
     .bind(principal.subjectId,workspaceId,sessionHash).first();
   return row?.allowed===1;
 }
 async function loadTask({principal,workspaceId,taskId}={}){
   const sessionHash=sessions.get(principal);
   if(!sessionHash||!id(workspaceId)||!id(taskId))return null;
   const result=await prepareAuthorizedTaskJournalRead(db,{userId:principal.subjectId,workspaceId,taskId},sessionHash).all();
   // The SELECT already fences the workspace, task, user and exact session
   // in the same snapshot as the journal. Recheck session/workspace before
   // returning it; future mutations must still enforce their own atomic fence.
   if(!await authorizeWorkspace({principal,workspaceId}))return null;
   return decodeTaskJournalRead(result,taskId);
 }
 // Server-only composition accessor; never serialize a principal session hash.
 return Object.freeze({authenticate,authorizeWorkspace,loadTask,sessionHashFor:principal=>sessions.get(principal)??null});
}
