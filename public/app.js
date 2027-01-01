"use strict";
/*
 * BOR AI — web client (vanilla JS, tanpa build step).
 *
 * Bagian: 1) helper  2) state aplikasi  3) Google Sign-In  4) router + History API
 *         5) drawer (mobile)  6) chat  7) boot
 *
 * Aturan navigasi Back (prioritas): (1) tutup dialog teratas — belum ada dialog kustom,
 * (2) tutup drawer, (3) rute in-app sebelumnya, (4) perilaku browser biasa.
 * Catatan: browser tidak memberi akses ke tombol Back native Android; yang tersedia hanya
 * History API, dan itulah yang dipakai di sini.
 */
const API="";
const $=id=>document.getElementById(id);

/* ---------- 1. Helper (fungsi markdown/render pesan dipertahankan dari versi sebelumnya) ---------- */
function id(){return Date.now().toString(36)+Math.random().toString(36).slice(2,8)}
function toast(message){const el=$("toast");el.textContent=message;el.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.hidden=true,2200)}
function escapeHTML(s){return String(s).replace(/[&<>\"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function markdown(input) {
  return globalThis.BORMarkdown ? globalThis.BORMarkdown.render(input) : "<p>" + escapeHTML(input || "") + "</p>";
}


  // Every code block in an answer can be saved as a new file; originals are never touched.
  function addCodeDownloads(container){
    for(const pre of container.querySelectorAll("pre")){
      const code=pre.textContent,name=(pre.dataset.file||"file.txt").split(/[\\/]/).pop().replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(-100)||"file.txt";
      const button=document.createElement("button");button.type="button";button.className="message-action";button.textContent="Unduh "+name;
      button.addEventListener("click",()=>{
        const url=URL.createObjectURL(new Blob([code+"\n"],{type:"application/octet-stream"})),link=document.createElement("a");
        link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
      });
      pre.after(button);
    }
  }
  // Compact response toolbar: vector icons, native accessible names and tooltips.
  const responseActionIcons={
    copy:'<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    markdown:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M6 15V9l3 3 3-3v6m5-6v6m-2-2 2 2 2-2"/>',
    text:'<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10zM13 3v7h7M8 13h8m-8 4h8"/>',
    print:'<path d="M7 8V3h10v5M7 17H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="7" rx="1"/><path d="M17 11h1"/>',
    checklist:'<path d="m3 6 2 2 4-4m3 2h9M3 12l2 2 4-4m3 2h9m-18 6 2 2 4-4m3 2h9"/>',
    regenerate:'<path d="M20 7a8 8 0 0 0-14-2L3 8m0-5v5h5m-4 9a8 8 0 0 0 14 2l3-3m0 5v-5h-5"/>',
    edit:'<path d="m15 5 4 4M4 20l4-1 12-12a2.8 2.8 0 0 0-4-4L4 15z"/>',
    helpful:'<path d="M7 10v11H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3zm0 0 4-7c2 0 3 1 3 3v4h5a2 2 0 0 1 2 2l-2 7a2 2 0 0 1-2 2H7"/>',
    unhelpful:'<path d="M7 14V3H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3zm0 0 4 7c2 0 3-1 3-3v-4h5a2 2 0 0 0 2-2l-2-7a2 2 0 0 0-2-2H7"/>'
  };
  function setResponseActionIcon(button,name,label){
    button.classList.add("response-icon-action");
    button.setAttribute("aria-label",label);button.title=label;
    button.innerHTML='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+responseActionIcons[name]+'</svg>';
  }
  function appendMessage(role,content,scroll=true,controls={}) {
    const row=document.createElement("article");row.className="message "+role;
    const avatar=document.createElement("div");avatar.className="avatar";avatar.textContent=role==="assistant"?"✳":"";
    const body=document.createElement("div");body.className="message-body";
    const fileMessage=role==="user"?unpackAttachmentMessage(content):{text:content,attachments:[]};
    const visibleContent=fileMessage.text;
    if(fileMessage.attachments.length){row.classList.add("message-with-file");fileMessage.attachments.forEach((file,index)=>body.append(buildSentFileCard(file,controls.previewUrls?.[index]||controls.previewUrl)));}
    const rendered=document.createElement("div");rendered.className="message-text";rendered.innerHTML=markdown(visibleContent);body.append(rendered);
    // A cut-off answer holds a cut-off file, so it gets no download button.
    if(role==="assistant"&&!/^\s*\*\*(?:Partial answer|Jawaban belum lengkap|Respuesta parcial|Réponse partielle|Teilantwort|Resposta parcial|回答は途中|부분 답변|回答尚不完整|إجابة جزئية)/.test(visibleContent))addCodeDownloads(rendered);
    const actions=document.createElement("div");actions.className="message-actions";
    const copyBtn=document.createElement("button");copyBtn.type="button";copyBtn.className="message-action";setResponseActionIcon(copyBtn,"copy","Salin");copyBtn.addEventListener("click",()=>copyText(visibleContent));
    const markdownBtn=document.createElement("button");markdownBtn.type="button";markdownBtn.className="message-action";setResponseActionIcon(markdownBtn,"markdown","Unduh Markdown");markdownBtn.addEventListener("click",()=>downloadMarkdown(visibleContent,role));
    const plainBtn=document.createElement("button");plainBtn.type="button";plainBtn.className="message-action";setResponseActionIcon(plainBtn,"text","Unduh teks");plainBtn.addEventListener("click",()=>downloadText(visibleContent,role));const printBtn=document.createElement("button");printBtn.type="button";printBtn.className="message-action print-message";setResponseActionIcon(printBtn,"print","PDF / Cetak");printBtn.addEventListener("click",()=>printMessage(visibleContent,role));actions.append(copyBtn,markdownBtn,plainBtn,printBtn);
    if(role==="assistant"){
      const readBtn=document.createElement("button");readBtn.type="button";readBtn.className="message-action creative-voice-read";readBtn.setAttribute("aria-label","Bacakan");readBtn.title="Bacakan";readBtn.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9H3M16 9a4 4 0 0 1 0 6M19 5a9 9 0 0 1 0 14"/></svg>';
      readBtn.addEventListener("click",()=>window.BORCreativeVoice?.read(rendered.innerText,readBtn));actions.append(readBtn);
      const checklistBtn=document.createElement("button");checklistBtn.type="button";checklistBtn.className="message-action checklist-action";setResponseActionIcon(checklistBtn,"checklist","Checklist");
      checklistBtn.addEventListener("click",()=>showChecklistExport(content,actions));actions.append(checklistBtn);
    }
    if(controls.edit&&!fileMessage.attachments.length){const editBtn=document.createElement("button");editBtn.type="button";editBtn.className="message-action edit-message";setResponseActionIcon(editBtn,"edit","Edit & kirim");editBtn.addEventListener("click",()=>replaceLastTurn("edit",visibleContent));actions.append(editBtn)}
    if(controls.regenerate){const regenBtn=document.createElement("button");regenBtn.type="button";regenBtn.className="message-action regenerate-message";setResponseActionIcon(regenBtn,"regenerate","Buat ulang");regenBtn.addEventListener("click",()=>replaceLastTurn("regenerate",content));actions.append(regenBtn)}
    if(role==="assistant"&&state===AppState.AUTH&&controls.researchEvidenceAvailable===true&&controls.responseId&&controls.conversationId){
      const studio=document.createElement("button");
      studio.type="button";studio.className="message-action";studio.textContent="Bukti di Studio";
      studio.addEventListener("click",()=>openStudioEvidence(controls.conversationId,controls.responseId));
      actions.append(studio);
    }
    body.append(actions);
    if(role==="assistant"&&state===AppState.AUTH&&controls.responseId&&controls.conversationId){
      const feedback=document.createElement("div");feedback.className="answer-feedback";
      const label=document.createElement("span");label.className="feedback-label";label.textContent="Apakah jawaban ini membantu?";
      const helpful=document.createElement("button");helpful.type="button";helpful.className="feedback-vote";setResponseActionIcon(helpful,"helpful","Jawaban membantu");helpful.setAttribute("aria-label","Jawaban membantu");helpful.title="Membantu";
      const unhelpful=document.createElement("button");unhelpful.type="button";unhelpful.className="feedback-vote";setResponseActionIcon(unhelpful,"unhelpful","Jawaban tidak membantu");unhelpful.setAttribute("aria-label","Jawaban tidak membantu");unhelpful.title="Tidak membantu";
      const status=document.createElement("span");status.className="feedback-status";status.setAttribute("role","status");
      const panel=document.createElement("div");panel.className="feedback-panel";panel.hidden=true;
      const reason=document.createElement("textarea");reason.maxLength=500;reason.rows=2;reason.placeholder="Apa yang perlu diperbaiki? (opsional)";reason.setAttribute("aria-label","Alasan feedback opsional");
      const send=document.createElement("button");send.type="button";send.className="feedback-submit";send.textContent="Kirim feedback";
      const existing=controls.feedback||null;
      if(existing){helpful.setAttribute("aria-pressed",String(existing.rating==="helpful"));unhelpful.setAttribute("aria-pressed",String(existing.rating==="not_helpful"));status.textContent="Feedback tersimpan";if(existing.rating==="not_helpful"){panel.hidden=false;reason.value=existing.reason||"";send.textContent="Perbarui feedback"}}
      const submitFeedback=async(rating,reasonText="")=>{
        helpful.disabled=true;unhelpful.disabled=true;send.disabled=true;status.textContent="Mengirim…";
        try{
          const saved=await postJson("/api/feedback",{conversationId:controls.conversationId,responseId:controls.responseId,rating,reason:reasonText});
          helpful.setAttribute("aria-pressed",String(saved.rating==="helpful"));unhelpful.setAttribute("aria-pressed",String(saved.rating==="not_helpful"));
          status.textContent="Feedback tersimpan";panel.hidden=saved.rating!=="not_helpful";
        }catch(error){status.textContent=error.message||"Feedback gagal disimpan."}
        finally{helpful.disabled=false;unhelpful.disabled=false;send.disabled=false}
      };
      helpful.addEventListener("click",()=>submitFeedback("helpful"));
      unhelpful.addEventListener("click",()=>{panel.hidden=false;reason.focus()});
      send.addEventListener("click",()=>submitFeedback("not_helpful",reason.value.trim()));
      panel.append(reason,send);feedback.append(label,helpful,unhelpful,status,panel);body.append(feedback);
    }
    row.append(avatar,body);messagesEl.append(row);if(scroll)jumpChatBottom();else updateJumpButton();
  }
function setChatStatus(message){const status=$("chatStatus");if(status)status.textContent=window.BORLocale?.translate(message)||message;}
function showTyping(){setChatStatus("Preparing response…");clearDraftQueue();draftStats={paintFrames:0,bufferDrains:0,maxBatchChars:0,finalTailChars:0};draftFollow=true;const row=document.createElement("article");row.className="message assistant";row.id="typing";row.innerHTML='<div class="avatar">✳</div><div class="message-body"><span class="typing"><span aria-hidden="true"></span><span class="typing-label">Preparing response…</span></span></div>' ;messagesEl.append(row);jumpChatBottom()}
const LIVE_TOOL_LABELS = Object.freeze({
  web_search:["search","Menelusuri web","Searching the web"],
  read_links:["link","Memeriksa tautan","Reading links"],
  image_vision:["image","Menganalisis gambar","Analyzing image"],
  github:["git-branch","Memanggil alat GitHub","Calling GitHub tools"],
  calculator:["chart","Menghitung","Calculating"],
  equivalent_unit_calculator:["chart","Menghitung unit ekuivalen","Calculating equivalent units"],
  answer_review:["shield-check","Memeriksa jawaban","Reviewing answer"],
  compose:["write","Menyusun jawaban","Preparing answer"]
});
let draftFrame=0,draftQueue="",draftNode=null,draftFollow=true,lastChatTop=0;
let draftStats=null;
function nearChatBottom(){return conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight<100;}
function jumpChatBottom(){conversation.scrollTo({top:conversation.scrollHeight,behavior:"instant"});lastChatTop=conversation.scrollTop;updateJumpButton();}
function reconcileChatScroll(){
  const top=conversation.scrollTop;
  if(top<lastChatTop-1)draftFollow=false;
  else if(top>lastChatTop+1&&nearChatBottom())draftFollow=true;
  lastChatTop=top;
}
function followIncomingText(){reconcileChatScroll();return draftFollow&&nearChatBottom();}
function updateJumpButton(){const button=$("jumpToLatest");if(button)button.hidden=messagesEl.hidden||nearChatBottom();}
function clearDraftQueue(){if(draftFrame)cancelAnimationFrame(draftFrame);draftFrame=0;draftQueue="";draftNode=null;}
// Coalesce server-approved deltas once per display frame. The network, not a
// synthetic typing clock, controls cadence. Never defer the canonical result.
function paintDraft(){
  draftFrame=0;
  if(!draftNode?.isConnected){clearDraftQueue();return;}
  if(!draftQueue)return;
  const follow=followIncomingText();
  const batch=draftQueue;draftQueue="";
  draftNode.appendData(batch);
  if(draftStats){draftStats.paintFrames++;draftStats.bufferDrains++;draftStats.maxBatchChars=Math.max(draftStats.maxBatchChars,batch.length);}
  if(follow)jumpChatBottom();else updateJumpButton();
}
function enqueueDraft(text){
  draftQueue+=text;
  if(!draftFrame)draftFrame=requestAnimationFrame(paintDraft);
}
function pendingDraftText(){
  return draftNode?.isConnected?draftNode.data+draftQueue:"";
}
function recordFinalDraft(response){
  const received=pendingDraftText();
  if(draftStats&&received&&response.startsWith(received))draftStats.finalTailChars=response.length-received.length;
}
function updateChatDraft(event){
  const body=$("typing")?.querySelector(".message-body");if(!body)return;
  let draft=body.querySelector(".live-answer-draft");
  if(event.type==="draft_reset"){setChatStatus("Preparing response…");clearDraftQueue();draft?.remove();const indicator=body.querySelector(".typing");if(indicator)indicator.hidden=false;return;}
  if(event.type!=="draft_delta"||typeof event.text!=="string"||!event.text)return;
  if(!draft){setChatStatus("Response started");draft=document.createElement("div");draft.className="message-text live-answer-draft";draft.style.whiteSpace="pre-wrap";draft.setAttribute("aria-label","Response preview");body.append(draft);}
  if(draft.textContent.length+draftQueue.length+event.text.length>160000)return;
  if(!draftNode||draftNode.parentNode!==draft){clearDraftQueue();draftNode=document.createTextNode("");draft.append(draftNode);}
  enqueueDraft(event.text);
  const indicator=body.querySelector(".typing");if(indicator)indicator.hidden=true;
}
function updateLiveActivity(event){
  if(event?.type==="draft_delta"||event?.type==="draft_reset"){updateChatDraft(event);return;}
  if(!event||!Object.hasOwn(LIVE_TOOL_LABELS,event.tool)||!["running","completed","partial","unavailable"].includes(event.status))return;
  const body=$("typing")?.querySelector(".message-body");if(!body)return;
  let list=body.querySelector(".live-tool-activity");
  if(!list){list=document.createElement("div");list.className="live-tool-activity";list.setAttribute("role","log");list.setAttribute("aria-live","polite");body.append(list);}
  const [icon,idLabel,enLabel]=LIVE_TOOL_LABELS[event.tool];
  const provider=event.tool==="web_search"&&["OpenAI","Google","Tavily","Brave","Exa"].includes(event.provider)?event.provider:"";
  const indonesian=window.BORLocale?.current==="id";
  let row=Array.from(list.children).reverse().find(el=>el.dataset.tool===event.tool&&el.dataset.status==="running"&&(!provider||!el.dataset.provider||el.dataset.provider===provider));
  if(!row){if(list.children.length>=24)list.firstElementChild.remove();row=document.createElement("div");row.className="live-tool-row";row.dataset.tool=event.tool;const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("class","ui-icon");svg.setAttribute("aria-hidden","true");const use=document.createElementNS("http://www.w3.org/2000/svg","use");use.setAttribute("href","/workspace-icons.svg#"+icon);svg.append(use);const label=document.createElement("span");row.append(svg,label);list.append(row);}
  if(provider)row.dataset.provider=provider;
  row.dataset.status=event.status;
  const suffix=event.status==="running"?"…":event.status==="unavailable"?(indonesian?" · Tidak tersedia":" · Unavailable"):event.status==="partial"?(indonesian?" · Sebagian":" · Partial"):(indonesian?" · Selesai":" · Completed");
  row.lastElementChild.textContent=(indonesian?idLabel:enLabel)+(row.dataset.provider?" ("+row.dataset.provider+")":"")+suffix;
  if(followIncomingText())jumpChatBottom();else updateJumpButton();
}
function renderWorkflow(steps){const items=$("workflowItems");items.replaceChildren();if(!Array.isArray(steps)||!steps.length){$("workflow").hidden=true;return}$("workflow").hidden=false;for(const step of steps){const block=document.createElement("div");block.className="workflow-step";const label=document.createElement("strong");label.textContent=step.agent||"Langkah";const status=document.createElement("span");status.textContent=step.status||"completed";status.className="workflow-status";block.append(label,status);const output=document.createElement("pre");output.textContent=step.output||"";block.append(output);items.append(block)}}
/* Textarea tumbuh mengikuti isi (scrollHeight) sampai max-height dari CSS, lalu berhenti dan scroll di dalam. */
function resizePrompt(){
  const viewportHeight=Math.min(window.innerHeight,window.visualViewport?.height||window.innerHeight);
  promptEl.style.height="auto";
  const max=Math.max(32, Math.min(220,viewportHeight*(viewportHeight<=500?0.3:0.4),viewportHeight<=500?156:220));
  const needed=promptEl.scrollHeight;
  promptEl.style.height=Math.min(needed,max)+"px";
  promptEl.style.overflowY=needed>max?"auto":"hidden";
}
async function health(){try{const r=await fetch(API+"/api/health");if(!r.ok)throw Error();const d=await r.json();$("healthDot").className="dot "+(d.ok?"ok":"bad");$("healthText").textContent=d.ok?"Layanan aktif":"Layanan tidak aktif";$("healthDot").title=d.ok?"Layanan aktif":"Layanan gagal";}catch{const dot=$("healthDot");dot.className="dot bad";dot.title="Layanan tidak dapat dicek";$("healthText").textContent="Status tidak siap";}}

const CHAT_TIMEOUT_MS=150000; /* alur multi-agent bisa beberapa panggilan model berurutan; lewat ini dianggap macet */
let activeChatController=null;
let pendingRetryRequest=null;
let routingImageRequest=false;
async function api(path,opts={}){
  const {timeoutMs,onSearch,...fetchOpts}=opts;let res,data=null,status,timer,timedOut=false;
  const externalSignal=fetchOpts.signal;
  const ctrl=timeoutMs?new AbortController():null;
  if(ctrl){fetchOpts.signal=externalSignal?AbortSignal.any([externalSignal,ctrl.signal]):ctrl.signal;timer=setTimeout(()=>{timedOut=true;ctrl.abort()},timeoutMs)}
  try{
    res=await fetch(API+path,{credentials:"same-origin",...fetchOpts});
    status=res.status;
    if(onSearch&&res.headers.get("Content-Type")?.startsWith("application/x-ndjson")){
      const result=await readChatProgress(res.body,onSearch);
      ({status,data}=result);
    }else{try{data=await res.json()}catch(error){if(fetchOpts.signal?.aborted)throw error;}}
  }
  catch(error){
    if(externalSignal?.aborted)throw Object.assign(new Error("Generasi dihentikan."),{name:"AbortError",cancelled:true,status:0});
    throw Object.assign(new Error(timedOut?"Server terlalu lama merespons (lebih dari "+Math.round(timeoutMs/1000)+" detik). Coba lagi.":error.streamInterrupted?"Aliran jawaban terputus sebelum hasil akhir diterima.":"Tidak dapat terhubung ke server. Periksa koneksi Anda."),{status:0,streamInterrupted:Boolean(error.streamInterrupted)});
  }finally{clearTimeout(timer)}
  if(status<200||status>=300){
    const err=new Error((data&&data.error)||"HTTP "+status);err.status=status;err.code=data&&data.code;err.data=data;
    if(status===401&&state===AppState.AUTH)expireSession();
    throw err;
  }
  return data||{};
}
async function readChatProgress(body,onSearch){
  const reader=body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer="";
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)throw Object.assign(new Error("Incomplete chat response"),{streamInterrupted:true});
      buffer+=value;
      let end;
      while((end=buffer.indexOf("\n"))>=0){
        if(end>2_000_000)throw new Error("Chat event too large");
        const event=JSON.parse(buffer.slice(0,end));
        buffer=buffer.slice(end+1);
        if(event.type==="result")return event;
        if(event.type==="searching")onSearch({tool:"web_search",status:"running",provider:event.provider});
        if(event.type==="activity")onSearch(event);
        if(event.type==="draft_delta"&&typeof event.text==="string"&&event.text.length<=160000)onSearch(event);
        if(event.type==="draft_reset")onSearch(event);
      }
      if(buffer.length>2_000_000)throw new Error("Chat event too large");
    }
  }catch(error){throw Object.assign(new Error("Chat stream interrupted"),{streamInterrupted:true});}
  finally{reader.cancel().catch(()=>{});reader.releaseLock();}
}
const postJson=(path,body,timeoutMs,signal,vision=false,onSearch)=>api(path,{method:"POST",headers:{"Content-Type":"application/json",...(vision?{"X-BOR-Vision":"1"}:{}),...(body?.attachments?.length?{"X-BOR-Attachments":"1"}:{}),...(onSearch?{"X-BOR-Chat-Progress":"1","X-BOR-Activity-Progress":"1"}:{})},body:JSON.stringify(body),timeoutMs,signal,onSearch});
function copyText(value){
  const text=String(value||"").trim();
  if(!text){toast("Tidak ada konten untuk disalin.");return;}
  navigator.clipboard?.writeText(text).then(()=>toast("Konten tersalin."),()=>toast("Clipboard tidak tersedia."));
}
function downloadText(value, role="assistant"){
  const text=String(value||"").trim();
  if(!text){toast("Tidak ada konten untuk diunduh.");return;}
  const blob=new Blob([text],{type:"text/plain;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;a.download=(role==="assistant"?"bor-ai-response":"bor-ai-message")+".txt";a.click();
  URL.revokeObjectURL(url);
  toast("Teks berhasil diunduh.");
}
function downloadMarkdown(value, role="assistant"){
  const text=String(value||"").trim();
  if(!text){toast("Tidak ada konten untuk diunduh.");return;}
  const blob=new Blob([text],{type:"text/markdown;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  a.href=url;a.download=(role==="assistant"?"bor-ai-response":"bor-ai-message")+".md";a.click();
  URL.revokeObjectURL(url);
  toast("Markdown berhasil diunduh.");
}
function openPrintDocument(title, sections) {
  const popup=window.open("", "_blank");
  const safeTitle=escapeHTML(String(title||"Dokumen BOR AI").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,100)||"Dokumen BOR AI");
  const body=sections.map(section=>'<section class="print-section"><h2>'+escapeHTML(section.heading)+'</h2><div class="print-content">'+markdown(section.content)+'</div></section>').join("");
  const html='<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+safeTitle+'</title><style>*{box-sizing:border-box}body{margin:0;padding:32px;color:#171717;background:#fff;font:14px/1.65 Arial,Helvetica,sans-serif}.print-header{padding-bottom:18px;margin-bottom:24px;border-bottom:2px solid #222}.print-brand{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#555;font-weight:700}.print-header h1{font-size:24px;line-height:1.25;margin:8px 0}.print-meta{font-size:11px;color:#666}.print-section{margin:0 0 26px;break-inside:avoid}.print-section h2{font-size:16px;margin:0 0 9px;padding-bottom:5px;border-bottom:1px solid #ddd}.print-content{overflow-wrap:anywhere}.print-content h1,.print-content h2,.print-content h3{line-height:1.3;margin:16px 0 7px}.print-content p{margin:7px 0}.print-content ul,.print-content ol{padding-left:22px}.print-content blockquote{margin:10px 0;padding:7px 12px;border-left:3px solid #aaa;color:#444}.print-content pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:10px;background:#f2f2f2;border:1px solid #ddd;border-radius:5px}.print-content code{font-family:Consolas,monospace}.print-footer{margin-top:32px;padding-top:10px;border-top:1px solid #ddd;font-size:10px;color:#666}@page{size:auto;margin:16mm}@media print{body{padding:0}.print-section{break-inside:auto}.print-content pre,.print-content blockquote{break-inside:avoid}}@media screen{body{max-width:850px;margin:24px auto;padding:28px;box-shadow:0 2px 18px #0002}.print-hint{display:block;margin-top:12px;color:#666;font-size:11px}}@media print{.print-hint{display:none}}</style></head><body><header class="print-header"><div class="print-brand">BOR AI</div><h1>'+safeTitle+'</h1><div class="print-meta">Dibuat '+escapeHTML(new Date().toLocaleString())+'</div></header>'+body+'<footer class="print-footer">Dokumen dibuat secara lokal oleh BOR AI. Periksa kembali informasi penting sebelum dibagikan.</footer><div class="print-hint">Gunakan opsi printer tujuan “Save as PDF” untuk menyimpan dokumen sebagai PDF.</div></body></html>';
  try{popup.document.open();popup.document.write(html);popup.document.close();popup.focus();setTimeout(()=>{try{popup.print()}catch{}},350);return true;}
  catch{popup.close();toast("Dokumen tidak dapat disiapkan untuk dicetak.");return false;}
}
function printMessage(content, role="assistant") {
  if(!String(content||"").trim()){toast("Tidak ada konten untuk dicetak.");return;}
  openPrintDocument(role==="assistant"?"Jawaban BOR AI":"Pesan pengguna BOR AI",[{heading:role==="assistant"?"Jawaban BOR AI":"Pesan pengguna",content:String(content)}]);
}
function printConversation() {
  if(busy||loadingChat)return;
  const chat=conversations.find(item=>item.id===activeId);
  if(!chat||!Array.isArray(chat.messages)||!chat.messages.length){toast("Belum ada pesan untuk dicetak.");return;}
  const title=String(chat.title||"Percakapan BOR AI").replace(/[\x00-\x1f\x7f]/g," ").replace(/\s+/g," ").trim().slice(0,72)||"Percakapan BOR AI";
  const sections=chat.messages.filter(message=>message&&["user","assistant"].includes(message.role)&&typeof message.content==="string").map(message=>({heading:message.role==="user"?"Pengguna":"BOR AI",content:message.content}));
  if(chat.truncated)sections.unshift({heading:"Catatan kelengkapan",content:"Percakapan melebihi batas tampilan 500 pesan. Dokumen ini hanya memuat 500 pesan terakhir yang tersedia."});
  openPrintDocument(title,sections);
}
function showChecklistExport(content, actions) {
  const result=window.BORChecklist?.convertToChecklist(content);
  if(!result?.ok){toast("Tidak ditemukan item daftar untuk dijadikan checklist.");return;}
  const existing=actions.querySelector(".checklist-export");
  if(existing){existing.remove();return;}
  const panel=document.createElement("div");panel.className="checklist-export";
  const preview=document.createElement("pre");preview.className="checklist-preview";preview.textContent=result.markdown;
  const controls=document.createElement("div");controls.className="checklist-export-actions";
  const copy=document.createElement("button");copy.type="button";copy.className="message-action";copy.textContent="Salin checklist";copy.addEventListener("click",()=>copyText(result.markdown));
  const download=document.createElement("button");download.type="button";download.className="message-action";download.textContent="Unduh .md";download.addEventListener("click",()=>{
    const blob=new Blob([result.markdown],{type:"text/markdown;charset=utf-8"});
    const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="bor-ai-checklist.md";a.click();URL.revokeObjectURL(url);toast("Checklist berhasil diunduh.");
  });
  controls.append(copy,download);panel.append(preview,controls);actions.append(panel);
}
function exportConversationFile(){
  if(busy||loadingChat)return;
  const chat=conversations.find(item=>item.id===activeId);
  if(!chat||!Array.isArray(chat.messages)||!chat.messages.length){toast("Belum ada pesan untuk diekspor.");return;}
  const title=String(chat.title||"Percakapan BOR AI").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,72)||"Percakapan BOR AI";
  const lines=["BOR AI — Ekspor Percakapan","Judul: "+title,"Diekspor: "+new Date().toLocaleString(),"","CATATAN PRIVASI: Ekspor ini dapat berisi informasi pribadi atau sensitif. Simpan dengan aman dan bagikan hanya jika Anda memang menghendakinya."];
  if(chat.truncated)lines.push("CATATAN KELENGKAPAN: Percakapan ini melebihi batas tampilan 500 pesan. File ini hanya berisi 500 pesan terakhir yang tersedia.");
  lines.push("","=".repeat(64));
  for(const message of chat.messages){
    if(!message||!["user","assistant"].includes(message.role)||typeof message.content!=="string")continue;
    lines.push("",message.role==="user"?"PENGGUNA":"BOR AI","-".repeat(32),message.content);
  }
  const blob=new Blob([lines.join("\n")],{type:"text/plain;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");
  const safeName=title.toLocaleLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,48)||"percakapan";
  a.href=url;a.download="bor-ai-"+safeName+".txt";a.click();
  URL.revokeObjectURL(url);
  toast("Percakapan berhasil diekspor.");
}

/* ---------- 2. State aplikasi ---------- */
const AppState={INIT:"initializing",UNAUTH:"unauthenticated",GUEST:"guest",AUTH:"authenticated",EXPIRED:"session-expired",ERROR:"error"};
const promptEl=$("prompt"),messagesEl=$("messages"),welcomeEl=$("welcome"),conversation=$("conversation");
conversation.addEventListener("scroll",()=>{reconcileChatScroll();updateJumpButton();},{passive:true});
conversation.addEventListener("wheel",e=>{if(e.deltaY<0)draftFollow=false;},{passive:true});
let chatTouchY=null;
conversation.addEventListener("touchstart",e=>{chatTouchY=e.touches[0]?.clientY??null;},{passive:true});
conversation.addEventListener("touchmove",e=>{const y=e.touches[0]?.clientY;if(chatTouchY!==null&&typeof y==="number"&&y>chatTouchY+2)draftFollow=false;chatTouchY=y??null;},{passive:true});
$("jumpToLatest")?.addEventListener("click",()=>{draftFollow=true;jumpChatBottom();});
if(typeof ResizeObserver!=="undefined"){const scrollObserver=new ResizeObserver(()=>updateJumpButton());scrollObserver.observe(conversation);scrollObserver.observe(messagesEl);}
const sidebar=$("sidebar"),backdrop=$("backdrop"),menuBtn=$("menuBtn"),workspace=$("workspace");
let state=AppState.INIT,conversations=[],activeId=null,busy=false,currentUser=null,historyQuery="",archivedView=false,activePdf=null,activeCsv=null,activeAttachments=[],attachmentPending=null,attachmentSequence=0,attachmentThumbnailUrl=null,sentImageUrls=[];
let historyCursor=null,historyHasMore=false,historyLoadingMore=false,historyRequestSeq=0;
const historyMetadataPending=new Map();
/* Shared Tasks: session-bound user task management and read-only Core history. */
let workspaceModulesEnabled=false,workspaceModuleMode=null,workspaceModuleSeq=0,workspaceArtifacts=[];
let coreTasksEpoch=0,coreTasksLoadSeq=0,coreTasksEnabled=false,userTasksEnabled=false,coreAutomationsEnabled=false,workspaceMemoryEnabled=false;
let userRemindersEnabled=false;
let coreTasksLoading=false;
const taskPanel=window.BORUserTasks.create({doc:document,request:(path,opts)=>fetch(API+path,opts),
  expire:()=>expireSession(),translate:s=>window.BORLocale?.translate(s)||s,
  updateRefresh:()=>updateCoreTasksRefresh(),confirmDelete:s=>window.confirm(s)});
function updateCoreTasksRefresh(){$("coreTasksRefresh").disabled=coreTasksLoading||!taskPanel.canRefresh();}

let pushSettings=null,pushEpoch=0;
function resetPushSettings(){pushEpoch++;pushSettings?.reset();}
async function configurePushSettings(active){
  resetPushSettings();const epoch=pushEpoch;
  try{
    const {createPushSettings}=await import("/push-settings.js");
    if(epoch!==pushEpoch||!active())return;
    pushSettings??=createPushSettings($("pushSettings"));
    await pushSettings.configure({active:()=>epoch===pushEpoch&&active(),locale:()=>window.BORLocale?.current||"en",expire:expireSession});
  }catch{/* Optional feature fails closed. */}
}
function clearCoreAutomationSchedules(){
  $("coreAutomationSchedulePanel").hidden=true;
  $("coreAutomationScheduleList").replaceChildren();$("coreAutomationScheduleStatus").textContent="";
}
function clearUserTasks(){taskPanel.reset();}
function resetCoreTasks(){
  userRemindersEnabled=false;window.BORReminders?.reset();window.BORAutomations?.reset();resetAutomationNav();resetPushSettings();
  closeStudioEvidence();
  closeWorkspaceModules();workspaceModulesEnabled=false;
  for(const id of ["sidebarProjects","sidebarWorkspace","sidebarForge"])$(id).disabled=true;
  workspaceMemoryEnabled=false;resetWorkspaceMemory();
  coreTasksEpoch++;coreTasksLoadSeq++;coreTasksEnabled=false;userTasksEnabled=false;coreAutomationsEnabled=false;clearCoreAutomationSchedules();clearUserTasks();
  $("coreAutomationSchedulePaused").hidden=true;
  $("sidebarTasks").disabled=true;$("sidebarTasks").title="Masuk untuk melihat Tasks";$("sidebarTasksState").textContent="";
  $("coreTasksList").replaceChildren();$("coreTasksStatus").textContent="";$("coreTasksCoverage").textContent="";$("coreTasksCoverage").hidden=true;
  coreTasksLoading=false;updateCoreTasksRefresh();
  if($("coreTasksDialog").open)$("coreTasksDialog").close();
}
async function refreshCoreTasksAvailability(){
  const epoch=coreTasksEpoch,owner=currentUser?.id;
  if(state!==AppState.AUTH||!owner)return;
  try{
    const response=await fetch(API+"/api/config",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!response.ok)return;
    const config=await response.json();
    if(epoch!==coreTasksEpoch||state!==AppState.AUTH||currentUser?.id!==owner)return;
    coreTasksEnabled=config.coreTasksReadEnabled===true;
    userTasksEnabled=config.userTasksEnabled===true;
    userRemindersEnabled=config.userRemindersEnabled===true;
    window.BORAutomations?.configure({enabled:config.aiJobsEnabled===true,active:()=>epoch===coreTasksEpoch&&state===AppState.AUTH&&currentUser?.id===owner});
    if(userRemindersEnabled)window.BORReminders?.configure({active:()=>epoch===coreTasksEpoch&&state===AppState.AUTH&&currentUser?.id===owner,locale:()=>window.BORLocale?.current||"en",tick:config.userReminderTickEnabled===true,push:config.userPushEnabled===true,toast,expire:expireSession});
    else window.BORReminders?.reset();
    syncAutomationNav();
    if(userRemindersEnabled&&config.userPushEnabled===true)void configurePushSettings(()=>epoch===coreTasksEpoch&&state===AppState.AUTH&&currentUser?.id===owner);else resetPushSettings();
    workspaceMemoryEnabled=config.coreChatWorkspaceMemoryEnabled===true;
    if(memoryOpen)void loadWorkspaceMemory();
    coreAutomationsEnabled=coreTasksEnabled&&config.coreAutomationsEnabled===true;
    $("coreAutomationSchedulePaused").hidden=config.coreAutomationTickEnabled===true;
    $("sidebarTasks").disabled=!(coreTasksEnabled||userTasksEnabled);
    $("sidebarTasks").title=userTasksEnabled?"Tasks":coreTasksEnabled?"Riwayat pekerjaan":"Riwayat belum aktif";
    $("sidebarTasksState").textContent=userTasksEnabled?"":coreTasksEnabled?"Riwayat":"Tidak aktif";
    workspaceModulesEnabled=config.coreWorkspaceModulesEnabled===true;
    for(const id of ["sidebarProjects","sidebarWorkspace","sidebarForge"]){$(id).disabled=!workspaceModulesEnabled;$(id).title=workspaceModulesEnabled?"":"Modul belum aktif";}
  }catch{/* Leave the feature unavailable if configuration is unverified. */}
}
const coreTaskLabels=Object.freeze({pending:"Menunggu",running:"Berjalan",succeeded:"Berhasil",failed:"Gagal",reconciliation_required:"Perlu pemeriksaan"});
const coreJournalLabels=Object.freeze({...coreTaskLabels,awaiting_approval:"Menunggu persetujuan",stopping:"Menghentikan",cancelled:"Dibatalkan",blocked:"Terblokir",uncertain:"Perlu pemeriksaan"});
const coreJournalCapabilities=new Set(["chat","research","memory","automations","agent","forge","studio"]);
const coreCapabilityLabels=Object.freeze({chat:"Chat",research:"Research",memory:"Memory",automations:"Automations",agent:"Agentic AI",forge:"BOR Forge",studio:"Studio"});
function addCoreJournalDetail(item,task,active){
  const button=document.createElement("button"),output=document.createElement("span"),stepsView=document.createElement("div");
  stepsView.className="task-journal-steps";stepsView.setAttribute("role","group");stepsView.setAttribute("aria-label","Status tiap langkah tercatat");
  button.type="button";button.textContent="Detail tugas";output.setAttribute("role","status");
  let latestRevision=Number.isSafeInteger(task.revision)?task.revision:0,latestStatus=task.kind==="journal"?task.status:null;
  button.addEventListener("click",async()=>{
    const visible=()=>active()&&item.isConnected;
    if(!visible()||button.disabled)return;
    button.disabled=true;output.textContent="Memuat detail…";stepsView.replaceChildren();
    try{
      const query=new URLSearchParams({workspaceId:task.workspaceId,taskId:task.id});
      const response=await fetch(API+"/api/core/tasks/detail?"+query,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
      if(!visible())return;
      if(response.status===401){expireSession();return;}
      if(!response.ok)throw Error("task detail failed");
      const data=await response.json();
      if(!visible())return;
      const detail=data?.task;
      if(data?.version!==1||detail?.taskId!==task.id||!Object.hasOwn(coreJournalLabels,detail.status)||
         !Number.isSafeInteger(detail.revision)||detail.revision<0||detail.revision>512||
         !Array.isArray(detail.steps)||!detail.steps.length||detail.steps.length>64)throw Error("invalid task detail");
      const ids=new Set();
      for(const step of detail.steps){
        if(typeof step?.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(step.id)||
           ids.has(step.id)||!coreJournalCapabilities.has(step.capability)||!Object.hasOwn(coreJournalLabels,step.status))throw Error("invalid task step");
        ids.add(step.id);
      }
      if(detail.revision<latestRevision||(detail.revision===latestRevision&&latestStatus!==null&&detail.status!==latestStatus)){
        output.textContent="Status detail tidak konsisten. Muat ulang riwayat pekerjaan.";
        return;
      }
      if(task.kind==="journal"){
        const capabilities=new Set(detail.steps.map(step=>step.capability));
        if(capabilities.size!==task.capabilities.length||!task.capabilities.every(cap=>capabilities.has(cap)))throw Error("invalid detail capabilities");
      }
      latestRevision=detail.revision;latestStatus=detail.status;
      const fragment=document.createDocumentFragment();
      detail.steps.forEach((step,index)=>{
        const line=document.createElement("span");line.style.display="block";
        line.textContent=(index+1)+". "+coreCapabilityLabels[step.capability]+" — "+coreJournalLabels[step.status];
        fragment.append(line);
      });
      if(detail.steps.some(step=>step.capability==="agent")){
        const note=document.createElement("span");note.style.display="block";
        note.textContent=detail.status==="reconciliation_required"
          ?"Hasil Agent belum dapat dipastikan. Jangan jalankan ulang sebelum rekonsiliasi."
          :"Status Agent tercatat dalam jurnal. Tampilan ini tidak memberikan izin eksekusi.";
        fragment.append(note);
      }
      stepsView.replaceChildren(fragment);
      output.textContent="Status tercatat: "+coreJournalLabels[detail.status]+" · "+detail.steps.length+" langkah";
      if(task.kind==="journal")item.querySelector("strong").textContent=task.capabilities.map(cap=>coreCapabilityLabels[cap]).join(" → ")+" — "+coreJournalLabels[detail.status];
      button.textContent="Muat ulang detail";
    }catch{if(visible())output.textContent="Detail tugas tidak dapat dimuat.";}
    finally{if(visible())button.disabled=false;}
  });
  item.append(button,output,stepsView);
}
async function loadCoreAutomationSchedules(active){
  clearCoreAutomationSchedules();
  if(!coreAutomationsEnabled||!active())return;
  const panel=$("coreAutomationSchedulePanel"),list=$("coreAutomationScheduleList"),status=$("coreAutomationScheduleStatus");
  panel.hidden=false;status.textContent="Memuat jadwal…";
  try{
    const response=await fetch(API+"/api/core/automations/list",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!active())return;
    if(response.status===401){expireSession();return;}
    if(!response.ok)throw Error("schedule read failed");
    const data=await response.json();
    if(!active())return;
    const model=globalThis.BorAutomationScheduleView,view=model.format(data),workspaces=model.workspaces(data),fragment=document.createDocumentFragment();
    let locked=false;
    const time=()=>Math.floor(Date.now()/1000);
    const visible=()=>active()&&panel.hidden===false;
    const lock=()=>{locked=true;for(const el of list.querySelectorAll("button,select"))el.disabled=true;};
    function button(label,handler){
      const el=document.createElement("button");el.type="button";el.textContent=label;
      el.addEventListener("click",()=>{if(visible()&&!el.disabled)void handler();});return el;
    }
    async function post(action,input){
      if(!visible())throw Error("stale schedule view");
      const res=await fetch(API+"/api/core/automations/"+action,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(input),signal:AbortSignal.timeout(10000)});
      if(!visible())throw Error("stale schedule view");
      if(res.status===401){expireSession();throw Error("session expired");}
      if(!res.ok)throw Error("schedule action unconfirmed");
      const body=await res.json();
      if(!visible()||body?.version!==1||!body.result)throw Error("schedule action unconfirmed");
      return body.result;
    }
    function failure(){if(visible())status.textContent="Perubahan belum terkonfirmasi. Muat ulang untuk memeriksa status sebelum mencoba lagi.";}
    async function action(kind,input){
      if(locked||!visible())return;lock();status.textContent="Memproses…";
      try{
        const result=await post(kind,input);
        if(!visible())return;
        if(kind==="acknowledge"&&result.status==="succeeded")status.textContent="Review tercatat selesai. Muat ulang daftar.";
        else if(kind==="revoke"&&result.revoked===true)status.textContent=result.task?.status==="unverified"?"Consent dicabut; status tugas terakhir perlu pemeriksaan. Muat ulang daftar.":"Consent dicabut. Muat ulang daftar.";
        else throw Error("unconfirmed mutation");
      }catch{failure();}
    }
    async function prepare(scope,workspaceTitle){
      if(locked||!visible())return;lock();status.textContent="Menyiapkan proposal…";
      try{
        const input=model.dailyProposal(scope,time()),proposal=await post("prepare",input);
        if(!visible())return;
        model.confirmation(input,proposal,time());
        const item=document.createElement("li"),summary=document.createElement("p");
        summary.textContent=(scope.expectedVersion===0?"Jadwal baru":"Pembaruan jadwal")+" · "+workspaceTitle+" · review harian selama 7 hari. Mulai "+new Date(input.firstDue*1000).toLocaleString("id-ID")+", berakhir "+new Date(input.expiresAt*1000).toLocaleString("id-ID")+". Biaya inference US$0; tanpa tindakan eksternal. Konfirmasi sebelum "+new Date(proposal.proposalExpiresAt*1000).toLocaleTimeString("id-ID")+".";
        const confirm=button("Setujui jadwal",async()=>{
          confirm.disabled=true;cancel.disabled=true;status.textContent="Menyimpan persetujuan…";
          try{
            const approved=model.confirmation(input,proposal,time()),saved=await post("confirm",approved);
            if(!visible())return;
            if(saved.scheduleId!==input.scheduleId||saved.consentVersion!==input.expectedVersion+1||saved.consentRef!==approved.consentRef)throw Error("unconfirmed schedule");
            status.textContent="Jadwal tersimpan. Muat ulang daftar.";
          }catch{failure();}
        });
        const cancel=button("Batalkan proposal",()=>{confirm.disabled=true;cancel.disabled=true;status.textContent="Proposal tidak dikonfirmasi. Muat ulang daftar.";});
        item.append(summary,confirm,cancel);list.append(item);
        status.textContent="Periksa proposal sebelum menyetujui.";
      }catch{failure();}
    }
    for(const row of view.rows){
      const item=document.createElement("li"),heading=document.createElement("strong"),detail=document.createElement("span");
      heading.textContent=row.heading;detail.textContent=row.detail;
      item.append(heading,document.createTextNode(" · "),detail);
      if(row.controls.acknowledge)item.append(button("Tandai review selesai",()=>action("acknowledge",row.controls.acknowledge)));
      if(row.controls.revoke)item.append(button("Cabut consent",()=>action("revoke",row.controls.revoke)));
      if(row.controls.renew)item.append(button("Ajukan pembaruan",()=>prepare(row.controls.renew,row.detail)));
      fragment.append(item);
    }
    if(workspaces.length){
      const item=document.createElement("li"),label=document.createElement("label"),select=document.createElement("select");
      label.textContent="Workspace untuk jadwal baru: ";select.setAttribute("aria-label","Workspace untuk jadwal baru");
      for(const w of workspaces){const option=document.createElement("option");option.value=w.id;option.textContent=w.title;select.append(option);}
      const create=button("Ajukan review harian 7 hari",()=>{
        const w=workspaces.find(x=>x.id===select.value);
        if(!w||locked||!visible())return;
        try{return prepare({workspaceId:w.id,scheduleId:"review:"+crypto.randomUUID(),expectedVersion:0},w.title);}catch{failure();}
      });
      label.append(select);item.append(label,create);fragment.append(item);
    }
    list.replaceChildren(fragment);status.textContent=view.status+(workspaces.length?"":" Belum ada workspace Core untuk jadwal baru.")+(data.workspacesTruncated?" Sebagian workspace belum ditampilkan.":"");
  }catch{if(active()){list.replaceChildren();status.textContent="Daftar jadwal belum tersedia. Coba lagi.";}}
}
async function loadUserTasks(active){
  if(!userTasksEnabled||!active()){clearUserTasks();return;}
  await taskPanel.load(active);
}
async function loadCoreTasks(){
  if(!(coreTasksEnabled||userTasksEnabled)||state!==AppState.AUTH||!currentUser?.id||!$("coreTasksDialog").open)return;
  const owner=currentUser.id,epoch=coreTasksEpoch,seq=++coreTasksLoadSeq;
  const active=()=>epoch===coreTasksEpoch&&seq===coreTasksLoadSeq&&state===AppState.AUTH&&currentUser?.id===owner&&$("coreTasksDialog").open;
  void loadCoreAutomationSchedules(active);
  $("coreTasksHistoryHint").hidden=!coreTasksEnabled;$("coreTasksHistoryTitle").hidden=!coreTasksEnabled;$("coreTasksHistoryTitle").textContent=window.BORLocale?.current==="id"?"Riwayat pekerjaan":"Work history";
  coreTasksLoading=true;
  const userLoad=loadUserTasks(active);
  const list=$("coreTasksList"),status=$("coreTasksStatus"),refresh=$("coreTasksRefresh");
  const coverage=$("coreTasksCoverage");coverage.textContent="";coverage.hidden=true;
  list.replaceChildren();status.textContent="";refresh.disabled=true;
  if(!coreTasksEnabled){try{await userLoad;}finally{if(active()){coreTasksLoading=false;updateCoreTasksRefresh();}}return;}
  status.textContent="Memuat riwayat pekerjaan…";
  try{
    // Check the session/sequence before interpreting a late 401; the shared
    // api helper would otherwise expire a newer session after an older read.
    const response=await fetch(API+"/api/core/tasks",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!active())return;
    if(response.status===401){expireSession();return;}
    if(!response.ok)throw Error("task read failed");
    const data=await response.json();
    if(!active())return;
    if(data.version!==1||!Array.isArray(data.tasks)||data.tasks.length>50||
       !Array.isArray(data.sources)||data.sources.length<1||data.sources.length>2||
       data.sources[0]?.capability!=="studio"||!["available","disabled"].includes(data.sources[0]?.status)||
       (data.sources.length===2&&(data.sources[1]?.capability!=="research"||data.sources[1]?.status!=="available")))throw Error("invalid task view");
    const available=new Set(data.sources.filter(s=>s.status==="available").map(s=>s.capability));
    const journalCoverage=data.journalCoverage;
    const journals=Object.hasOwn(data,"journalCoverage");
    if(journals&&(!journalCoverage||journalCoverage.limit!==8||typeof journalCoverage.truncated!=="boolean"))throw Error("invalid journal coverage");
    const coverageText="Sumber riwayat: "+[...data.sources.map(source=>coreCapabilityLabels[source.capability]+" "+(source.status==="available"?"tercatat":"belum tersedia")), "Jurnal BOR Core "+(journals?"tercatat":"belum tersedia")].join(" · ")+". Bukan status izin eksekusi.";
    if(!available.size&&!journals){
      if(data.tasks.length)throw Error("invalid disabled source");
      coverage.textContent=coverageText;coverage.hidden=false;
      status.textContent="Riwayat pekerjaan Studio belum tersedia.";return;
    }
    const seen=new Set(),fragment=document.createDocumentFragment();
    for(const task of data.tasks){
      const image=task?.capability==="studio"&&task.kind==="image";
      const research=task?.capability==="research"&&task.kind==="saved_evidence"&&task.status==="succeeded";
      const journal=task?.kind==="journal";
      const key=(journal?"journal":task?.capability)+":"+task?.id;
      if(!task||(!image&&!research&&!journal)||(!journal&&!available.has(task.capability))||
         typeof task.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(task.id)||
         seen.has(key)||!Object.hasOwn(journal?coreJournalLabels:coreTaskLabels,task.status)||
         !Number.isSafeInteger(task.createdAt)||task.createdAt<0||task.createdAt>8640000000000)throw Error("invalid task");
      if(journal&&(!journals||!Array.isArray(task.capabilities)||task.capabilities.length<1||task.capabilities.length>7||
         new Set(task.capabilities).size!==task.capabilities.length||!task.capabilities.every(cap=>coreJournalCapabilities.has(cap))||
         task.capability!==(task.capabilities.length===1?task.capabilities[0]:"agent")||
         !Number.isSafeInteger(task.revision)||task.revision<0||task.revision>512||["blocked","uncertain"].includes(task.status)))throw Error("invalid journal task");
      seen.add(key);
      const item=document.createElement("li"),heading=document.createElement("strong"),detail=document.createElement("span");
      heading.textContent=journal?task.capabilities.map(cap=>coreCapabilityLabels[cap]).join(" → ")+" — "+coreJournalLabels[task.status]:research?"Research · Bukti tersimpan":"Studio · Gambar — "+coreTaskLabels[task.status];
      detail.textContent=new Date(task.createdAt*1000).toLocaleString()+" · "+task.id;
      item.append(heading,detail);
      if(journal||(research&&Object.hasOwn(task,"workspaceId"))){
        if(typeof task.workspaceId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(task.workspaceId))throw Error("invalid task workspace");
        addCoreJournalDetail(item,task,active);
      }
      fragment.append(item);
    }
    list.replaceChildren(fragment);coverage.textContent=coverageText;coverage.hidden=false;
    status.textContent=data.tasks.length?"Menampilkan "+data.tasks.length+" pekerjaan terbaru (maksimum 50).":journals||available.has("research")?"Belum ada pekerjaan tersimpan.":"Belum ada pekerjaan Studio.";
    if(journals&&journalCoverage.truncated)status.textContent+=" Sebagian riwayat jurnal belum ditampilkan.";
  }catch{
    if(active()){list.replaceChildren();coverage.textContent="";coverage.hidden=true;status.textContent="Riwayat tugas tidak dapat dimuat. Coba lagi.";}
  }finally{await userLoad;if(active()){coreTasksLoading=false;updateCoreTasksRefresh();}}
}

/* Owner-scoped modules. The server returns recorded state, never permission
   to execute external Forge actions. Clear views on logout/back navigation. */
function closeWorkspaceModules(){
  workspaceModuleSeq++;workspaceModuleMode=null;workspaceArtifacts=[];
  parkProjectComposer();projectRows.clear();projectDrafts.clear();projectCreating=null;modulesProjectId=null;$("projectSearch").value="";$("projectSearchEmpty").hidden=true;
  $("workspaceModulesList").replaceChildren();$("workspaceModulesStatus").textContent="";
  $("projectCreateForm").reset();$("forgeReviewForm").reset();$("forgeArtifact").replaceChildren();
  $("projectCreateForm").hidden=true;$("forgeReviewForm").hidden=true;
  $("projectCreate").disabled=false;$("forgeReviewCreate").disabled=false;$("workspaceModulesRefresh").disabled=false;
  if($("workspaceModulesDialog").open)$("workspaceModulesDialog").close();
}
let modulesProjectId=null; // expanded project in the list
const projectRows=new Map(),projectDrafts=new Map();
let projectComposerId=null,projectComposerFiles=[],projectCreating=null;
function parkProjectComposer(){
  const composer=$("projectComposer");
  if(projectComposerId)projectDrafts.set(projectComposerId,{text:$("projectMessage").value,files:projectComposerFiles});
  $("projectComposerMount").append(composer);composer.hidden=true;composer.onsubmit=null;
  projectComposerId=null;projectComposerFiles=[];$("projectMessage").value="";$("projectFiles").value="";$("projectFilesNote").textContent="";
}
function moduleActive(owner,epoch,seq){return state===AppState.AUTH&&currentUser?.id===owner&&coreTasksEpoch===epoch&&workspaceModuleSeq===seq&&$("workspaceModulesDialog").open;}
async function loadWorkspaceModules(){
  if(!workspaceModulesEnabled||!workspaceModuleMode||state!==AppState.AUTH||!currentUser?.id||projectCreating)return;
  const owner=currentUser.id,epoch=coreTasksEpoch,seq=++workspaceModuleSeq,mode=workspaceModuleMode;
  const active=()=>moduleActive(owner,epoch,seq),status=$("workspaceModulesStatus"),list=$("workspaceModulesList");
  parkProjectComposer();projectRows.clear();list.replaceChildren();resetProjectsView();$("workspaceModulesStatus").hidden=false;$("forgeReviewForm").hidden=true;workspaceArtifacts=[];$("projectCreateForm").hidden=true;
  $("workspaceModulesRefresh").disabled=true;status.textContent="Memuat data…";
  try{
    const response=await fetch(API+"/api/core/workspaces",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!active())return;if(response.status===401){expireSession();return;}if(!response.ok)throw Error("read");
    const data=await response.json();if(!active())return;
    if(data.version!==1||!Array.isArray(data.projects)||!Array.isArray(data.workspaces)||!Array.isArray(data.reviews)||!Array.isArray(data.artifacts))throw Error("invalid");
    const entries=mode==="projects"?data.projects:mode==="workspace"?data.workspaces:data.reviews;
    if(entries.length>100)throw Error("limit");
    if(mode==="projects")renderProjects(entries,owner,active);
    else for(const entry of entries){
      const li=document.createElement("li"),heading=document.createElement("strong"),detail=document.createElement("span");
      if(mode==="forge"){
        if(!Object.hasOwn(coreJournalLabels,entry.status)||typeof entry.taskId!=="string")throw Error("review");
        li.className="forge-review-row";heading.textContent="BOR Forge — "+coreJournalLabels[entry.status];detail.textContent=entry.workspaceId+" · "+entry.taskId;detail.className="forge-review-meta";
        li.append(heading,detail);
        addCoreJournalDetail(li,{id:entry.taskId,workspaceId:entry.workspaceId,status:entry.status,revision:entry.revision,capabilities:[...new Set(entry.steps.map(step=>step.capability))],kind:"journal"},active);
      }else{
        if(typeof entry.title!=="string")throw Error("title");
        heading.textContent=entry.title;li.append(heading);
        if(mode==="workspace"){detail.textContent=entry.taskCount+" pekerjaan · "+entry.id;li.append(detail);}
        const cid=entry.conversationId;
        if(typeof cid==="string"&&/^[A-Za-z0-9-]{8,80}$/.test(cid)){
          const button=document.createElement("button");button.type="button";button.textContent="Buka chat";
          button.addEventListener("click",async()=>{if(!active())return;closeWorkspaceModules();const e=coreTasksEpoch;if(await openRemoteChat(cid)&&e===coreTasksEpoch&&currentUser?.id===owner){const route={name:"chat",id:cid};history.pushState({borai:1,route},"",routeHash(route));syncMenuButton();}});if(cid.startsWith("project-")){
            // A project has no main chat: open its page instead.
            const open=button.cloneNode();open.textContent="Buka proyek";
            open.addEventListener("click",()=>{
              if(!active())return;closeWorkspaceModules();
              history.replaceState(modulesState("projects"),"",location.href);
              history.pushState(modulesState("projects",cid),"",location.href);
              openWorkspaceModules("projects",{fromHistory:true,project:cid});
            });li.append(open);
          }else li.append(button);
        }
      }
      list.append(li);
    }
    $("projectCreateForm").hidden=mode!=="projects"||!$("projectCreateForm").dataset.open;
    if(mode==="forge"){
      workspaceArtifacts=data.artifacts;
      const id=window.BORLocale?.current==="id";
      $("forgeReviewTitle").textContent=id?"Siapkan draft review":"Prepare review draft";
      $("forgeReviewHint").textContent=id?"Gunakan artefak kode tersimpan dan byte yang sesuai. Draft menunggu persetujuan; tidak membuat pull request.":"Use a stored code artifact and its matching content. The draft awaits approval; no pull request is created.";
      $("forgeConfirmText").textContent=id?"Saya telah memeriksa isi ini.":"I have reviewed this content.";
      $("forgeReviewCreate").textContent=id?"Simpan draft review":"Save review draft";
      for(const [field,label] of [["forgeArtifact",id?"Artefak kode":"Code artifact"],["forgePatch",id?"Isi artefak yang telah diperiksa":"Reviewed artifact content"]])document.querySelector('label[for="'+field+'"]').textContent=label;
      $("forgeReviewConfirmed").checked=false;
      $("forgeArtifact").replaceChildren();
      for(const [i,a] of workspaceArtifacts.entries()){
        const opt=document.createElement("option");opt.value=String(i);opt.textContent=a.workspaceId+" · "+a.artifactId+" v"+a.version;$("forgeArtifact").append(opt);
      }
      $("forgeReviewForm").hidden=data.reviewIntake!==true||workspaceArtifacts.length===0;
      status.textContent=(entries.length?entries.length+" draft/pekerjaan Forge tercatat. ":"Belum ada pekerjaan Forge. ")+(data.reviewIntake===true?(workspaceArtifacts.length?"Pilih artefak untuk draft review.":"Belum ada artefak kode yang dapat direview."):"Penyimpanan draft review belum aktif.")+" Publikasi GitHub memerlukan otorisasi terpisah.";
    }else status.textContent=entries.length?"Menampilkan "+entries.length+" "+(mode==="projects"?"proyek.":"workspace."):(mode==="projects"?"Belum ada proyek.":"Belum ada workspace.");
    if(data.truncated)status.textContent+=" Sebagian data belum ditampilkan.";
    const wanted=mode==="projects"&&entries.find(entry=>entry.conversationId===modulesProjectId);
    if(wanted){$("projectSearch").value="";filterProjectRows();openProjectPage(wanted,owner,active,{recordHistory:false});}
    else if(mode==="projects"){modulesProjectId=null;projectDrafts.forEach((_,id)=>{if(!projectRows.has(id))projectDrafts.delete(id);});}
  }catch{if(active()){parkProjectComposer();projectRows.clear();list.replaceChildren();status.textContent="Data tidak dapat dimuat. Coba lagi.";}}
  finally{if(active())$("workspaceModulesRefresh").disabled=false;}
}
async function openProjectChat(cid,owner,active,firstMessage="",files=[]){
  if(!active())return;closeWorkspaceModules();const epoch=coreTasksEpoch;
  if(await openRemoteChat(cid)&&epoch===coreTasksEpoch&&currentUser?.id===owner){
    const route={name:"chat",id:cid};
    history.pushState({borai:1,route,fromProject:true},"",routeHash(route));syncMenuButton();
    if(files.length)await uploadAnyFile(files);
    if(firstMessage){
      promptEl.value=firstMessage;
      // A rejected file stays visible with its error; the text waits for the user.
      if($("attachmentChips").querySelectorAll(".pdf-attachment").length>=files.length)void submit();
    }
  }
}
// Projects: a compact searchable list with one inline expansion.
function uiLabel(value){return window.BORLocale?.translate(value)||value;}
function projectRow(icon,title,note,onClick){
  const li=document.createElement("li"),button=document.createElement("button"),text=document.createElement("span"),name=document.createElement("strong");
  button.type="button";button.className="project-row";name.textContent=title;text.append(name);
  if(note){const small=document.createElement("small");small.textContent=note;text.append(small);}
  button.append(sidebarIcon(icon,22),text);button.addEventListener("click",onClick);li.append(button);return li;
}
function withProjectMenu(li,title,actions){
  const menu=document.createElement("details"),summary=document.createElement("summary"),panel=document.createElement("div");
  menu.className="project-menu";summary.textContent="⋯";summary.setAttribute("aria-label",(window.BORLocale?.translate("Kelola")||"Kelola")+" "+title);
  for(const [label,run] of actions){
    const button=document.createElement("button");button.type="button";button.textContent=label;
    button.addEventListener("click",()=>{menu.open=false;void run();});panel.append(button);
  }
  menu.append(summary,panel);li.append(menu);return li;
}
// Only one ⋯ menu stays open: a tap anywhere outside a menu closes it.
document.addEventListener("click",event=>{
  for(const menu of document.querySelectorAll(".project-menu[open]"))if(!menu.contains(event.target))menu.open=false;
});
function projectError(message){$("workspaceModulesStatus").hidden=false;$("workspaceModulesStatus").textContent=message;}
async function renameProjectChat(cid,oldTitle,active){
  const title=String(window.prompt((window.BORLocale?.translate("Nama baru (maks. 72 karakter):")||"Nama baru (maks. 72 karakter):"),oldTitle)||"").trim().slice(0,72);
  if(!title||title===oldTitle||!active())return null;
  try{
    await api("/api/conversations/"+encodeURIComponent(cid),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({title})});
    const local=conversations.find(c=>c.serverId===cid);if(local){local.title=title;renderHistory();}
    return active()?title:null;
  }catch{if(active())projectError("Nama belum diubah. Coba lagi.");return null;}
}
async function removeProjectChat(cid){
  await api("/api/conversations/"+encodeURIComponent(cid),{method:"DELETE"});
  const open=conversations.some(c=>c.serverId===cid&&c.id===activeId);
  conversations=conversations.filter(c=>c.serverId!==cid);
  if(open){resetChatView();replaceRoute({name:"new"});}
  renderHistory();
}
async function renameProject(project,active){
  if(await renameProjectChat(project.conversationId,project.title,active))await loadWorkspaceModules();
}
async function deleteProject(project,active){
  const chats=Array.isArray(project.chats)?project.chats:[];
  if(!window.confirm(uiLabel("Hapus proyek")+" \""+project.title+"\" "+uiLabel("beserta semua chat di dalamnya?"))||!active())return;
  try{
    // Chats first: if one fails the project is still listed and can be retried.
    for(const chat of chats)await removeProjectChat(chat.conversationId);
    for(const source of project.sources||[])await postJson("/api/core/projects/sources",{projectId:project.conversationId,sourceId:source.sourceId});
    if(project.instructions)await postJson("/api/core/projects/instructions",{projectId:project.conversationId,content:""});
    await removeProjectChat(project.conversationId);
  }catch{if(active())projectError("Proyek belum terhapus seluruhnya. Coba lagi.");return;}
  if(active())await loadWorkspaceModules();
}
function resetProjectsView(){
  $("projectsBack").hidden=true;$("projectComposer").hidden=true;$("projectSearch").hidden=true;$("projectsNew").hidden=true;$("projectSearchEmpty").hidden=true;
}
function filterProjectRows(){
  const query=$("projectSearch").value.trim().toLocaleLowerCase();let count=0;
  for(const {project,row} of projectRows.values()){
    row.hidden=!project.title.toLocaleLowerCase().includes(query);
    if(!row.hidden)count++;
  }
  $("projectSearchEmpty").hidden=!query||count>0;
}
function renderProjects(projects,owner,active){
  const list=$("workspaceModulesList"),search=$("projectSearch");
  resetProjectsView();$("workspaceModulesTitle").textContent="Projects";$("workspaceModulesStatus").hidden=false;
  $("projectsNew").hidden=false;search.hidden=projects.length===0;$("projectCreateForm").dataset.open=projects.length?"":"1";
  projects.forEach((project,index)=>{
    if(typeof project.title!=="string"||typeof project.conversationId!=="string")return;
    const id=project.conversationId,count=Array.isArray(project.chats)?project.chats.length:0;
    const row=withProjectMenu(projectRow("folder",project.title,count+" chat",()=>{
      if(!active()||projectCreating)return;
      if(modulesProjectId===id){if(history.state?.project)history.back();else collapseProjectRow();}
      else openProjectPage(project,owner,active);
    }),project.title,[["Ganti nama",()=>renameProject(project,active)],["Hapus",()=>deleteProject(project,active)]]);
    row.className="project-list-item";const button=row.querySelector(".project-row"),panel=document.createElement("section");
    panel.className="project-inline";panel.id="project-inline-"+index;panel.hidden=true;
    panel.dataset.noTranslateAttributes="";panel.setAttribute("aria-label",project.title);button.setAttribute("aria-expanded","false");button.setAttribute("aria-controls",panel.id);
    const indicator=document.createElement("span");indicator.className="project-chevron";indicator.setAttribute("aria-hidden","true");button.append(indicator);
    row.append(panel);list.append(row);projectRows.set(id,{project,row,button,panel,owner,active});
  });
  search.oninput=filterProjectRows;filterProjectRows();
}
function collapseProjectRow(){
  parkProjectComposer();
  for(const {button,panel} of projectRows.values()){panel.hidden=true;button.setAttribute("aria-expanded","false");}
  modulesProjectId=null;$("projectsBack").hidden=true;
}
function instructionEditor(project,active){
  const li=document.createElement("li"),box=document.createElement("details"),title=document.createElement("summary"),
    input=document.createElement("textarea"),save=document.createElement("button"),note=document.createElement("small");
  box.className="project-instructions";title.textContent=project.instructions?"Instruksi proyek ✓":"Instruksi proyek";
  input.maxLength=2000;input.rows=5;input.value=project.instructions||"";input.setAttribute("aria-label","Instruksi proyek");
  input.placeholder="Contoh: Pakai bahasa Indonesia baku dan sitasi APA.";
  save.type="button";save.textContent="Simpan instruksi";note.setAttribute("role","status");
  save.addEventListener("click",async()=>{
    if(!active()||save.disabled)return;save.disabled=true;note.textContent="";
    const content=input.value.trim();
    try{
      await postJson("/api/core/projects/instructions",{projectId:project.conversationId,content});
      project.instructions=content;title.textContent=content?"Instruksi proyek ✓":"Instruksi proyek";note.textContent="Tersimpan.";
    }catch{note.textContent="Belum tersimpan. Coba lagi.";}
    save.disabled=false;
  });
  box.append(title,input,save,note);li.append(box);return li;
}
// Returns "" when the content cannot be read.
async function readSourceText(file,onProgress){
  const {blockedFile,readPlainText,BLOCKED_MESSAGE}=await import("/file-kinds.js");
  if(await blockedFile(file))throw new Error(BLOCKED_MESSAGE+".");
  const lower=file.name.toLowerCase();
  try{
    if(lower.endsWith(".pdf"))return (await readPdfFile(file,onProgress)).content;
    if(/\.(?:csv|xlsx|pptx|docx)$/.test(lower)&&file.size<=5*1024*1024)return (await readStructuredFile(file)).content;
    if(/\.(?:jpe?g|png|webp)$/.test(lower)){
      const {parseImageOcrLocally}=await import("/image-ocr.js");
      return (await parseImageOcrLocally(file,{onProgress})).content;
    }
    return (await readPlainText(file,10001))?.content||"";
  }catch{return "";}
}
function sourcesEditor(project,active){
  const li=document.createElement("li"),box=document.createElement("details"),title=document.createElement("summary"),
    files=document.createElement("ul"),input=document.createElement("input"),note=document.createElement("small");
  project.sources||=[];box.className="project-instructions project-sources";note.setAttribute("role","status");
  input.type="file";input.setAttribute("aria-label","Tambah file sumber");
  const show=()=>{
    title.textContent="Sumber ("+project.sources.length+"/5)";files.replaceChildren();input.hidden=project.sources.length>=5;
    for(const source of project.sources){
      const row=document.createElement("li"),name=document.createElement("span"),remove=document.createElement("button");
      name.textContent=source.name;remove.type="button";remove.textContent="✕";remove.setAttribute("aria-label","Hapus sumber "+source.name);
      remove.addEventListener("click",async()=>{
        if(!active()||remove.disabled)return;remove.disabled=true;
        try{
          await postJson("/api/core/projects/sources",{projectId:project.conversationId,sourceId:source.sourceId});
          project.sources=project.sources.filter(s=>s!==source);show();
        }catch{remove.disabled=false;note.textContent="Belum terhapus. Coba lagi.";}
      });
      row.append(name,remove);files.append(row);
    }
  };
  input.addEventListener("change",async()=>{
    const file=input.files?.[0];if(!file||!active())return;const sourceOwner=currentUser?.id;input.disabled=true;note.textContent="Membaca file…";
    try{
      if(file.size>20000000)throw new Error("Ukuran file maksimal 20 MB.");
      if(!file.size)throw new Error("File kosong.");
      const text=String(await readSourceText(file,message=>{if(typeof message==="string")note.textContent=message;})||"").trim();
      const name=file.name.slice(-120),content=text||"Isi file ini tidak bisa dibaca. Nama: "+name+". Ukuran: "+file.size+" byte.";
      const made=await postJson("/api/core/projects/sources",{projectId:project.conversationId,name,content:content.slice(0,10000)});
      project.sources.push({sourceId:made.sourceId,name});show();
      note.textContent=!text?"Ditambahkan. Isinya tidak terbaca, AI hanya tahu nama dan ukurannya.":text.length>10000?"Ditambahkan. Hanya bagian awal yang dibaca AI.":"Ditambahkan.";
      const copy={name:file.name};attachmentOriginals.set(copy,file);void saveToLibrary([copy],sourceOwner);
    }catch(error){note.textContent=error?.message||"File belum ditambahkan.";}
    input.value="";input.disabled=false;
  });
  show();box.append(title,files,input,note);li.append(box);return li;
}
function renderProjectChats(entry){
  const {project,owner,active}=entry,list=entry.chatsList;
  list.replaceChildren();const chats=Array.isArray(project.chats)?project.chats:[];
  entry.button.querySelector("small").textContent=chats.length+" chat";
  for(const chat of chats)
    list.append(withProjectMenu(projectRow("chat",chat.title,chat.snippet||"",()=>void openProjectChat(chat.conversationId,owner,active)),chat.title,[
      ["Ganti nama",async()=>{const title=await renameProjectChat(chat.conversationId,chat.title,active);if(title){chat.title=title;renderProjectChats(entry);}}],
      ["Hapus",async()=>{
        if(!window.confirm((window.BORLocale?.translate("Hapus percakapan ini?")||"Hapus percakapan ini?"))||!active())return;
        try{await removeProjectChat(chat.conversationId);}catch{if(active())projectError("Chat belum terhapus. Coba lagi.");return;}
        project.chats=project.chats.filter(item=>item!==chat);renderProjectChats(entry);
      }]]));
}
function openProjectPage(project,owner,active,{recordHistory=true}={}){
  const id=project.conversationId,entry=projectRows.get(id);
  if(!active()||!entry||projectCreating)return;
  collapseProjectRow();modulesProjectId=id;
  if(recordHistory&&history.state?.overlay==="modules"){
    if(history.state.project)history.replaceState(modulesState("projects",id),"",location.href);
    else history.pushState(modulesState("projects",id),"",location.href);
  }
  const {button,panel}=entry;panel.hidden=false;button.setAttribute("aria-expanded","true");
  $("projectsBack").hidden=false;$("projectsBack").onclick=()=>{
    if(projectCreating)return;
    if(history.state?.overlay==="modules"&&history.state.project)history.back();else collapseProjectRow();
  };
  if(!entry.chatsList){
    const tools=document.createElement("ul");tools.className="project-tools";
    tools.append(instructionEditor(project,active),sourcesEditor(project,active));
    entry.chatsList=document.createElement("ul");entry.chatsList.className="project-chats";
    panel.append(tools,entry.chatsList);renderProjectChats(entry);
  }
  const composer=$("projectComposer"),input=$("projectMessage"),send=$("projectSend"),picker=$("projectFiles"),note=$("projectFilesNote");
  projectComposerId=id;const draft=projectDrafts.get(id);projectComposerFiles=draft?.files||[];
  panel.append(composer);composer.hidden=false;input.value=draft?.text||"";picker.value="";send.disabled=false;
  const showFiles=()=>{note.textContent=projectComposerFiles.map(file=>file.name).join(", ");$("projectClearFiles").hidden=!projectComposerFiles.length;};
  showFiles();$("projectAttach").onclick=()=>picker.click();
  $("projectClearFiles").onclick=()=>{projectComposerFiles=[];picker.value="";showFiles();};
  picker.onchange=()=>{projectComposerFiles=Array.from(picker.files);showFiles();};
  composer.onsubmit=async event=>{
    event.preventDefault();const text=input.value.trim(),files=[...projectComposerFiles];
    if((!text&&!files.length)||send.disabled||projectCreating||!active())return;
    send.disabled=true;const pending=Symbol();projectCreating=pending;
    try{
      const made=await postJson("/api/core/projects/chats",{projectId:id,requestId:crypto.randomUUID()});
      await openProjectChat(made.conversationId,owner,active,text,files);
    }catch{if(active()){send.disabled=false;projectError("Chat belum dibuat. Coba lagi.");}}
    finally{if(projectCreating===pending)projectCreating=null;}
  };
}
const modulesState=(mode,project)=>({borai:1,overlay:"modules",mode,project:project||null,depth:project?2:1,route:currentRoute()});
// ✕ leaves the whole panel: drop its history entries so Back does not reopen it.
function dismissWorkspaceModules(){
  const entry=history.state;closeWorkspaceModules();
  if(entry?.overlay==="modules")history.go(-(entry.depth||1));
}
function openWorkspaceModules(mode,{fromHistory=false,project=null}={}){
  if(!workspaceModulesEnabled||state!==AppState.AUTH||!currentUser||$("workspaceModulesDialog").open)return;
  if(drawerOpen){
    closeDrawerDom(false);menuBtn.focus();
    if(!fromHistory)history.replaceState(modulesState(mode),"",location.href);
  }else if(!fromHistory)history.pushState(modulesState(mode),"",location.href);
  if(project&&!fromHistory)history.pushState(modulesState(mode,project),"",location.href);
  modulesProjectId=project;
  workspaceModuleMode=mode;$("workspaceModulesDialog").classList.toggle("projects-screen",mode==="projects");$("workspaceModulesDialog").classList.toggle("forge-screen",mode==="forge");$("workspaceModulesTitle").textContent=mode==="projects"?"Projects":mode==="workspace"?"Workspace":"BOR Forge";
  $("workspaceModulesDialog").showModal();void loadWorkspaceModules();
}
async function submitWorkspaceModule(event,mode){
  event.preventDefault();if(workspaceModuleMode!==mode||!workspaceModulesEnabled||state!==AppState.AUTH||!currentUser?.id)return;
  const owner=currentUser.id,epoch=coreTasksEpoch,seq=workspaceModuleSeq,active=()=>moduleActive(owner,epoch,seq);
  const button=$(mode==="projects"?"projectCreate":"forgeReviewCreate");if(button.disabled)return;
  let body,path;
  if(mode==="projects"){path="/api/core/projects";body={title:$("projectTitle").value.trim(),requestId:crypto.randomUUID()};}
  else{const chosen=workspaceArtifacts[Number($("forgeArtifact").value)];if(!chosen||!$("forgeReviewConfirmed").checked||$("forgeReviewForm").hidden)return;path="/api/core/forge/review";
    body={workspaceId:chosen.workspaceId,artifactId:chosen.artifactId,version:chosen.version,baseSha:$("forgeBaseSha").value,patch:$("forgePatch").value,confirmed:$("forgeReviewConfirmed").checked};}
  button.disabled=true;$("workspaceModulesRefresh").disabled=true;$("workspaceModulesStatus").textContent="Menyimpan…";
  try{
    const r=await fetch(API+path,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if(!active())return;if(r.status===401){expireSession();return;}if(!r.ok)throw Error("not saved");
    const data=await r.json();if(!active())return;if(data.version!==1)throw Error("invalid");
    $(mode==="projects"?"projectCreateForm":"forgeReviewForm").reset();
    await loadWorkspaceModules();
  }catch{if(active())$("workspaceModulesStatus").textContent="Penyimpanan belum terkonfirmasi. Muat ulang sebelum mencoba kembali.";}
  finally{if(epoch===coreTasksEpoch&&currentUser?.id===owner){button.disabled=false;if(active())$("workspaceModulesRefresh").disabled=false;}}
}

function openCoreTasks(){
  if(!(coreTasksEnabled||userTasksEnabled)||state!==AppState.AUTH||!currentUser||$("coreTasksDialog").open)return;
  if(drawerOpen){closeDrawerDom(false);replaceRoute(currentRoute());menuBtn.focus();}
  $("coreTasksDialog").showModal();loadCoreTasks();
}
function closeCoreTasks(){
  clearCoreAutomationSchedules();clearUserTasks();
  coreTasksLoadSeq++;$("coreTasksList").replaceChildren();$("coreTasksStatus").textContent="";$("coreTasksCoverage").textContent="";$("coreTasksCoverage").hidden=true;
  coreTasksLoading=false;updateCoreTasksRefresh();
  if($("coreTasksDialog").open)$("coreTasksDialog").close();
}

let studioEvidenceRequest=null;
function closeStudioEvidence(){
  studioEvidenceRequest?.abort();
  studioEvidenceRequest=null;
  $("studioEvidenceList").replaceChildren();
  $("studioEvidenceStatus").textContent="";
  if($("studioEvidenceDialog").open)$("studioEvidenceDialog").close();
}
const studioCoverage=Object.freeze({page_read:"Halaman dibaca",provider_excerpt:"Cuplikan pencarian",citation_only:"Referensi sitasi"});
const studioProviders=Object.freeze({brave:"Brave",exa:"Exa",tavily:"Tavily"});
async function openStudioEvidence(conversationId,responseId){
  if(state!==AppState.AUTH||!currentUser?.id)return;
  closeStudioEvidence();
  const owner=currentUser.id,controller=new AbortController();
  studioEvidenceRequest=controller;
  const dialog=$("studioEvidenceDialog"),status=$("studioEvidenceStatus"),list=$("studioEvidenceList");
  const active=()=>studioEvidenceRequest===controller&&state===AppState.AUTH&&currentUser?.id===owner&&dialog.open;
  status.textContent="Memuat bukti riset…";
  dialog.showModal();
  try{
    const params=new URLSearchParams({conversationId,responseId});
    const response=await fetch(API+"/api/core/studio/chat-evidence?"+params,{
      credentials:"same-origin",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
    });
    if(!active())return;
    if(response.status===401){expireSession();return;}
    if(response.status===404){status.textContent="Bukti riset tidak tersedia.";return;}
    if(!response.ok)throw Error("evidence read failed");
    const data=await response.json();
    if(!active())return;
    const evidence=data?.evidence;
    if(data?.version!==1||evidence?.version!==1||!Object.hasOwn(studioProviders,evidence.provider)||
       !Array.isArray(evidence.sources)||!evidence.sources.length||evidence.sources.length>128)throw Error("invalid evidence");
    const fragment=document.createDocumentFragment();
    for(const source of evidence.sources){
      if(!Number.isSafeInteger(source?.sourceId)||source.sourceId<1||!Object.hasOwn(studioCoverage,source.coverage))throw Error("invalid source");
      const item=document.createElement("li");
      item.textContent="["+source.sourceId+"] "+studioCoverage[source.coverage]+(source.truncated===true?" · Terpotong":"");
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    status.textContent=studioProviders[evidence.provider]+" · "+evidence.sources.length+" sumber";
    function addReportDownload(path,label){
      const item=document.createElement("li"),button=document.createElement("button");
      button.type="button";button.textContent=label;
      button.addEventListener("click",async()=>{
        if(!active()||button.disabled)return;
        button.disabled=true;status.textContent="Menyiapkan laporan…";
        try{
          const report=await fetch(API+path+"?"+params,{
            credentials:"same-origin",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
          });
          if(!active())return;
          if(report.status===401){expireSession();return;}
          const length=Number(report.headers.get("Content-Length"));
          if(!report.ok||!/^text\/plain(?:;|$)/i.test(report.headers.get("Content-Type")||"")||
             !Number.isSafeInteger(length)||length<1||length>16384)throw Error("report unavailable");
          const bytes=await report.arrayBuffer();
          if(!active())return;
          if(bytes.byteLength!==length)throw Error("invalid report length");
          const url=URL.createObjectURL(new Blob([bytes],{type:"text/plain;charset=utf-8"}));
          try{
            const link=document.createElement("a");link.href=url;link.download="bor-ai-research-coverage.txt";
            link.click();
          }finally{URL.revokeObjectURL(url);}
          status.textContent="Laporan cakupan riset siap diunduh.";
        }catch{if(active())status.textContent="Laporan belum dapat diunduh. Coba lagi.";}
        finally{if(active())button.disabled=false;}
      });
      item.append(button);list.append(item);
      return item;
    }
    if(data.reportAvailable===true)addReportDownload("/api/core/studio/research-report","Unduh laporan cakupan riset");
    if(data.reportStoreAvailable===true){
      const path="/api/core/studio/saved-report";
      const item=document.createElement("li"),save=document.createElement("button"),retry=document.createElement("button"),reportStatus=document.createElement("p");
      reportStatus.setAttribute("role","status");
      reportStatus.setAttribute("aria-label","Status laporan tersimpan");
      save.type="button";save.textContent="Simpan laporan ke workspace";save.hidden=true;
      retry.type="button";retry.textContent="Periksa ulang status laporan";retry.hidden=true;
      item.append(save,retry,reportStatus);list.append(item);
      const download=addReportDownload(path,"Unduh laporan tersimpan");
      download.hidden=true;
      const requestReport=method=>fetch(API+path+"?"+params,{
        method,credentials:"same-origin",cache:"no-store",
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
      });
      function showSaved(saved){
        save.hidden=saved;save.disabled=false;download.hidden=!saved;
        reportStatus.textContent=saved?"Laporan tersimpan di workspace.":"";
      }
      async function checkSaved(){
        retry.hidden=true;reportStatus.textContent="Memeriksa laporan tersimpan…";
        try{
          const response=await requestReport("HEAD");
          if(!active())return;
          if(response.status===401){expireSession();return;}
          if(response.status===200||response.status===404){showSaved(response.status===200);return;}
          throw Error("report status unavailable");
        }catch{
          if(active()){reportStatus.textContent="Status laporan belum dapat diperiksa.";retry.hidden=false;}
        }
      }
      retry.addEventListener("click",checkSaved);
      save.addEventListener("click",async()=>{
        if(!active()||save.disabled)return;
        save.disabled=true;reportStatus.textContent="Menyimpan laporan…";
        try{
          const response=await requestReport("POST");
          if(!active())return;
          if(response.status===401){expireSession();return;}
          if(!response.ok)throw Error("save unconfirmed");
          const result=await response.json(),artifact=result?.artifact;
          if(!active())return;
          if(result?.version!==1||artifact?.version!==1||artifact.taskId!=="chat-report:"+responseId||
             !/^studio-report:[a-f0-9]{64}$/.test(artifact.artifactId)||!(/^[a-f0-9]{64}$/).test(artifact.digest)||
             !Number.isSafeInteger(artifact.bytes)||artifact.bytes<1||artifact.bytes>16384)throw Error("save unconfirmed");
          showSaved(true);
        }catch{
          if(active()){
            save.hidden=true;reportStatus.textContent="Penyimpanan belum terkonfirmasi. Periksa status sebelum mencoba lagi.";retry.hidden=false;
          }
        }
      });
      void checkSaved();
    }
    if(data.inspectionAvailable===true){
      const item=document.createElement("li"),button=document.createElement("button");
      button.type="button";button.textContent="Periksa bukti dan catat tugas";
      button.addEventListener("click",async()=>{
        if(!active()||button.disabled)return;
        button.disabled=true;status.textContent="Memeriksa bukti riset…";
        try{
          const response=await fetch(API+"/api/core/studio/chat-evidence?"+params,{
            method:"POST",credentials:"same-origin",cache:"no-store",
            signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
          });
          if(!active())return;
          if(response.status===401){expireSession();return;}
          if(!response.ok)throw Error("inspection failed");
          const result=await response.json();
          if(!active())return;
          if(result?.version!==1||result.task?.taskId!=="chat-studio:"+responseId||
            result.task.revision!==2||result.task.status!=="succeeded")throw Error("invalid inspection");
          status.textContent="Pemeriksaan bukti tercatat · Berhasil";
          button.textContent="Pemeriksaan tercatat";
        }catch{
          if(active()){status.textContent="Status pemeriksaan belum terkonfirmasi. Coba lagi.";button.disabled=false;}
        }
      });
      item.append(button);list.append(item);
    }
  }catch{
    if(active())status.textContent="Bukti riset belum dapat dimuat.";
  }
}

/* navSeq: setiap navigasi chat menaikkan penghitung ini; pemuatan yang tertimpa navigasi lebih baru dibatalkan. */
let navSeq=0,loadingChat=false;
let composeAgent="coordinator",composeImageMode="auto";
function lockComposer(){const lock=busy||loadingChat;const send=$("send"),stop=$("stopGeneration");send.disabled=lock||Boolean(attachmentPending);send.hidden=busy;stop.hidden=!busy;stop.disabled=!busy;promptEl.readOnly=lock;$("exportConversation").disabled=lock;$("printConversation").disabled=lock;$("attachPdf").setAttribute("aria-disabled",String(lock));$("pdfFile").disabled=lock;$("attachCsv").disabled=lock;}

/* Yang disimpan di sessionStorage HANYA penanda "sudah memilih Guest" (agar refresh tidak kembali ke Welcome).
   Isi chat guest tidak pernah ditulis ke storage mana pun. */
const GUEST_FLAG="borai.guest";
function readGuestFlag(){try{return sessionStorage.getItem(GUEST_FLAG)==="1"}catch{return false}}
function writeGuestFlag(on){try{if(on)sessionStorage.setItem(GUEST_FLAG,"1");else sessionStorage.removeItem(GUEST_FLAG)}catch{}}

function inChatView(){return state===AppState.GUEST||state===AppState.AUTH}
function setState(next,notice=""){
  if(next===AppState.AUTH||next===AppState.GUEST){
    $("recoveryLogin").open=false;
    $("recoveryLoginCode").value="";
    $("recoveryLoginStatus").textContent="";
  }
  if(next!==AppState.AUTH)clearIssuedRecoveryCode();
  if(next!==AppState.AUTH||state!==AppState.AUTH)resetCoreTasks();
  state=next;document.body.dataset.state=next;
  $("boot").hidden=next!==AppState.INIT;
  $("gate").hidden=!(next===AppState.UNAUTH||next===AppState.EXPIRED||next===AppState.ERROR);
  $("app").hidden=!inChatView();
  const n=$("gateNotice");n.textContent=notice;n.hidden=!notice;
  $("gateRetry").hidden=next!==AppState.ERROR;
  if(!inChatView()){closeMemoryDom(false);closeDrawerDom(false);if(accountDialog.open)accountDialog.close()}
  syncInert();renderAuth();
}
function resetChatView(){
  setChatStatus("");
  window.BORReminders?.close();window.BORAutomations?.close();closeAutomationHub();
  closeStudioEvidence();
  clearDraftQueue();
  resetComposerIntent();
  navSeq++;loadingChat=false;attachmentSequence++;releaseUnsentThumbnail();attachmentPending=null;activePdf=null;activeCsv=null;activeAttachments=[];renderPdfAttachment();renderCsvAttachment();lockComposer();
  resetWorkspaceMemory();activeId=null;$("exportConversation").hidden=true;$("printConversation").hidden=true;messagesEl.replaceChildren();messagesEl.hidden=true;welcomeEl.hidden=false;
  $("workflow").hidden=true;promptEl.value="";resizePrompt();
}
function clearSessionData(){resetCoreTasks();historyRequestSeq++;historyMetadataPending.clear();historyQuery="";$("historySearch").value="";$("historyStatus").textContent="";renderNavigationMatches();historyCursor=null;historyHasMore=false;historyLoadingMore=false;currentUser=null;conversations=[];resetChatView();renderHistory()}
function expireSession(){
  if(state!==AppState.AUTH)return;
  clearSessionData();writeGuestFlag(false);
  setState(AppState.EXPIRED,"Sesi Anda berakhir. Masuk lagi untuk mengakses riwayat chat, atau lanjutkan sebagai Guest.");
  loadGoogle(true);
}
async function verifySession(){try{const d=await api("/api/auth/me");if(!d.authenticated)expireSession()}catch{}}

function profileSettingsKey(){return "borai-profile:v1:" + String(currentUser?.id||currentUser?.email||"unknown");}
function readProfileSettings(){
  if(!currentUser)return {username:"",photo:""};
  try{
    const data=JSON.parse(localStorage.getItem(profileSettingsKey())||"null");
    if(!data||typeof data!=="object"||Array.isArray(data))return {username:"",photo:""};
    const photo=typeof data.photo==="string"&&data.photo.startsWith("data:image/jpeg;base64,")&&data.photo.length<350000?data.photo:"";
    return {username:typeof data.username==="string"?data.username.trim().slice(0,32):"",photo};
  }catch{return {username:"",photo:""};}
}
function writeProfileSettings(patch){
  const previous=readProfileSettings();
  const next={username:patch.username??previous.username,photo:patch.photo??previous.photo};
  localStorage.setItem(profileSettingsKey(),JSON.stringify(next));return next;
}
function profileDisplayName(){
  const settings=readProfileSettings();
  return settings.username||String(currentUser?.name||"Akun Google").trim()||"Akun Google";
}
function renderProfileEditor(){
  const settings=readProfileSettings(),displayName=profileDisplayName();
  $("accountTitle").textContent=displayName;$("accountName").textContent=displayName;
  $("profileUsername").value=settings.username||String(currentUser?.name||displayName);
  const image=settings.photo||currentUser?.picture||"",preview=$("profilePhotoPreview"),fallback=$("profilePhotoFallback");
  preview.hidden=!image;preview.removeAttribute("src");if(image)preview.src=image;
  fallback.hidden=Boolean(image);fallback.textContent=(displayName.trim().slice(0,1)||"A").toLocaleUpperCase();
  $("removeProfilePhoto").hidden=!settings.photo;
}
function renderAuth(){
  const logged=state===AppState.AUTH&&Boolean(currentUser);
  window.BORCreativeVoice?.setUser(logged?currentUser.id:null);
  $("authTitle").textContent=logged?"Masuk sebagai":"Guest Mode";
  $("authDescription").textContent=logged?"Riwayat chat tersimpan di akun Google.":"Chat guest hanya ada di halaman ini dan hilang saat dimuat ulang. Masuk dengan Google untuk menyimpan riwayat permanen.";
  $("railSignIn").hidden=logged||state!==AppState.GUEST;$("googleButton").hidden=logged;$("userProfile").hidden=!logged;$("openSettings").hidden=logged;$("signOut").hidden=!logged;
  $("googleSideStatus").hidden=logged||!$("googleSideStatus").textContent;$("userProfile").replaceChildren();
  if(logged){
    const settings=readProfileSettings(),displayName=settings.username||String(currentUser.name||"Akun Google").trim()||"Akun Google",picture=settings.photo||currentUser.picture||"";
    const wrap=document.createElement("div");wrap.className="auth-user";
    if(picture){const img=document.createElement("img");img.src=picture;img.alt="";wrap.append(img)}else{const avatar=document.createElement("span");avatar.className="account-initials";avatar.textContent=(displayName.trim().slice(0,1)||"A").toLocaleUpperCase();avatar.setAttribute("aria-hidden","true");wrap.append(avatar)}
    const info=document.createElement("div");info.className="auth-user-info";const name=document.createElement("strong");name.textContent=displayName;name.dataset.noTranslate="";info.append(name);const sub=document.createElement("small");sub.textContent="Settings";info.append(sub);wrap.append(info,sidebarIcon("chevron",16));$("userProfile").append(wrap);
  }
  $("accountName").textContent=logged?profileDisplayName():"Akun Google";$("accountTitle").textContent=logged?profileDisplayName():"Profil pengguna";$("accountEmail").textContent=logged?String(currentUser.email||""):"";$("accountEmail").hidden=!logged||!currentUser.email;$("settingsProfileName").textContent=logged?profileDisplayName():"";
  if(logged)renderProfileEditor();
  renderHistory();if(logged)refreshGitHubConnection();else resetGitHubConnection();
}

/* Account panel: a dedicated accessible page-like dialog, not extra sidebar settings. */
const accountDialog=$("accountDialog");
let returnToAccountOnChildClose=false;
let accountLauncher=null,accountAfterClose=null;
const settingsPages={general:"accountGeneral",home:"accountHome",billing:"accountBilling",data:"accountData",permissions:"accountPermissions",information:"accountInformation",customize:"accountCustomization",privacy:"accountPrivacy",recovery:"accountRecovery"};
const settingsMobile=window.matchMedia("(max-width:760px)");
const settingsEntryPage=()=>settingsMobile.matches?"overview":"general";
const settingsParents={customize:"general",privacy:"data",recovery:"home"};
const settingsSignedInPages=new Set(["home","billing","customize","privacy","recovery"]);
function syncSettingsAccess(){
  const signedIn=state===AppState.AUTH&&Boolean(currentUser);
  accountDialog.querySelectorAll("[data-settings-auth]").forEach(el=>el.hidden=!signedIn);
}
function focusSettingsPage(page){
  if(page==="overview"){$("settingsOverviewHeading").focus({preventScroll:true});return;}
  if(settingsMobile.matches){
    const view=$(settingsPages[page]);
    const heading=view.querySelector("h2")||view.querySelector("h3");
    if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});return;}
    view.tabIndex=-1;view.focus({preventScroll:true});return;
  }
  const section=settingsParents[page]||page;
  const nav=accountDialog.querySelector('[data-settings-page="'+section+'"]');
  (nav&&!nav.hidden?nav:$("accountBack")).focus();
}
function customizationKey(){return "borai-customization:v1:" + String(currentUser?.id||currentUser?.email||"guest");}
function readCustomization(){
  if(state!==AppState.AUTH||!currentUser)return null;
  try{
    const data=JSON.parse(localStorage.getItem(customizationKey())||"null");
    if(!data||typeof data!=="object")return null;
    return {
      nickname:typeof data.nickname==="string"?data.nickname.slice(0,60):"",
      tone:["natural","professional","direct"].includes(data.tone)?data.tone:"natural",
      length:["short","balanced","detailed"].includes(data.length)?data.length:"balanced"
    };
  }catch{return null;}
}
let recoveryViewVersion=0;
function clearIssuedRecoveryCode(){
  recoveryViewVersion++;
  $("issuedRecoveryCode").value="";
  $("issuedRecoveryCodeField").hidden=true;
  $("recoveryManageStatus").textContent="";
}
function accountView(page="home",focus=true){
  clearIssuedRecoveryCode();
  if(page==="overview"&&!settingsMobile.matches)page="general";
  if(page!=="overview"&&(!Object.hasOwn(settingsPages,page)||settingsSignedInPages.has(page)&&!(state===AppState.AUTH&&currentUser)))page="general";
  accountDialog.dataset.settingsScreen=page;
  $("accountBack").hidden=page==="overview";
  syncSettingsAccess();
  for(const [name,id] of Object.entries(settingsPages))$(id).hidden=name!==page;
  if(page==="home")renderProfileEditor();
  const section=settingsParents[page]||page;
  accountDialog.querySelectorAll("[data-settings-page]").forEach(el=>el.setAttribute("aria-current",el.dataset.settingsPage===section?"page":"false"));
  $("accountBack").dataset.page=page;
  $("accountBack").setAttribute("aria-label",settingsParents[page]||settingsMobile.matches?"Kembali ke pengaturan":"Kembali ke chat");
  if(history.state?.overlay==="account"&&!history.state?.dialog)history.replaceState({...history.state,accountPage:page},"",location.href);
  if(accountDialog.open){
    $("accountDialog").querySelector(".account-scroll").scrollTop=0;
    if(focus)focusSettingsPage(page);
  }
}
function showSettingsPage(page){
  accountView(page,false);
  if(!accountDialog.open)accountDialog.showModal();
  focusSettingsPage($("accountBack").dataset.page);
}
function openSettingsPage(page,launcher){
  if(!inChatView())return;
  accountLauncher=launcher;
  if(drawerOpen){
    closeDrawerDom(false);
    if(history.state?.overlay==="drawer")history.replaceState({borai:1,route:currentRoute()},"",location.href);
  }
  if(history.state?.overlay!=="account")history.pushState({borai:1,overlay:"account",accountPage:page,route:currentRoute()},"",location.href);
  showSettingsPage(page);
}
function leaveSettingsFor(action){
  accountAfterClose=action;
  closeAccount();
}
function closeAccount(){
  if(!accountDialog.open)return;
  if(history.state?.overlay==="account"){if(history.state.settingsDetail)history.go(-2);else history.back();}else accountDialog.close();
}
function profilePhotoDataUrl(file){
  return new Promise((resolve,reject)=>{
    if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)){reject(new Error("Foto harus JPG, PNG, atau WebP."));return;}
    if(file.size>10*1024*1024){reject(new Error("Ukuran foto maksimal 10 MB."));return;}
    createImageBitmap(file).then(bitmap=>{
      if(bitmap.width*bitmap.height>40000000){bitmap.close?.();reject(new Error("Foto profil gagal diproses."));return;}
      const side=Math.min(bitmap.width,bitmap.height),sx=(bitmap.width-side)/2,sy=(bitmap.height-side)/2;
      const canvas=document.createElement("canvas");canvas.width=256;canvas.height=256;
      const context=canvas.getContext("2d");
      if(!context){bitmap.close?.();reject(new Error("Foto profil gagal diproses."));return;}
      context.drawImage(bitmap,sx,sy,side,side,0,0,256,256);bitmap.close?.();
      try{resolve(canvas.toDataURL("image/jpeg",0.82));}catch{reject(new Error("Foto profil gagal diproses."));}
    }).catch(()=>reject(new Error("Foto profil gagal diproses.")));
  });
}
$("profilePhotoButton").addEventListener("click",()=>$("profilePhotoInput").click());
$("profilePhotoInput").addEventListener("change",async event=>{
  const file=event.target.files?.[0];event.target.value="";if(!file)return;
  try{const photo=await profilePhotoDataUrl(file);writeProfileSettings({photo});renderAuth();renderProfileEditor();toast("Foto profil berhasil diperbarui.");}
  catch(error){toast(error.message||"Foto profil gagal diproses.");}
});
$("profileForm").addEventListener("submit",event=>{
  event.preventDefault();const username=$("profileUsername").value.trim().replace(/\s+/g," ");
  if(!username||Array.from(username).length>32){toast("Username harus diisi (maksimal 32 karakter).");$("profileUsername").focus();return;}
  try{writeProfileSettings({username});renderAuth();renderProfileEditor();toast("Profil berhasil disimpan.");}
  catch{toast("Profil tidak dapat disimpan karena penyimpanan browser penuh.");}
});
$("removeProfilePhoto").addEventListener("click",()=>{
  try{writeProfileSettings({photo:""});renderAuth();renderProfileEditor();toast("Foto profil dihapus.");}
  catch{toast("Profil tidak dapat disimpan karena penyimpanan browser penuh.");}
});
$("userProfile").addEventListener("click",()=>{
  if(state!==AppState.AUTH||!currentUser)return;
  openSettingsPage(settingsEntryPage(),$("userProfile"));
});
$("openSettings").addEventListener("click",()=>openSettingsPage(settingsEntryPage(),$("openSettings")));
for(const button of accountDialog.querySelectorAll("[data-settings-page]")){
  button.addEventListener("click",()=>{
    const page=button.dataset.settingsPage;
    if(settingsSignedInPages.has(page)&&!(state===AppState.AUTH&&currentUser))return;
    if(settingsMobile.matches&&accountDialog.dataset.settingsScreen==="overview"&&history.state?.overlay==="account"&&!history.state.settingsDetail)
      history.pushState({...history.state,accountPage:page,settingsDetail:true},"",location.href);
    accountView(page);
  });
}
$("settingsViewArchive").addEventListener("click",()=>leaveSettingsFor(()=>{
  $("toggleArchived").click();
  if(isDrawerMode())openDrawer();else setSidebarCollapsed(false,{focus:"historyHeading"});
}));
$("settingsDeleteHistory").addEventListener("click",()=>leaveSettingsFor(()=>$("clearHistory").click()));
$("settingsIntegrations").addEventListener("click",()=>leaveSettingsFor(()=>openIntegrationCatalog("connectors")));
$("accountClose").addEventListener("click",closeAccount);
function settingsBack(){
  const parent=settingsParents[$("accountBack").dataset.page];
  if(parent){accountView(parent);return;}
  if(settingsMobile.matches&&accountDialog.dataset.settingsScreen!=="overview"){
    if(history.state?.settingsDetail)history.back();else accountView("overview");
  }else closeAccount();
}
$("accountBack").addEventListener("click",settingsBack);
settingsMobile.addEventListener("change",()=>{if(accountDialog.open&&accountDialog.dataset.settingsScreen==="overview"&&!settingsMobile.matches)accountView("general");});
accountDialog.addEventListener("click",event=>{
  // Opening an existing account feature closes only the visible dialog; keep the
  // account history entry so Back from Memory can return to this account view.
  if(event.target.closest("#openMemory,#about")){
    returnToAccountOnChildClose = Boolean(event.target.closest("#about"));
    accountDialog.close();
  }
},true);
accountDialog.addEventListener("cancel",event=>{
  event.preventDefault();
  settingsBack();
});
accountDialog.addEventListener("close",()=>{
  clearIssuedRecoveryCode();
  const next=accountAfterClose;accountAfterClose=null;
  if(next&&inChatView()){next();return;}
  if(returnToAccountOnChildClose||memoryOpen||!inChatView())return;
  if(isDrawerMode()&&!drawerOpen)menuBtn.focus();
  else if(accountLauncher?.isConnected&&!accountLauncher.hidden)accountLauncher.focus();
});
$("openRecoveryCode").addEventListener("click",()=>accountView("recovery"));
async function manageRecoveryCode(action){
  clearIssuedRecoveryCode();
  const version=recoveryViewVersion;
  const issue=$("issueRecoveryCode"),revoke=$("revokeRecoveryCode");
  issue.disabled=true;revoke.disabled=true;
  try{
    const result=await postJson("/api/auth/recovery-code/"+action,{});
    if(version!==recoveryViewVersion||!accountDialog.open||state!==AppState.AUTH)return;
    if(action==="issue"){
      $("issuedRecoveryCode").value=result.code;
      $("issuedRecoveryCodeField").hidden=false;
      $("issuedRecoveryCode").focus();
      $("issuedRecoveryCode").select();
    }else $("recoveryManageStatus").textContent="Kode cadangan dibatalkan.";
  }catch(error){
    if(version===recoveryViewVersion&&accountDialog.open)
      $("recoveryManageStatus").textContent=error.message;
  }finally{issue.disabled=false;revoke.disabled=false}
}
$("issueRecoveryCode").addEventListener("click",()=>manageRecoveryCode("issue"));
$("revokeRecoveryCode").addEventListener("click",()=>manageRecoveryCode("revoke"));
$("recoveryLoginForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const input=$("recoveryLoginCode"),button=$("redeemRecoveryCode"),status=$("recoveryLoginStatus");
  button.disabled=true;status.textContent="";
  try{
    const {user}=await postJson("/api/auth/recovery-code/redeem",{code:input.value});
    currentUser=user;writeGuestFlag(false);
    setState(AppState.AUTH);await enterChat();
    toast("Berhasil masuk dengan kode cadangan. Buat kode baru dari profil.");
  }catch(error){status.textContent=error.message}
  finally{input.value="";button.disabled=false}
});

