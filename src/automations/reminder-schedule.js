// Pure scheduling contract for user reminders. No storage, provider, or side effects.
// Timestamps are UTC epoch milliseconds; calendar recurrence uses an IANA zone.
const DAY = 86400000;
const DAYS = ['sun','mon','tue','wed','thu','fri','sat'];
const WEEKDAYS = {minggu:'sun',senin:'mon',selasa:'tue',rabu:'wed',kamis:'thu',jumat:'fri',"jum'at":'fri',sabtu:'sat',sunday:'sun',monday:'mon',tuesday:'tue',wednesday:'wed',thursday:'thu',friday:'fri',saturday:'sat'};
const partsCache = new Map();

function zoneFormatter(zone) {
  if (typeof zone !== 'string' || zone.length > 80 || !/^(UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone)) throw Error('invalid_timezone');
  if (!partsCache.has(zone)) {
    let f;
    try { f = new Intl.DateTimeFormat('en-CA', {timeZone:zone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}); }
    catch { throw Error('invalid_timezone'); }
    if (partsCache.size >= 64) partsCache.clear();
    partsCache.set(zone,f);
  }
  return partsCache.get(zone);
}
function localParts(epoch, zone) {
  const p = Object.fromEntries(zoneFormatter(zone).formatToParts(epoch).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
  return {year:p.year,month:p.month,day:p.day,hour:p.hour,minute:p.minute,second:p.second};
}
function validEpoch(epoch) {
  if (!Number.isSafeInteger(epoch) || epoch < Date.UTC(2000,0,1) || epoch >= Date.UTC(2100,0,1)) throw Error('invalid_clock');
}
function ymdString(p) { return [p.year,String(p.month).padStart(2,'0'),String(p.day).padStart(2,'0')].join('-'); }
function parseDate(date) {
  if (typeof date!=='string' || !/^20\d\d-\d\d-\d\d$/.test(date)) throw Error('invalid_date');
  const [year,month,day]=date.split('-').map(Number), d=new Date(Date.UTC(year,month-1,day));
  if (d.getUTCFullYear()!==year || d.getUTCMonth()!==month-1 || d.getUTCDate()!==day) throw Error('invalid_date');
  return {year,month,day};
}
function shiftDay(p,days) {
  const d=new Date(Date.UTC(p.year,p.month-1,p.day)+days*DAY);
  return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate()};
}
function sameMinute(a,b) { return ['year','month','day','hour','minute'].every(k=>a[k]===b[k]); }

// Round-trip all nearby distinct UTC offsets rather than assuming today's offset.
// Gaps are skipped; repeated local times use the first occurrence only.
function localInstant(day,hour,minute,zone) {
  const local={...day,hour,minute}, nominal=Date.UTC(day.year,day.month-1,day.day,hour,minute);
  const offsets=new Set();
  for(const delta of [-2,-1,0,1,2]) {
    const sample=nominal+delta*DAY, p=localParts(sample,zone);
    offsets.add(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-sample);
  }
  const candidates=[...offsets].map(offset=>nominal-offset).filter(t=>sameMinute(localParts(t,zone),local)).sort((a,b)=>a-b);
  return candidates[0]??null;
}

