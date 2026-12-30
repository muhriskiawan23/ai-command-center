import {blockedName} from '../../public/file-kinds.js';
import {json,sha256Hex} from '../http.js';
import {prepareChatSessionWriteFence} from './chat-session-write.js';
import {readTaskJournalSummary} from './task-journal-read.js';

const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const projectId=/^project-[a-f0-9-]{36}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const instructionOf=(list,id)=>{const found=list.find(i=>i.id===id);return found?{instructions:found.content}:{};};
const sourcesOf=(list,id)=>{const found=list.filter(s=>s.id===id).map(s=>({sourceId:s.sourceId,name:s.name}));return found.length?{sources:found}:{};};
const chatPrefix=project=>'pc-'+project.slice(8).replaceAll('-','')+'-';
const guard=(db,sql,...args)=>db.prepare("SELECT CASE WHEN ("+sql+") THEN 1 ELSE abs(-9223372036854775808) END AS scope_guard").bind(...args);
const rows=async stmt=>{const r=await stmt.all();if(r?.success!==true||!Array.isArray(r.results))throw Error('workspace_read_unconfirmed');return r.results;};
const unavailable=()=>json({error:'Workspace belum tersedia.'},503);
const missing=()=>json({error:'Workspace atau artefak tidak ditemukan.'},404);
const bad=()=>json({error:'Request tidak valid.'},400);