$("openCustomization").addEventListener("click",()=>{
  const prefs=readCustomization()||{nickname:"",tone:"natural",length:"balanced"};
  $("customNickname").value=prefs.nickname;$("customTone").value=prefs.tone;$("customLength").value=prefs.length;
  $("customizeStatus").textContent="";accountView("customize");$("customNickname").focus();
});
$("customizeForm").addEventListener("submit",event=>{
  event.preventDefault();if(state!==AppState.AUTH||!currentUser)return;
  const value={nickname:$("customNickname").value.trim().slice(0,60),tone:$("customTone").value,length:$("customLength").value};
  if(!["natural","professional","direct"].includes(value.tone)||!["short","balanced","detailed"].includes(value.length))return;
  try{localStorage.setItem(customizationKey(),JSON.stringify(value));$("customizeStatus").textContent="Tersimpan di perangkat ini. Akan diterapkan pada jawaban berikutnya.";}
  catch{$("customizeStatus").textContent="Browser tidak mengizinkan penyimpanan preferensi.";}
});
$("openPrivacy").addEventListener("click",()=>accountView("privacy"));

let githubConnection=null;
let githubConnectionLoading=false;
let githubConnectionRequest=0;
let connectorReadinessEnabled=false,connectorReadinessRequest=0;
let githubConnectConfigured=null;
function resetConnectorReadiness(){
  connectorReadinessRequest++;
  const el=$("githubConnectorReadiness");
  if(!el)return;
  el.hidden=true;el.textContent="";
}
function parseConnectorReadiness(data){
  if(data?.version!==1||!Array.isArray(data.connectors)||data.connectors.length>16)return null;
  const github=data.connectors.find(item=>item?.id==="github");
  if(!github||typeof github.configured!=="boolean"||typeof github.chatReadConfigured!=="boolean"||
     typeof github.liveAccessVerified!=="boolean"||typeof github.scheduledActions!=="boolean"||
     typeof github.writeActions!=="boolean"||!["not_connected","recorded","expired"].includes(github.connection))return null;
  return github;
}
async function refreshConnectorReadiness(){
  const el=$("githubConnectorReadiness"),owner=currentUser?.id;
  if(!el)return;
  if(!connectorReadinessEnabled||state!==AppState.AUTH||!owner){resetConnectorReadiness();return;}
  const request=++connectorReadinessRequest;
  const visible=()=>request===connectorReadinessRequest&&state===AppState.AUTH&&currentUser?.id===owner&&pluginsDialog.open;
  el.hidden=false;el.textContent=pluginText("Memeriksa kesiapan konektor…");
  try{
    const response=await fetch(API+"/api/core/connectors",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(10000)});
    if(!visible())return;
    if(response.status===401){expireSession();return;}
    if(response.status===404){el.hidden=true;el.textContent="";return;}
    if(response.status===429){el.textContent=pluginText("Status konektor dibatasi. Coba lagi nanti.");return;}
    if(!response.ok)throw Error("connector_readiness_failed");
    const data=await response.json();
    if(!visible())return;
    const github=parseConnectorReadiness(data);
    if(!github)throw Error("invalid_connector_readiness");
    const parts=[
      pluginText(github.configured?"Server terkonfigurasi":"Konfigurasi server belum lengkap"),
      pluginText(github.connection==="recorded"?"Koneksi tercatat":github.connection==="expired"?"Koneksi kedaluwarsa":"Belum terhubung"),
      pluginText(github.chatReadConfigured?"Akses baca chat aktif":"Akses baca chat nonaktif"),
      pluginText(github.liveAccessVerified?"Akses live terverifikasi":"Akses live belum diverifikasi"),
      pluginText(github.writeActions||github.scheduledActions?"Aksi tulis atau terjadwal aktif":"Aksi tulis dan terjadwal nonaktif")
    ];
    el.textContent=pluginText("Kesiapan konektor (hanya baca)")+": "+parts.join(" · ");
  }catch{
    if(!visible())return;
    el.hidden=false;el.textContent=pluginText("Kesiapan konektor belum tersedia.");
  }
}
function resetGitHubConnection(){
  githubConnection=null;githubConnectionLoading=false;githubConnectionRequest++;githubConnectConfigured=null;
  resetConnectorReadiness();
  if($("githubReposDialog").open)$("githubReposDialog").close();
  $("githubConnectionStatus").textContent="Sign in with Google to connect GitHub.";
  $("githubConnectionMessage").textContent=pluginText("Connect GitHub to browse repositories authorized for this app. GitHub actions in chat are not available yet.");
  $("githubStatusDot").className="github-status-dot";
  $("githubConnect").textContent="Connect GitHub";$("githubConnect").disabled=state===AppState.AUTH;$("githubConnect").hidden=false;$("githubDisconnect").hidden=true;$("openGithubRepos").hidden=true;
}
async function refreshGitHubConnection(){
  if(state!==AppState.AUTH||!currentUser)return;
  const request=++githubConnectionRequest,owner=currentUser.id;githubConnectionLoading=true;
  $("githubConnectionStatus").textContent="Checking connection…";$("githubConnect").disabled=true;
  try{
    const data=await api("/api/github/connection");
    if(request!==githubConnectionRequest||state!==AppState.AUTH||currentUser?.id!==owner)return;
    githubConnection=Boolean(data.connected);
    $("githubConnectionStatus").textContent=githubConnection?(data.account?.login?"Connected · @"+data.account.login:"Connected"):"Not connected";
    $("githubConnectionMessage").textContent=pluginText(githubConnection
      ?githubChatToolsEnabled?"GitHub is connected. BOR AI can list repositories, review open issues, and read text files when you ask. It cannot make changes.":"GitHub is connected. You can browse repositories granted to the GitHub App. Chat actions are not available yet."
      :"Connect GitHub to browse repositories authorized for this app. GitHub actions in chat are not available yet.");
    $("githubStatusDot").className="github-status-dot "+(githubConnection?"is-connected":"");
    $("githubConnect").textContent=githubConnectConfigured===false?pluginText("Connection unavailable"):githubConnection?"Connect another account":"Connect GitHub";
    $("githubDisconnect").hidden=!githubConnection;
    $("openGithubRepos").hidden=!githubConnection;
    $("openGithubRepos").disabled=!githubConnection;
  }catch(error){
    if(request!==githubConnectionRequest||currentUser?.id!==owner)return;
    githubConnection=null;$("githubDisconnect").hidden=true;
    $("githubConnectionStatus").textContent="Connection status unavailable";
    $("githubConnectionMessage").textContent=error.message||"Could not check the GitHub connection.";
    $("githubStatusDot").className="github-status-dot has-error";
    $("openGithubRepos").hidden=true;
  }finally{if(request===githubConnectionRequest){githubConnectionLoading=false;$("githubConnect").disabled=githubConnectConfigured!==true}}
}
function connectGitHub(){
  if(state!==AppState.AUTH||!currentUser){toast("Masuk dengan Google terlebih dahulu.");return}
  if(githubConnectConfigured!==true||githubConnectionLoading)return;
  window.location.assign("/api/github/connect");
}
async function disconnectGitHub(){
  if(state!==AppState.AUTH||!currentUser||githubConnectionLoading)return;
  if(!window.confirm("Putuskan koneksi akun GitHub dari BOR AI?"))return;
  githubConnectionLoading=true;$("githubDisconnect").disabled=true;
  try{await api("/api/github/disconnect",{method:"POST"});toast("GitHub disconnected.");await refreshGitHubConnection();if(pluginsDialog.open)refreshConnectorReadiness();}
  catch(error){toast(error.message||"Gagal memutuskan koneksi GitHub.")}
  finally{githubConnectionLoading=false;$("githubDisconnect").disabled=false}
}

