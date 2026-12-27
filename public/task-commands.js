// Shared deterministic parser; it grants no authority. Only the authenticated Worker can mutate Tasks.
const clean=s=>s.trim().replace(/\s+/g," ");
export function parseTaskCommand(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (!s || s.length > 4500 || /[\r\n]/.test(s) || /^[\s"'\x60>]/.test(s)) return null;
  if (/^(?:tolong |coba )?(?:tampilkan |lihatkan |lihat )?daftar tugas(?: saya|ku)?[.!]?$/i.test(s)) return {action:'list',language:'id'};
  if (/^(?:please )?(?:show |list )?(?:my )?tasks[.!]?$/i.test(s)) return {action:'list',language:'en'};
  const patterns = [
    ['create','id',/^(?:tolong |coba )?buat(?:kan)? (?:sebuah )?tugas(?:\s*:\s*|\s+untuk\s+|\s+baru\s*:\s*|\s+)(.+)$/i],
    ['create','en',/^(?:please )?(?:create|add) (?:a |new )?task(?:\s*:\s*|\s+(?:for |to )?)(.+)$/i],
    ['revise','id',/^(?:tolong |coba )?revisi tugas\s*:\s*(.+?)\s*\|\s*(.+)$/i],
    ['revise','en',/^(?:please )?revise (?:the )?task\s*:\s*(.+?)\s*\|\s*(.+)$/i],
    ['revise','id',/^(?:tolong |coba )?revisi (?:hasilnya|tugas tadi|tugas terakhir)\s+(.+)$/i],
    ['revise','en',/^(?:please )?revise (?:it|the last task|the result)\s+(.+)$/i],
    ['revise','id',/^(?:tolong |coba )?revisi tugas\s+(.+?)\s*\|\s*(.+)$/i],
    ['revise','id',/^(?:tolong |coba )?revisi tugas\s+(.+?)\s+((?:agar|supaya|menjadi)\s+.+)$/i],
    ['revise','en',/^(?:please )?revise (?:the )?task\s+(.+?)\s*\|\s*(.+)$/i],
    ['revise','en',/^(?:please )?revise (?:the )?task\s+(.+?)\s+(to\s+.+)$/i],
    ['run','id',/^(?:tolong |coba )?kerjakan tugas(?:\s*:\s*|\s+)(.+)$/i],
    ['run','en',/^(?:please )?(?:run|work on) (?:the )?task(?:\s*:\s*|\s+)(.+)$/i],
    ['approve','id',/^(?:tolong |coba )?selesaikan tugas(?:\s*:\s*|\s+)(.+)$/i],
    ['approve','en',/^(?:please )?(?:complete|approve|finish) (?:the )?task(?:\s*:\s*|\s+)(.+)$/i],
    ['cancel','id',/^(?:tolong |coba )?batalkan tugas(?:\s*:\s*|\s+)(.+)$/i],
    ['cancel','en',/^(?:please )?cancel (?:the )?task(?:\s*:\s*|\s+)(.+)$/i],
  ];
  for (const [action,language,pattern] of patterns) {
    const m=s.match(pattern);
    if (!m) continue;
    // Deictic revision is supported only with a server-recorded task in this chat.
    if(action==='revise' && m[2]===undefined) return {action,language,target:'tadi',note:clean(m[1]),implicit:true};
    const target=clean(m[1]);
    if (!target || /^(?:apa|what|how|bagaimana|kenapa|why)\b/i.test(target)) return null;
    return {action,language,target,...(action==='revise'?{note:clean(m[2])}:{})};
  }
  return null;
}

