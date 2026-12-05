// Deterministic export of verified Research coverage, not a generated report,
// copy of source text, or assertion that the underlying sources are true.
const providers=Object.freeze({brave:'Brave',exa:'Exa',tavily:'Tavily'});
const statuses=Object.freeze({sources_available:'Sumber tersedia',partial:'Cakupan sebagian'});
const coverage=Object.freeze({page_read:'Halaman dibaca',provider_excerpt:'Cuplikan penyedia',citation_only:'Referensi sitasi saja'});
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
export function renderStudioResearchReport(evidence){
 if(!exact(evidence,['version','provider','status','sources','excludedCount'])||evidence.version!==1||!Object.hasOwn(providers,evidence.provider)||!Object.hasOwn(statuses,evidence.status)||!Array.isArray(evidence.sources)||!evidence.sources.length||!Number.isSafeInteger(evidence.excludedCount)||evidence.excludedCount<0||evidence.sources.length+evidence.excludedCount>128)throw Error('invalid_report_evidence');
 const seen=new Set(),lines=[];
 for(const s of evidence.sources){
  if(!exact(s,['sourceId','coverage','truncated'])||!Number.isSafeInteger(s.sourceId)||s.sourceId<1||seen.has(s.sourceId)||!Object.hasOwn(coverage,s.coverage)||typeof s.truncated!=='boolean')throw Error('invalid_report_source');
  seen.add(s.sourceId);lines.push('['+s.sourceId+'] '+coverage[s.coverage]+(s.truncated?' (terpotong)':''));
 }
 return ['BOR AI — Studio','Laporan cakupan bukti riset','',
  'Penyedia: '+providers[evidence.provider],'Status: '+statuses[evidence.status],
  'Sumber tercatat: '+lines.length,'Sumber dikecualikan: '+evidence.excludedCount,'',
  ...lines,'','Batas laporan: metadata cakupan dari jawaban riset tersimpan. Bukan salinan isi sumber atau verifikasi kebenaran klaim. Nomor sumber merujuk ke sitasi dalam jawaban asli. Tidak ada pencarian atau inference baru.',''].join('\n');
}
export function studioResearchReportResponse(evidence){
 const body=renderStudioResearchReport(evidence);
 const bytes=new TextEncoder().encode(body);
 if(bytes.length>16384)throw Error('report_too_large');
 return new Response(bytes,{headers:{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':'attachment; filename="bor-ai-research-coverage.txt"','Content-Length':String(bytes.length),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox"}});
}