let githubRepositories=[];
let githubRepositoriesLoading=false,githubRepositoriesSeq=0;
let githubSelectedRepository=null;
function renderGitHubRepositories(){
  const list=$("githubReposList"),detail=$("githubRepoDetail");
  const query=$("githubRepoSearch").value.trim().toLowerCase();
  const visibility=$("githubRepoVisibility").value;
  const filtered=githubRepositories.filter(repo=>{
    const matchesQuery=[repo.fullName,repo.name,repo.description,repo.owner?.login].filter(Boolean).join(" ").toLowerCase().includes(query);
    const matchesVisibility=visibility==="all"||(visibility==="private"?repo.private:!repo.private);
    return matchesQuery&&matchesVisibility;
  }).sort((a,b)=>a.fullName.localeCompare(b.fullName));
  list.replaceChildren();
  if(!filtered.length){
    const empty=document.createElement("p");empty.className="github-repos-empty";empty.textContent=githubRepositories.length?"Tidak ada repository yang cocok dengan pencarian.":"Belum ada repository yang tersedia.";
    list.append(empty);
  }
  for(const repo of filtered){
    const button=document.createElement("button");button.type="button";button.className="github-repo-item"+(githubSelectedRepository?.id===repo.id?" is-active":"");
    const name=document.createElement("strong");name.textContent=repo.fullName;
    const meta=document.createElement("small");meta.textContent=(repo.private?"Private":"Public")+" · "+(repo.defaultBranch||"branch tidak diketahui");
    button.setAttribute("aria-pressed",String(githubSelectedRepository?.id===repo.id));button.append(name,meta);button.addEventListener("click",()=>selectGitHubRepository(repo));list.append(button);
  }
  $("githubReposSummary").textContent=githubRepositories.length+" repository tersedia";
  if(githubSelectedRepository&&!filtered.some(repo=>repo.id===githubSelectedRepository.id))clearGitHubRepositorySelection();
}
function clearGitHubRepositorySelection(){
  githubSelectedRepository=null;$("githubReposDialog").classList.remove("repo-selected");$("githubRepoDetailBack").hidden=true;
  $("githubRepoDetail").replaceChildren(Object.assign(document.createElement("p"),{textContent:pluginText("Select a repository to view its details.")}));
}
function selectGitHubRepository(repo){
  if(state!==AppState.AUTH||!currentUser||!githubConnection||!$("githubReposDialog").open||!githubRepositories.includes(repo))return;
  githubSelectedRepository=repo;renderGitHubRepositories();$("githubReposDialog").classList.add("repo-selected");$("githubRepoDetailBack").hidden=false;

  const detail=$("githubRepoDetail");detail.replaceChildren();
  const heading=document.createElement("h3");heading.textContent=repo.fullName;
  const description=document.createElement("p");description.className="github-repo-description";description.textContent=repo.description||"Tidak ada deskripsi.";
  const facts=document.createElement("dl");facts.className="github-repo-facts";
  const addFact=(label,value)=>{const wrap=document.createElement("div");const dt=document.createElement("dt");dt.textContent=label;const dd=document.createElement("dd");dd.textContent=value;wrap.append(dt,dd);facts.append(wrap)};
  addFact("Visibilitas",repo.private?"Private":"Public");
  addFact("Default branch",repo.defaultBranch||"Tidak diketahui");
  addFact("Pemilik",repo.owner?.login||repo.fullName.split("/")[0]);
  addFact("Izin isi",repo.permissions?.contents||"Tidak tersedia");
  addFact("Izin pull request",repo.permissions?.pullRequests||"Tidak tersedia");
  const link=document.createElement("a");link.className="github-repo-open";link.href="https://github.com/"+repo.fullName;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Buka di GitHub ↗";
  detail.append(heading,description,facts,link);heading.tabIndex=-1;if(window.matchMedia("(max-width:680px)").matches)heading.focus();
}
async function loadGitHubRepositories(){
  if(state!==AppState.AUTH||!currentUser||!githubConnection){toast("Connect the GitHub plugin first.");return}
  if(githubRepositoriesLoading)return;
  githubRepositoriesLoading=true;const owner=currentUser.id,seq=++githubRepositoriesSeq;
  const active=()=>state===AppState.AUTH&&currentUser?.id===owner&&seq===githubRepositoriesSeq&&$("githubReposDialog").open&&githubConnection===true;
  githubRepositories=[];clearGitHubRepositorySelection();$("githubReposList").replaceChildren();
  $("githubReposStatus").textContent="Memuat daftar repository…";
  $("githubReposRefresh").disabled=true;
  try{
    const installationData=await api("/api/github/installations");
    if(!active())return;const installations=Array.isArray(installationData.installations)?installationData.installations:[];
    const results=await Promise.all(installations.map(item=>api("/api/github/repositories?installation_id="+encodeURIComponent(item.id))));
    if(!active())return;const byId=new Map();
    for(const result of results)for(const repo of Array.isArray(result.repositories)?result.repositories:[])byId.set(repo.id,{...repo,owner:{login:repo.fullName.split("/")[0]}});
    githubRepositories=[...byId.values()];
    githubSelectedRepository=null;
    $("githubReposStatus").textContent=githubRepositories.length? "Pilih repository untuk melihat detailnya.":"Belum ada repository tersedia. Pastikan BOR AI sudah di-install pada akun atau organisasi GitHub yang benar.";
    $("githubRepoDetail").replaceChildren(Object.assign(document.createElement("p"),{textContent:"Pilih repository untuk melihat detailnya."}));
    renderGitHubRepositories();
  }catch(error){
    if(!active())return;$("githubReposStatus").textContent=error.message||"Daftar repository gagal dimuat.";
    $("githubReposList").replaceChildren();
    $("githubRepoDetail").replaceChildren(Object.assign(document.createElement("p"),{textContent:"Coba muat ulang. Jika masih gagal, periksa izin instalasi GitHub App."}));
  }finally{if(seq===githubRepositoriesSeq){githubRepositoriesLoading=false;$("githubReposRefresh").disabled=false}}
}
function openGitHubRepositories(){
  if(state!==AppState.AUTH||!currentUser){toast("Masuk dengan akun Google terlebih dahulu.");return}
  if(!githubConnection){toast("Connect the GitHub plugin first.");pluginsDialog.showModal();return}
  if(!$("githubReposDialog").open)$("githubReposDialog").showModal();
  loadGitHubRepositories();
}

