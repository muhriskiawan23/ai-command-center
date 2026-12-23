// Shared Studio text coverage. Metadata describes the supplied extract, not
// the original file, and cannot authorize storage, inference or artifact use.
export function boundedTextCoverage(input,maxChars){
 if(typeof input?.content!=='string'||!Number.isSafeInteger(maxChars)||maxChars<1||maxChars>32000)throw new TypeError('invalid_document_coverage');
 const text=input.content.slice(0,maxChars);
 return Object.freeze({text,chars:text.length,truncated:input.truncated===true||input.content.length>text.length});
}
export function pdfTextCoverage(input,maxChars=32000){
 const coverage=boundedTextCoverage(input,maxChars);
 // A clipped last line might look like a complete heading with a different
 // page number. Never derive page metadata from that uncertain suffix.
 const complete=coverage.truncated&&!coverage.text.endsWith('\n')?coverage.text.slice(0,coverage.text.lastIndexOf('\n')+1):coverage.text;
 const pages=Object.freeze([...new Set([...complete.matchAll(/^#{1,4}[ \t]*Page[ \t]+([0-9]+)[ \t]*\r?$/gim)].map(m=>Number(m[1])).filter(n=>Number.isSafeInteger(n)&&n>0))].sort((a,b)=>a-b));
 return Object.freeze({...coverage,pages,pageCount:pages.length?pages.at(-1):null});
}
export function validateExtractPageCitations(response,document,maxChars=32000){
 const documents=Array.isArray(document)?document:[document];
 const sources=documents.filter(item=>typeof item?.content==='string'&&item.content);
 if(typeof response!=='string'||!sources.length)return response;
 const pages=new Set(sources.flatMap(item=>pdfTextCoverage(item,maxChars).pages));
 let removed=false;
 const validated=response.replace(/\[PDF\s+p\.?\s*(\d+)\]/gi,(citation,page)=>{
  if(pages.has(Number(page)))return citation;
  removed=true;return '';
 });
 return removed?validated.trim()+'\n\nCatatan: rujukan halaman yang tidak ditemukan dalam hasil ekstraksi PDF dihapus.':validated;
}
