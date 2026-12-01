// A narrow deterministic accounting method, not a general answer generator.
// Only explicitly requested equivalent-unit calculations use this route.
const stages = ["opening", "received", "completed", "closing"];
const components = ["materials", "labor", "overhead"];
const labels = {
  id: {transferred:"Transfer masuk",materials:"BBL / Bahan",labor:"TKL / Tenaga kerja",overhead:"BOP / Overhead"},
  en: {transferred:"Transferred in",materials:"Materials",labor:"Labor",overhead:"Overhead"}
};
export function equivalentUnitsIntent(question) {
  const q = String(question || "");
  return /\b(?:unit ekuivalen|unit ekivalen|equivalent units?)\b/i.test(q) &&
    /\bFIFO\b/i.test(q) && /\b(?:rata[- ]rata tertimbang|weighted average)\b/i.test(q);
}
export function equivalentUnitsOnly(question) {
  // Avoid replacing a longer request for costs, journal entries or other reports.
  return equivalentUnitsIntent(question) &&
    !/\b(?:biaya|costs?|harga pokok|jurnal|journal|laporan|reports?|alokasi|allocation|departemen pertama|first department|departemen 1)\b/i.test(question) &&
    !/[\n;?].*\b(?:hitung|calculate|jelaskan|explain|buat|prepare)\b/i.test(question);
}
const keys = new Set([...stages.map(s=>s+"_units"), "transferred_in",
  ...components.flatMap(c=>["opening_"+c+"_pct","closing_"+c+"_pct"])]);
function parseCount(raw) {
  const s = raw.trim();
  if (!/^(?:\d{1,10}|\d{1,3}(?:\.\d{3}){1,3}|\d{1,3}(?:,\d{3}){1,3})$/.test(s)) return null;
  const n=BigInt(s.replace(/[.,]/g,""));
  return n<=1000000000n?n:null;
}
function parsePct(raw) {
  const m=/^(\d{1,3})(?:[.,](\d{1,2}))?%?$/.exec(raw.trim());
  if (!m) return null;
  const n=BigInt(m[1])*100n+BigInt((m[2]||"").padEnd(2,"0"));
  return n<=10000n?n:null;
}
// Strict, explicitly labeled fields only, never infer absent completion percentages
// from cost rows, nearby numbers, unit balance or other dimensions.
export function extractEquivalentUnitFacts(observation) {
  const facts={};
  const seen=new Set(), conflicts=new Set();
  for (const line of String(observation||"").slice(0,4500).split(/\r?\n/)) {
    const m=/^\s*(?:[-*]\s+)?([a-z_]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!m||!keys.has(m[1])) continue;
    const k=m[1], raw=m[2];
    const v=k==="transferred_in" ? (raw==="yes"||raw==="no"?raw:null) :
      k.endsWith("_units") ? parseCount(raw) : parsePct(raw);
    if(seen.has(k)&&facts[k]!==v) conflicts.add(k);
    else if(!seen.has(k)) facts[k]=v;
    seen.add(k);
  }
  for(const k of conflicts) facts[k]=null;
  return facts;
}
function decimal(scaled) {
  const base=scaled/10000n, rest=scaled%10000n;
  return rest===0n?String(base):String(base)+"."+String(rest).padStart(4,"0").replace(/0+$/,"");
}
export function calculateEquivalentUnits(facts) {
  const {opening_units:o,received_units:r,completed_units:c,closing_units:e}=facts;
  const values=[o,r,c,e];
  if(values.some(x=>typeof x!=="bigint"||x<0n||x>1000000000n)) return {status:"missing-flow"};
  if(o+r!==c+e||c<o) return {status:"inconsistent-flow"};
  const rows=[];
  if(facts.transferred_in==="yes") rows.push({key:"transferred",wa:String(c+e),fifo:String(r)});
  for(const key of components){
    const start=facts["opening_"+key+"_pct"], end=facts["closing_"+key+"_pct"];
    const valid=x=>typeof x==="bigint"&&x>=0n&&x<=10000n;
    rows.push({key,wa:valid(end)?decimal(c*10000n+e*end):null,
      fifo:valid(end)&&valid(start)?decimal(o*(10000n-start)+(c-o)*10000n+e*end):null});
  }
  return {status:(facts.transferred_in==="yes"||facts.transferred_in==="no")&&rows.every(x=>x.wa!==null&&x.fifo!==null)?"complete":"partial",flow:{opening:String(o),received:String(r),completed:String(c),closing:String(e)},rows};
}
export function renderEquivalentUnits(result,language="id"){
  const id=language==="id";
  if(!result.flow) return null;
  const dict=id?labels.id:labels.en;
  const missing=id?"Data belum terbaca":"Input not verified";
  const lines=[
    id?"**Perhitungan unit ekuivalen berdasarkan data yang terbaca dari gambar**":"**Equivalent units calculated from observed image data**",
    id?"Biaya transfer yang belum diketahui tidak menghalangi penghitungan unit ekuivalen. Biaya diperlukan untuk biaya per unit dan alokasi biaya, bukan jumlah unit ekuivalen.":"Unknown transferred-in costs do not prevent equivalent-unit calculations. Costs are needed for unit costs and cost allocation, not physical equivalent units.",
    id?"Arus unit: ":"Unit flow: ",
    result.flow.opening+" + "+result.flow.received+" = "+result.flow.completed+" + "+result.flow.closing,
    "| "+(id?"Komponen":"Component")+" | "+(id?"Rata-rata tertimbang":"Weighted average")+" | FIFO |\n|---|---:|---:|",
    ...result.rows.map(x=>"| "+dict[x.key]+" | "+(x.wa??missing)+" | "+(x.fifo??missing)+" |"),
    id?"Rumus rata-rata tertimbang = unit selesai + unit akhir × persentase akhir. Rumus FIFO = unit awal × (100% − persentase awal) + unit dimulai dan selesai + unit akhir × persentase akhir.":"Weighted average = completed units + ending units × ending completion. FIFO = opening units × (100% − opening completion) + units started and completed + ending units × ending completion.",
    ...(result.rows.some(x=>x.key==="transferred")?[id?"Transfer masuk dihitung 100% karena sumber menunjukkan unit yang diterima dari departemen sebelumnya.":"Transferred-in work is 100% complete because the source identifies units received from a prior department."]:[]),
    ...(result.status==="partial"?[id?"Sebagian persentase atau status transfer belum dapat dikonfirmasi dari observasi gambar; nilai yang belum tersedia tidak ditebak.":"Some completion percentages or transfer status could not be verified from the image observation; missing values have not been guessed."]:[])
  ];
  return lines.join("\n\n").replace(/\n\n(?=\|)/g,"\n");
}
export function equivalentUnitsExtractionHint(question){
  if(!equivalentUnitsIntent(question)) return "";
  return "For equivalent-unit calculations, copy physical unit counts and each completion percentage separately from monetary costs. In addition to ordinary transcription, provide separate lines with these exact labels and one visible value each: opening_units, received_units, completed_units, closing_units, opening_materials_pct, opening_labor_pct, opening_overhead_pct, closing_materials_pct, closing_labor_pct, closing_overhead_pct, transferred_in. Use label: value, plain integer counts and printed percentages; transferred_in: yes only if the source explicitly identifies units received from a prior department; no only if explicitly first department; otherwise [unclear]. For absent, ambiguous, contradictory or unreadable fields use [unclear]. Do not derive missing percentages or counts. Do not confuse costs with units or completion percentages.";
}