/* ---------- 3. Google Sign-In ---------- */
const gsi={status:"idle",clientId:null,nonce:null,nonceAt:0,loading:null};
const NONCE_MAX_AGE_MS=4*60*1000; /* cookie nonce server berumur 5 menit */
const GSI_MESSAGES={
  loading:"Menyiapkan login Google…",
  "not-configured":"Login Google belum dikonfigurasi di server. Anda tetap bisa memakai Guest.",
  "sdk-failed":"Google Sign-In gagal dimuat (periksa koneksi atau pemblokir konten). Anda tetap bisa memakai Guest.",
  error:"Login Google belum siap. Anda tetap bisa memakai Guest."
};
function setGsiStatus(status,detail){
  gsi.status=status;
  const ready=status==="ready";
  const text=ready?"":(detail||GSI_MESSAGES[status]||"");
  $("googleButtonGate").hidden=!ready;$("googleDisabled").hidden=ready;
  $("googleReason").textContent=text;$("googleReason").hidden=!text;
  $("googleRetry").hidden=!(status==="sdk-failed"||status==="error");
  $("googleSideStatus").textContent=text;$("googleSideStatus").hidden=!text||(state===AppState.AUTH);
}
function waitForGsiSdk(){
  if(window.google?.accounts?.id)return Promise.resolve();
  return new Promise(resolve=>{
    const sdk=document.querySelector('script[src*="accounts.google.com/gsi/client"]');let done=false;
    const finish=()=>{if(!done){done=true;resolve()}};
    sdk?.addEventListener("load",finish,{once:true});sdk?.addEventListener("error",finish,{once:true});setTimeout(finish,7000);
  });
}
async function refreshNonce(){
  const d=await api("/api/auth/nonce");
  gsi.nonce=d.nonce;gsi.nonceAt=Date.now();
  window.google.accounts.id.initialize({client_id:gsi.clientId,nonce:gsi.nonce,auto_select:false,callback:handleGoogleCredential});
}
function renderGoogleButtons(){
  if(gsi.status!=="ready"||!window.google?.accounts?.id)return;
  const opts={theme:"filled_black",size:"large",shape:"pill",text:"continue_with"};
  window.google.accounts.id.renderButton($("googleButtonGate"),{...opts,width:260});
  window.google.accounts.id.renderButton($("googleButton"),{...opts,width:220});
}
async function loadAuthConfig(){
  const config=await api("/api/config");
  $("recoveryLogin").hidden=config.recoveryCodesEnabled!==true;
  $("openRecoveryCode").hidden=config.recoveryCodesEnabled!==true;
  return config;
}
function loadGoogle(force=false){
  if(state===AppState.AUTH)return Promise.resolve();
  if(gsi.loading)return gsi.loading;
  if(gsi.status==="ready"&&!force){renderGoogleButtons();return Promise.resolve()}
  gsi.loading=(async()=>{
    setGsiStatus("loading");
    try{
      const cfg=await loadAuthConfig();
      if(!cfg.googleSignInEnabled||!cfg.googleClientId){setGsiStatus("not-configured");return}
      gsi.clientId=cfg.googleClientId;
      await waitForGsiSdk();
      if(!window.google?.accounts?.id){setGsiStatus("sdk-failed");return}
      await refreshNonce();
      setGsiStatus("ready");renderGoogleButtons();
    }catch(e){setGsiStatus("error",e.message?("Login Google belum siap: "+e.message):undefined)}
  })().finally(()=>{gsi.loading=null});
  return gsi.loading;
}
/* Nonce sisi server kedaluwarsa 5 menit: perbarui diam-diam agar halaman yang dibiarkan terbuka tetap bisa login. */
async function refreshNonceIfStale(){
  if(gsi.status!=="ready"||state===AppState.AUTH||document.hidden)return;
  if(Date.now()-gsi.nonceAt<NONCE_MAX_AGE_MS)return;
  try{await refreshNonce();renderGoogleButtons()}catch{}
}
setInterval(refreshNonceIfStale,60*1000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)refreshNonceIfStale()});

async function handleGoogleCredential(result){
  try{
    const d=await postJson("/api/auth/google",{credential:result.credential,nonce:gsi.nonce});
    currentUser=d.user;writeGuestFlag(false);
    setState(AppState.AUTH);await enterChat();toast("Berhasil masuk dengan Google");
  }catch(e){
    toast(e.message||"Login Google gagal");
    if(state!==AppState.AUTH)refreshNonce().then(renderGoogleButtons).catch(()=>{});
  }
}
async function signOut(){
  resetPushSettings();
  try{await api("/api/auth/logout",{method:"POST",headers:{"Content-Type":"application/json"}})}
  catch{toast("Gagal keluar dari akun");void refreshCoreTasksAvailability();return}
  try{window.google?.accounts?.id?.disableAutoSelect()}catch{}
  clearSessionData();writeGuestFlag(false);
  if(accountDialog.open)accountDialog.close();
  history.replaceState({borai:1},"",location.pathname+location.search);
  setState(AppState.UNAUTH);loadGoogle(true);
}