// Existing D1 ownership, conversation lifecycle and task journals are the
// authority. No new persistence schema, connector write, or external execution.
export async function handleWorkspaceModules(request,env,{getSession,activeSessionHash,readJsonRequest,sameOrigin}){
 const url=new URL(request.url),path=url.pathname;
 if(!['/api/core/workspaces','/api/core/projects','/api/core/projects/chats','/api/core/projects/instructions','/api/core/projects/sources','/api/core/forge/review'].includes(path))return null;
 const method=path==='/api/core/workspaces'?'GET':'POST';
 if(request.method!==method)return json({error:'Metode tidak didukung.'},405,{Allow:method});
 if(url.search)return bad();
 if(method==='POST'&&!sameOrigin(request))return json({error:'Origin tidak valid.'},403);
 if(env.BOR_CORE_JOURNAL_READ_ENABLED!=='true'||env.BOR_CORE_TASKS_READ_ENABLED!=='true')return missing();
 try{
  const user=await getSession(request,env);if(!user)return json({error:'Masuk terlebih dahulu.'},401);
  const db=env.DB,owner=user.id,hash=await activeSessionHash(request,env,owner);
  if(!hash)return json({error:'Sesi berakhir.'},401);
  const live=async()=>await activeSessionHash(request,env,owner)===hash;
  const rate=await env.CHAT_LIMITER?.limit({key:'workspace-modules:'+owner});
  if(rate?.success!==true)return json({error:'Coba lagi nanti.'},rate?.success===false?429:503);
  if(path==='/api/core/workspaces'){
   const workspaces=await rows(db.prepare(`SELECT w.id,w.title,w.created_at,c.id AS conversationId,
    COALESCE(c.title,w.title) AS displayTitle,
    (SELECT count(*) FROM core_tasks t WHERE t.user_id=w.user_id AND t.workspace_id=w.id) AS taskCount
    FROM core_workspaces w LEFT JOIN conversations c ON c.user_id=w.user_id AND w.id='chat:'||c.id
    WHERE w.user_id=? AND (w.id NOT LIKE 'chat:%' OR c.id IS NOT NULL)
    ORDER BY w.created_at DESC,w.id DESC LIMIT 101`).bind(owner));
   // A project is a named, persisted conversation; it survives a derived
   // workspace being pruned by the existing research cleanup.
   const projects=await rows(db.prepare("SELECT id AS conversationId,title,created_at FROM conversations WHERE user_id=? AND id LIKE 'project-%' ORDER BY created_at DESC,id DESC LIMIT 101").bind(owner));
   // A chat belongs to a project through its id: pc-<project hex>-<chat hex>.
   const chats=await rows(db.prepare("SELECT c.id AS conversationId,c.title,(SELECT substr(m.content,1,90) FROM messages m WHERE m.conversation_id=c.id AND m.user_id=c.user_id ORDER BY m.id DESC LIMIT 1) AS snippet FROM conversations c WHERE c.user_id=? AND c.id LIKE 'pc-%' ORDER BY c.updated_at DESC,c.id DESC LIMIT 300").bind(owner));
   let instructions=[];
   try{instructions=await rows(db.prepare('SELECT project_id AS id,content FROM project_instruction WHERE user_id=? LIMIT 100').bind(owner));}
   catch{console.error('project_instruction_unavailable');}
   let sources=[];
   try{sources=await rows(db.prepare('SELECT source_id AS sourceId,project_id AS id,name FROM project_source WHERE user_id=? ORDER BY created_at,source_id LIMIT 500').bind(owner));}
   catch{console.error('project_source_unavailable');}
   const forgeRows=await rows(db.prepare(`SELECT t.id,t.workspace_id AS workspaceId FROM core_tasks t JOIN core_task_journals j
    ON j.user_id=t.user_id AND j.workspace_id=t.workspace_id AND j.task_id=t.id
    WHERE t.user_id=? AND EXISTS(SELECT 1 FROM json_each(j.plan_json) p WHERE json_extract(p.value,'$.capability')='forge')
    ORDER BY t.created_at DESC,t.id DESC LIMIT 21`).bind(owner));
   const reviews=[];
   for(const row of forgeRows.slice(0,20)){
    const summary=await readTaskJournalSummary(db,{userId:owner,workspaceId:row.workspaceId,taskId:row.id});
    if(summary)reviews.push({workspaceId:row.workspaceId,...summary});
   }
   // The staging patch schema is deliberately not applied by this route.
   let reviewIntake=false,artifacts=[];
   try{
    await db.prepare('SELECT artifact_id FROM core_forge_reviewed_patches LIMIT 0').all();
    artifacts=await rows(db.prepare(`SELECT v.workspace_id AS workspaceId,v.artifact_id AS artifactId,v.version,v.digest
     FROM core_artifact_versions v JOIN core_artifacts a ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id
     WHERE v.user_id=? AND a.kind='code' AND NOT EXISTS(SELECT 1 FROM core_forge_reviewed_patches p WHERE p.user_id=v.user_id AND p.workspace_id=v.workspace_id AND p.artifact_id=v.artifact_id AND p.artifact_version=v.version)
     ORDER BY a.created_at DESC,v.version DESC LIMIT 50`).bind(owner));
    reviewIntake=true;
   }catch{/* A missing optional staging schema cannot masquerade as publication support. */}
   if(!await live())return json({error:'Sesi berakhir.'},401);
   return json({version:1,workspaces:workspaces.slice(0,100).map(w=>({id:w.id,title:w.displayTitle,conversationId:w.conversationId??null,taskCount:w.taskCount})),
    projects:projects.slice(0,100).filter(p=>projectId.test(p.conversationId)).map(p=>({...instructionOf(instructions,p.conversationId),...sourcesOf(sources,p.conversationId),conversationId:p.conversationId,title:p.title,chats:chats.filter(c=>c.conversationId.startsWith(chatPrefix(p.conversationId))).map(c=>({conversationId:c.conversationId,title:c.title,snippet:c.snippet??''}))})),
    reviews,artifacts,reviewIntake,truncated:workspaces.length>100||projects.length>100||forgeRows.length>20});
  }
  const parsed=await readJsonRequest(request,path==='/api/core/projects'?4096:190000);
  if(parsed.error)return parsed.error;
  const x=parsed.body;
  if(!x||typeof x!=='object'||Array.isArray(x))return bad();
  const at=Math.floor(Date.now()/1000),fence=()=>prepareChatSessionWriteFence(db,owner,hash);
  const addConversation=(conversationId,title)=>db.prepare('INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').bind(conversationId,owner,title,at,at);
  if(path==='/api/core/projects'){
   if(Object.keys(x).length!==2||typeof x.title!=='string'||!x.title.trim()||x.title.trim().length>72||typeof x.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x.requestId))return bad();
   const title=x.title.trim(),conversationId='project-'+x.requestId,workspaceId='chat:'+conversationId;
   const result=await db.batch([fence(),
    addConversation(conversationId,title),
    db.prepare('INSERT INTO core_workspaces(id,user_id,title,created_at) VALUES(?,?,?,?)').bind(workspaceId,owner,title,at),fence()]);
   if(result?.length!==4||!result.every(r=>r.success===true)||result[1].meta?.changes!==1||result[2].meta?.changes!==1)throw Error('project_unconfirmed');
   return json({version:1,conversationId,workspaceId,title},201);
  }
  if(path==='/api/core/projects/chats'){
   if(Object.keys(x).length!==2||typeof x.projectId!=='string'||!projectId.test(x.projectId)||typeof x.requestId!=='string'||!uuid.test(x.requestId))return bad();
   if(!await db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').bind(x.projectId,owner).first())return missing();
   const conversationId=chatPrefix(x.projectId)+x.requestId.replaceAll('-','');
   const result=await db.batch([fence(),
    addConversation(conversationId,'Chat baru'),fence()]);
   if(result?.length!==3||!result.every(r=>r.success===true)||result[1].meta?.changes!==1)throw Error('project_chat_unconfirmed');
   return json({version:1,conversationId},201);
  }
  if(path==='/api/core/projects/instructions'){
   if(Object.keys(x).length!==2||typeof x.projectId!=='string'||!projectId.test(x.projectId)||typeof x.content!=='string'||x.content.length>2000)return bad();
   if(!await db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').bind(x.projectId,owner).first())return missing();
   const content=x.content.trim();
   const write=content
    ?db.prepare('INSERT INTO project_instruction(project_id,user_id,content,updated_at) VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET content=excluded.content,updated_at=excluded.updated_at WHERE user_id=excluded.user_id').bind(x.projectId,owner,content,at)
    :db.prepare('DELETE FROM project_instruction WHERE project_id=? AND user_id=?').bind(x.projectId,owner);
   const result=await db.batch([fence(),write,fence()]);
   if(result?.length!==3||!result.every(r=>r.success===true))throw Error('project_instruction_unconfirmed');
   return json({version:1},200);
  }
  if(path==='/api/core/projects/sources'){
   // {projectId,name,content} adds a file's text; {projectId,sourceId} removes it.
   const keys=Object.keys(x).length,remove=keys===2&&typeof x.sourceId==='string'&&uuid.test(x.sourceId);
   const add=keys===3&&typeof x.name==='string'&&x.name.trim()&&x.name.length<=120&&!blockedName(x.name)&&typeof x.content==='string'&&x.content.trim()&&x.content.length<=10000;
   if(typeof x.projectId!=='string'||!projectId.test(x.projectId)||(!remove&&!add))return bad();
   if(!await db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').bind(x.projectId,owner).first())return missing();
   const sourceId=remove?x.sourceId:crypto.randomUUID();
   const write=remove
    ?db.prepare('DELETE FROM project_source WHERE source_id=? AND project_id=? AND user_id=?').bind(sourceId,x.projectId,owner)
    :db.prepare('INSERT INTO project_source(source_id,project_id,user_id,name,content,created_at) SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM project_source WHERE project_id=? AND user_id=?)<5').bind(sourceId,x.projectId,owner,x.name.trim(),x.content,at,x.projectId,owner);
   const result=await db.batch([fence(),write,fence()]);
   if(result?.length!==3||!result.every(r=>r.success===true))throw Error('project_source_unconfirmed');
   if(add&&result[1].meta?.changes!==1)return json({error:'limit'},409);
   return json({version:1,sourceId},add?201:200);
  }
  // Review intake accepts only bytes matching a pre-existing owned code
  // artifact and successful producer journal. It records awaiting approval,
  // never consumes approval, calls GitHub or dispatches a side effect.
  if(Object.keys(x).length!==6||![x.workspaceId,x.artifactId].every(id)||!Number.isInteger(x.version)||x.version<1||x.version>512||
   typeof x.baseSha!=='string'||!/^[a-f0-9]{40}$/.test(x.baseSha)||typeof x.patch!=='string'||x.confirmed!==true)return bad();
  const bytes=new TextEncoder().encode(x.patch);if(!bytes.length||bytes.length>180000)return bad();
  const digest=await sha256Hex(x.patch);
  const artifact=await db.prepare(`SELECT v.producer_task_id,v.producer_revision FROM core_artifact_versions v JOIN core_artifacts a
   ON a.user_id=v.user_id AND a.workspace_id=v.workspace_id AND a.id=v.artifact_id AND a.task_id=v.producer_task_id AND a.kind='code'
   WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=?`).bind(owner,x.workspaceId,x.artifactId,x.version,digest).first();
  if(!artifact)return missing();
  const scope={userId:owner,workspaceId:x.workspaceId,taskId:artifact.producer_task_id};
  const producer=await readTaskJournalSummary(db,scope);
  if(!producer||producer.status!=='succeeded'||producer.revision!==artifact.producer_revision)return missing();
  const taskId='forge:'+crypto.randomUUID(),stepId='draft';
  const plan=JSON.stringify([{id:stepId,capability:'forge',action:'forge.pull_request',dependsOn:[]}]);
  const event=JSON.stringify({taskId,expectedRevision:0,type:'wait_for_approval',stepId});
  const result=await db.batch([fence(),
   guard(db,`EXISTS(SELECT 1 FROM core_artifact_versions v JOIN core_task_journals j ON j.user_id=v.user_id AND j.workspace_id=v.workspace_id AND j.task_id=v.producer_task_id
    JOIN core_task_events e ON e.user_id=v.user_id AND e.workspace_id=v.workspace_id AND e.task_id=v.producer_task_id AND e.revision=v.producer_revision
    WHERE v.user_id=? AND v.workspace_id=? AND v.artifact_id=? AND v.version=? AND v.digest=? AND j.revision=v.producer_revision AND json_extract(e.event_json,'$.type')='finish' AND json_extract(e.event_json,'$.outcome')='succeeded')`,owner,x.workspaceId,x.artifactId,x.version,digest),
   db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').bind(taskId,owner,x.workspaceId,taskId,at),
   db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').bind(owner,x.workspaceId,taskId,plan,1),
   db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').bind(owner,x.workspaceId,taskId,1,crypto.randomUUID(),event),
   db.prepare('INSERT INTO core_forge_reviewed_patches VALUES(?,?,?,?,?,?,?,?,?,?)').bind(owner,x.workspaceId,taskId,stepId,1,x.artifactId,x.version,digest,x.baseSha,bytes.buffer),
   fence()]);
  if(result?.length!==7||!result.every(r=>r.success===true)||result.slice(2,6).some(r=>r.meta?.changes!==1))throw Error('forge_review_unconfirmed');
  return json({version:1,taskId,workspaceId:x.workspaceId,status:'awaiting_approval',externalExecution:false},201);
 }catch{return unavailable();}
}
