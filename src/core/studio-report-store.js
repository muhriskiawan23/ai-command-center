// Internal explicit-save candidate, restricted to deterministic saved chat Research.
// No route, provider, remote migration, or raw uploaded document storage.
import {createAutomationSessionWriteBoundary} from './automation-session.js';
import {renderStudioResearchReport} from './studio-research-report.js';
const hash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join('');
const plan=(id,capability,action)=>JSON.stringify([{id,capability,action,dependsOn:[]}]);
const researchPlan=plan('record-evidence','research','research.record_evidence');
const reportPlan=plan('save-report','studio','studio.save_research_report');
const events=(taskId,stepId,runId,ref)=>[
 JSON.stringify({taskId,type:'start',expectedRevision:0,stepId,runId,admissionRef:ref}),
 JSON.stringify({taskId,type:'finish',expectedRevision:1,stepId,runId,receiptRef:ref,outcome:'succeeded'})
];
const sourceSql=`SELECT h.artifact_id,h.digest,p.evidence_json FROM core_chat_research h
 JOIN messages m ON m.id=h.response_id AND m.user_id=h.user_id AND m.conversation_id=h.conversation_id AND m.role='assistant'
 JOIN conversations c ON c.id=m.conversation_id AND c.user_id=m.user_id
 JOIN core_artifacts a ON a.id=h.artifact_id AND a.user_id=h.user_id AND a.workspace_id=h.workspace_id AND a.task_id=h.producer_task_id AND a.kind='research'
 JOIN core_artifact_versions v ON v.user_id=a.user_id AND v.workspace_id=a.workspace_id AND v.artifact_id=a.id AND v.version=1 AND v.producer_task_id=a.task_id AND v.producer_revision=2 AND v.digest=h.digest
 JOIN core_research_evidence p ON p.user_id=v.user_id AND p.workspace_id=v.workspace_id AND p.artifact_id=v.artifact_id AND p.version=v.version
 JOIN core_task_journals j ON j.user_id=h.user_id AND j.workspace_id=h.workspace_id AND j.task_id=h.producer_task_id
 JOIN core_task_events e1 ON e1.user_id=j.user_id AND e1.workspace_id=j.workspace_id AND e1.task_id=j.task_id AND e1.revision=1 AND e1.event_id='start'
 JOIN core_task_events e2 ON e2.user_id=j.user_id AND e2.workspace_id=j.workspace_id AND e2.task_id=j.task_id AND e2.revision=2 AND e2.event_id='finish'
 WHERE h.user_id=? AND h.conversation_id=? AND h.response_id=? AND h.workspace_id=? AND h.producer_task_id=? AND h.studio_task_id=?
 AND j.plan_json=? AND j.revision=2 AND e1.event_json=? AND e2.event_json=?
 AND (SELECT count(*) FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id)=2`;
const reportProof=`SELECT 1 FROM core_studio_reports r JOIN core_artifact_versions v USING(user_id,workspace_id,artifact_id,version)
    JOIN core_artifacts a ON a.id=v.artifact_id AND a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.task_id=v.producer_task_id AND a.kind='document'
    JOIN core_task_journals j ON j.user_id=r.user_id AND j.workspace_id=r.workspace_id AND j.task_id=r.report_task_id AND j.task_id=v.producer_task_id
    JOIN core_tasks t ON t.user_id=j.user_id AND t.workspace_id=j.workspace_id AND t.id=j.task_id AND t.request_id=t.id
    WHERE r.user_id=? AND r.workspace_id=? AND r.report_task_id=? AND r.response_id=? AND r.artifact_id=? AND r.version=1 AND v.producer_revision=2 AND v.digest=?
    AND r.source_artifact_id=? AND r.source_version=1 AND r.source_digest=? AND r.report_text=? AND j.plan_json=? AND j.revision=2
    AND (SELECT count(*) FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id)=2
    AND EXISTS (SELECT 1 FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id AND e.revision=1 AND e.event_id='report-start' AND e.event_json=?)
    AND EXISTS (SELECT 1 FROM core_task_events e WHERE e.user_id=j.user_id AND e.workspace_id=j.workspace_id AND e.task_id=j.task_id AND e.revision=2 AND e.event_id='report-finish' AND e.event_json=?)`;