/* ---------- 4. Router (hash) + History API ---------- */
const ROUTE_RE=/^#\/c\/([a-zA-Z0-9-]{8,80})$/;
const currentRoute=()=>{const m=ROUTE_RE.exec(location.hash);return m?{name:"chat",id:m[1]}:{name:"new"}};
const routeHash=r=>r.name==="chat"?"#/c/"+r.id:"#/";
const hashNow=()=>location.hash||"#/";
function pushRoute(r){if(routeHash(r)!==hashNow())history.pushState({borai:1,route:r},"",routeHash(r));syncMenuButton()}
function replaceRoute(r){
  const fromProject=Boolean(history.state?.fromProject)&&routeHash(r)===hashNow();
  history.replaceState({borai:1,route:r,fromProject},"",routeHash(r));syncMenuButton();
}
/* Inside a project chat the menu button becomes Back (to that project's page). */
const projectOfChat=()=>{const m=/^#\/c\/pc-([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})-/.exec(location.hash);return m?"project-"+m.slice(1).join("-"):null};
function syncMenuButton(){
  const button=$("menuBtn"),back=Boolean(projectOfChat());
  if(back===button.classList.contains("back-mode"))return;
  button.classList.toggle("back-mode",back);
  button.querySelector("use").setAttribute("href","/workspace-icons.svg#"+(back?"back":"menu"));
  button.setAttribute("aria-label",back?"Kembali ke proyek":"Buka menu");
}
window.addEventListener("hashchange",syncMenuButton);
/* Pindah rute dari aksi pengguna. Jika drawer terbuka, entri drawer DIGANTI (bukan ditumpuk) agar Back kembali ke rute sebelumnya. */
function commitRoute(r){
  if(drawerOpen){
    if(routeHash(r)===hashNow()){closeDrawer();return}
    closeDrawerDom();replaceRoute(r);return;
  }
  pushRoute(r);
}
async function applyRoute(){
  if(!inChatView())return;
  const r=currentRoute();
  if(r.name==="chat"){
    let ok=false;
    if(conversations.some(c=>c.id===r.id))ok=await showChat(r.id);
    else if(state===AppState.AUTH)ok=await openRemoteChat(r.id);
    if(ok||ok===null)return;
    toast("Chat tidak ditemukan");replaceRoute({name:"new"});
  }
  resetChatView();renderHistory();
}
async function openRemoteChat(cid){
  try{
    const d=await api("/api/conversations/"+encodeURIComponent(cid));
    if(!conversations.some(c=>c.id===cid))conversations.push({id:cid,serverId:cid,title:d.conversation?.title||"Percakapan",pinned:Boolean(d.conversation?.pinned),messages:hydrateChatImageTurns(d.messages,d.imageJobs),truncated:Boolean(d.truncated),updated:(d.conversation?.updated_at||0)*1000,loaded:true});
    return showChat(cid);
  }catch{return false}
}
/* Phone Back closes the panel on top first. Account, Memory, the drawer and
   Projects keep their own history entries; these dialogs get one here. */
{
  let closingOwnEntry=false;
  const ids=["imageDialog","pluginsDialog","githubReposDialog","creativeVoice","aboutDialog","coreTasksDialog","studioEvidenceDialog","automationHubDialog","reminderDialog","aiJobsDialog"];
  const dialogs=ids.map(id=>$(id)).filter(Boolean),stack=[];
  window.addEventListener("popstate",event=>{
    if(closingOwnEntry){closingOwnEntry=false;event.stopImmediatePropagation();return;}
    const top=stack.at(-1);
    if(!top||history.state?.dialog===top.id)return;
    event.stopImmediatePropagation();stack.pop();
    if(top===$("coreTasksDialog"))closeCoreTasks();else if(top===$("studioEvidenceDialog"))closeStudioEvidence();else top.close();
  },{capture:true});
  const watch=new MutationObserver(records=>{
    for(const {target} of records){
      const index=stack.indexOf(target);
      if(target.open&&index<0){
        stack.push(target);
        // Keep the fields underneath (e.g. the account overlay) on the new entry.
        history.pushState({...history.state,borai:1,dialog:target.id},"",location.href);
      }else if(!target.open&&index>=0){
        // Closed by its own button: drop the entry unless something navigated on.
        stack.splice(index,1);
        setTimeout(()=>{if(history.state?.dialog===target.id){closingOwnEntry=true;history.back();}},0);
      }
    }
  });
  for(const dialog of dialogs)watch.observe(dialog,{attributes:true,attributeFilter:["open"]});
}
window.addEventListener("popstate",e=>{
  if($("coreTasksDialog").open)closeCoreTasks();
  const s=e.state;
  if(s?.overlay==="modules"&&s.mode==="projects"&&workspaceModuleMode==="projects"&&$("workspaceModulesDialog").open&&projectRows.size&&!projectCreating){
    if(s.project&&projectRows.has(s.project)){
      const entry=projectRows.get(s.project);$("projectSearch").value="";filterProjectRows();
      openProjectPage(entry.project,entry.owner,entry.active,{recordHistory:false});
    }else collapseProjectRow();
    return;
  }
  closeWorkspaceModules();closeStudioEvidence();
  syncMenuButton();
  if(s?.overlay==="modules"){
    if(drawerOpen)closeDrawerDom(false);
    openWorkspaceModules(s.mode,{fromHistory:true,project:s.project});return;
  }
  if(memoryOpen&&s?.overlay!=="memory"){
    closeMemoryDom(s?.overlay!=="account");
    if(s?.overlay==="account"&&inChatView()&&!accountDialog.open){showSettingsPage(s.accountPage||"data");}
    return;
  }
  if(s?.overlay==="memory"){if(state===AppState.AUTH&&!memoryOpen)openMemoryDom();return}
  if(s?.overlay==="account"){
    if(inChatView()){if(accountDialog.open)accountView(s.accountPage||settingsEntryPage());else showSettingsPage(s.accountPage||settingsEntryPage());}
    return;
  }
  if(accountDialog.open){accountDialog.close();return}
  if(drawerOpen&&s?.overlay!=="drawer"){closeDrawerDom();return}           /* Back menutup drawer */
  if(s?.overlay==="drawer"){if(isDrawerMode()&&inChatView()&&!drawerOpen)openDrawerDom();return} /* Forward ke entri drawer */
  applyRoute();                                                              /* prioritas 3: rute in-app */
});

/* ---------- 5. Drawer (<=1024px) ---------- */
const mq=window.matchMedia("(max-width:1024px)");
let drawerOpen=false,lastFocus=null;
const isDrawerMode=()=>mq.matches;
const SIDEBAR_PREF="borai-sidebar-collapsed";
let sidebarCollapsed=false;
try{sidebarCollapsed=localStorage.getItem(SIDEBAR_PREF)==="true";}catch{}
function syncSidebarPresentation(){
  const collapsed=!isDrawerMode()&&sidebarCollapsed;
  $("app").dataset.sidebarCollapsed=String(collapsed);
  const toggle=$("sidebarCollapse");
  toggle.setAttribute("aria-expanded",String(!collapsed));
  const label=collapsed?"Expand sidebar":"Collapse sidebar";
  const name=window.BORLocale?.translate(label)||label;
  toggle.setAttribute("aria-label",name);toggle.title=name;
}
function setSidebarCollapsed(collapsed,{persist=true,focus=null}={}){
  sidebarCollapsed=Boolean(collapsed);
  if(persist)try{localStorage.setItem(SIDEBAR_PREF,String(sidebarCollapsed));}catch{}
  syncSidebarPresentation();
  if(focus&&!isDrawerMode())$(focus)?.focus();
}
$("sidebarCollapse").addEventListener("click",()=>setSidebarCollapsed(!sidebarCollapsed));
$("railSearch").addEventListener("click",()=>setSidebarCollapsed(false,{focus:"historySearch"}));
$("railHistory").addEventListener("click",()=>setSidebarCollapsed(false,{focus:"historyHeading"}));
$("railSignIn").addEventListener("click",()=>setSidebarCollapsed(false,{focus:"googleButton"}));
function syncInert(){
  const dm=isDrawerMode();
  sidebar.inert=dm&&!drawerOpen;workspace.inert=dm&&drawerOpen;
  if(dm&&drawerOpen){sidebar.setAttribute("role","dialog");sidebar.setAttribute("aria-modal","true");}
  else{sidebar.removeAttribute("role");sidebar.removeAttribute("aria-modal");}
  syncSidebarPresentation();
}
function openDrawerDom(){
  if(drawerOpen)return;
  drawerOpen=true;lastFocus=document.activeElement;
  sidebar.classList.add("open");backdrop.hidden=false;document.body.classList.add("drawer-open");
  menuBtn.setAttribute("aria-expanded","true");menuBtn.setAttribute("aria-label","Tutup menu");
  syncInert();$("drawerClose").focus();
}
function closeDrawerDom(restoreFocus=true){
  if(!drawerOpen)return;
  drawerOpen=false;
  sidebar.classList.remove("open");backdrop.hidden=true;document.body.classList.remove("drawer-open");
  menuBtn.setAttribute("aria-expanded","false");menuBtn.setAttribute("aria-label","Buka menu");
  syncInert();
  if(restoreFocus&&lastFocus&&lastFocus.isConnected&&!sidebar.contains(lastFocus))lastFocus.focus();
  else if(restoreFocus)menuBtn.focus();
}
function openDrawer(){
  if(!isDrawerMode()||drawerOpen||!inChatView())return;
  history.pushState({borai:1,overlay:"drawer",route:currentRoute()},"",location.href);
  openDrawerDom();
}
function closeDrawer(){
  if(!drawerOpen)return;
  if(history.state?.overlay==="drawer")history.back(); /* popstate yang menutup DOM */
  else closeDrawerDom();
}
menuBtn.addEventListener("click",()=>{
  const project=projectOfChat();
  if(project&&!drawerOpen){
    if(history.state?.fromProject)history.back();else openWorkspaceModules("projects",{project});
    return;
  }
  drawerOpen?closeDrawer():openDrawer();
});
$("drawerClose").addEventListener("click",closeDrawer);
backdrop.addEventListener("click",closeDrawer);
document.addEventListener("keydown",e=>{
  if(e.defaultPrevented||document.querySelector("dialog[open]"))return;
  if(e.key==="Escape"){
    if(memoryOpen){e.preventDefault();closeMemory();return;}
    if(drawerOpen){e.preventDefault();closeDrawer();}
    return;
  }
  if(e.key!=="Tab"||!drawerOpen||memoryOpen)return;
  const targets=[...sidebar.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,a[href],iframe,[tabindex]:not([tabindex="-1"])')].filter(el=>el.tabIndex>=0&&el.getClientRects().length&&!el.closest("[hidden],[inert]"));
  const first=targets[0],last=targets.at(-1);
  if(!first)return;
  if(e.shiftKey&&(document.activeElement===first||!sidebar.contains(document.activeElement))){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&(document.activeElement===last||!sidebar.contains(document.activeElement))){e.preventDefault();first.focus();}
});
mq.addEventListener("change",()=>{
  if(!isDrawerMode()&&drawerOpen){
    closeDrawerDom(false);
    if(history.state?.overlay==="drawer")history.replaceState({borai:1,route:currentRoute()},"",location.href);
    $("sidebarCollapse").focus();
  }
  syncInert();
});

/* ---------- 5b. Memori (opsional, hanya akun login) ---------- */
const memoryPanel=$("memoryPanel");let memoryOpen=false,memoryLastFocus=null;
let workspaceMemorySeq=0,workspaceMemorySnapshot=null,workspaceMemoryController=null,workspaceMemoryBusy=false;
function workspaceMemoryTarget(){
  if(state!==AppState.AUTH||!currentUser?.id||!workspaceMemoryEnabled)return null;
  const chat=conversations.find(c=>c.id===activeId);
  return chat?.serverId?{owner:currentUser.id,id:chat.serverId,epoch:coreTasksEpoch}:null;
}
function resetWorkspaceMemory(){
  workspaceMemorySeq++;workspaceMemoryController?.abort();workspaceMemoryController=null;
  workspaceMemorySnapshot=null;workspaceMemoryBusy=false;
  $("workspaceMemorySection").hidden=true;$("workspaceMemoryControls").hidden=true;
  $("workspaceMemoryStatus").textContent="";$("workspaceMemoryList").replaceChildren();
  $("workspaceMemoryInput").value="";$("workspaceMemoryFile").value="";$("workspaceMemoryToggle").checked=false;$("workspaceMemoryCount").textContent="0 / 30";
  $("workspaceMemoryRefresh").disabled=false;
}
function workspaceMemoryCurrent(target,seq){
  const current=workspaceMemoryTarget();
  return memoryOpen&&seq===workspaceMemorySeq&&current?.owner===target.owner&&current.id===target.id&&current.epoch===target.epoch;
}
function workspaceMemoryValid(d){
  return d?.available===true&&typeof d.enabled==="boolean"&&typeof d.optedIn==="boolean"&&typeof d.accountEnabled==="boolean"&&d.enabled===(d.optedIn&&d.accountEnabled)&&Array.isArray(d.items)&&d.items.length<=30&&d.limits?.maxItems===30&&d.items.every(m=>typeof m?.id==="string"&&/^[a-f0-9-]{36}$/.test(m.id)&&typeof m.content==="string"&&m.content.length>=3&&m.content.length<=200&&Number.isSafeInteger(m.created_at));
}
function renderWorkspaceMemory(d,target,seq){
  if(!workspaceMemoryCurrent(target,seq))return;
  if(!workspaceMemoryValid(d))throw Error("Respons memori workspace tidak valid.");
  workspaceMemorySnapshot={target,seq,data:d};$("workspaceMemoryControls").hidden=false;
  $("workspaceMemoryToggle").checked=d.optedIn;$("workspaceMemoryToggle").disabled=workspaceMemoryBusy||(!d.accountEnabled&&!d.optedIn);
  $("workspaceMemoryInput").disabled=workspaceMemoryBusy||!d.enabled;
  $("workspaceMemoryAdd").disabled=workspaceMemoryBusy||!d.enabled;
  $("workspaceMemoryClear").disabled=workspaceMemoryBusy||!d.items.length;
  $("workspaceMemoryExport").disabled=workspaceMemoryBusy||!d.items.length;
  $("workspaceMemoryRestore").disabled=workspaceMemoryBusy||!d.enabled||d.items.length>=30;
  $("workspaceMemoryRefresh").disabled=workspaceMemoryBusy;
  $("workspaceMemoryStatus").textContent=!d.accountEnabled?"Aktifkan memori akun untuk menggunakan memori workspace.":d.enabled?"Aktif untuk percakapan ini saja.":"Nonaktif untuk percakapan ini.";
  $("workspaceMemoryCount").textContent=d.items.length+" / "+d.limits.maxItems;
  const list=$("workspaceMemoryList");list.replaceChildren();
  for(const m of d.items){
    const li=document.createElement("li");li.className="memory-item";
    const span=document.createElement("span");span.textContent=m.content;
    const del=document.createElement("button");del.type="button";del.className="memory-del";del.textContent="Hapus";del.disabled=workspaceMemoryBusy;
    del.setAttribute("aria-label",uiLabel("Hapus memori workspace:")+" "+m.content);
    del.addEventListener("click",()=>{if(workspaceMemoryCurrent(target,seq))void mutateWorkspaceMemory({action:"delete",id:m.id});});
    const edit=document.createElement("button");edit.type="button";edit.className="memory-del";edit.textContent="Edit";edit.disabled=workspaceMemoryBusy||!d.enabled;
    edit.setAttribute("aria-label",uiLabel("Edit memori workspace:")+" "+m.content);
    edit.addEventListener("click",()=>{
      if(!workspaceMemoryCurrent(target,seq)||workspaceMemoryBusy||workspaceMemorySnapshot?.data!==d)return;
      const content=window.prompt((window.BORLocale?.translate("Edit memori untuk percakapan ini (maks. 200 karakter):")||"Edit memori untuk percakapan ini (maks. 200 karakter):"),m.content);
      if(content===null||content.trim()===m.content)return;
      if(!workspaceMemoryCurrent(target,seq)||workspaceMemoryBusy||workspaceMemorySnapshot?.data!==d)return;
      if(content.trim().length<3||content.trim().length>200){$("workspaceMemoryStatus").textContent="Isi memori harus 3–200 karakter.";return;}
      void mutateWorkspaceMemory({action:"edit",id:m.id,expectedContent:m.content,content:content.trim()});
    });
    li.append(span,edit,del);list.append(li);
  }
}
async function workspaceMemoryRequest(target,seq,options={}){
  const response=await fetch(API+"/api/core/workspace/memory?conversationId="+encodeURIComponent(target.id),{
    credentials:"same-origin",cache:"no-store",...options,signal:AbortSignal.any([options.signal,AbortSignal.timeout(10000)])
  });
  const d=await response.json();
  if(!workspaceMemoryCurrent(target,seq))throw Error("Workspace berubah.");
  if(response.status===401){expireSession();throw Error("Sesi tidak aktif.");}
  if(!response.ok)throw Error(d?.error||"Memori workspace belum tersedia.");
  return d;
}
async function loadWorkspaceMemory(){
  resetWorkspaceMemory();
  if(!memoryOpen||!workspaceMemoryEnabled||state!==AppState.AUTH)return;
  $("workspaceMemorySection").hidden=false;
  const target=workspaceMemoryTarget(),seq=workspaceMemorySeq;
  if(!target){$("workspaceMemoryStatus").textContent="Buka percakapan yang tersimpan untuk mengelola memori workspace.";return;}
  const controller=new AbortController();workspaceMemoryController=controller;
  $("workspaceMemoryStatus").textContent="Memuat memori workspace…";$("workspaceMemoryRefresh").disabled=true;
  try{
    const d=await workspaceMemoryRequest(target,seq,{signal:controller.signal});
    if(workspaceMemoryCurrent(target,seq))renderWorkspaceMemory(d,target,seq);
  }catch(e){if(workspaceMemoryCurrent(target,seq))$("workspaceMemoryStatus").textContent=e.message||"Memori workspace belum tersedia.";}
  finally{if(workspaceMemoryCurrent(target,seq))$("workspaceMemoryRefresh").disabled=false;}
}
async function mutateWorkspaceMemory(body){
  const snap=workspaceMemorySnapshot;
  if(!snap||workspaceMemoryBusy||!workspaceMemoryCurrent(snap.target,snap.seq))return;
  const {target,seq,data}=snap;
  workspaceMemoryBusy=true;renderWorkspaceMemory(data,target,seq);
  // Keep the user's pending checkbox intent visible while the server verifies it.
  if(body.action==="enable"||body.action==="disable")$("workspaceMemoryToggle").checked=body.action==="enable";
  $("workspaceMemoryStatus").textContent="Memverifikasi perubahan…";
  const controller=new AbortController();workspaceMemoryController=controller;
  try{
    const d=await workspaceMemoryRequest(target,seq,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:controller.signal});
    if(workspaceMemoryCurrent(target,seq)){
      workspaceMemoryBusy=false;renderWorkspaceMemory(d,target,seq);if(body.action==="add")$("workspaceMemoryInput").value="";
    }
  }catch(e){if(workspaceMemoryCurrent(target,seq)){workspaceMemoryBusy=false;renderWorkspaceMemory(data,target,seq);$("workspaceMemoryStatus").textContent=e.message||"Perubahan belum terkonfirmasi. Muat ulang sebelum mencoba lagi.";}}
}
$("workspaceMemoryRefresh").addEventListener("click",loadWorkspaceMemory);
$("workspaceMemoryToggle").addEventListener("change",e=>void mutateWorkspaceMemory({action:e.target.checked?"enable":"disable"}));
$("workspaceMemoryAdd").addEventListener("click",()=>{const content=$("workspaceMemoryInput").value.trim();if(content)void mutateWorkspaceMemory({action:"add",content});});
$("workspaceMemoryInput").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();$("workspaceMemoryAdd").click();}});
$("workspaceMemoryClear").addEventListener("click",()=>{if(confirm((window.BORLocale?.translate("Hapus semua memori workspace chat ini? Memori personal tidak ikut terhapus.")||"Hapus semua memori workspace chat ini? Memori personal tidak ikut terhapus.")))void mutateWorkspaceMemory({action:"clear"});});
$("workspaceMemoryExport").addEventListener("click",()=>{
  const snap=workspaceMemorySnapshot;
  if(!snap||workspaceMemoryBusy||!workspaceMemoryCurrent(snap.target,snap.seq))return;
  // A local export of the exact displayed snapshot. No session, credentials,
  // owner ID, internal memory IDs or automatic re-import.
  const bytes=JSON.stringify({version:1,kind:"bor-workspace-memory",items:snap.data.items.map(m=>({content:m.content}))},null,2);
  const url=URL.createObjectURL(new Blob([bytes],{type:"application/json"})),a=document.createElement("a");
  a.href=url;a.download="bor-workspace-memory.json";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$("workspaceMemoryRestore").addEventListener("click",()=>{const s=workspaceMemorySnapshot;if(s&&workspaceMemoryCurrent(s.target,s.seq)&&s.data.enabled&&!workspaceMemoryBusy)$("workspaceMemoryFile").click();});
$("workspaceMemoryFile").addEventListener("change",async e=>{
  const snap=workspaceMemorySnapshot,file=e.target.files?.[0];e.target.value="";
  if(!file||!snap||workspaceMemoryBusy||!workspaceMemoryCurrent(snap.target,snap.seq))return;
  try{
    if(file.size>32768)throw Error("Salinan terlalu besar.");
    const d=JSON.parse(await file.text());
    if(!workspaceMemoryCurrent(snap.target,snap.seq)||workspaceMemorySnapshot!==snap)return;
    if(d?.version!==1||d.kind!=="bor-workspace-memory"||Object.keys(d).length!==3||!Array.isArray(d.items)||d.items.length<1||d.items.length>30||!d.items.every(m=>m&&Object.keys(m).length===1&&typeof m.content==="string"&&m.content.length>=3&&m.content.length<=200))throw Error("Format salinan tidak valid.");
    if(!confirm("Tambahkan "+d.items.length+" memori dari salinan ke percakapan aktif ini? Pastikan isi dan tujuan workspace benar."))return;
    if(workspaceMemoryCurrent(snap.target,snap.seq)&&workspaceMemorySnapshot===snap)await mutateWorkspaceMemory({action:"restore",items:d.items});
  }catch(error){if(workspaceMemoryCurrent(snap.target,snap.seq))$("workspaceMemoryStatus").textContent=error.message||"Salinan tidak dapat dipulihkan.";}
});
function memoryErr(message){const el=$("memoryError");el.textContent=message||"";el.hidden=!message}
function renderMemory(data){
  if(!Array.isArray(data?.memories)||!Number.isInteger(data?.limits?.maxItems))throw new Error("Gagal memuat memori.");
  $("memoryToggle").checked=Boolean(data.enabled);
  const list=$("memoryList");list.replaceChildren();
  $("memoryEmpty").hidden=data.memories.length>0;
  for(const m of data.memories){
    const li=document.createElement("li");li.className="memory-item";
    const text=document.createElement("span");text.dataset.noTranslate="";text.textContent=m.content;
    const del=document.createElement("button");del.type="button";del.className="memory-del";del.textContent="Hapus";del.setAttribute("aria-label",(window.BORLocale?.translate("Hapus memori:")||"Hapus memori:")+" "+m.content);
    del.addEventListener("click",async()=>{try{await api("/api/memory/"+encodeURIComponent(m.id),{method:"DELETE"});memoryErr("");await loadMemory()}catch(e){memoryErr(e.message)}});
    li.append(text,del);list.append(li);
  }
  $("memoryCount").textContent=data.memories.length+" / "+data.limits.maxItems;
  $("memoryClearAll").hidden=!data.memories.length;
}
async function loadMemory(){
  try{renderMemory(await api("/api/memory"));memoryErr("")}
  catch(e){memoryErr(e.code==="memory_unavailable"?"Memori belum tersedia di server (migrasi database belum diterapkan).":(e.message||"Gagal memuat memori."))}
}
function openMemoryDom(){
  if(memoryOpen)return;
  memoryOpen=true;memoryLastFocus=document.activeElement;memoryPanel.hidden=false;
  void loadWorkspaceMemory();
  document.body.classList.add("drawer-open");$("app").inert=true;$("memoryInput").value="";memoryErr("");$("memoryClose").focus();
}
function closeMemoryDom(restoreFocus=true){
  if(!memoryOpen)return;
  memoryOpen=false;resetWorkspaceMemory();memoryPanel.hidden=true;$("app").inert=false;
  if(!drawerOpen)document.body.classList.remove("drawer-open");
  if(restoreFocus&&memoryLastFocus&&memoryLastFocus.isConnected)memoryLastFocus.focus();
}
function openMemory(){
  if(state!==AppState.AUTH){toast("Masuk dengan Google untuk memakai Memori.");return}
  if(memoryOpen)return;
  history.pushState({borai:1,overlay:"memory",route:currentRoute()},"",location.href);
  openMemoryDom();loadMemory();
}
function closeMemory(){if(!memoryOpen)return;if(history.state?.overlay==="memory")history.back();else closeMemoryDom()}
async function addMemoryItem(){
  const input=$("memoryInput");const content=input.value.trim();if(!content)return;
  try{await postJson("/api/memory",{content});input.value="";memoryErr("");await loadMemory()}
  catch(e){memoryErr(e.message)}
}
/* ---------- Daily usage visibility ---------- */
async function loadUsage(){
  const summary=$("usageSummary"),error=$("usageError"),fill=$("usageFill"),reset=$("usageReset");
  summary.textContent="Memuat penggunaan…";error.hidden=true;fill.style.width="0%";
  try{
    if(state===AppState.GUEST)await api("/api/guest/session",{method:"POST",timeoutMs:10000});
    const d=await api("/api/usage");
    const percent=d.limit>0?Math.min(100,Math.round(d.used/d.limit*100)):0;
    const isolated=d.scope==="user"&&d.independentFeatureQuotas===true;
    summary.textContent=(d.scope==="user"?"Akun Google":"Guest")+" · "+d.used+" / "+d.limit+(isolated?" pesan standar":" unit");
    fill.style.width=percent+"%";
    $("usageRemaining").textContent=d.remaining+(isolated?" pesan standar tersisa hari ini (bukan jaminan kapasitas AI).":" unit tersisa dalam kuota akun hari ini (bukan jaminan kapasitas AI).");
    if(d.capacity==="shared_limit"){error.textContent="Kapasitas AI bersama tidak mencukupi saat ini. Kuota akun yang tersisa belum tentu dapat digunakan sebelum kapasitas tersedia.";error.hidden=false;}
    else if(d.capacity==="unknown"||!d.capacity){error.textContent="Kapasitas AI bersama belum dapat dipastikan.";error.hidden=false;}
    else if(d.capacity==="account_limit"){error.textContent=isolated?"Kuota chat standar harian tercapai; fitur terpisah mengikuti kuota dan kapasitas masing-masing.":"Kuota akun harian sudah mencapai batas.";error.hidden=false;}
    if(d.scope==="user"&&d.features?.multiAgent){
      const feature=d.features.multiAgent;
      $("usageRemaining").textContent+=(isolated?" Reasoning / Multi-agent: ":" Multi-agent: ")+feature.used+" / "+feature.limit+" giliran; mode standar tetap mengikuti kuota akun dan kapasitas layanan.";
    }
    if(d.scope==="user"){
      for(const [key,label] of [["files","Analisis file"],["vision","Analisis foto"],["webSearch","Web Search"]]){
        const feature=d.features?.[key];
        if(feature)$( "usageRemaining").textContent+=" "+label+": "+feature.used+" / "+feature.limit+" giliran.";
      }
    }
    if(d.scope==="guest"){summary.textContent="Akses tanpa login";fill.style.width="0%";$("usageRemaining").textContent="Masuk untuk melihat kuota akun dan menyimpan riwayat.";} 
    reset.textContent="Reset "+new Date(d.resetsAt).toLocaleString("id-ID",{timeZone:"Asia/Jakarta",hour:"2-digit",minute:"2-digit",day:"numeric",month:"short"})+" WIB";
  }catch(e){
    summary.textContent="Penggunaan belum dapat ditampilkan.";
    error.textContent=e.code==="usage_unavailable"?"Data penggunaan belum tersedia di server.":e.message;
    error.hidden=false;
    $("usageRemaining").textContent="";
    reset.textContent="";
  }
}
$("openUsage").addEventListener("click",()=>{
  const panel=$("usagePanel");
  panel.hidden=!panel.hidden;
  $("openUsage").setAttribute("aria-expanded",String(!panel.hidden));
  if(!panel.hidden)loadUsage();
});
$("refreshUsage").addEventListener("click",loadUsage);

$("openMemory").addEventListener("click",openMemory);
$("memoryClose").addEventListener("click",closeMemory);
memoryPanel.addEventListener("click",e=>{if(e.target===memoryPanel)closeMemory()});
$("memoryToggle").addEventListener("change",async e=>{
  const want=e.target.checked;
  try{await api("/api/memory/settings",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled:want})});memoryErr("");void loadWorkspaceMemory()}
  catch(err){e.target.checked=!want;memoryErr(err.message)}
});
$("memoryAdd").addEventListener("click",addMemoryItem);
$("memoryInput").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();addMemoryItem()}});
$("memoryClearAll").addEventListener("click",async()=>{
  if(!confirm((window.BORLocale?.translate("Hapus semua memori? Tindakan ini tidak bisa dibatalkan.")||"Hapus semua memori? Tindakan ini tidak bisa dibatalkan.")))return;
  try{await api("/api/memory",{method:"DELETE"});memoryErr("");await loadMemory()}catch(e){memoryErr(e.message)}
});

/* ---------- 6. Chat ---------- */
function sidebarIcon(name,size=18){
  const namespace="http://www.w3.org/2000/svg";
  const icon=document.createElementNS(namespace,"svg");
  icon.setAttribute("class","ui-icon");
  icon.setAttribute("aria-hidden","true");
  icon.setAttribute("width",size);
  icon.setAttribute("height",size);
  const use=document.createElementNS(namespace,"use");
  use.setAttribute("href","/workspace-icons.svg#"+name);
  icon.append(use);
  return icon;
}
const sortedConversations=()=>[...conversations].sort((a,b)=>Number(Boolean(b.pinned))-Number(Boolean(a.pinned))||(b.updated||0)-(a.updated||0)||String(b.id).localeCompare(String(a.id)));
function renderNavigationMatches(){
  const input=$("historySearch"),section=$("navigationMatches"),list=$("navigationMatchList");
  const query=input.value.trim().toLocaleLowerCase();list.replaceChildren();section.hidden=true;
  if(!query||!inChatView())return;
  const ids=["newChat","sidebarLibrary","sidebarProjects","sidebarWorkspace","sidebarForge","sidebarTasks","sidebarAiJobs","openPlugins","sidebarMemory","openSettings","userProfile"];
  for(const key of ids){
    const target=$(key);
    if(!target||target.hidden||target.disabled||target.style.display==="none")continue;
    const label=key==="userProfile"?(window.BORLocale?.translate("Pengaturan")||"Settings"):target.querySelector("span:last-of-type")?.textContent?.trim()||target.textContent.trim();
    const aliases=key==="openPlugins"?" connections connectors plugins integrations mcp ":key==="sidebarMemory"?" memory memori ":key==="userProfile"?" settings pengaturan account profile "+target.textContent:"";
    if(!(label+" "+aliases).toLocaleLowerCase().includes(query))continue;
    const button=document.createElement("button");button.type="button";button.className="navigation-match";
    button.textContent=label;button.addEventListener("click",()=>{
      if(target.hidden||target.disabled||target.style.display==="none")return;
      target.focus();target.click();
    });list.append(button);
  }
  section.hidden=!list.children.length;
}
function renderHistory(){
  const nav=$("history"),previousFocus=document.activeElement;
  const focusedRow=nav.contains(previousFocus)?previousFocus.closest(".history-row"):null;
  const focusedId=focusedRow?.dataset.conversationId;
  const focusedOptions=Boolean(previousFocus?.closest?.(".history-menu"));
  nav.replaceChildren();renderNavigationMatches();
  if(!inChatView()){$("historyCount").textContent="";return}
  $("historyLabel").textContent=archivedView?"Arsip":state===AppState.AUTH?"Riwayat akun":"Sesi ini · Guest Mode";
  // Project chats live on the Projects screen, not in the sidebar history.
  const listed=conversations.filter(c=>!/^(project|pc)-/.test(String(c.serverId||"")));
  $("historyCount").textContent=listed.length?String(listed.length):"";
  const archiveToggle=$("toggleArchived");
  const archiveLabel=archivedView?"Lihat riwayat":"Lihat arsip";
  archiveToggle.querySelector("use").setAttribute("href",archivedView?"/workspace-icons.svg#clock":"/workspace-icons.svg#archive");
  archiveToggle.querySelector("span").textContent=window.BORLocale?.translate?.(archiveLabel)||archiveLabel;
  $("settingsArchiveLabel").textContent=window.BORLocale?.translate?.(archiveLabel)||archiveLabel;
  archiveToggle.setAttribute("aria-pressed",String(archivedView));
  const query=historyQuery.toLocaleLowerCase();
  const visible=sortedConversations().filter(c=>listed.includes(c)&&Boolean(c.archived)===archivedView&&(!query||String(c.title||"").toLocaleLowerCase().includes(query)||(state===AppState.GUEST&&c.messages.some(m=>String(m.content||"").toLocaleLowerCase().includes(query)))));
  for(const c of visible){
    const row=document.createElement("div");row.className="history-row";row.dataset.conversationId=c.id;
    const pending=historyMetadataPending.has(c.id);if(pending){row.dataset.pending="true";row.setAttribute("aria-busy","true");}
    const b=document.createElement("button");b.className="history-item"+(c.id===activeId?" active":"");b.type="button";
    if(c.id===activeId)b.setAttribute("aria-current","page");
    const icon=sidebarIcon(c.pinned?"pin":"messages-square",16);
    const title=document.createElement("span");title.textContent=window.BORLocale?.translateTitle?.(c.title||"Percakapan baru")||(c.title||"Percakapan baru");
    b.append(icon,title);b.dataset.noTranslateAttributes="";b.title=c.title||uiLabel("Percakapan baru");b.onclick=()=>selectChat(c.id);
    const pin=document.createElement("button");pin.className="pin-chat";pin.type="button";pin.textContent=c.pinned?"★":"☆";pin.title=c.pinned?"Lepas sematan":"Sematkan";pin.setAttribute("aria-label",uiLabel(c.pinned?"Lepas sematan":"Sematkan")+" "+(c.title||"chat"));pin.setAttribute("aria-pressed",String(Boolean(c.pinned)));pin.onclick=e=>{e.stopPropagation();pinChat(c.id)};
    const archive=document.createElement("button");archive.className="archive-chat";archive.type="button";archive.textContent=archivedView?"↩":"▣";archive.title=archivedView?"Pulihkan dari arsip":"Arsipkan";archive.setAttribute("aria-label",uiLabel(archivedView?"Pulihkan dari arsip":"Arsipkan")+" "+(c.title||"chat"));archive.onclick=e=>{e.stopPropagation();archiveChat(c.id)};
    const rename=document.createElement("button");rename.className="rename-chat";rename.type="button";rename.textContent="✎";rename.title="Ubah judul";rename.setAttribute("aria-label",uiLabel("Ubah judul")+" "+(c.title||"chat"));
    rename.onclick=e=>{e.stopPropagation();renameChat(c.id)};
    const del=document.createElement("button");del.className="delete-chat";del.type="button";del.textContent="×";del.title="Hapus chat";del.setAttribute("aria-label",uiLabel("Hapus")+" "+(c.title||"chat"));
    del.onclick=e=>{e.stopPropagation();deleteChat(c.id)};
    const menu=document.createElement("details");menu.className="history-menu";
    const summary=document.createElement("summary");summary.append(sidebarIcon("dots"));summary.setAttribute("aria-label",(window.BORLocale?.translate("Opsi percakapan")||"Opsi percakapan")+" "+(c.title||"chat"));
    const actions=document.createElement("div");actions.className="history-actions";
    for(const [button,label] of [[pin,c.pinned?"Lepas sematan":"Sematkan"],[archive,archivedView?"Pulihkan dari arsip":"Arsipkan"],[rename,"Ubah judul"],[del,"Hapus chat"]]){button.textContent=label;button.disabled=pending;actions.append(button);}
    menu.append(summary,actions);row.append(b,menu);nav.append(row);
  }
  if(!visible.length){
    const empty=document.createElement("p");empty.className="history-empty";empty.textContent=query?"Tidak ada percakapan yang cocok.":archivedView?"Belum ada percakapan yang diarsipkan.":"Belum ada percakapan.";nav.append(empty);
  }
  if(state===AppState.AUTH&&historyHasMore){
    const more=document.createElement("button");more.type="button";more.className="history-load-more";
    more.textContent=historyLoadingMore?"Memuat…":"Muat lebih banyak";
    more.disabled=historyLoadingMore;more.setAttribute("aria-label","Muat lebih banyak percakapan");
    more.addEventListener("click",loadMoreHistory);nav.append(more);
  }
  if(focusedId){
    const row=Array.from(nav.querySelectorAll(".history-row")).find(el=>el.dataset.conversationId===focusedId);
    (row?.querySelector(focusedOptions?".history-menu > summary":".history-item")||$("historyHeading"))?.focus({preventScroll:true});
  }
}
/* Menampilkan chat tanpa menyentuh history; pemanggil yang menentukan rute.
   Mengembalikan true (tampil), false (gagal/tidak ada), atau null (dibatalkan oleh navigasi yang lebih baru). */
// The Worker returns account-owned image jobs only after the optional history
// schema is enabled. Rebuild view turns from metadata, never from image bytes.
function hydrateChatImageTurns(messages,imageJobs){
  const items=Array.isArray(messages)?messages.slice():[];
  if(!Array.isArray(imageJobs))return items;
  for(const job of imageJobs){
    if(!job || !/^[a-f0-9-]{36}$/i.test(String(job.id||'')) ||
       !['generate','edit'].includes(job.mode) || typeof job.prompt!=='string')continue;
    const timestamp=Number.isSafeInteger(job.createdAt)?job.createdAt:0;
    items.push({role:'user',content:job.prompt,created_at:timestamp,imagePromptFor:job.id});
    items.push({role:'assistant',content:'Hasil gambar BOR AI',created_at:timestamp,imageJob:job});
  }
  return items.map((item,index)=>({item,index})).sort((a,b)=>{
    const dateA=Number(a.item.created_at)||0,dateB=Number(b.item.created_at)||0;
    return dateA-dateB||a.index-b.index;
  }).map(({item})=>item);
}
async function showChat(cid){
  resetWorkspaceMemory();closeStudioEvidence();
  const c=conversations.find(x=>x.id===cid);if(!c)return false;
  const seq=++navSeq;
  if(state===AppState.AUTH&&!c.loaded&&c.serverId){
    loadingChat=true;lockComposer();
    try{
      const d=await api("/api/conversations/"+encodeURIComponent(c.serverId));
      if(seq!==navSeq)return null;
      c.messages=hydrateChatImageTurns(d.messages,d.imageJobs);c.loaded=true;c.truncated=Boolean(d.truncated);c.title=d.conversation?.title||c.title;c.pinned=Boolean(d.conversation?.pinned);if(d.truncated)toast("Percakapan panjang: hanya 500 pesan terakhir yang ditampilkan.");
    }catch(e){if(seq!==navSeq)return null;toast(e.message||"Gagal memuat chat");return false}
    finally{if(seq===navSeq){loadingChat=false;lockComposer()}}
  }
  if(seq!==navSeq)return null;
  clearDraftQueue();setChatStatus("");resetComposerIntent();
  attachmentSequence++;releaseUnsentThumbnail();attachmentPending=null;activePdf=null;activeCsv=null;activeAttachments=[];renderPdfAttachment();renderCsvAttachment();activeId=cid;$("exportConversation").hidden=false;$("printConversation").hidden=false;welcomeEl.hidden=true;messagesEl.hidden=false;messagesEl.replaceChildren();
  for(let i=0;i<c.messages.length;i++){const m=c.messages[i];if(m.imageJob){appendImageResultMessage(m.imageJob);watchImageJob(m.imageJob);continue;}const last=i===c.messages.length-1;const previous=i===c.messages.length-2;appendMessage(m.role,m.content,false,{edit:m.role==="user"&&previous&&c.messages.at(-1)?.role==="assistant"&&!c.messages.at(-1)?.imageJob,regenerate:m.role==="assistant"&&last&&c.messages.at(-2)?.role==="user"&&!m.imageJob,responseId:m.role==="assistant"?m.id:null,conversationId:c.serverId||c.id,feedback:m.feedback||null,researchEvidenceAvailable:m.researchEvidenceAvailable,previewUrl:m.previewUrl||null});if(m.role==="assistant"&&m.links?.length)appendSources(m.links);if(m.role==="assistant"&&m.pdf)appendPdfSource(m.pdf);if(m.role==="assistant"&&m.spreadsheet)appendSpreadsheetSource(m.spreadsheet);if(m.role==="assistant"&&m.wordDocument)appendWordDocumentSource(m.wordDocument);}
  $("workflow").hidden=true;renderHistory();draftFollow=true;jumpChatBottom();
  return true;
}
async function selectChat(cid){
  if(!(await showChat(cid)))return;
  commitRoute({name:"chat",id:cid});
}
function newChat(){
  resetChatView();renderHistory();commitRoute({name:"new"});
  if(!isDrawerMode())promptEl.focus();
}
async function enterChat(){
  resetCoreTasks();if(state===AppState.AUTH)void refreshCoreTasksAvailability();
  conversations=[];resetChatView();
  /* Kunci composer selama riwayat dimuat: applyRoute() akan mereset tampilan, sehingga pesan yang dikirim lebih awal akan hilang. */
  loadingChat=true;lockComposer();
  try{
    if(state===AppState.AUTH){try{await syncUserHistory()}catch(e){toast(e.message||"Gagal memuat riwayat")}}
    renderHistory();
    await applyRoute();
  }finally{loadingChat=false;lockComposer()}
}
async function syncUserHistory(query=historyQuery,append=false){
  const nextQuery=String(query||"").trim().slice(0,100);
  if(!append){historyRequestSeq++;historyQuery=nextQuery;historyCursor=null;historyHasMore=false;historyLoadingMore=false;}
  const requestSeq=historyRequestSeq;
  const owner=currentUser?.id;
  // A history read requested during a reversible mutation waits for its actual
  // outcome so a stale archive/title response cannot erase the optimistic row.
  if(historyMetadataPending.size)await Promise.all([...historyMetadataPending.values()].map(entry=>entry.completion));
  if(requestSeq!==historyRequestSeq||state!==AppState.AUTH||currentUser?.id!==owner)return;
  const params=new URLSearchParams();
  if(historyQuery)params.set("q",historyQuery);
  if(archivedView)params.set("archived","1");
  if(append&&historyCursor){
    params.set("cursorPinned",String(historyCursor.pinned));
    params.set("cursorUpdated",String(historyCursor.updated));
    params.set("cursorId",historyCursor.id);
  }
  const suffix=params.toString()?"?"+params.toString():"";
  const d=await api("/api/conversations"+suffix);
  if(requestSeq!==historyRequestSeq)return;
  const incoming=(d.conversations||[]).map(c=>({id:c.id,serverId:c.id,title:c.title,pinned:Boolean(c.pinned),archived:Boolean(c.archived),messages:[],updated:(c.updated_at||0)*1000,loaded:false}));
  for(const item of incoming){
    const pending=historyMetadataPending.get(item.id);
    if(pending&&pending.owner===currentUser?.id&&(!append||!conversations.some(c=>c.id===item.id))){
      pending.row=item;pending.previous=item[pending.key];item[pending.key]=pending.value;
    }
  }
  if(append){
    const known=new Set(conversations.map(c=>c.id));
    conversations=conversations.concat(incoming.filter(c=>!known.has(c.id)));
  }else conversations=incoming;
  historyHasMore=Boolean(d.hasMore);
  historyCursor=d.nextCursor||null;
}
async function loadMoreHistory(){
  if(historyLoadingMore||!historyHasMore||state!==AppState.AUTH)return;
  historyLoadingMore=true;renderHistory();
  try{await syncUserHistory(historyQuery,true)}
  catch(error){toast(error.message||"Gagal memuat halaman riwayat")}
  finally{historyLoadingMore=false;renderHistory()}
}
/* Konteks yang dikirim ke server. Sama dengan batas di server (12 pesan / 8000 karakter / 2000 per pesan);
   giliran yang gagal tidak pernah masuk chat.messages sehingga tidak ikut terkirim. */
function historyExcerpt(value) {
  const text = String(value ?? "").trim();
  if (text.length <= 2000) return text;
  const marker = "\n[... earlier message excerpt: middle omitted ...]\n";
  const available = 2000 - marker.length;
  const head = Math.ceil(available * 0.6);
  const tail = available - head;
  // Avoid splitting UTF-16 surrogate pairs at either boundary.
  return text.slice(0, head).replace(/[\uD800-\uDBFF]$/, "") + marker +
    text.slice(-tail).replace(/^[\uDC00-\uDFFF]/, "");
}
function buildHistory(chat){
  const out=[];let total=0;
  for(let i=chat.messages.length-1;i>=0&&out.length<12;i--){
    const m=chat.messages[i];const content=historyExcerpt(m.content);
    if(!content)continue;if(total+content.length>8000)break;
    total+=content.length;out.unshift({role:m.role==="assistant"?"assistant":"user",content});
  }
  while(out.length&&out[0].role!=="user")out.shift();
  return out;
}
/* Kebijakan kegagalan: giliran yang gagal TIDAK disimpan (server atomik: pesan user + jawaban disimpan bersamaan hanya jika AI berhasil).
   Gelembung error hanya tampil di layar ini, punya tombol "Coba lagi", dan hilang saat chat dimuat ulang. */