export function normalizeReminderSchedule(input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('invalid_schedule');
  const {frequency,time,timezone}=input;
  const extra={once:'date',weekly:'weekday',monthly:'dayOfMonth',daily:null};
  if (!Object.hasOwn(extra,frequency)) throw Error('invalid_frequency');
  const key=extra[frequency], allowed=['frequency','time','timezone',...(key?[key]:[])];
  if (Object.keys(input).length!==allowed.length || !allowed.every(k=>Object.hasOwn(input,k))) throw Error('invalid_schedule_fields');
  if (typeof time!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('invalid_time');
  const canonicalZone=zoneFormatter(timezone).resolvedOptions().timeZone;
  if (frequency==='once') parseDate(input.date);
  if (frequency==='weekly'&&!DAYS.includes(input.weekday)) throw Error('invalid_weekday');
  if (frequency==='monthly'&&(!Number.isInteger(input.dayOfMonth)||input.dayOfMonth<1||input.dayOfMonth>31)) throw Error('invalid_monthday');
  return Object.freeze({frequency,time,timezone:canonicalZone,...(key?{[key]:input[key]}:{})});
}

// Strictly after afterMs; missed recurring runs are not replayed in a burst.
// Monthly dates that do not exist are skipped, never silently moved to month-end.
export function nextReminderOccurrence(input,afterMs) {
  const s=normalizeReminderSchedule(input);validEpoch(afterMs);
  const [hour,minute]=s.time.split(':').map(Number);
  if(s.frequency==='once') {
    const due=localInstant(parseDate(s.date),hour,minute,s.timezone);
    return due!==null&&due>afterMs?due:null;
  }
  const start=localParts(afterMs,s.timezone);
  for(let i=0;i<=370;i++) {
    const day=shiftDay(start,i);
    if(day.year>=2100)return null;
    if(s.frequency==='weekly'&&DAYS[new Date(Date.UTC(day.year,day.month-1,day.day)).getUTCDay()]!==s.weekday)continue;
    if(s.frequency==='monthly'&&day.day!==s.dayOfMonth)continue;
    const due=localInstant(day,hour,minute,s.timezone);
    if(due!==null&&due>afterMs)return due;
  }
  return null;
}

const schedules=[
  {re:/\b(?:hari ini|today)\b/i,frequency:'once',offset:0},
  {re:/\b(?:besok|tomorrow)\b/i,frequency:'once',offset:1},
  {re:/\b(?:tanggal|on)\s+(20\d\d-\d\d-\d\d)\b/i,frequency:'once'},
  {re:/\b(?:setiap\s+(?:hari|pagi|siang|sore|malam)|every\s+day|daily)\b/i,frequency:'daily'},
  {re:/\b(?:setiap|every)\s+(?:hari\s+)?(senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,frequency:'weekly'},
  {re:/\b(?:setiap\s+tanggal|every\s+month\s+on)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i,frequency:'monthly'}
];
const clarify=reason=>Object.freeze({kind:'clarify',reason});

// Deliberately accept only direct reminder requests. Model output and ordinary
// conversation must never be inferred as user consent or scheduled automatically.
export function parseReminderCommand(message,{timezone,nowMs}={}) {
  if (typeof message!=='string'||message.length>2000) return null;
  const head=/^(?:tolong\s+)?(?:ingatkan\s+(?:gw|gue|gua|aku|saya)|remind\s+me)\b[\s,:-]*/i.exec(message.trim());
  if(!head)return null;
  const body=message.trim().slice(head[0].length).trim();
  const matches=schedules.flatMap(p=>[...body.matchAll(new RegExp(p.re.source,'gi'))].map(m=>({...p,m})));
  // "setiap hari Senin" is weekly rather than the nested generic daily match.
  const selected=matches.filter(x=>!(x.frequency==='daily'&&matches.some(y=>y.frequency==='weekly'&&y.m.index===x.m.index)));
  if(selected.length!==1)return clarify('schedule_required_or_ambiguous');
  // Bare "setiap minggu" can mean every week, not necessarily Sunday.
  if(/^setiap\s+minggu$/i.test(selected[0].m[0]))return clarify('weekday_required');
  // Explicit timezone words must be resolved before a proposal is created.
  if(/\b(?:WIB|WITA|WIT|UTC|GMT)\b/i.test(body))return clarify('timezone_confirmation_required');
  const clocks=[...body.matchAll(/\b(?:jam|pukul|at)\s+(\d{1,2})(?:[.:](\d{2}))?(?:\s*(am|pm|pagi|siang|sore|malam)\b)?(?![\d.:])/gi)];
  if(clocks.length!==1)return clarify('time_required_or_ambiguous');
  const [clock]=clocks;let h=Number(clock[1]),m=Number(clock[2]??0);
  const dailyPeriod=/^setiap\s+(pagi|siang|sore|malam)$/i.exec(selected[0].m[0])?.[1]?.toLowerCase();
  const explicitPeriod=clock[3]?.toLowerCase();
  if(dailyPeriod&&explicitPeriod&&dailyPeriod!==explicitPeriod)return clarify('time_required_or_ambiguous');
  const period=explicitPeriod??dailyPeriod;
  if(period){
    if(h<1||h>12)return clarify('invalid_time');
    if(['pm','siang','sore','malam'].includes(period))h=h===12?(period==='malam'?0:12):h+12;
    else if(h===12)h=0;
  }
  if(h>23||m>59)return clarify('invalid_time');
  let zone;
  try {zone=zoneFormatter(timezone).resolvedOptions().timeZone;validEpoch(nowMs);} catch(e) {return clarify(e.message);}
  const p=selected[0], draft={frequency:p.frequency,time:[h,m].map(x=>String(x).padStart(2,'0')).join(':'),timezone:zone};
  if(p.frequency==='once') draft.date=p.offset!==undefined?ymdString(shiftDay(localParts(nowMs,zone),p.offset)):p.m[1];
  if(p.frequency==='weekly') draft.weekday=WEEKDAYS[p.m[1].toLowerCase()];
  if(p.frequency==='monthly') draft.dayOfMonth=Number(p.m[1]);
  const spans=[p.m,clock].sort((a,b)=>b.index-a.index);
  let note=body;
  for(const span of spans)note=note.slice(0,span.index)+' '+note.slice(span.index+span[0].length);
  note=note.replace(/\s+/g,' ').trim().replace(/^(?:untuk|to)\s+/i,'').replace(/[\s,;.!?]+$/,'').trim();
  if(!note||note.length>500)return clarify('reminder_text_required');
  try {
    const schedule=normalizeReminderSchedule(draft), nextDue=nextReminderOccurrence(schedule,nowMs);
    if(nextDue===null)return clarify('no_future_occurrence');
    return Object.freeze({kind:'reminder_proposal',note,schedule,nextDue,requiresConfirmation:true});
  } catch(e) {return clarify(e.message);}
}