export function createStudioReportStore(db,{now=()=>Math.floor(Date.now()/1000)}={}){
 const withSession=createAutomationSessionWriteBoundary(db,{now});
 return Object.freeze({async save(request,input,{expectedOwner}={}){
  if(!input||Object.keys(input).length!==2||typeof input.conversationId!=='string'||!/^[a-zA-Z0-9-]{8,80}$/.test(input.conversationId)||!Number.isSafeInteger(input.responseId)||input.responseId<1)throw Error('invalid_report_target');
  const {conversationId,responseId}=input,workspaceId='chat:'+conversationId,producer='chat-research:'+responseId,taskId='chat-report:'+responseId,sourceReceipt='chat-response:'+responseId;
  return withSession(request,async(principal,d)=>{
   if(expectedOwner!==undefined&&principal.subjectId!==expectedOwner)return null;
   const userId=principal.subjectId,p=(sql,...args)=>d.prepare(sql).bind(...args),at=now();
   const args=[userId,conversationId,responseId,workspaceId,producer,'chat-studio:'+responseId,researchPlan,...events(producer,'record-evidence','record:'+responseId,sourceReceipt)];
   const source=await p(sourceSql,...args).first();if(!source)return null;
   const expected='research:'+await hash(JSON.stringify([userId,workspaceId,producer,2,sourceReceipt]));
   if(source.artifact_id!==expected||typeof source.evidence_json!=='string'||source.evidence_json.length>16384||await hash(source.evidence_json)!==source.digest)throw Error('source_integrity_failed');
   const report=renderStudioResearchReport(JSON.parse(source.evidence_json)),bytes=new TextEncoder().encode(report).length;
   if(bytes<1||bytes>16384)throw Error('report_too_large');
   const digest=await hash(report),artifactId='studio-report:'+await hash(JSON.stringify([userId,workspaceId,taskId])),receipt='saved-report:'+artifactId.slice(14);
   const [start,finish]=events(taskId,'save-report','save:'+responseId,receipt),keys=[userId,workspaceId,taskId];
   const guard=(condition,...values)=>p(`SELECT json(CASE WHEN (${condition}) THEN 'null' ELSE 'studio report conflict' END)`,...values);
   const sourceFence=()=>guard(`EXISTS (SELECT 1 FROM (${sourceSql}) AS proof WHERE artifact_id=? AND digest=? AND evidence_json=?)`,...args,source.artifact_id,source.digest,source.evidence_json);
   const final=guard(`EXISTS (${reportProof})`,...keys,responseId,artifactId,digest,source.artifact_id,source.digest,report,reportPlan,start,finish);
   await d.batch([sourceFence(),
    p('INSERT INTO core_tasks(id,user_id,workspace_id,request_id,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING',taskId,userId,workspaceId,taskId,at),
    p('INSERT INTO core_task_journals(user_id,workspace_id,task_id,plan_json,revision) VALUES(?,?,?,?,2) ON CONFLICT(user_id,workspace_id,task_id) DO NOTHING',...keys,reportPlan),
    p("INSERT INTO core_task_events(user_id,workspace_id,task_id,revision,event_id,event_json) VALUES(?,?,?,1,'report-start',?),(?,?,?,2,'report-finish',?) ON CONFLICT(user_id,workspace_id,task_id,revision) DO NOTHING",...keys,start,...keys,finish),
    p("INSERT INTO core_artifacts(id,user_id,workspace_id,task_id,kind,created_at) VALUES(?,?,?,?,'document',?) ON CONFLICT(id) DO NOTHING",artifactId,userId,workspaceId,taskId,at),
    p('INSERT INTO core_artifact_versions(user_id,workspace_id,artifact_id,version,producer_task_id,producer_revision,digest) VALUES(?,?,?,1,?,2,?) ON CONFLICT(user_id,workspace_id,artifact_id,version) DO NOTHING',userId,workspaceId,artifactId,taskId,digest),
    p('INSERT INTO core_studio_reports(user_id,workspace_id,artifact_id,version,report_task_id,response_id,source_artifact_id,source_version,source_digest,report_text) VALUES(?,?,?,1,?,?,?,1,?,?) ON CONFLICT(user_id,workspace_id,artifact_id,version) DO NOTHING',userId,workspaceId,artifactId,taskId,responseId,source.artifact_id,source.digest,report),sourceFence(),final]);
   return Object.freeze({artifactId,version:1,digest,taskId,bytes});
  });
 }});
}

// Read only the exact persisted version, with current source and journal proof.
export async function readSavedStudioReport(db,userId,{conversationId,responseId}){
 const workspaceId='chat:'+conversationId,producer='chat-research:'+responseId,taskId='chat-report:'+responseId,sourceReceipt='chat-response:'+responseId;
 const args=[userId,conversationId,responseId,workspaceId,producer,'chat-studio:'+responseId,researchPlan,...events(producer,'record-evidence','record:'+responseId,sourceReceipt)];
 const source=await db.prepare(sourceSql).bind(...args).first();if(!source)return null;
 const expected='research:'+await hash(JSON.stringify([userId,workspaceId,producer,2,sourceReceipt]));
 if(source.artifact_id!==expected||typeof source.evidence_json!=='string'||source.evidence_json.length>16384||await hash(source.evidence_json)!==source.digest)throw Error('source_integrity_failed');
 const evidence=JSON.parse(source.evidence_json),report=renderStudioResearchReport(evidence),digest=await hash(report);
 const artifactId='studio-report:'+await hash(JSON.stringify([userId,workspaceId,taskId])),receipt='saved-report:'+artifactId.slice(14);
 const [start,finish]=events(taskId,'save-report','save:'+responseId,receipt);
 const verified=await db.prepare(`SELECT 1 AS ok WHERE EXISTS (${reportProof})
 AND EXISTS (SELECT 1 FROM (${sourceSql}) AS proof WHERE artifact_id=? AND digest=? AND evidence_json=?)`)
 .bind(userId,workspaceId,taskId,responseId,artifactId,digest,source.artifact_id,source.digest,report,reportPlan,start,finish,...args,source.artifact_id,source.digest,source.evidence_json).first();
 return verified?.ok===1?evidence:null;
}