/* Menunjukkan link mana yang benar-benar terbaca (atau gagal dan kenapa) di bawah jawaban; teks diisi lewat textContent. */
function appendSources(links){
  const row=messagesEl.lastElementChild;const body=row&&row.querySelector(".message-body");if(!body||!links||!links.length)return;
  const box=document.createElement("div");box.className="sources message-link-sources";
  // Re-render only this message's link panel; leave attachment/tool panels untouched.
  const grounded=links.filter(link=>link?.sourceType==="web_search_v2");
  if(grounded.length)renderInlineWebCitations(body.querySelector(".message-text"),grounded);
  const articleSources=links.filter(link=>link?.ok===true&&["news","search"].includes(link.sourceType));
  const inlineIds=renderArticleCitations(body.querySelector(".message-text"),articleSources);
  // Keep detailed provenance accessible, but do not repeat cited articles in
  // a large panel beneath the answer. Non-web and failure diagnostics remain.
  const remainingLinks=links.filter(link=>!(inlineIds.size&&["news","search"].includes(link?.sourceType)));
  for(const previous of body.querySelectorAll(":scope > .message-link-sources"))previous.remove();
  if(!remainingLinks.length)return;
  const head=document.createElement("strong");
  head.textContent=grounded.length?(window.BORLocale?.current==="id"?"Sumber web":"Web sources"):"Sumber dan status pembacaan:";
  box.append(head);
  const displayed=new Set();
  for(const l of remainingLinks){
    if(!l)continue;
    const key=JSON.stringify([l.sourceId,l.url,l.ok]);
    if(displayed.has(key))continue;displayed.add(key);
    const item=document.createElement("div");item.className="source "+(l.ok?"ok":"fail");
    if(l.ok){
      item.append(document.createTextNode("✓ ["+l.sourceId+"] "));
      if(typeof l.url==="string"&&/^https?:\/\//i.test(l.url)){
        const link=document.createElement("a");link.href=l.url;link.target="_blank";link.rel="noopener noreferrer";
        if(["web_search_v2","news","search"].includes(l.sourceType)){
          let host=l.host||"";try{host=new URL(link.href).hostname}catch{}
          link.textContent=l.title||host;link.title=link.href;
          const domain=document.createElement("small");domain.className="web-source-domain";domain.textContent=host;
          item.append(link,domain);
        }else{link.textContent=l.url+(l.title?" — "+l.title:"");item.append(link);}
        if(l.resolvedUrl&&l.resolvedUrl!==l.url){const redirect=document.createElement("small");redirect.textContent="Dialihkan ke "+l.resolvedUrl;item.append(redirect);}
      }else item.append(document.createTextNode(l.host+(l.title?" — "+l.title:"")));
      if(l.sourceType==="news")item.append(document.createTextNode(" · Berita"));
      else if(l.sourceType==="search")item.append(document.createTextNode(" · Pencarian web"));
      else if(l.sourceType==="curated")item.append(document.createTextNode(" · Basis pengetahuan resmi"));
      if(l.sourceType==="news"||l.sourceType==="search"){
        if(l.pageRead)item.append(document.createTextNode(" · Isi halaman berhasil dibaca"+(l.pageTruncated?" (cuplikan dipotong)":"")));
        else if(l.providerExcerpt===true)item.append(document.createTextNode(" · Ekstrak artikel dari penyedia pencarian"));
        else if(l.pageRead===false)item.append(document.createTextNode(" · Hanya cuplikan pencarian"+(l.pageReason?": "+l.pageReason:"")));
      }
      if(l.publishedAt){const date=new Date(l.publishedAt);if(!Number.isNaN(date.getTime()))item.append(document.createTextNode(" · Terbit "+date.toLocaleDateString()));}
      else if(l.sourceType==="news"||l.sourceType==="search")item.append(document.createTextNode(" · Tanggal publikasi tidak tersedia"));
      if(l.trust==="unverified-external")item.append(document.createTextNode(" · Sumber eksternal, belum diverifikasi"));
      if(l.trust==="official-curated")item.append(document.createTextNode(" · Dokumen resmi terkurasi"));
      if(l.truncated)item.append(document.createTextNode(" (dipotong)"));
    }else item.textContent="✗ "+(l.host||"sumber")+" — "+(l.reason||"tidak tersedia");
    box.append(item);
  }
  for(const previous of body.querySelectorAll(":scope > .message-link-sources"))previous.remove();
  body.append(box);
}
function clickableWebCitation(source,label){
  let url;
  try{url=new URL(source.url);}catch{return null;}
  if(url.protocol!=="https:"||url.username||url.password||url.port)return null;
  const link=document.createElement("a");
  link.className="web-citation";
  link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";
  link.textContent=label;link.title=source.title||url.hostname;
  return link;
}
function renderArticleCitations(container,links){
  const cited=new Set();
  if(!container||!links.length)return cited;
  const byId=new Map(links.map(source=>[String(source.sourceId),source]));
  const tooltip=source=>{
    let host=source.host||"";
    try{host=new URL(source.url).hostname.replace(/^www\./,"")}catch{}
    const published=source.publishedAt?new Date(source.publishedAt):null;
    const date=published&&!Number.isNaN(published.getTime())?published.toLocaleDateString("id-ID"):"Tanggal tidak tersedia";
    const status=source.pageRead?"Halaman dibaca":source.providerExcerpt?"Ekstrak artikel":"Cuplikan pencarian";
    return [source.title||host,host,date,status,"Sumber eksternal; bukan verifikasi independen"].join(" · ");
  };
  // Use the validated citation ID, never infer a source from a title alone.
  for(const block of container.querySelectorAll("li,p,h1,h2,h3,h4,h5,h6")){
    if(block.querySelector("li,p,h1,h2,h3,h4,h5,h6"))continue;
    const ids=[...new Set([...block.textContent.matchAll(/\[(\d+)\]/g)].map(m=>m[1]).filter(id=>byId.has(id)))];
    const heading=block.matches("li,p")&&block.firstElementChild?.tagName==="STRONG"&&
      !block.firstElementChild.querySelector("a")&& !block.firstElementChild.textContent.match(/\[\d+\]/)&&
      (block.firstChild===block.firstElementChild||!block.firstChild?.textContent.trim())?block.firstElementChild:null;
    if(ids.length===1&&heading&&byId.get(ids[0]).sourceType==="news"){
      const source=byId.get(ids[0]), anchor=clickableWebCitation(source,heading.textContent);
      if(anchor){anchor.title=tooltip(source);anchor.dataset.sourceId=ids[0];heading.replaceChildren(anchor);}
    }
  }
  const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT),nodes=[];
  for(let node=walker.nextNode();node;node=walker.nextNode())if(/\[\d+\]/.test(node.data)&&!node.parentElement.closest("a,pre,code"))nodes.push(node);
  for(const node of nodes){
    const pieces=node.data.split(/\[(\d+)\]/g);
    node.replaceWith(...pieces.map((piece,index)=>{
      if(index%2===0)return document.createTextNode(piece);
      const source=byId.get(piece);
      if(!source)return document.createTextNode("["+piece+"]");
      const block=node.parentElement.closest("li,p,h1,h2,h3,h4,h5,h6");
      const alreadyTitle=block&&[...block.querySelectorAll("a[data-source-id]")].some(a=>a.dataset.sourceId===piece);
      let host=source.host||"Sumber";try{host=new URL(source.url).hostname.replace(/^www\./,"")}catch{}
      const link=clickableWebCitation(source,alreadyTitle?"("+host+")":(source.title||host));
      if(!link)return document.createTextNode("["+piece+"]");
      link.title=tooltip(source);link.dataset.sourceId=piece;link.classList.add("article-inline-source");
      cited.add(piece);return link;
    }));
  }
  // Re-rendered history or existing exact linked citations must stay clickable.
  for(const link of container.querySelectorAll("a[data-source-id]"))if(byId.has(link.dataset.sourceId))cited.add(link.dataset.sourceId);
  return cited;
}
function renderInlineWebCitations(container,links){
  if(!container)return;
  const byId=new Map(links.map(link=>[String(link.sourceId),link]));
  const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT);
  const nodes=[];
  for(let node=walker.nextNode();node;node=walker.nextNode())if(node.data.includes("⟦"))nodes.push(node);
  for(const node of nodes){
    if(node.parentElement.closest("a"))continue;
    const pieces=node.data.split(/⟦(\d+)⟧/g);
    node.replaceWith(...pieces.map((piece,index)=>{
      if(index%2===0)return document.createTextNode(piece);
      const source=byId.get(piece);
      return (source&&clickableWebCitation(source,"["+piece+"]"))||document.createTextNode("");
    }));
  }
}
function appendGoogleGrounding(grounding){
  const body=messagesEl.lastElementChild?.querySelector(".message-body");
  if(!body||!grounding?.suggestions?.length||!grounding?.blocks?.length)return;
  const panel=document.createElement("section");
  const content=document.createElement("div");
  content.hidden=true;
  for(const block of grounding.blocks){
    const paragraph=document.createElement("div");
    paragraph.className="grounded-google-text";
    let cursor=0;
    const chars=Array.from(block.text);
    const citations=block.citations.filter(item=>Number.isInteger(item.end)&&item.end>0&&item.end<=chars.length)
      .sort((left,right)=>left.end-right.end);
    for(const item of citations){
      paragraph.append(chars.slice(cursor,item.end).join(""));
      const link=clickableWebCitation(item,item.host);
      if(link)paragraph.append(" ",link," ");
      cursor=item.end;
    }
    paragraph.append(chars.slice(cursor).join(""));
    content.append(paragraph);
  }
  const frame=document.createElement("iframe");
  frame.className="grounded-google-widget";
  frame.title="Google Search";
  frame.setAttribute("sandbox","allow-scripts allow-popups allow-popups-to-escape-sandbox");
  frame.referrerPolicy="no-referrer";
  frame.src="/api/web-search/grounding-frame";
  const status=document.createElement("p");
  const indonesian=window.BORLocale?.current==="id";
  status.textContent=indonesian?"Memuat hasil Google…":"Loading Google results…";
  const finish=ok=>{
    clearTimeout(timeout);
    window.removeEventListener("message",receive);
    if(ok){content.hidden=false;status.remove();}
    else{frame.remove();status.textContent=indonesian?"Hasil Google tidak dapat ditampilkan.":"Google results could not be displayed.";}
  };
  const receive=event=>{
    if(event.source===frame.contentWindow&&event.origin==="null"&&event.data?.type==="bor-google-grounding-ready")finish(event.data.ok===true);
  };
  const timeout=setTimeout(()=>finish(false),4000);
  window.addEventListener("message",receive);
  frame.addEventListener("load",()=>frame.contentWindow?.postMessage({type:"bor-google-grounding",suggestions:grounding.suggestions},"*"),{once:true});
  panel.append(status,content,frame);
  body.append(panel);
}
/* Auditable tool summary. Only report actual server activity, never pretend Google was opened. */
function appendToolActivity(items) {
  const row=messagesEl.lastElementChild,body=row?.querySelector(".message-body");
  if(!body||!Array.isArray(items)||!items.length)return;
  const details=document.createElement("details");details.className="tool-activity";
  const summary=document.createElement("summary");summary.textContent="Proses alat yang digunakan";details.append(summary);
  const list=document.createElement("ul");
  for(const item of items.slice(0,5)){
    if(!["web_search","read_links"].includes(item?.tool))continue;
    const line=document.createElement("li");
    const noun=item.tool==="web_search"?"Pencarian web":"Pembacaan tautan";
    const provider=item.tool==="web_search"&&["Tavily","Brave","OpenAI","Google","Exa"].includes(item.provider)?" ("+item.provider+")":"";
    if(item.version===2){
      const indonesian=window.BORLocale?.current==="id";
      const label=(indonesian?"Pencarian web":"Web search")+provider;
      line.textContent=label+" · "+(item.status==="completed"?(indonesian?"Selesai":"Completed"):item.status==="partial"?(indonesian?"Jawaban sebagian":"Partial answer"):(item.reason==="provider_capacity_unavailable"?(indonesian?"Kapasitas sementara tidak tersedia; kuota utuh":"Capacity unavailable; allowance preserved"):item.reason==="admission_unavailable"?(indonesian?"Pencarian belum dapat dijalankan":"Search not admitted"):(indonesian?"Sumber tidak tersedia":"Sources unavailable")));
      if(item.corroboration==="limited")line.textContent+=indonesian?" · Konfirmasi lintas sumber terbatas":" · Limited cross-source corroboration";
    }else line.textContent=noun+provider+" · "+(item.status==="completed"?(Number(item.count)||0)+" sumber berhasil":"Tidak tersedia atau gagal");
    list.append(line);
  }
  if(!list.children.length)return;details.append(list);body.append(details);
}
function appendFormDraft(draft) {
  const row=messagesEl.lastElementChild,body=row?.querySelector(".message-body");
  if(!body||draft?.kind!=="google-forms-apps-script"||typeof draft.script!=="string"||draft.script.length>30000)return;
  const panel=document.createElement("section");panel.className="form-draft";
  const title=document.createElement("strong");title.textContent=draft.title||"Rancangan Google Forms";
  const notice=document.createElement("p");
  notice.textContent="Draf formulir siap. Belum dibuat di Google; kamu perlu menjalankan script dan meninjau link sebelum membagikannya.";
  const actions=document.createElement("div");actions.className="form-draft-actions";
  const copy=document.createElement("button");copy.type="button";copy.textContent="Salin Google Apps Script";
  copy.addEventListener("click",async()=>{
    try{await navigator.clipboard.writeText(draft.script);toast("Script berhasil disalin. Jalankan di akun Google milikmu.");}
    catch{toast("Gagal menyalin script. Periksa izin clipboard browser.");}
  });
  const open=document.createElement("a");
  open.href="https://script.google.com/home/projects/create";open.target="_blank";open.rel="noopener noreferrer";
  open.textContent="Buka Google Apps Script";
  const create=document.createElement("button");
  create.type="button";
  create.textContent="Buat langsung di Google Forms";
  create.addEventListener("click",async()=>{
    if(state!==AppState.AUTH||!currentUser){
      toast("Masuk menggunakan akun Google di BOR AI untuk membuat formulir langsung.");return;
    }
    const forms=window.BORGoogleForms;
    if(!forms?.validDraft?.(draft)){
      toast("Rancangan formulir tidak valid. Gunakan salinan Apps Script.");return;
    }
    if(!gsi.clientId||!window.google?.accounts?.oauth2?.initTokenClient){
      toast("Izin Google Forms belum tersedia. Gunakan salinan Apps Script atau periksa konfigurasi Google Cloud.");return;
    }
    if(!window.confirm((window.BORLocale?.translate("Buat satu Google Form BARU di akun Google yang kamu izinkan? Form akan belum dipublikasikan sampai kamu meninjaunya. BOR AI tidak akan menyimpan token akses.")||"Buat satu Google Form BARU di akun Google yang kamu izinkan? Form akan belum dipublikasikan sampai kamu meninjaunya. BOR AI tidak akan menyimpan token akses.")))return;
    create.disabled=true;
    create.textContent="Meminta izin Google…";
    // Initiate OAuth synchronously in this button click to avoid popup blockers.
    let pending;
    try {
      pending=forms.requestFormsAccess(gsi.clientId,window.google.accounts.oauth2);
    } catch {
      create.disabled=false;create.textContent="Buat langsung di Google Forms";
      toast("Gagal membuka izin Google Forms. Periksa konfigurasi aplikasi.");return;
    }
    try {
      const token=await pending;
      if(state!==AppState.AUTH){toast("Akun BOR AI telah keluar. Tidak ada perubahan formulir.");return;}
      create.textContent="Membuat formulir…";
      const created=await forms.createUnpublishedForm(draft,token,fetch.bind(window));
      const link=document.createElement("a");
      link.href=created.editUrl;
      link.rel="noopener noreferrer";
      link.target="_blank";
      link.textContent=created.complete?"Buka Google Form baru (belum dipublikasikan)":"Buka form yang dibuat untuk melengkapi pertanyaan";
      actions.append(link);
      create.hidden=true;
      notice.textContent=created.complete
        ?"Form berhasil dibuat melalui Google Forms API, masih belum menerima respons. Tinjau dan publikasikan sendiri di Google."
        :"Form kosong berhasil dibuat, tetapi pertanyaan belum tersimpan. Buka editor untuk menyelesaikannya. Jangan ulangi tombol untuk menghindari form duplikat.";
    } catch(error){
      notice.textContent="Pembuatan langsung belum berhasil. Periksa apakah Google Forms API dan izin OAuth telah diaktifkan untuk aplikasi. Alternatif: salin Apps Script.";
      toast(error?.message==="google_forms_access_denied"?"Akses Google Forms ditolak. Tidak ada formulir yang dibuat.":"Tidak dapat membuat form langsung. Gunakan Apps Script atau periksa izin Google.");
    } finally {
      create.disabled=false;
      if(!create.hidden)create.textContent="Buat langsung di Google Forms";
    }
  });
  actions.append(create,copy,open);panel.append(title,notice,actions);body.append(panel);
}
function appendPdfSource(pdf){
  const row=messagesEl.lastElementChild;const body=row&&row.querySelector(".message-body");if(!body||!pdf)return;
  const box=document.createElement("div");box.className="sources pdf-source";
  const head=document.createElement("strong");head.textContent="Dokumen PDF yang dibaca:";box.append(head);
  const item=document.createElement("div");item.className="source ok";
  item.textContent="✓ "+String(pdf.name||"document.pdf")+(pdf.pageCount?" · "+pdf.pageCount+" halaman":" · jumlah halaman tidak terdeteksi")+(pdf.truncated?" · teks dipotong untuk batas konteks":"");
  box.append(item);body.append(box);
}
// Only bounded, display-only file metadata is persisted in the user's text.
// Raw file bytes never enter chat storage. Extracted text is sent separately
// as the pre-existing bounded document context.
function releaseUnsentThumbnail(preserve=[]){
  for(const file of activeAttachments){const url=file.previewUrl;if(url&&!preserve.includes(url))URL.revokeObjectURL(url);}
  if(attachmentThumbnailUrl&&!preserve.includes(attachmentThumbnailUrl)&&!activeAttachments.some(file=>file.previewUrl===attachmentThumbnailUrl))URL.revokeObjectURL(attachmentThumbnailUrl);
  attachmentThumbnailUrl=null;
}
function keepSentThumbnail(url){
  if(!url||sentImageUrls.includes(url))return;
  sentImageUrls.push(url);
  // Bound client memory. History after a reload always has a file-type card,
  // not raw image pixels or a stale binary link.
  while(sentImageUrls.length>8){
    const removed=sentImageUrls.shift();
    URL.revokeObjectURL(removed);
    for(const chat of conversations)for(const m of chat.messages||[]){
      if(m.previewUrl===removed)m.previewUrl=null;
      if(Array.isArray(m.previewUrls))for(let i=0;i<m.previewUrls.length;i++)if(m.previewUrls[i]===removed)m.previewUrls[i]=null;
    }
  }
}
function showImageThumbnail(img,url,show){
  if(!img)return;
  if(!show||!url){
    img.hidden=true;
    if(img.dataset.url){img.removeAttribute("src");delete img.dataset.url;delete img.dataset.failed;}
    return;
  }
  if(img.dataset.url!==url){
    img.dataset.url=url;
    delete img.dataset.failed;
    img.onerror=()=>{img.dataset.failed=url;img.hidden=true;};
    img.src=url;
  }
  img.hidden=img.dataset.failed===url;
}
function safeAttachmentName(name){
  const clean=String(name||"lampiran").replace(/[\/\\\x00-\x1f\x7f]/g,"_").trim()||"lampiran";
  if(clean.length<=110)return clean;
  const ext=clean.match(/\.[a-z0-9]{1,5}$/i)?.[0]||"";
  return clean.slice(0,109-ext.length)+"…"+ext;
}
function attachmentFileType(name){
  const extension=(String(name||"").match(/\.([a-z0-9]{2,5})$/i)?.[1]||"file").toUpperCase();
  return ["PDF","DOCX","XLSX","CSV","PPTX","JPG","JPEG","PNG","WEBP"].includes(extension)?(extension==="JPEG"?"JPG":extension):"FILE";
}
function packAttachmentMessage(text,attachments){
  const files=Array.isArray(attachments)?attachments:attachments?[attachments]:[];
  const names=files.map(file=>safeAttachmentName(file.name));
  return names.length?text+"\n\n[BORAI_FILES:"+encodeURIComponent(JSON.stringify(names))+"]":text;
}
function unpackAttachmentMessage(content){
  const text=String(content||"");
  const many=text.match(/\n\n\[BORAI_FILES:([A-Za-z0-9_.!~*'()%+-]{1,12000})\]$/);
  if(many){try{return {text:text.slice(0,-many[0].length),attachments:JSON.parse(decodeURIComponent(many[1])).filter(name=>typeof name==="string").slice(0,20).map(name=>({name:safeAttachmentName(name),type:attachmentFileType(name)}))};}catch{return {text,attachments:[]};}}
  const one=text.match(/\n\n\[BORAI_FILE:([A-Za-z0-9_.!~*'()%+-]{1,450})\]$/);
  if(!one)return {text,attachments:[]};
  try{const name=safeAttachmentName(decodeURIComponent(one[1]));return {text:text.slice(0,-one[0].length),attachments:[{name,type:attachmentFileType(name)}]};}
  catch{return {text,attachments:[]};}
}
function buildSentFileCard(attached,previewUrl=null){
  const tile=document.createElement("div");tile.className="sent-file-card";
  const badge=document.createElement("span");badge.className="sent-file-type";
  badge.textContent=attached.type||attachmentFileType(attached.name);
  if(typeof previewUrl==="string"&&previewUrl.startsWith("blob:")){
    const img=document.createElement("img");img.className="sent-file-image";img.alt="";
    img.onerror=()=>{img.remove();badge.hidden=false;};
    img.src=previewUrl;badge.hidden=true;tile.append(img);
  }
  const summary=document.createElement("span");summary.className="sent-file-summary";
  const title=document.createElement("strong");title.textContent=safeAttachmentName(attached.name);
  const note=document.createElement("small");
  note.textContent=/\.(?:jpe?g|png|webp)$/i.test(attached.name)?"Dianalisis menggunakan AI vision":/\.(?:pdf|docx|xlsx|pptx|csv)$/i.test(attached.name)?"Diproses secara lokal":"File terlampir";
  summary.append(title,note);tile.append(badge,summary);return tile;
}
function renderAttachmentPreview(){
  const preview=$("attachmentPreview"),progress=$("attachmentProgress"),chips=$("attachmentChips");
  preview.hidden=!activeAttachments.length&&!attachmentPending;
  chips.replaceChildren();
  activeAttachments.forEach((file,index)=>{
    const chip=document.createElement("span");chip.className="pdf-attachment";chip.dataset.filetype=attachmentFileType(file.name);
    if(file.previewUrl){const img=document.createElement("img");img.className="attachment-thumbnail";img.alt="";img.src=file.previewUrl;chip.append(img);}
    const name=document.createElement("span");name.textContent=safeAttachmentName(file.name);chip.append(name);
    const remove=document.createElement("button");remove.type="button";remove.dataset.removeAttachment=String(index);remove.setAttribute("aria-label","Lepas "+safeAttachmentName(file.name));remove.textContent="×";chip.append(remove);chips.append(chip);
  });
  progress.hidden=!attachmentPending;
  progress.textContent=attachmentPending?(attachmentPending.error?"Gagal membaca: ":"")+(attachmentPending.stage||"Membaca file di perangkat…"):"";
  progress.dataset.error=attachmentPending?.error?"true":"false";
  preview.dataset.status=attachmentPending?(attachmentPending.error?"error":"processing"):(activeAttachments.length?"ready":"empty");
  $("attachPdf").querySelector("span").textContent=activeAttachments.length?"Tambah lampiran ("+activeAttachments.length+"/20)":"Unggah file atau foto";
}
function renderPdfAttachment(){renderAttachmentPreview();}
function appendSpreadsheetSource(spreadsheet){
  const row=messagesEl.lastElementChild;const body=row&&row.querySelector(".message-body");if(!body||!spreadsheet)return;
  const box=document.createElement("div");box.className="sources csv-source";
  const head=document.createElement("strong");head.textContent="Spreadsheet yang dianalisis:";box.append(head);
  const item=document.createElement("div");item.className="source ok";
  item.textContent="✓ "+String(spreadsheet.name||"spreadsheet.csv")+(Number.isSafeInteger(spreadsheet.rowCount)?" · "+spreadsheet.rowCount.toLocaleString("id-ID")+" baris":"")+(Number.isSafeInteger(spreadsheet.columnCount)?" · "+spreadsheet.columnCount+" kolom":"")+(spreadsheet.truncated?" · ringkasan dibatasi":"");
  box.append(item);body.append(box);
}
function appendPresentationSource(p){const row=messagesEl.lastElementChild,body=row&&row.querySelector(".message-body");if(!body||!p)return;const box=document.createElement("div");box.className="sources presentation-source";const h=document.createElement("strong");h.textContent="Presentasi yang dianalisis:";const item=document.createElement("div");item.className="source ok";item.textContent="✓ "+String(p.name||"presentation.pptx")+(Number.isSafeInteger(p.slideCount)?" · "+p.slideCount+" slide":"")+(p.truncated?" · teks dibatasi":"");box.append(h,item);body.append(box)}
function appendWordDocumentSource(doc){
  const row=messagesEl.lastElementChild;const body=row&&row.querySelector(".message-body");if(!body||!doc)return;
  const box=document.createElement("div");box.className="sources word-document-source";
  const head=document.createElement("strong");head.textContent="Dokumen Word yang dianalisis:";box.append(head);
  const item=document.createElement("div");item.className="source ok";
  item.textContent="✓ "+String(doc.name||"document.docx")+(Number.isSafeInteger(doc.paragraphCount)?" · "+doc.paragraphCount.toLocaleString("id-ID")+" paragraf":"")+(doc.truncated?" · teks dibatasi":"");
  box.append(item);body.append(box);
}
function appendImageOcrSource(item){
  const row=messagesEl.lastElementChild,body=row?.querySelector(".message-body");if(!body)return;
  const box=document.createElement("div");box.className="sources image-ocr-source";
  const label=document.createElement("strong");label.textContent="Teks gambar (OCR lokal):";
  const detail=document.createElement("div");detail.className="source ok";
  detail.textContent="✓ "+item.name+" · Hanya teks dikenali, bukan analisis visual"+(item.truncated?" · teks dibatasi":"");
  box.append(label,detail);body.append(box);
}
function renderCsvAttachment(){renderAttachmentPreview();}
async function readPdfFile(file,onProgress){
  const {extractPdfLocally}=await import("/pdf-ocr.js");
  const pdfjs=await (window.BOR_PDFJS_READY||Promise.resolve(window.pdfjsLib));
  if(!pdfjs?.getDocument)throw new Error("Komponen PDF belum tersedia. Muat ulang halaman atau coba lagi nanti.");
  return extractPdfLocally(file,{
    pdfjs,tesseract:window.Tesseract,
    onProgress:({status,page,total,progress})=>{
      const count=Number.isInteger(page)&&Number.isInteger(total)&&total>0?" "+page+"/"+total:"";
      const percent=Number.isFinite(progress)&&progress>0?" ("+Math.round(progress*100)+"%)":"";
      const messages={
        loading:"Memuat struktur PDF…",
        extracting:"Mengekstrak teks halaman"+count+"…",
        rendering:"Merender halaman untuk OCR"+count+"…",
        recognizing:"Mengenali teks OCR"+count+"…",
        "loading-language":"Menyiapkan model OCR Bahasa Inggris & Indonesia…"
      };
      onProgress((messages[status]||"Membaca PDF…")+percent);
    }
  });
}
async function ensurePptxLibrary(){if(window.JSZip?.loadAsync)return window.JSZip;if(window.pptxLibraryLoading)return window.pptxLibraryLoading;window.pptxLibraryLoading=new Promise((resolve,reject)=>{const s=document.createElement("script");s.src="/vendor/jszip/3.10.1/jszip.min.js";s.onload=()=>window.JSZip?.loadAsync?resolve(window.JSZip):reject(Error("Pustaka PowerPoint tidak berhasil dimuat."));s.onerror=()=>reject(Error("Pustaka PowerPoint gagal diunduh. Periksa koneksi lalu coba lagi."));document.head.append(s)});try{return await window.pptxLibraryLoading}finally{window.pptxLibraryLoading=null}}
async function ensureXlsxLibrary(){
  if(window.XLSX?.read)return window.XLSX;
  if(window.xlsxLibraryLoading)return window.xlsxLibraryLoading;
  window.xlsxLibraryLoading=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="/vendor/sheetjs/0.20.3/xlsx.full.min.js";
    script.onload=()=>window.XLSX?.read?resolve(window.XLSX):reject(new Error("Pustaka Excel tidak berhasil dimuat."));
    script.onerror=()=>reject(new Error("Pustaka Excel gagal diunduh. Periksa koneksi lalu coba lagi."));
    document.head.append(script);
  });
  try{return await window.xlsxLibraryLoading}finally{window.xlsxLibraryLoading=null}
}
async function readStructuredFile(file){
  const filename=file.name.toLowerCase();
  const isDocx=filename.endsWith(".docx"),isExcel=filename.endsWith(".xlsx"),isPptx=filename.endsWith(".pptx");
  if(isDocx){
    const jszip=await ensurePptxLibrary();
    const {parseDocxLocally}=await import("/docx-reader.js");
    const parsed=await parseDocxLocally(file,{jszip});
    return {...parsed,kind:"word-document"};
  }
  if(isPptx){
    const jszip=await ensurePptxLibrary();
    const {parsePptxLocally}=await import("/pptx-reader.js");
    const parsed=await parsePptxLocally(file,{jszip});
    return {...parsed,kind:"presentation"};
  }
  if(isExcel){
    const xlsx=await ensureXlsxLibrary();
    const {parseXlsxLocally}=await import("/xlsx-reader.js");
    return {...await parseXlsxLocally(file,{xlsx}),kind:"spreadsheet"};
  }
  const {parseCsvLocally}=await import("/csv-reader.js");
  return {...await parseCsvLocally(file),kind:"spreadsheet"};
}
async function readImageFile(file,onProgress){
  const {prepareImageForVision}=await import("/image-vision.js");
  const prepared=await prepareImageForVision(file,{onProgress});
  // Keep original pixels only in volatile composer state for editing. Never in chat history.
  prepared.originalFile=file;
  return prepared;
}
function libraryUploadName(name){return $("sidebarLibrary")?.dataset.libraryMode==="doku"?name:encodeURIComponent(name);}
// Copies of sent attachments go to the signed-in user's Library. Never blocks chat.
const attachmentOriginals=new WeakMap();
async function saveToLibrary(items,owner=currentUser?.id){
  if(state!==AppState.AUTH||!owner||currentUser?.id!==owner)return;
  let saved=0;
  for(const item of items){
    if(state!==AppState.AUTH||currentUser?.id!==owner)break;
    const file=attachmentOriginals.get(item);if(!file)continue;
    try{
      const response=await fetch("/api/account/library/files",{method:"POST",headers:{"X-Library-Filename":libraryUploadName(file.name)},body:file});
      if(response.ok){attachmentOriginals.delete(item);saved++;continue;}
      if((await response.json().catch(()=>({}))).error==="quota"){toast("Library penuh: file tidak disimpan.");return;}
    }catch{}
  }
  if(saved&&currentUser?.id===owner)toast(saved+" file disimpan ke Library.");
}
// Save accepted local attachments only; Library-origin files are never re-uploaded.
async function saveChatAttachmentsToLibrary(files,owner,sequence){
 let saved=0,failed=0;
 for(const file of files){
  if(state!==AppState.AUTH||currentUser?.id!==owner||sequence!==attachmentSequence||$("sidebarLibrary")?.hidden!==false)break;
  if(!file.name||file.name.length>255||/[^\x20-\x7e]/.test(file.name)){failed++;continue;}
  try{
   const response=await fetch("/api/account/library/files",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"X-Library-Filename":file.name,"Content-Type":"application/octet-stream"},body:file});
   if(!response.ok)throw Error("save unavailable");
   const result=await response.json();
   if(!/^[a-f0-9]{32}$/.test(result.fileId)||result.sizeBytes!==file.size)throw Error("save unconfirmed");
   saved++;
  }catch{failed++;}
 }
 if(state===AppState.AUTH&&currentUser?.id===owner&&sequence===attachmentSequence){
  if(failed)toast(saved+" file tersimpan; "+failed+" belum terkonfirmasi di Library. Lampiran chat tetap tersedia.");
  else if(saved)toast(saved+" file tersimpan di Library.");
 }
}
async function uploadAnyFile(files,{fromLibrary=false}={}){
  if(busy||loadingChat||attachmentPending)return;
  const selected=Array.from(files||[]);
  if(!selected.length)return;
  if(activeAttachments.length+selected.length>20){toast("Maksimal 20 lampiran dalam satu pesan.");return;}
  // Validate the complete selection before reading any file. A rejected batch
  // must never leave a partially accepted set in the composer.
  let prepared;
  try{
    prepared=selected.map(file=>{
      const name=safeAttachmentName(file.name),lower=String(file.name||"").toLowerCase();
      if(/\.(?:apk|apks|xapk|exe)[\s.]*$/.test(lower))throw Error("File APK dan EXE tidak bisa diunggah: "+name);
      if(file.size<1||file.size>20000000)throw Error(name+" harus berukuran 1 byte–20 MB.");
      // Files too large for their reader are still accepted as plain files.
      const fits=file.size<=(lower.endsWith(".pdf")?8:5)*1024*1024;
      const pdf=fits&&lower.endsWith(".pdf"),image=fits&&/\.(?:jpe?g|png|webp)$/.test(lower),structured=fits&&/\.(?:csv|xlsx|pptx|docx)$/.test(lower);
      const zip=lower.endsWith(".zip");
      return {file,name,pdf,image,structured,zip};
    });
  }catch(error){toast(error.message||"Lampiran tidak valid.");return;}
  const libraryOwner=state===AppState.AUTH?currentUser?.id:null;
  const request=++attachmentSequence,staged=new Array(prepared.length),createdUrls=[];
  const statuses=new Array(prepared.length).fill("Menunggu");
  let nextIndex=0,completed=0,firstError=null;
  $("attachmentMenu").open=false;
  const updateProgress=()=>{
    if(request!==attachmentSequence||!attachmentPending)return;
    const active=statuses.map((status,index)=>status!=="Menunggu"&&status!=="Selesai"?({index,status}):null).filter(Boolean);
    const current=active[0];
    attachmentPending.stage=current
      ?"Memproses file "+(current.index+1)+"/"+prepared.length+" · "+current.status
      :"Memproses lampiran "+completed+"/"+prepared.length+"…";
    renderAttachmentPreview();
  };
  attachmentPending={stage:"Menyiapkan "+prepared.length+" lampiran…",error:false};
  renderAttachmentPreview();lockComposer();
  const processNext=async()=>{
    while(!firstError&&request===attachmentSequence){
      const index=nextIndex++;
      if(index>=prepared.length)return;
      const {file,name,pdf,image,structured,zip}=prepared[index];
      let previewUrl=image&&URL.createObjectURL?URL.createObjectURL(file):null;
      if(previewUrl)createdUrls.push(previewUrl);
      statuses[index]=image?"Menyiapkan foto untuk AI vision…":pdf?"Membaca PDF…":structured?"Membaca dokumen…":"Membaca file…";
      updateProgress();
      const onProgress=message=>{
        if(request!==attachmentSequence||!attachmentPending)return;
        statuses[index]=String(message||"Memproses file…").slice(0,72);
        updateProgress();
      };
      try{
        const {blockedFile,readPlainText,BLOCKED_MESSAGE}=await import("/file-kinds.js");
        if(await blockedFile(file))throw Error(BLOCKED_MESSAGE+": "+name);
        let parsed=null;
        try{parsed=zip?await (await import("/zip-reader.js")).readZip(file,{jszip:await ensurePptxLibrary()}):pdf?await readPdfFile(file,onProgress):image?await readImageFile(file,onProgress):structured?await readStructuredFile(file):null;}
        catch{previewUrl=null;}
        if(!parsed)parsed={kind:"file",size:file.size,...(await readPlainText(file)||{content:"",truncated:false})};
        if(request!==attachmentSequence)throw Error("Pemrosesan lampiran dibatalkan.");
        staged[index]={...parsed,name,kind:parsed.kind==="file"||parsed.kind==="zip"?parsed.kind:pdf?"pdf":parsed.kind,previewUrl};
        if(!fromLibrary&&$("sidebarLibrary")?.dataset.libraryMode!=="doku")attachmentOriginals.set(staged[index],file);
        statuses[index]="Selesai";completed++;updateProgress();
      }catch(error){firstError=error;statuses[index]="Gagal";updateProgress();return;}
    }
  };
  try{
    // Two concurrent readers reduce long waits without loading all 20 files
    // into memory at once on mobile devices.
    await Promise.all([processNext(),processNext()]);
    if(request!==attachmentSequence)throw Error("Pemrosesan lampiran dibatalkan.");
    if(firstError)throw firstError;
    if(staged.some(item=>!item))throw Error("Tidak semua lampiran berhasil diproses. Silakan coba lagi.");
    activeAttachments.push(...staged);
    activePdf=activeAttachments.find(item=>item.kind==="pdf")||null;
    activeCsv=activeAttachments.find(item=>item.kind!=="pdf")||null;
    if(!attachmentThumbnailUrl)attachmentThumbnailUrl=staged.find(item=>item.previewUrl)?.previewUrl||null;
    attachmentPending=null;renderAttachmentPreview();
    const zipUnread=staged.reduce((sum,item)=>sum+(item.unread||0),0);
    const unread=staged.filter(item=>item.kind==="file"&&!item.content).length;
    toast(zipUnread?zipUnread+" file di dalam ZIP tidak dibaca. AI tahu namanya.":unread?unread+" file tidak terbaca isinya. AI hanya tahu nama dan ukurannya.":selected.length===1?"Lampiran siap dikirim.":selected.length+" lampiran siap dikirim.");
    if(!fromLibrary&&$("sidebarLibrary")?.dataset.libraryMode==="doku"&&libraryOwner&&$("sidebarLibrary")?.hidden===false)await saveChatAttachmentsToLibrary(selected,libraryOwner,request);
  }catch(error){
    for(const url of createdUrls)URL.revokeObjectURL(url);
    if(request===attachmentSequence){attachmentPending=null;toast(error.message||"Lampiran gagal diproses.");}
  }finally{if(request===attachmentSequence){renderAttachmentPreview();lockComposer();}}
}
function clearSelectedAttachment(preserveUrls=[]){
  attachmentSequence++;releaseUnsentThumbnail(preserveUrls);attachmentPending=null;activeAttachments=[];activePdf=null;activeCsv=null;
  renderAttachmentPreview();lockComposer();
}
// A status check is a local read, never a resend or a provider recovery permit.
function appendAttemptStatusControl(body,requestId,owner){
  if(!body||!requestId||!owner||state!==AppState.AUTH||currentUser?.id!==owner)return;
  const chatId=activeId;
  const btn=document.createElement("button");btn.type="button";btn.className="message-action attempt-status-btn";btn.textContent="Periksa status permintaan";
  const status=document.createElement("p");status.className="attempt-status-result";status.setAttribute("role","status");
  const active=()=>body.isConnected&&activeId===chatId&&state===AppState.AUTH&&currentUser?.id===owner;
  btn.addEventListener("click",async()=>{
    if(btn.disabled||!active())return;
    btn.disabled=true;status.textContent="Memeriksa catatan lokal…";
    try{
      const data=await api("/api/core/chat/attempt-status?"+new URLSearchParams({requestId}),{method:"GET",timeoutMs:10000});
      if(!active())return;
      const descriptions={saved:"Jawaban tercatat di riwayat. Muat ulang riwayat untuk melihatnya.",held:"Permintaan masih tertahan. Hasil provider belum terverifikasi; jangan kirim ulang.",not_found:"Catatan lokal tidak ditemukan. Ini bukan bukti bahwa provider belum menerima permintaan."};
      status.textContent=data.version===1&&data.executionAuthorized===false&&data.providerOutcomeVerified===false&&Object.hasOwn(descriptions,data.status)?descriptions[data.status]:"Status permintaan belum dapat dipastikan.";
    }catch{if(active())status.textContent="Pemeriksaan status belum tersedia. Jangan kirim ulang secara otomatis.";}
    finally{if(active())btn.disabled=false;}
  });
  body.append(btn,status);
}
function appendFailedTurn(message,text,noRetry=false,requestId=null,attachmentData=null,previewUrl=null,agent="coordinator",partial="",statusOwner=null){
  appendMessage("assistant",message);
  const row=messagesEl.lastElementChild;const body=row&&row.querySelector(".message-body");if(!body)return;
  row.classList.add("failed");
  if(partial){const preview=document.createElement("div");preview.className="interrupted-preview";preview.textContent=partial;const label=document.createElement("p");label.className="interrupted-label";label.textContent="Pratinjau belum selesai · belum dikonfirmasi tersimpan";body.prepend(label,preview);}
  if(noRetry){if(statusOwner)appendAttemptStatusControl(body,requestId,statusOwner);return;}
  const btn=document.createElement("button");btn.type="button";btn.className="retry-btn";btn.textContent="↻ Coba lagi";
  btn.addEventListener("click",()=>{
    if(busy||loadingChat)return;
    const prev=row.previousElementSibling;row.remove();if(prev&&prev.classList.contains("user"))prev.remove();
    promptEl.value=text;resizePrompt();submit({requestId,attachmentData,previewUrls:Array.isArray(previewUrl)?previewUrl:previewUrl?[previewUrl]:[],agent});
  });
  body.append(btn);
}
async function submit(options={}){
  if(busy||routingImageRequest||loadingChat||!inChatView()||attachmentPending)return;
  const selectedAttachments=options.attachmentData?.attachments||activeAttachments;
  const selectedPdf=selectedAttachments.find(file=>file.kind==="pdf")||null;
  const selectedCsv=selectedAttachments.find(file=>file.originalFile)||selectedAttachments.find(file=>file.kind!=="pdf")||null;
  const text=promptEl.value.trim()||(composeImageMode==="auto"&&selectedAttachments.length?({id:"Tolong analisis seluruh file terlampir.",es:"Analiza todos los archivos adjuntos.",fr:"Analyse tous les fichiers joints.",de:"Analysiere alle angehängten Dateien.",pt:"Analise todos os arquivos anexados.",ja:"添付ファイルをすべて分析してください。",ko:"첨부한 파일을 모두 분석해 주세요.",zh:"请分析所有附件。",ar:"حلّل جميع الملفات المرفقة."}[window.BORLocale?.current]||"Please analyze all attached files."):"");
  if(!text)return;
  // A new, direct reminder request goes to the explicit confirmation UI, never to a model.
  if(userRemindersEnabled&&state===AppState.AUTH&&!selectedAttachments.length&&!options.replaceLastTurn&&!options.requestId&&!options.imageApproved&&composeImageMode==="auto"&&window.BORReminders?.matches(text)){
    const owner=currentUser?.id,originalNav=navSeq,originalId=activeId;
    const active=()=>state===AppState.AUTH&&currentUser?.id===owner&&navSeq===originalNav&&activeId===originalId;
    routingImageRequest=true;
    try{await window.BORReminders.preview(text,{active,onSaved:()=>{if(active()&&promptEl.value.trim()===text){promptEl.value="";resizePrompt();}}});}
    finally{routingImageRequest=false;}
    return;
  }
  if(state===AppState.AUTH&&!selectedAttachments.length&&!options.replaceLastTurn&&!options.requestId&&!options.imageApproved&&composeImageMode==="auto"&&window.BORAutomations?.enabled()&&window.BORAutomations?.matches(text)){
    const owner=currentUser?.id,originalNav=navSeq,originalId=activeId;
    const active=()=>state===AppState.AUTH&&currentUser?.id===owner&&navSeq===originalNav&&activeId===originalId;
    let handled=true;
    routingImageRequest=true;
    try{handled=await window.BORAutomations.preview(text,{active,onSaved:()=>{if(promptEl.value.trim()===text){promptEl.value="";resizePrompt();}}});}
    finally{routingImageRequest=false;}
    if(handled||!active())return;
  }
  let taskChatIntent=null;
  if(userTasksEnabled&&state===AppState.AUTH&&!selectedAttachments.length){
    routingImageRequest=true;
    try{taskChatIntent=(await import("/task-commands.js")).parseTaskCommand(text);}
    catch{toast("Tasks belum siap. Muat ulang halaman.");return;}
    finally{routingImageRequest=false;}
  }
  if(!options.imageApproved&&!taskChatIntent){
    routingImageRequest=true;
    try{
      const {imageIntent,referencesEarlierImage}=await import("/image-intent.js");
      const selectedSource=selectedAttachments.some(file=>file.originalFile);
      const chosenJob=imageFollowupChatId===activeId?imageFollowupSource:null;
      const priorJob=mostRecentCompletedChatImageId();
      const implicitPrior=priorJob&&(referencesEarlierImage(text)||imageIntent(text,false,composeImageMode)==="edit")?priorJob:null;
      const sourceJobId=selectedSource?null:(chosenJob||implicitPrior);
      const mode=imageIntent(text,Boolean(selectedSource||sourceJobId),composeImageMode,selectedSource);
      // Image generation/editing is a separate workflow. Reject unsupported
      // attachment combinations before the chat API can silently ignore the files.
      if((mode==="generate"&&selectedAttachments.length>0)||
         (mode==="edit"&&selectedAttachments.length>0&&!(selectedAttachments.length===1&&selectedAttachments[0].originalFile))){
        toast("Untuk buat/edit gambar, gunakan alur gambar khusus. Edit hanya mendukung satu foto sumber; lampiran lain tetap terpasang.");
        return;
      }
      if(mode&&selectedAttachments.length===0){await prepareImageRequest(text,mode,null,mode==="edit"?sourceJobId:null);return;}
      if(mode==="edit"&&selectedAttachments.length===1&&selectedAttachments[0].originalFile){
        await prepareImageRequest(text,mode,selectedAttachments[0],null);return;
      }
    }finally{routingImageRequest=false;}
  }
  const savedText=packAttachmentMessage(text,selectedAttachments);
  if(savedText.length>12000){toast("Pesan terlalu panjang. Pendekkan teks sebelum mengirim lampiran.");return;}
  const replacing=options.replaceLastTurn===true;const previousTurn=options.previousTurn||null;
  const requestId=options.requestId||(pendingRetryRequest?.text===text&&pendingRetryRequest.conversationId===activeId?pendingRetryRequest.requestId:crypto.randomUUID());
  busy=true;activeChatController=new AbortController();lockComposer();const agent=options.agent||composeAgent;composeAgent="coordinator";
  let createdNew=false;
  if(!activeId){activeId=id();createdNew=true;conversations.push({id:activeId,serverId:null,title:text.replace(/\s+/g," ").slice(0,72),messages:[],updated:Date.now(),loaded:true})}
  const chat=conversations.find(c=>c.id===activeId);$("exportConversation").hidden=false;$("printConversation").hidden=false;const startId=chat.id;
  const history=buildHistory(chat);const sentPreviewUrls=options.previewUrls||selectedAttachments.map(file=>file.previewUrl||null);
  const userEntry={role:"user",content:savedText,previewUrls:sentPreviewUrls};chat.messages.push(userEntry);sentPreviewUrls.filter(Boolean).forEach(keepSentThumbnail);chat.updated=Date.now();
  welcomeEl.hidden=true;messagesEl.hidden=false;appendMessage("user",savedText,true,{previewUrls:sentPreviewUrls});promptEl.value="";resizePrompt();clearSelectedAttachment(sentPreviewUrls.filter(Boolean));showTyping();renderHistory();
  if(createdNew)replaceRoute({name:"chat",id:chat.id});
  const requestOwner=state===AppState.AUTH?currentUser?.id:null;
  const stillActive=()=>activeId===startId;const start=Date.now();let clientDraftChunks=0,clientFirstDraftMs=null;
  try{
    const payload={message:savedText,agent,requestId,imageMode:composeImageMode,language:window.BORLocale?.current||"en",attachments:selectedAttachments.map(file=>({kind:file.kind,...(file.kind==="pdf"?{document:{name:file.name,content:file.content,truncated:file.truncated}}:file.kind==="image-vision"?{imageVision:{name:file.name.replace(/\.(?:png|webp|jpeg)$/i,".jpg"),dataUrl:file.dataUrl}}:file.kind==="image-ocr"?{imageOcr:{name:file.name,content:file.content,truncated:file.truncated}}:file.kind==="word-document"?{wordDocument:{name:file.name,content:file.content,paragraphCount:file.paragraphCount,truncated:file.truncated}}:file.kind==="presentation"?{presentation:{name:file.name,content:file.content,slideCount:file.slideCount,truncated:file.truncated}}:file.kind==="file"||file.kind==="zip"?{file:{name:file.name,size:file.size,content:file.content,truncated:file.truncated}}:{spreadsheet:{name:file.name,content:file.content,rowCount:file.rowCount,columnCount:file.columnCount,truncated:file.truncated}})}))};const customization=readCustomization();if(customization)payload.customization=customization;if(history.length)payload.history=history;if(state===AppState.AUTH&&chat.serverId)payload.conversationId=chat.serverId;if(replacing&&state===AppState.AUTH&&chat.serverId)payload.replaceLastTurn=true;
    if(state===AppState.GUEST)await api("/api/guest/session",{method:"POST",timeoutMs:10000,signal:activeChatController.signal});
    const data=await postJson("/api/chat",payload,CHAT_TIMEOUT_MS,activeChatController.signal,selectedAttachments.some(file=>file.kind==="image-vision"),event=>{if(stillActive()){if(event.type==="draft_delta"){clientDraftChunks++;if(clientFirstDraftMs===null)clientFirstDraftMs=Date.now()-start;}updateLiveActivity(event);}});
    if(typeof data.response!=="string"||!data.response.trim())throw new Error("AI tidak menghasilkan jawaban.");
    if(pendingRetryRequest?.requestId===requestId)pendingRetryRequest=null;
    chat.messages.push({role:"assistant",content:data.response,id:data.responseId||null,feedback:null,researchEvidenceAvailable:data.researchEvidenceAvailable===true,links:data.links||[],pdf:data.pdf||null,spreadsheet:data.spreadsheet||null,wordDocument:selectedCsv?.kind==="word-document"?{name:selectedCsv.name,paragraphCount:selectedCsv.paragraphCount,truncated:selectedCsv.truncated}:null});chat.updated=Date.now();
    if(stillActive())recordFinalDraft(data.response);
    void saveToLibrary(selectedAttachments,requestOwner);
    if(stillActive()){const follow=followIncomingText();clearDraftQueue();$("typing")?.remove();appendMessage("assistant",data.response,follow,{regenerate:data.workflow!=="user-task",responseId:data.saved?data.responseId:null,conversationId:data.saved?data.conversationId:null,researchEvidenceAvailable:data.researchEvidenceAvailable});if(data.workflow!=="user-task")addEditActionToLastUser();appendSources(data.links);appendToolActivity(data.toolActivity);appendGoogleGrounding(data.googleGrounding);appendFormDraft(data.formDraft);const pdfFiles=selectedAttachments.filter(file=>file.kind==="pdf"),spreadsheets=selectedAttachments.filter(file=>file.kind==="spreadsheet"),presentations=selectedAttachments.filter(file=>file.kind==="presentation"),wordDocuments=selectedAttachments.filter(file=>file.kind==="word-document"),imageOcrFiles=selectedAttachments.filter(file=>file.kind==="image-ocr");if(pdfFiles.length)pdfFiles.forEach(appendPdfSource);else if(data.pdf)appendPdfSource(data.pdf);const spreadsheetMetadata=Array.isArray(data.spreadsheets)?data.spreadsheets:(data.spreadsheet?[data.spreadsheet]:[]);if(spreadsheets.length)spreadsheets.forEach((file,index)=>appendSpreadsheetSource(spreadsheetMetadata[index]||file));else spreadsheetMetadata.forEach(appendSpreadsheetSource);if(presentations.length)presentations.forEach(appendPresentationSource);else if(data.presentation)appendPresentationSource(data.presentation);if(wordDocuments.length)wordDocuments.forEach(appendWordDocumentSource);else if(selectedCsv?.kind==="word-document")appendWordDocumentSource(selectedCsv);if(imageOcrFiles.length)imageOcrFiles.forEach(appendImageOcrSource);else if(selectedCsv?.kind==="image-ocr")appendImageOcrSource(selectedCsv);renderWorkflow(data.steps);
      if(follow)jumpChatBottom();
      if(data.streamDiagnostics){
        const d=data.streamDiagnostics;
        const details=document.createElement("details");details.className="stream-diagnostic";
        const summary=document.createElement("summary");summary.textContent="Diagnostik streaming (pemilik)";
        const info=document.createElement("pre");info.style.whiteSpace="pre-wrap";info.textContent=JSON.stringify({...d,clientDraftChunks,clientFirstDraftMs,clientCadence:draftStats},null,2);
        details.append(summary,info);messagesEl.lastElementChild?.querySelector(".message-body")?.append(details);
      }
    }
    if(state===AppState.AUTH&&data.saved&&data.conversationId){
      chat.serverId=data.conversationId;chat.id=data.conversationId;chat.loaded=true;
      if(chat.id.startsWith("pc-")&&chat.title==="Chat baru"){chat.title=text.replace(/\s+/g," ").slice(0,72);renderHistory();}
      if(stillActive()){activeId=chat.id;replaceRoute({name:"chat",id:chat.id})}
    }
    if(data.saveWarning)toast(data.saveWarning);
    else if(!stillActive())toast(window.BORLocale?.current==="id"?("Jawaban untuk \""+chat.title+"\" sudah siap"):("Response ready · "+chat.title));
    else setChatStatus("Response ready");
    /* Server memperlakukan sesi kedaluwarsa sebagai guest (chat tetap jalan, tidak tersimpan): deteksi di sini. */
    if(state===AppState.AUTH&&!data.saved&&!data.saveWarning)verifySession();
  }catch(e){
    if(e.cancelled||e.name==="AbortError"){
      const partial=stillActive()&&!replacing?pendingDraftText():"";
      clearDraftQueue();
      const at=chat.messages.indexOf(userEntry);if(at>=0)chat.messages.splice(at,1);
      if(replacing&&previousTurn){chat.messages.push(previousTurn.user,previousTurn.assistant);if(stillActive()){$("typing")?.remove();messagesEl.lastElementChild?.remove();appendMessage("user",previousTurn.user.content,true,{edit:true});appendMessage("assistant",previousTurn.assistant.content,true,{regenerate:true})}}
      else if(stillActive()){$("typing")?.remove();messagesEl.lastElementChild?.remove();if(partial){const row=document.createElement("article");row.className="message assistant stopped-preview";const body=document.createElement("div");body.className="message-body";const label=document.createElement("p");label.className="interrupted-label";label.textContent="Response stopped · not saved";const preview=document.createElement("div");preview.className="message-text interrupted-preview";preview.textContent=partial;const copy=document.createElement("button");copy.type="button";copy.className="message-action";copy.textContent="Salin";copy.addEventListener("click",()=>copyText(partial));body.append(label,preview,copy);row.append(body);messagesEl.append(row);updateJumpButton();}}
      if(stillActive()){promptEl.value=text;resizePrompt();if(!activeAttachments.length){activeAttachments=selectedAttachments;activePdf=selectedPdf;activeCsv=selectedCsv;attachmentThumbnailUrl=activeAttachments.find(file=>file.previewUrl)?.previewUrl||null;sentImageUrls=sentImageUrls.filter(url=>!sentPreviewUrls.includes(url));renderAttachmentPreview();}}
      if(stillActive())setChatStatus("Response stopped");toast("Generasi dihentikan.");
      return;
    }
    const reconciliation=["ai_provider_reconciliation_required","ai_provider_in_flight"].includes(e.code);
    const noRetry=e.data?.retryable===false||e.code==="daily_limit"||reconciliation;
    if(noRetry&&pendingRetryRequest?.requestId===requestId)pendingRetryRequest=null;
    const message="Maaf, permintaan gagal diproses. "+(e.message||(noRetry?"Permintaan ini tidak boleh dikirim ulang.":"Periksa koneksi lalu coba lagi."));
    // Only already-rendered guarded text, never queued or raw provider data.
    // A reset (including security rejection) always removes the preview.
    const partial=stillActive()&&e.streamInterrupted&&!replacing?pendingDraftText():"";
    clearDraftQueue();
    const at=chat.messages.indexOf(userEntry);if(at>=0)chat.messages.splice(at,1); /* giliran gagal tidak disimpan */
    if(replacing&&previousTurn){
      pendingRetryRequest=noRetry?null:{text,requestId,conversationId:startId};
      chat.messages.push(previousTurn.user,previousTurn.assistant);
      if(stillActive()){
        $("typing")?.remove();messagesEl.lastElementChild?.remove();
        appendMessage("user",previousTurn.user.content,true,{edit:true});
        appendMessage("assistant",previousTurn.assistant.content,true,{regenerate:true});
      }
      if(stillActive()&&!noRetry){promptEl.value=text;resizePrompt();}toast(message);
    }else{
      if(stillActive()){$("typing")?.remove();appendFailedTurn(message,text,noRetry,requestId,{attachments:selectedAttachments},sentPreviewUrls,agent,partial,reconciliation?requestOwner:null);if(e.data?.links?.length)appendSources(e.data.links)}
      if(stillActive())setChatStatus("Response failed");toast("Permintaan gagal");
    }
  }finally{clearDraftQueue();busy=false;activeChatController=null;lockComposer();renderHistory();updateJumpButton();if(!isDrawerMode())promptEl.focus({preventScroll:true})}
}
function addEditActionToLastUser(){
  const row=messagesEl.children[messagesEl.children.length-2];if(!row?.classList.contains("user"))return;
  const actions=row.querySelector(".message-actions");if(!actions||actions.querySelector(".edit-message"))return;
  if(row.querySelector(".sent-file-card"))return; // raw attachment bytes are never saved; cannot blindly re-edit
  const content=row.querySelector(".message-text")?.textContent||"";
  const btn=document.createElement("button");btn.type="button";btn.className="message-action edit-message";setResponseActionIcon(btn,"edit","Edit & kirim");
  btn.addEventListener("click",()=>replaceLastTurn("edit",content));actions.append(btn);
}
function replaceLastTurn(action,content){
  if(busy||loadingChat)return;
  const chat=conversations.find(c=>c.id===activeId);if(!chat||chat.messages.length<2)return;
  const assistant=chat.messages.at(-1),user=chat.messages.at(-2);
  if(user.role!=="user"||assistant.role!=="assistant")return;
  if(unpackAttachmentMessage(user.content).attachments.length){toast("Unggah ulang file untuk membuat ulang jawaban. Berkas asli tidak disimpan BOR AI.");return;}
  let nextText=user.content;
  if(action==="edit"){
    const edited=window.prompt((window.BORLocale?.translate("Edit pesan terakhir:")||"Edit pesan terakhir:"),user.content);
    if(edited===null)return;
    nextText=edited.trim();
    if(!nextText){toast("Pesan tidak boleh kosong.");return}
    if(nextText.length>12000){toast("Pesan maksimal 12.000 karakter.");return}
  }
  const previousTurn={user:{...user},assistant:{...assistant}};
  chat.messages.splice(-2,2);
  messagesEl.lastElementChild?.remove();messagesEl.lastElementChild?.remove();
  promptEl.value=nextText;resizePrompt();
  submit({replaceLastTurn:true,previousTurn});
}
// Reversible metadata updates: one mutation per conversation, with owner
// and object identity checks. No optimistic deletion or cross-account writes.
async function updateHistoryMetadata(chat,key,value,success,failure){
  if(historyMetadataPending.has(chat.id))return;
  if(state!==AppState.AUTH||!chat.serverId){chat[key]=value;renderHistory();toast(success);return;}
  const id=chat.id,owner=currentUser?.id;
  if(!owner)return;
  let finish;const completion=new Promise(resolve=>{finish=resolve;});
  const mutation={key,value,owner,row:chat,previous:chat[key],completion};
  historyMetadataPending.set(id,mutation);chat[key]=value;renderHistory();
  const active=()=>state===AppState.AUTH&&currentUser?.id===owner&&historyMetadataPending.get(id)===mutation;
  const current=()=>conversations.find(c=>c.id===id&&c.serverId===chat.serverId);
  $("historyStatus").textContent="Saving change…";
  try{
    const data=await api("/api/conversations/"+encodeURIComponent(chat.serverId),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({[key]:value}),timeoutMs:15000});
    if(!active())return;
    if(data?.updated!==true||data.id!==chat.serverId||(key==="title"?typeof data[key]!=="string":typeof data[key]!=="boolean"))throw Error(failure);
    const row=current();if(row)row[key]=data[key];
    historyMetadataPending.delete(id);renderHistory();$("historyStatus").textContent="Change saved";toast(success);
  }catch(error){
    if(!active())return;
    const row=current();if(row===mutation.row&&row[key]===value)row[key]=mutation.previous;
    historyMetadataPending.delete(id);renderHistory();$("historyStatus").textContent="Change not confirmed";toast(error.message||failure);
  }finally{finish();}
}
async function renameChat(cid){
  if(busy||loadingChat||historyMetadataPending.has(cid))return;
  const chat=conversations.find(c=>c.id===cid);if(!chat)return;
  const proposed=window.prompt((window.BORLocale?.translate("Masukkan judul percakapan (maks. 72 karakter):")||"Masukkan judul percakapan (maks. 72 karakter):"),chat.title||"");
  if(proposed===null)return;
  const title=proposed.trim();
  if(!title){toast("Judul tidak boleh kosong.");return}
  if(title.length>72){toast("Judul maksimal 72 karakter.");return}
  if(title===(chat.title||""))return;
  await updateHistoryMetadata(chat,"title",title,"Judul chat diperbarui.","Gagal mengubah judul chat");
}
async function pinChat(cid){
  if(busy||loadingChat||historyMetadataPending.has(cid))return;
  const chat=conversations.find(c=>c.id===cid);if(!chat)return;
  const pinned=!Boolean(chat.pinned);
  try{
    if(state===AppState.AUTH){
      if(!chat.serverId){toast("Kirim pesan terlebih dahulu agar chat tersimpan sebelum disematkan.");return}
      await api("/api/conversations/"+encodeURIComponent(chat.serverId),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({pinned})});
    }
    chat.pinned=pinned;renderHistory();toast(pinned?"Chat disematkan.":"Sematan chat dilepas.");
  }catch(e){toast(e.message||"Gagal mengubah sematan chat")}
}
async function archiveChat(cid){
  if(busy||loadingChat||historyMetadataPending.has(cid))return;
  const chat=conversations.find(c=>c.id===cid);if(!chat)return;
  const archived=!Boolean(chat.archived);
  if(state===AppState.AUTH&&!chat.serverId){toast("Chat belum tersimpan di akun.");return;}
  await updateHistoryMetadata(chat,"archived",archived,archived?"Chat dipindahkan ke arsip.":"Chat dipulihkan dari arsip.","Gagal mengubah arsip chat");
}
async function deleteChat(cid){
  if(busy||historyMetadataPending.has(cid))return;const chat=conversations.find(c=>c.id===cid);if(!chat)return;
  if(!confirm((window.BORLocale?.translate("Hapus percakapan ini?")||"Hapus percakapan ini?")))return;
  try{
    if(state===AppState.AUTH&&chat.serverId)await api("/api/conversations/"+encodeURIComponent(chat.serverId),{method:"DELETE"});
    conversations=conversations.filter(c=>c.id!==cid);
    if(activeId===cid){resetChatView();renderHistory();if(drawerOpen){commitRoute({name:"new"})}else replaceRoute({name:"new"})}else renderHistory();
    toast("Chat dihapus");
  }catch(e){toast(e.message||"Gagal menghapus chat")}
}
async function clearHistory(){
  if(busy||historyMetadataPending.size||!conversations.length)return;if(!confirm((window.BORLocale?.translate("Hapus semua riwayat chat?")||"Hapus semua riwayat chat?")))return;
  try{
    if(state===AppState.AUTH)await api("/api/conversations",{method:"DELETE"});
    conversations=[];resetChatView();renderHistory();
    if(drawerOpen)commitRoute({name:"new"});else replaceRoute({name:"new"});
    toast("Semua riwayat dihapus");
  }catch(e){toast(e.message||"Gagal menghapus riwayat")}
}

/* ---------- 7. Boot ---------- */
async function boot(){
  setState(AppState.INIT);
  let me;
  try{me=await api("/api/auth/me")}
  catch{setState(AppState.ERROR,"Status akun tidak dapat diperiksa. Periksa koneksi lalu coba lagi, atau lanjutkan sebagai Guest.");loadGoogle();return}
  if(me.authenticated){currentUser=me.user;setState(AppState.AUTH);await enterChat();
    // Existing Google sessions skip the login button boot path. Resolve the
    // public OAuth client ID now so a later user-click can ask for Forms scope.
    try{const cfg=await loadAuthConfig();if(cfg.googleSignInEnabled&&cfg.googleClientId)gsi.clientId=cfg.googleClientId;}catch{}
    return}
  // The Free plan is an opt-in guest-chat link, not a payment or subscription route.
  // Keep a pre-existing signed-in session above; otherwise use the same Guest flow
  // as the welcome screen, with no checkout and no saved Guest chat content.
  if(new URLSearchParams(location.search).get("plan")==="free"){
    writeGuestFlag(true);currentUser=null;setState(AppState.GUEST);await enterChat();loadGoogle();return;
  }
  if(readGuestFlag()){setState(AppState.GUEST);await enterChat();loadGoogle();return}
  setState(AppState.UNAUTH);loadGoogle();
}
$("openEmailDraft")?.addEventListener("click",()=>{if(busy||loadingChat)return;$("emailDraftPanel").hidden=!$("emailDraftPanel").hidden;if(!$("emailDraftPanel").hidden)$("emailPurpose").focus()});
$("closeEmailDraft")?.addEventListener("click",()=>{$("emailDraftPanel").hidden=true});
$("prepareEmailDraft")?.addEventListener("click",()=>{const r=window.BOREmailDraft?.buildPrompt({recipient:$("emailRecipient").value,subject:$("emailSubject").value,purpose:$("emailPurpose").value,points:$("emailPoints").value,tone:$("emailTone").value,language:$("emailLanguage").value});if(!r?.ok){toast(r?.error||"Generator email tidak tersedia.");$("emailPurpose").focus();return;}promptEl.value=r.prompt;composeAgent="writer";$("emailDraftPanel").hidden=true;resizePrompt();promptEl.focus();toast("Instruksi draft email siap. Periksa lalu tekan tombol kirim.");});
$("continueGuest").addEventListener("click",()=>{writeGuestFlag(true);currentUser=null;setState(AppState.GUEST);enterChat();loadGoogle()});
$("gateRetry").addEventListener("click",boot);
$("googleRetry").addEventListener("click",()=>loadGoogle(true));
$("chatForm").addEventListener("submit",e=>{e.preventDefault();submit()});
function closeAutomationHub(){if($("automationHubDialog").open)$("automationHubDialog").close();}
function resetAutomationNav(){closeAutomationHub();$("sidebarAiJobs").hidden=true;}
function automationAvailability(){
  const signedIn=state===AppState.AUTH&&Boolean(currentUser?.id);
  return {ai:signedIn&&Boolean(window.BORAutomations?.enabled()),reminders:signedIn&&userRemindersEnabled&&Boolean(window.BORReminders)};
}
function syncAutomationNav(){
  const {ai,reminders}=automationAvailability(),nav=$("sidebarAiJobs");
  nav.hidden=!(ai||reminders);
  if(!(ai&&reminders))closeAutomationHub();
  nav.setAttribute("aria-controls",ai&&reminders?"automationHubDialog":ai?"aiJobsDialog":"reminderDialog");
}
$("sidebarAiJobs").addEventListener("click",()=>{
  const {ai,reminders}=automationAvailability();
  if(!ai&&!reminders)return;
  if(drawerOpen){closeDrawerDom(false);replaceRoute(currentRoute());menuBtn.focus();}
  if(ai&&reminders){
    const id=window.BORLocale?.current==="id";
    $("automationHubAi").firstElementChild.textContent=id?"Tugas AI":"AI Jobs";
    $("automationHubAi").lastElementChild.textContent=id?"Jalankan tugas AI terjadwal dan lihat hasilnya":"Run scheduled AI tasks and view results";
    $("automationHubReminders").firstElementChild.textContent=id?"Pengingat":"Reminders";
    $("automationHubReminders").lastElementChild.textContent=id?"Kelola pengingat dan notifikasi":"Manage reminders and notifications";
    $("automationHubClose").setAttribute("aria-label",id?"Tutup":"Close");
    if(!$("automationHubDialog").open)$("automationHubDialog").showModal();
  }else if(ai)window.BORAutomations.open();
  else window.BORReminders.open();
});
$("automationHubClose").addEventListener("click",closeAutomationHub);
$("automationHubAi").addEventListener("click",()=>{if(automationAvailability().ai)window.BORAutomations.open();});
$("automationHubReminders").addEventListener("click",()=>{if(automationAvailability().reminders)window.BORReminders.open();});

// A native <label for="pdfFile"> opens the browser's file picker directly.
// Programmatic .click() on a hidden input can be blocked on mobile WebViews.
$("attachPdf").addEventListener("click",event=>{
  if(busy||loadingChat||attachmentPending)event.preventDefault();
});
$("attachPdf").addEventListener("keydown",event=>{
  if(event.key!=="Enter"&&event.key!==" ")return;
  event.preventDefault();
  if(!busy&&!loadingChat&&!attachmentPending)$("pdfFile").click();
});
// Library picker reuses the existing validated attachment pipeline.
async function openLibraryAttachmentPicker(){
 if(busy||loadingChat||attachmentPending||$("userProfile").hidden||$("libraryAttachmentDialog"))return;
 const owner=currentUser?.id,epoch=coreTasksEpoch,chat=activeId;
 if(state!==AppState.AUTH||!owner)return;
 const id=window.BORLocale?.current==="id",t=(a,b)=>id?a:b;
 const dialog=document.createElement("dialog"),head=document.createElement("header"),title=document.createElement("h2"),status=document.createElement("p"),list=document.createElement("ul"),close=document.createElement("button"),search=document.createElement("input"),body=document.createElement("div");
 dialog.id="libraryAttachmentDialog";dialog.setAttribute("aria-labelledby","libraryAttachmentTitle");title.id="libraryAttachmentTitle";
 title.textContent=t("Ambil dari Library","Choose from Library");status.textContent=t("Memuat file…","Loading files…");status.setAttribute("role","status");
 close.type="button";close.textContent="×";close.setAttribute("aria-label",t("Tutup","Close"));
 search.type="search";search.placeholder=t("Cari file yang dimuat","Search loaded files");search.setAttribute("aria-label",search.placeholder);search.hidden=true;
 head.append(title,close);body.append(search,status,list);dialog.append(head,body);document.body.append(dialog);
 const controller=new AbortController(),active=()=>state===AppState.AUTH&&currentUser?.id===owner&&epoch===coreTasksEpoch&&activeId===chat&&dialog.open&&!controller.signal.aborted&&!$("userProfile").hidden;
 const observer=new MutationObserver(()=>{if(!active()&&dialog.open)dialog.close();});
 close.addEventListener("click",()=>dialog.close());
 dialog.addEventListener("close",()=>{controller.abort();observer.disconnect();dialog.remove()},{once:true});
 dialog.showModal();observer.observe($("userProfile"),{attributes:true,attributeFilter:["hidden"]});
 let selecting=false;const rows=[];
 try{
  const response=await fetch("/api/account/library?limit=100",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
  if(!active())return;if(!response.ok)throw Error(t("Library belum tersedia.","Library unavailable."));
  const data=await response.json();if(!active())return;
  if(!Array.isArray(data.files)||data.files.length>100)throw Error(t("Respons Library tidak valid.","Invalid Library response."));
  for(const f of data.files){
   if(!f||!/^[a-f0-9]{32}$/.test(f.fileId)||typeof f.displayName!=="string"||!Number.isSafeInteger(f.sizeBytes)||f.sizeBytes<1||! /\.(pdf|jpe?g|png|webp|csv|xlsx|pptx|docx)$/i.test(f.displayName)||f.sizeBytes>(/\.pdf$/i.test(f.displayName)?8:5)*1024*1024)continue;
   const li=document.createElement("li"),button=document.createElement("button"),name=document.createElement("strong"),detail=document.createElement("small"),label=document.createElement("span");
   name.textContent=f.displayName;detail.textContent=f.sizeBytes.toLocaleString()+" bytes";label.append(name,detail);button.type="button";button.append(sidebarIcon("file",20),label);
   button.addEventListener("click",async()=>{
    if(!active()||selecting||busy||loadingChat||attachmentPending)return;
    selecting=true;search.disabled=true;for(const b of list.querySelectorAll("button"))b.disabled=true;
    status.textContent=t("Memuat file…","Loading file…");
    try{
     const res=await fetch("/api/account/library/files/"+f.fileId,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
     if(!res.ok)throw Error(t("File tidak tersedia.","File unavailable."));
     const blob=await res.blob();
     if(blob.size!==f.sizeBytes||!active()||busy||loadingChat||attachmentPending)throw Error(t("File atau sesi berubah.","File or session changed."));
     dialog.close();await uploadAnyFile([new File([blob],f.displayName)],{fromLibrary:true});
    }catch(error){if(active()){status.textContent=error.message;for(const b of list.querySelectorAll("button"))b.disabled=false;search.disabled=false;selecting=false;}}
   });li.append(button);list.append(li);rows.push({li,name:f.displayName});
  }
  const filter=()=>{let shown=0;for(const row of rows){row.li.hidden=!row.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase());if(!row.li.hidden)shown++;}
    status.textContent=shown?t("Pilih file yang akan dilampirkan.","Choose a file to attach.")+(data.nextOffset!=null?t(" Sebagian file belum dimuat."," More files exist in Library."):""):rows.length?t("Tidak ada file yang cocok.","No matching files."):t("Tidak ada file kompatibel yang dimuat.","No compatible files loaded.");};
  search.hidden=!rows.length;search.addEventListener("input",filter);filter();
 }catch(error){if(active())status.textContent=error.message;}
}
const libraryPickerButton=document.createElement("button");
libraryPickerButton.type="button";libraryPickerButton.textContent=window.BORLocale?.current==="id"?"Ambil dari Library":"From Library";libraryPickerButton.hidden=true;
$("attachmentMenu").append(libraryPickerButton);
libraryPickerButton.addEventListener("click",openLibraryAttachmentPicker);
const syncLibraryPicker=()=>{libraryPickerButton.hidden=$("sidebarLibrary")?.hidden!==false||$("userProfile").hidden;};
if($("sidebarLibrary"))new MutationObserver(syncLibraryPicker).observe($("sidebarLibrary"),{attributes:true,attributeFilter:["hidden"]});
new MutationObserver(syncLibraryPicker).observe($("userProfile"),{attributes:true,attributeFilter:["hidden"]});
syncLibraryPicker();
$("pdfFile").addEventListener("change",event=>{const files=Array.from(event.target.files||[]);event.target.value="";uploadAnyFile(files)});
$("attachmentChips").addEventListener("click",event=>{const button=event.target.closest("[data-remove-attachment]");if(!button)return;const index=Number(button.dataset.removeAttachment),file=activeAttachments[index];if(!file)return;if(file.previewUrl){URL.revokeObjectURL(file.previewUrl);sentImageUrls=sentImageUrls.filter(url=>url!==file.previewUrl);}activeAttachments.splice(index,1);activePdf=activeAttachments.find(item=>item.kind==="pdf")||null;activeCsv=activeAttachments.find(item=>item.kind!=="pdf")||null;attachmentThumbnailUrl=activeAttachments.find(item=>item.previewUrl)?.previewUrl||null;renderAttachmentPreview();lockComposer();});
$("stopGeneration").addEventListener("click",()=>{if(busy)activeChatController?.abort()});
promptEl.addEventListener("input",resizePrompt);
/* Enter sengaja TIDAK mengirim: Enter = baris baru di semua perangkat. Satu-satunya cara kirim lewat UI adalah tombol kirim. */
let composerViewportFrame=0;
function refreshComposerViewport(){
  if(composerViewportFrame)return;
  composerViewportFrame=requestAnimationFrame(()=>{
    composerViewportFrame=0;
    const follow=draftFollow&&nearChatBottom();
    const viewport=window.visualViewport;
    const keyboard=viewport&&viewport.scale===1&&matchMedia("(max-width: 1024px)").matches&&document.activeElement===promptEl&&window.innerHeight-viewport.height>80;
    const app=$("app");
    if(keyboard)app.style.setProperty("--chat-viewport-height",Math.round(viewport.height)+"px");
    else app.style.removeProperty("--chat-viewport-height");
    resizePrompt();
    if(follow&&!messagesEl.hidden)jumpChatBottom();
    else updateJumpButton();
  });
}
window.addEventListener("resize",refreshComposerViewport,{passive:true});
window.visualViewport?.addEventListener("resize",refreshComposerViewport,{passive:true});
promptEl.addEventListener("focus",refreshComposerViewport);
promptEl.addEventListener("blur",refreshComposerViewport);
$("newChat").addEventListener("click",newChat);
$("topbarNewChat").addEventListener("click",newChat);
$("sidebarProjects").addEventListener("click",()=>openWorkspaceModules("projects"));
$("projectsNew").addEventListener("click",()=>{const form=$("projectCreateForm");form.hidden=!form.hidden;form.dataset.open=form.hidden?"":"1";if(!form.hidden)$("projectTitle").focus();});
$("sidebarWorkspace").addEventListener("click",()=>openWorkspaceModules("workspace"));
$("sidebarForge").addEventListener("click",()=>openWorkspaceModules("forge"));
$("workspaceModulesClose").addEventListener("click",dismissWorkspaceModules);
// Android's Back button can arrive as a dialog "close request" instead of a
// history step. closedby="none" turns that off where supported; older browsers
// land in "cancel". Either way it must go back ONE screen, not leave the panel.
function stepBackInWorkspaceModules(){
  if(history.state?.overlay==="modules")history.back();else closeWorkspaceModules();
}
$("workspaceModulesDialog").addEventListener("cancel",e=>{e.preventDefault();stepBackInWorkspaceModules()});
// On document: redrawing a page can leave focus on <body>, outside the dialog.
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&!e.defaultPrevented&&$("workspaceModulesDialog").open){e.preventDefault();stepBackInWorkspaceModules();}
});
$("workspaceModulesRefresh").addEventListener("click",loadWorkspaceModules);
$("projectCreateForm").addEventListener("submit",e=>submitWorkspaceModule(e,"projects"));
$("forgeReviewForm").addEventListener("submit",e=>submitWorkspaceModule(e,"forge"));
for(const field of ["forgeArtifact","forgeBaseSha","forgePatch"])$(field).addEventListener("input",()=>{$("forgeReviewConfirmed").checked=false;});
$("sidebarTasks").addEventListener("click",openCoreTasks);
$("coreTasksClose").addEventListener("click",closeCoreTasks);
$("coreTasksRefresh").addEventListener("click",()=>{if(taskPanel.canRefresh())loadCoreTasks();});
$("coreTasksDialog").addEventListener("cancel",e=>{e.preventDefault();closeCoreTasks()});
$("studioEvidenceClose").addEventListener("click",closeStudioEvidence);
$("studioEvidenceDialog").addEventListener("cancel",e=>{e.preventDefault();closeStudioEvidence()});
$("sidebarMemory").addEventListener("click",()=>{
  if(state!==AppState.AUTH){openMemory();return;}
  // Replace the drawer history entry with Memory instead of stacking a stale overlay.
  if(drawerOpen){
    closeDrawerDom(false);
    menuBtn.focus();
    history.replaceState({borai:1,overlay:"memory",route:currentRoute()},"",location.href);
    openMemoryDom();loadMemory();return;
  }
  openMemory();
});
$("exportConversation").addEventListener("click",exportConversationFile);
$("printConversation").addEventListener("click",printConversation);
$("clearHistory").addEventListener("click",clearHistory);
$("toggleArchived").addEventListener("click",async()=>{
  if(busy||loadingChat)return;
  archivedView=!archivedView;
  if(state===AppState.AUTH){
    try{await syncUserHistory();renderHistory()}
    catch(e){archivedView=!archivedView;toast(e.message||"Gagal memuat arsip")}
  }else renderHistory();
});
$("historySearch").addEventListener("input",renderNavigationMatches);
$("historySearchForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const query=$("historySearch").value.trim().slice(0,100);
  renderNavigationMatches();
  if(state===AppState.AUTH){
    const status=$("historyStatus");status.textContent="Searching conversations…";
    try{await syncUserHistory(query);renderHistory();status.textContent="Search complete";}
    catch(err){status.textContent="Search failed";toast(err.message||"Pencarian riwayat gagal")}
  }else{
    historyQuery=query;
    renderHistory();
  }
});
$("historySearch").addEventListener("keydown",e=>{
  if(e.key==="Escape"){
    e.preventDefault();e.stopPropagation();$("historySearch").value="";renderNavigationMatches();
    if(state===AppState.AUTH)syncUserHistory("").then(renderHistory).catch(err=>toast(err.message||"Gagal memuat riwayat"));
    else{historyQuery="";renderHistory()}
  }
});
$("signOut").addEventListener("click",signOut);
$("githubConnect").addEventListener("click",connectGitHub);
$("githubDisconnect").addEventListener("click",disconnectGitHub);
$("openGithubRepos")?.addEventListener("click",openGitHubRepositories);
$("githubReposClose").addEventListener("click",()=>$("githubReposDialog").close());
$("githubRepoDetailBack").addEventListener("click",()=>{clearGitHubRepositorySelection();renderGitHubRepositories();$("githubRepoSearch").focus();});
$("githubReposDialog").addEventListener("close",()=>{if($("githubReposDialog").open)return;githubRepositoriesSeq++;githubRepositoriesLoading=false;githubRepositories=[];clearGitHubRepositorySelection();$("githubReposList").replaceChildren();$("githubRepoSearch").value="";$("githubRepoVisibility").value="all";$("githubReposStatus").textContent="";$("githubReposRefresh").disabled=false;});
$("githubReposRefresh").addEventListener("click",loadGitHubRepositories);
$("githubRepoSearch").addEventListener("input",renderGitHubRepositories);
$("githubRepoVisibility").addEventListener("change",renderGitHubRepositories);
$("githubReposDialog").addEventListener("click",event=>{const dialog=$("githubReposDialog");if(event.target!==dialog)return;const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close()});
function restoreAccountAfterChildDialog(){
  if(!returnToAccountOnChildClose)return;
  returnToAccountOnChildClose=false;
  if(history.state?.overlay==="account"&&inChatView()&&!accountDialog.open){
    showSettingsPage(history.state?.accountPage||"information");
  }
}
const pluginsDialog=$("pluginsDialog");
let githubChatToolsEnabled=false,pluginCapabilitiesSeq=0,integrationCategory="explore";
function pluginText(value){return window.BORLocale?.translate?.(value)||value}
async function refreshPluginCapabilities(){
  const seq=++pluginCapabilitiesSeq,owner=currentUser?.id,sessionState=state;
  const active=()=>seq===pluginCapabilitiesSeq&&pluginsDialog.open&&state===sessionState&&currentUser?.id===owner;
  const searchStatus=$("pluginSearchStatus"),searchMeta=$("pluginSearchMeta");
  const readerStatus=$("pluginReaderStatus"),readerMeta=$("pluginReaderMeta");
  const imageStatus=$("pluginImagesStatus"),imageButton=$("pluginImagesUse"),imageGalleryButton=$("pluginImagesGallery");
  searchStatus.textContent=pluginText("Checking availability…");
  readerStatus.textContent=pluginText("Memeriksa status…");
  imageStatus.textContent=pluginText("Checking availability…");
  imageButton.disabled=true;imageGalleryButton.hidden=true;githubConnectConfigured=null;$("githubConnect").disabled=true;$("integrationRefresh").disabled=true;
  try{
    const data=await api("/api/plugins/capabilities");if(!active())return;
    githubConnectConfigured=data?.version===1&&data?.tools?.github?.available===true;
    githubChatToolsEnabled=Boolean(data?.tools?.github?.inChatActions);
    connectorReadinessEnabled=Boolean(data?.tools?.github?.connectorReadiness);
    const searchConfigured=Boolean(data?.tools?.webSearch?.available);
    searchStatus.textContent=pluginText(searchConfigured?"Automatic · Configured":"Not configured");
    searchMeta.textContent=pluginText(searchConfigured?"Live search provider is configured; search runs only when current facts are needed.":"Live web search is unavailable. BOR AI will not claim it searched the web.");
    const readerAvailable=Boolean(data?.tools?.webReading?.available);
    readerStatus.textContent=pluginText(readerAvailable?"Dikonfigurasi":"Belum tersedia");
    readerMeta.textContent=pluginText(readerAvailable
      ?"Pembacaan tautan publik dikonfigurasi di server. Tidak semua URL bisa diakses; hasil tiap halaman diverifikasi saat diminta."
      :"Pembacaan URL belum siap atau dinonaktifkan. Pencarian web dapat tetap berfungsi tanpa membaca halaman lengkap.");
    const imagesAvailable=Boolean(data?.tools?.imageGeneration?.available);
    imageStatus.textContent=pluginText(imagesAvailable?"Available":"Not available");
    imageButton.disabled=!imagesAvailable;
    imageButton.textContent=pluginText(imagesAvailable?"Create image":"Image generation unavailable");
    imageGalleryButton.hidden=!imagesAvailable||state!==AppState.AUTH;
  }catch{
    if(!active())return;githubConnectConfigured=null;githubChatToolsEnabled=false;
    connectorReadinessEnabled=false;
    resetConnectorReadiness();
    searchStatus.textContent=pluginText("Status unavailable");
    searchMeta.textContent=pluginText("Could not check live search configuration.");
    readerStatus.textContent=pluginText("Status tidak tersedia");
    readerMeta.textContent=pluginText("Tidak dapat memverifikasi konfigurasi pembacaan URL.");
    imageStatus.textContent=pluginText("Status unavailable");
    imageButton.disabled=true;
    imageButton.textContent=pluginText("Image generation unavailable");
    imageGalleryButton.hidden=true;
  }finally{if(active()){$("integrationRefresh").disabled=false;renderIntegrationCategory();}}
  if(!active())return;
  if(state===AppState.AUTH){await refreshGitHubConnection();if(active())await refreshConnectorReadiness();}
  else {resetGitHubConnection();resetConnectorReadiness();}
}
function renderIntegrationCategory(){
  const query=$("pluginSearch").value.trim().toLowerCase(),hasCatalog=integrationCategory==="explore"||integrationCategory==="connectors";
  let count=0;
  for(const button of $("integrationCategories").querySelectorAll("[data-integration-category]"))button.setAttribute("aria-pressed",String(button.dataset.integrationCategory===integrationCategory));
  for(const section of pluginsDialog.querySelectorAll("[data-integration-section]")){
    const allowed=hasCatalog&&(integrationCategory==="explore"||section.dataset.integrationSection==="connector");
    const cards=Array.from(section.querySelectorAll("[data-plugin-card]"));
    for(const card of cards){card.hidden=!allowed||!card.textContent.toLowerCase().includes(query);if(!card.hidden)count++;}
    section.hidden=!allowed||cards.every(card=>card.hidden);
  }
  $("integrationMcp").hidden=integrationCategory!=="mcp";$("integrationExtensions").hidden=integrationCategory!=="plugins";
  $("integrationExploreNote").hidden=integrationCategory!=="explore";
  $("pluginSearch").hidden=!hasCatalog;
  $("integrationEmpty").hidden=!hasCatalog||count>0;
  $("integrationEmpty").textContent=pluginText("No matching integrations.");
}
function setIntegrationCategory(category){
  if(!["explore","connectors","mcp","plugins"].includes(category))return;
  integrationCategory=category;$("pluginSearch").value="";renderIntegrationCategory();
}
function openIntegrationCatalog(category="explore"){
  if(drawerOpen)closeDrawerDom(false);
  setIntegrationCategory(category);if(!pluginsDialog.open)pluginsDialog.showModal();
  void refreshPluginCapabilities();$("pluginsClose").focus();
}
$("openPlugins").addEventListener("click",()=>openIntegrationCatalog());
for(const button of $("integrationCategories").querySelectorAll("[data-integration-category]"))button.addEventListener("click",()=>setIntegrationCategory(button.dataset.integrationCategory));
$("integrationRefresh").addEventListener("click",()=>void refreshPluginCapabilities());
$("pluginsClose").addEventListener("click",()=>pluginsDialog.close());
pluginsDialog.addEventListener("click",event=>{if(event.target!==pluginsDialog)return;const rect=pluginsDialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)pluginsDialog.close()});
$("pluginSearch").addEventListener("input",renderIntegrationCategory);
$("pluginFilesUse").addEventListener("click",()=>{pluginsDialog.close();$("pdfFile").click()});
$("pluginImagesUse").addEventListener("click",()=>{pluginsDialog.close();selectImageCreation();});
$("pluginImagesGallery").addEventListener("click",()=>{pluginsDialog.close();openImageGallery()});
$("pluginEmailUse").addEventListener("click",()=>{pluginsDialog.close();$("emailDraftPanel").hidden=false;$("emailPurpose").focus()});
pluginsDialog.addEventListener("close",()=>{if(pluginsDialog.open)return;pluginCapabilitiesSeq++;resetConnectorReadiness();$("integrationRefresh").disabled=false;setIntegrationCategory("explore");});
const aboutDialog=$("aboutDialog");
$("about").addEventListener("click",()=>{
  if(!aboutDialog.open)aboutDialog.showModal();
  $("aboutClose").focus();
});
$("aboutClose").addEventListener("click",()=>aboutDialog.close());
aboutDialog.addEventListener("click",event=>{
  if(event.target!==aboutDialog)return;
  const rect=aboutDialog.getBoundingClientRect();
  if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)aboutDialog.close();
});
aboutDialog.addEventListener("close",restoreAccountAfterChildDialog);
document.querySelectorAll("[data-prompt]").forEach(b=>b.addEventListener("click",()=>{promptEl.value=b.dataset.prompt;resizePrompt();promptEl.focus()}));
history.scrollRestoration="manual";

