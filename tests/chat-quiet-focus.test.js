import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const css=readFileSync(new URL("../public/workspace.css",import.meta.url),"utf8");
const locale=readFileSync(new URL("../public/i18n.js",import.meta.url),"utf8");
function fixture(){
 const frames=new Map();let frameId=0;
 const conversation={scrollHeight:1500,scrollTop:1000,clientHeight:500,scrollTo({top}){this.scrollTop=Math.min(top,this.scrollHeight-this.clientHeight)}};
 const button={hidden:true},node={isConnected:true,data:"",appendData(value){this.data+=value;conversation.scrollHeight+=value.length}};
 const context=vm.createContext({conversation,messagesEl:{hidden:false},$:()=>button,
  requestAnimationFrame:fn=>{frames.set(++frameId,fn);return frameId},
  cancelAnimationFrame:id=>frames.delete(id),node});
 const code=source.slice(source.indexOf("let draftFrame=0"),source.indexOf("function updateChatDraft(event)"));
 vm.runInContext(code+';draftNode=node;draftStats={paintFrames:0,bufferDrains:0,maxBatchChars:0,finalTailChars:0};lastChatTop=conversation.scrollTop;',context);
 return {context,conversation,node,button,frames,run:code=>vm.runInContext(code,context),flush:()=>{const batch=[...frames.values()];frames.clear();batch.forEach(fn=>fn());}};
}
test("arrived chunks coalesce in one display frame without artificial delay or invented text",()=>{
 const f=fixture();
 f.run('enqueueDraft("First ");enqueueDraft("<b>literal</b>");');
 assert.equal(f.frames.size,1);
 assert.equal(f.node.data,"");
 assert.equal(f.run("pendingDraftText()"),"First <b>literal</b>");
 f.flush();assert.equal(f.node.data,"First <b>literal</b>");
 assert.equal(f.frames.size,0);
 assert.equal(f.run("draftStats.paintFrames"),1);
 f.run('recordFinalDraft("First <b>literal</b> plus final")');
 assert.equal(f.run("draftStats.finalTailChars"),11);
 assert.ok(!source.includes("finishDraftAnimation"));
});
test("manually scrolling up stays put during incoming text; jump resumes following",()=>{
 const f=fixture();
 f.conversation.scrollTop=200;
 f.run('enqueueDraft("next".repeat(100))');f.flush();
 assert.equal(f.conversation.scrollTop,200);
 assert.equal(f.button.hidden,false);
 f.run("draftFollow=true;jumpChatBottom();enqueueDraft('again');");f.flush();
 assert.equal(f.conversation.scrollTop,f.conversation.scrollHeight-f.conversation.clientHeight);
});
test("reset cancels queued previews; disconnected preview never paints",()=>{
 const f=fixture();f.run('enqueueDraft("discard me");clearDraftQueue();');f.flush();
 assert.equal(f.node.data,"");assert.equal(f.frames.size,0);
 assert.equal(f.run("pendingDraftText()"),"");
 f.run('draftNode=node;enqueueDraft("discard detached");');f.node.isConnected=false;f.flush();
 assert.equal(f.node.data,"");
});
test("composer controls stay unique, real model stays in composer, send uses paper plane",()=>{
 for(const id of ["chatForm","prompt","send","stopGeneration","modelPicker","attachmentMenu","pdfFile","chatStatus"])assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
 const form=html.slice(html.indexOf('id="chatForm"'),html.indexOf('</form>',html.indexOf('id="chatForm"')));
 assert.match(form,/id="modelPicker"/);assert.match(form,/id="send"[^>]*type="submit"/);
 assert.match(form,/m22 2-7 20-4-9-9-4 20-7/);assert.doesNotMatch(form,/#arrow/);
 assert.match(html,/id="chatStatus"[^>]*role="status"/);
 assert.match(css,/#workspace \.send\{width:44px;height:44px/);
 assert.match(css,/--chat-viewport-height/);
 assert.match(locale,/localStorage\.getItem\(STORAGE_KEY\) \|\| "en"/);
});
