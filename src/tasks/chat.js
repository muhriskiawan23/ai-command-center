// Explicit, high-confidence commands from the current user turn only. No LLM
// intent classifier, attachment/history parsing or model-driven mutations.
import { createTaskService, TASK_LIMIT } from './service.js';
export { parseTaskCommand } from '../../public/task-commands.js';
import { prepareChatSessionWriteFence } from '../core/chat-session-write.js';

const STATUS = {
  id: {todo:'Belum dikerjakan',running:'Sedang dikerjakan',review:'Perlu dicek',done:'Selesai',failed:'Gagal',cancelled:'Dibatalkan'},
  en: {todo:'To do',running:'In progress',review:'Needs review',done:'Done',failed:'Failed',cancelled:'Cancelled'}
};
const text = (lang, id, en) => lang === 'id' ? id : en;
const clean = s => s.trim().replace(/\s+/g,' ');
const normalized = s => clean(s).toLowerCase();
const recent = /^(?:tadi|terakhir|ini|itu|hasilnya|the last one|the previous one|it|last|previous)$/i;
const escapeTitle = s => s.replace(/[\\`*_{}\[\]<>#|~!]/g,'\\$&');
const taskLine = (t, l) => escapeTitle(t.title) + ' — ' + STATUS[l][t.status] + ' (ID: ' + t.id + ')';


async function digest(value) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function recentTaskId(db,owner,conversationId) {
  if(!conversationId)return null;
  const row=await db.prepare(`SELECT r.task_id FROM task_chat_requests r JOIN messages m
    ON m.user_id=r.user_id AND m.idempotency_key=r.request_id
    WHERE r.user_id=? AND m.conversation_id=? AND m.role='user' AND r.state='complete'
      AND m.id=(SELECT MAX(id) FROM messages WHERE user_id=m.user_id AND conversation_id=m.conversation_id AND role='user')
    LIMIT 1`).bind(owner,conversationId).first();
  return row?.task_id??null;
}
const response = (value, extra={}) => ({response:value,...extra});
const checkBatch = (results, count) => {
  if(!Array.isArray(results)||results.length!==count||results.some(x=>x?.success!==true)) throw Error('task_write_unconfirmed');
};

export async function executeTaskChat({db,owner,sessionHash,requestId,conversationId,message,command,generate,signal,sessionActive}) {
  const lang=command.language;
  const say=(id,en)=>text(lang,id,en);
  const sess=()=>prepareChatSessionWriteFence(db,owner,sessionHash);
  const active=async()=>{if(!(await sessionActive()))throw Error('task_session_changed');};
  const batch=async(stmts)=>{await active();const out=await db.batch([sess(),...stmts]);checkBatch(out,stmts.length+1);};
  const tasks=createTaskService({db});
  const hash=await digest(JSON.stringify([message,conversationId??null]));
  const lookup=()=>db.prepare('SELECT command_hash,state,response FROM task_chat_requests WHERE user_id=? AND request_id=?').bind(owner,requestId).first();
  const prior=async()=>{
    const row=await lookup();
    if(!row)return null;
    if(row.command_hash!==hash)return response(say('ID permintaan sudah digunakan untuk perintah lain.','This request ID belongs to another command.'),{conflict:true});
    if(row.state!=='complete')return response(say('Pengerjaan sebelumnya belum memiliki hasil pasti. Jangan kirim ulang; periksa daftar tugas atau batalkan tugas.','The earlier run is unconfirmed. Do not resend; check your tasks or cancel it.'),{pending:true});
    return response(row.response,{replayed:true});
  };
  await active();
  const previous=await prior();
  if(previous)return previous;
  const list=await tasks.listSummaries(owner);
  await active();
  if(command.action==='list')return response(list.length?say('Daftar tugas lu:','Your tasks:')+'\n\n'+list.map(t=>'- '+taskLine(t,lang)).join('\n'):say('Belum ada tugas. Gunakan "buat tugas: judul".','No tasks yet. Use "create task: title".'));
  if(command.action==='create' && (command.target.length>160||!command.target))return response(say('Judul tugas maksimal 160 karakter.','Task titles must be at most 160 characters.'));
  if(command.action==='revise' && (!command.note||command.note.length>4000))return response(say('Catatan revisi wajib diisi, maksimal 4.000 karakter.','A revision note is required, at most 4,000 characters.'));
  let task;
  if(command.action==='create'){
    if(list.length>=TASK_LIMIT)return response(say('Batas 200 tugas tercapai.','The 200-task limit has been reached.'));
    task={id:crypto.randomUUID(),title:command.target,status:'todo',revision:1};
  }else{
    let matches=[];
    if(recent.test(command.target)){
      // Only a server-owned saved task command in this exact conversation is
      // an antecedent. Neither client history nor assistant text is authority.
      if(conversationId){
        const id=await recentTaskId(db,owner,conversationId);
        matches=list.filter(t=>t.id===id);
      }
    }else{
      const target=normalized(command.target);
      matches=list.filter(t=>t.id.toLowerCase()===target||normalized(t.title)===target);
      if(!matches.length){
        const fragment=target.replace(/\s+(?:tadi|terakhir)$/i,'');
        // Fuzzy substring matching is deliberately not used for state changes:
        // a partial name may refer to more than one task.
        const candidates=list.filter(t=>normalized(t.title).includes(fragment));
        if(candidates.length===1 && /\s+(?:tadi|terakhir)$/i.test(target) && conversationId && await recentTaskId(db,owner,conversationId)===candidates[0].id) matches=candidates;
        else if(candidates.length)return response(say('Pilih judul lengkap atau ID tugas:','Choose the full task title or ID:')+'\n\n'+candidates.map(t=>'- '+taskLine(t,lang)).join('\n'));
      }
    }
    if(matches.length>1)return response(say('Ada beberapa tugas dengan judul itu. Gunakan ID tugas:','Several tasks have that title. Use a task ID:')+'\n\n'+matches.map(t=>'- '+taskLine(t,lang)).join('\n'));
    if(!matches.length)return response(say('Tugas tidak ditemukan. Ketik "daftar tugas", lalu gunakan judul lengkap atau ID.','Task not found. List your tasks, then use its full title or ID.'));
    task=await tasks.get(owner,matches[0].id);
  }
  const action=command.action;
  const allowed={run:['todo','failed'],revise:['review'],approve:['review'],cancel:['todo','running','review','failed']};
  if(action!=='create'&&!allowed[action]?.includes(task.status))return response(say('Tidak bisa menjalankan perintah ini. Status: ','That command is not available. Status: ')+STATUS[lang][task.status]+'.');
  const running=action==='run'||action==='revise';
  const next=running?'running':action==='approve'?'done':action==='cancel'?'cancelled':'todo';
  const confirmation=say('Tugas: ','Task: ')+escapeTitle(task.title)+'\n\n'+say('Status: ','Status: ')+STATUS[lang][next]+'.';
  const receipt=(state,value)=>db.prepare('INSERT INTO task_chat_requests(user_id,request_id,task_id,command_hash,state,response,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind(owner,requestId,task.id,hash,state,value,Date.now());
  const stateFence=(status,revision)=>db.prepare(`SELECT json(CASE WHEN EXISTS (SELECT 1 FROM user_tasks
    WHERE id=? AND user_id=? AND status=? AND revision=? AND cancelled_at IS NULL) THEN 'null' ELSE 'task state changed' END)`).bind(task.id,owner,status,revision);
  try{
    if(signal?.aborted)throw Error('task_cancelled');
    if(action==='create'){
      await batch([
        db.prepare("SELECT json(CASE WHEN (SELECT count(*) FROM user_tasks WHERE user_id=?) < ? THEN 'null' ELSE 'task limit' END)").bind(owner,TASK_LIMIT),
        db.prepare('INSERT INTO user_tasks(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)').bind(task.id,owner,task.title,Date.now(),Date.now()),
        receipt('complete',confirmation)
      ]);
    }else{
      await batch([
        stateFence(task.status,task.revision),
        db.prepare('UPDATE user_tasks SET status=?,cancelled_at=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=? AND revision=? AND cancelled_at IS NULL').bind(next==='cancelled'?'done':next,next==='cancelled'?Date.now():null,Date.now(),task.id,owner,task.revision),
        ...(action==='cancel'?[db.prepare("UPDATE task_chat_requests SET state='complete',response=? WHERE user_id=? AND task_id=? AND state='running'")
          .bind(say('Tugas dibatalkan; hasil terlambat tidak disimpan.','Task cancelled; late results are not saved.'),owner,task.id)]:[]),
        receipt(running?'running':'complete',running?null:confirmation)
      ]);
    }
  }catch(error){
    await active();
    const replay=await prior();
    if(replay)return replay;
    throw error;
  }
  if(!running)return response(confirmation);
  const runRevision=task.revision+1;
  let generated;
  try{
    if(signal?.aborted)throw Error('task_cancelled');
    await active();
    generated=await generate({title:task.title,description:task.description||'',previousResult:action==='revise'?task.result:null,note:action==='revise'?command.note:null,language:lang});
    if(signal?.aborted)throw Error('task_cancelled');
  }catch{
    generated={ok:false,message:say('AI belum berhasil menyelesaikan tugas. Coba lagi secara manual.','AI did not finish the task. Retry manually.')};
  }
  const good=generated?.ok===true&&typeof generated.result==='string'&&generated.result.trim()&&generated.result.length<=60000;
  const resultStatus=good?'review':'failed';
  const output=good?generated.result:say('Pengerjaan gagal. ','Task failed. ')+(generated?.message||say('Hasil tidak tersedia.','No result is available.'));
  const finalText=say('Tugas: ','Task: ')+escapeTitle(task.title)+'\n\n'+say('Status: ','Status: ')+STATUS[lang][resultStatus]+'\n\n'+output;
  const finishReceipt=value=>db.prepare("UPDATE task_chat_requests SET state='complete',response=? WHERE user_id=? AND request_id=? AND state='running'").bind(value,owner,requestId);
  try{
    await batch([
      stateFence('running',runRevision),
      db.prepare('UPDATE user_tasks SET status=?,result=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=? AND revision=?').bind(resultStatus,good?generated.result:task.result??null,Date.now(),task.id,owner,runRevision),
      finishReceipt(finalText)
    ]);
    return response(finalText);
  }catch(error){
    await active();
    const latest=await tasks.get(owner,task.id).catch(()=>null);
    if(!latest||latest.revision!==runRevision||latest.status!=='running'){
      const replay=await prior();
      if(replay?.replayed)return replay;
      // A cancel/restart/delete won the revision fence. Never publish late text.
      const cancelled=say('Hasil tidak disimpan karena tugas dibatalkan atau berubah.','The result was not saved because the task was cancelled or changed.');
      if(latest)await batch([finishReceipt(cancelled)]);
      return response(cancelled);
    }
    throw error;
  }
}