// Image jobs live independently from text history and survive reloads in Gambar saya.
let pendingImageRequest=null;
let imageFollowupSource=null;
let imageFollowupChatId=null;
const imageJobsWatching=new Set();
function setComposerImageMode(mode){
  composeImageMode=mode;
  $("clearImageMode").hidden=mode==="auto";
  $("imageModeLabel").textContent=mode==="edit"?"Edit gambar":"Buat gambar";
}
function resetComposerIntent(){
  composeAgent="coordinator";
  imageFollowupSource=null;
  imageFollowupChatId=null;
  setComposerImageMode("auto");
}
async function selectImageCreation(){
  if(busy||loadingChat)return;
  if(state!==AppState.AUTH){toast("Masuk dengan akun Google untuk membuat atau mengedit gambar.");return;}
  const navigation=navSeq;
  try{
    const config=await api("/api/images/config");
    if(navigation!==navSeq||busy||!inChatView())return;
    if(!config.enabled){toast("Fitur buat/edit gambar belum aktif di BOR AI saat ini.");return;}
    resetComposerIntent();
    setComposerImageMode("generate");
    promptEl.focus();
  }catch(error){
    if(navigation===navSeq)toast(error.message);
  }
}
$("createImage").addEventListener("click",selectImageCreation);
$("clearImageMode").addEventListener("click",()=>{resetComposerIntent();promptEl.focus();});

