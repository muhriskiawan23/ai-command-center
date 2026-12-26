// Per-project instructions, applied to every chat of that project.
const PREFIX='Instruksi proyek dari pengguna (ikuti di chat ini):\n';

export function projectIdFor(conversationId){
  if(/^project-[a-f0-9-]{36}$/.test(conversationId))return conversationId;
  const m=/^pc-([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})-/.exec(conversationId);
  return m?'project-'+m.slice(1).join('-'):null;
}

// A missing table or a read failure must never break chat.
export async function projectInstructionContext(db,userId,conversationId){
  const projectId=projectIdFor(String(conversationId||''));
  if(!projectId)return '';
  try{
    const row=await db.prepare('SELECT content FROM project_instruction WHERE project_id=? AND user_id=?').bind(projectId,userId).first();
    return row?.content?PREFIX+row.content:'';
  }catch{console.error('project_instruction_unavailable');return '';}
}