function mostRecentCompletedChatImageId(){
  const chat=conversations.find(c=>c.id===activeId);
  if(!chat)return null;
  for(let i=chat.messages.length-1;i>=0;i--){
    const job=chat.messages[i]?.imageJob;
    if(job?.id&&job.status==="completed")return job.id;
  }
  return null;
}
const imageSleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function formatImageCredits(units,source){
  return source==='commercial' ? Number(units/1000).toLocaleString('id-ID',{maximumFractionDigits:3})+' kredit akun' : units+' kredit gambar';
}
function originalImageData(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Foto gagal dibaca.'));reader.readAsDataURL(file);});}
async function prepareImageRequest(text,mode,attachment,sourceJobId=null){
  if(state!==AppState.AUTH){toast('Masuk dengan akun Google untuk membuat atau mengedit gambar.');return;}
  if(mode==='edit'&&!attachment?.originalFile&&!sourceJobId){toast('Unggah foto atau buat gambar terlebih dahulu untuk diedit.');return;}
  try{
    const config=await api('/api/images/config');
    if(!config.enabled){toast('Fitur buat/edit gambar belum aktif di BOR AI saat ini.');return;}
    pendingImageRequest={text,mode,tariffVersion:config.tariffVersion,maxCredits:config.credits[mode],file:mode==='edit'?(attachment?.originalFile||null):null,sourceJobId:mode==='edit'?(attachment?.originalFile?null:sourceJobId):null,chatId:activeId,requestId:crypto.randomUUID()};
    const amount=formatImageCredits(config.credits[mode],config.creditSource);
    $('imageQuote').textContent=config.creditSource==='commercial'
      ? 'Reservasi maksimum '+amount+'. Biaya akhir mengikuti penggunaan yang terverifikasi.'
      : config.creditSource==='daily_budget' ? 'Gratis untuk akun masuk, selama kuota harian BOR AI masih tersedia.'
      : 'Biaya: '+amount+' · tarif '+config.tariffVersion+'. Kredit dikembalikan jika job gagal.';
    $('imageSourceNotice').textContent=mode==='edit'?'Sumber: '+(attachment?.name||'hasil gambar sebelumnya'):'';
    $('imageGallery').replaceChildren();$('imageConfirm').hidden=false;$('imageConfirm').disabled=false;
    $('imageDialog').showModal();
  }catch(error){toast(error.message);}
}
function imageResultCard(job){
  const card=document.createElement('section');card.className='image-result';card.dataset.jobId=job.id;
  const title=document.createElement('p');title.textContent=job.prompt;card.append(title);
  const status=document.createElement('p');status.setAttribute('role','status');
  const statuses={queued:'Mengantre…',processing:'Membuat gambar…',completed:'Selesai',failed:'Gagal · kredit dikembalikan',expired:'File sudah kedaluwarsa'};
  status.textContent=job.status==='failed' && job.creditSource==='daily_budget' ? 'Gagal'
    : job.status==='failed' && job.creditSource==='commercial'
    ? (job.errorCode==='image_provider_billing_unverified' ? 'Gagal · biaya sedang diperiksa' : 'Gagal')
    : statuses[job.status]||job.status;
  card.append(status);
  if(job.errorCode){const error=document.createElement('p');error.textContent='Kode: '+job.errorCode;card.append(error);}
  const file=job.files?.[0];
  if(file){
    // Derive authenticated same-origin URLs; never render arbitrary provider URLs.
    const img=document.createElement('img');img.src='/api/files/'+job.id+'/preview';img.alt=job.prompt.slice(0,180);img.loading='lazy';card.append(img);
    const info=document.createElement('p');info.textContent=file.mimeType+' · '+Math.ceil(file.size/1024)+' KB · '+formatImageCredits(job.billedCredits??job.credits,job.creditSource)+' · tersedia sampai '+new Date(job.expiresAt*1000).toLocaleDateString();card.append(info);
    const download=document.createElement('a');download.href='/api/files/'+job.id+'/download';download.textContent='Download';download.className='message-action';download.download=file.name;card.append(download);
    if(job.status==='completed'&&$("sidebarLibrary")?.hidden===false&&state===AppState.AUTH&&currentUser?.id&&/^[A-Za-z0-9_-]{1,128}$/.test(job.id)){
      const owner=currentUser.id,save=document.createElement('button');
      save.type='button';save.className='message-action';save.textContent='Simpan ke Library';
      save.addEventListener('click',async()=>{
        if(state!==AppState.AUTH||currentUser?.id!==owner||$("sidebarLibrary")?.hidden!==false)return;
        save.disabled=true;
        try{
          if(!Number.isSafeInteger(file.size)||file.size<1||file.size>20000000)throw Error('Ukuran gambar tidak didukung.');
          const response=await fetch('/api/files/'+job.id+'/download',{credentials:'same-origin',cache:'no-store'});
          if(!response.ok)throw Error('Gambar tidak tersedia.');
          const blob=await response.blob();
          if(blob.size!==file.size||state!==AppState.AUTH||currentUser?.id!==owner)throw Error('Gambar atau sesi berubah.');
          const ext=({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'})[file.mimeType];
          if(!ext)throw Error('Format gambar tidak didukung.');
          const saved=await fetch('/api/account/library/files',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Library-Filename':'BOR-'+job.id+'.'+ext,'Content-Type':'application/octet-stream'},body:blob});
          if(!saved.ok)throw Error('Penyimpanan belum terkonfirmasi.');
          const data=await saved.json();
          if(!/^[a-f0-9]{32}$/.test(data.fileId)||data.sizeBytes!==blob.size)throw Error('Penyimpanan belum terkonfirmasi.');
          save.textContent='Tersimpan di Library';
        }catch(error){toast(error.message+' Periksa Library sebelum mencoba lagi.');save.textContent='Periksa Library';}
      });
      card.append(save);
    }
    for(const [label,mode,prompt] of [['Edit lagi','edit',''],['Buat variasi','edit','Buat variasi dari gambar ini. '+job.prompt],['Buat ulang','generate',job.prompt]]){
      const button=document.createElement('button');button.type='button';button.className='message-action';button.textContent=label;
      button.addEventListener('click',()=>{$('imageDialog').close();imageFollowupSource=mode==='edit'?job.id:null;imageFollowupChatId=activeId;setComposerImageMode(mode);promptEl.value=prompt;resizePrompt();promptEl.focus();toast('Tulis instruksi, lalu kirim untuk melihat biaya.');});card.append(button);
    }
  }
  if(!['queued','processing','expired'].includes(job.status)){
    const remove=document.createElement('button');remove.type='button';remove.textContent='Hapus gambar';remove.className='message-action';
    remove.addEventListener('click',async()=>{remove.disabled=true;try{await api('/api/images/jobs/'+job.id,{method:'DELETE'});card.remove();}catch(error){toast(error.message);remove.disabled=false;}});card.append(remove);
  }
  return card;
}
function appendImageResultMessage(job){
  const row=document.createElement('article');row.className='message assistant image-response';
  const avatar=document.createElement('div');avatar.className='avatar';avatar.textContent='✳';
  const body=document.createElement('div');body.className='message-body';
  body.append(imageResultCard(job));row.append(avatar,body);messagesEl.append(row);
  conversation.scrollTop=conversation.scrollHeight;
}
function updateImageCards(job){
  for(const chat of conversations)for(const message of chat.messages){
    if(message.imageJob?.id===job.id)message.imageJob=job;
  }
  for(const card of document.querySelectorAll('.image-result')){
    if(card.dataset.jobId===job.id)card.replaceWith(imageResultCard(job));
  }
}
async function watchImageJob(job){
  if(imageJobsWatching.has(job.id)||!['queued','processing'].includes(job.status))return;
  imageJobsWatching.add(job.id);
  try{
    // Stop polling after 4 minutes; server processing continues. Gallery resumes status checks.
    for(let i=0;i<80;i++){await imageSleep(3000);const next=await api('/api/images/jobs/'+job.id);updateImageCards(next);if(!['queued','processing'].includes(next.status))break;}
  }catch(error){toast(error.message);}finally{imageJobsWatching.delete(job.id);}
}
$('imageClose').addEventListener('click',()=>$('imageDialog').close());
$('imageDialog').addEventListener('close',()=>{pendingImageRequest=null;});
$('imageConfirm').addEventListener('click',async()=>{
  const pending=pendingImageRequest;if(!pending)return;
  $('imageConfirm').disabled=true;
  $('imageQuote').textContent='Mengunggah dan mengantrekan gambar…';
  try{
    const sourceImage=pending.file?await originalImageData(pending.file):undefined;
    const localChat=conversations.find(c=>c.id===pending.chatId);
    const conversationId=localChat?.serverId||undefined;
    const job=await postJson('/api/images/jobs',{requestId:pending.requestId,prompt:pending.text,mode:pending.mode,tariffVersion:pending.tariffVersion,maxCredits:pending.maxCredits,sourceImage,sourceJobId:pending.sourceJobId||undefined,conversationId,size:$('imageSize').value,outputFormat:$('imageFormat').value},30000);
    $('imageDialog').close();
    if(pending.chatId===activeId){
      if(!activeId){
        activeId=job.conversationId||id();
        conversations.push({id:activeId,serverId:job.conversationId||null,title:pending.text.replace(/\s+/g,' ').slice(0,72),messages:[],updated:Date.now(),loaded:true});
        replaceRoute({name:'chat',id:activeId});
      }else if(job.conversationId&&localChat&&!localChat.serverId){
        localChat.serverId=job.conversationId;
        localChat.id=job.conversationId;
        activeId=job.conversationId;
        replaceRoute({name:'chat',id:activeId});
      }
      const chat=conversations.find(c=>c.id===activeId);
      const sourceAttachment=pending.file?{name:pending.file.name,type:'IMAGE'}:null;
      const savedText=packAttachmentMessage(pending.text,sourceAttachment);
      const previewUrl=attachmentThumbnailUrl;
      if(previewUrl){attachmentThumbnailUrl=null;keepSentThumbnail(previewUrl);}
      if(chat){
        chat.messages.push({role:'user',content:savedText,previewUrl});
        chat.messages.push({role:'assistant',content:'Hasil gambar dibuat oleh BOR AI.',imageJob:job});
        chat.updated=Date.now();
      }
      welcomeEl.hidden=true;messagesEl.hidden=false;
      appendMessage('user',savedText,true,{previewUrl});
      appendImageResultMessage(job);
      renderHistory();watchImageJob(job);
    }else{
      toast('Pekerjaan gambar diterima. Buka Gambar saya untuk memantau hasil.');
    }
    promptEl.value='';resizePrompt();clearSelectedAttachment(previewUrl?[previewUrl]:[]);resetComposerIntent();
  }catch(error){$('imageQuote').textContent=error.message+' Jika mengulang, gunakan tombol ini agar job tidak ditagih dua kali.';$('imageConfirm').disabled=false;}
});
async function openImageGallery(){
  if(state!==AppState.AUTH){toast('Masuk untuk membuka gambar Anda.');return;}
  $('imageConfirm').hidden=true;$('imageQuote').textContent='Memuat gambar…';$('imageGallery').replaceChildren();$('imageDialog').showModal();$('attachmentMenu').open=false;
  try{const data=await api('/api/images/jobs');$('imageQuote').textContent=data.creditSource!=='image_wallet'
    ? data.jobs.length+' job terbaru' : 'Saldo: '+data.balance+' kredit gambar · '+data.jobs.length+' job terbaru';for(const job of data.jobs){$('imageGallery').append(imageResultCard(job));watchImageJob(job);}}
  catch(error){$('imageQuote').textContent=error.message;}
}
$('openImageGallery')?.addEventListener('click',openImageGallery);

syncInert();health();boot();
