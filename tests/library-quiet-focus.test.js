import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../public/library.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../public/library.html",import.meta.url),"utf8");
const css=readFileSync(new URL("../public/library.css",import.meta.url),"utf8");
function node(tag){
  return {tag,children:[],attrs:{},events:{},hidden:false,value:"",disabled:false,textContent:"",isConnected:true,
    append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},
    setAttribute(name,value){this.attrs[name]=value},addEventListener(name,fn){this.events[name]=fn},
    querySelectorAll(name){return descendants(this).filter(n=>n.tag===name)}
  };
}
const descendants=n=>n.children.flatMap(child=>[child,...descendants(child)]);
const drain=()=>new Promise(resolve=>setImmediate(resolve));
const file={fileId:"a".repeat(32),displayName:"report.txt",sizeBytes:1234};
const data=files=>({quotaBytes:100000000,usedBytes:1234,availableBytes:99998766,files,nextOffset:null});
function fixture(responses,{locale="en",confirm=true}={}){
  const root=node("root"),back=node("a"),doc=node("html"),calls=[],events={};
  const context=vm.createContext({document:{body:node("body"),documentElement:doc,getElementById:id=>id==="libraryRoot"?root:back,createElement:node,createElementNS:(_,tag)=>node(tag)},window:{confirm:()=>confirm,addEventListener:(name,fn)=>events[name]=fn},navigator:{language:"id-ID"},localStorage:{getItem:()=>locale},AbortController,URLSearchParams,Intl,fetch:async(url,opts)=>{
    calls.push({url,opts});const next=responses.shift();if(next instanceof Error)throw next;
    return {ok:next.status===undefined||next.status<400,json:async()=>next.body||next};
  }});
  vm.runInContext(source,context);
  const find=fn=>descendants(root).find(fn);
  return{root,back,doc,calls,events,find,all:()=>descendants(root)};
}
test("Library defaults to English, reuses the workspace theme, and displays validated account files",async()=>{
  const f=fixture([data([file])]);await drain();
  assert.equal(f.doc.lang,"en");assert.equal(f.back.textContent,"Back to chat");
  assert.equal(f.find(n=>n.className==="library-controls").hidden,false);
  assert.equal(f.find(n=>n.tag==="strong"&&n.textContent==="report.txt").textContent,"report.txt");
  assert.equal(f.find(n=>n.tag==="progress").value,1234);
  assert.equal(f.find(n=>n.tag==="a").href,"/api/account/library/files/"+file.fileId);
  assert.match(html,/workspace-theme\.js/);assert.match(css,/prefers-reduced-motion/);
});
test("failed initial read hides private controls and offers working retry",async()=>{
  const f=fixture([{status:401,body:{error:"login_required"}},data([file])]);await drain();
  assert.equal(f.find(n=>n.className==="library-controls").hidden,true);
  const retry=f.find(n=>n.className==="library-retry");assert.equal(retry.hidden,false);
  await retry.events.click();assert.equal(f.find(n=>n.className==="library-controls").hidden,false);
  assert.equal(f.calls.length,2);
});
test("search keeps the existing server search contract and meaningful empty state",async()=>{
  const f=fixture([data([file]),data([])]);await drain();
  const search=f.find(n=>n.type==="search");search.value="other";
  await f.find(n=>n.textContent==="Search").events.click();
  assert.match(f.calls[1].url,/search=other/);
  assert.equal(f.find(n=>n.className==="library-empty").textContent,"No matching files.");
  assert.equal(f.find(n=>n.className==="library-empty").hidden,false);
});
test("deletion waits for confirmation and server response, then reads canonical list",async()=>{
  const f=fixture([data([file]),{},data([])]);await drain();
  await f.find(n=>n.className==="library-delete").events.click();
  assert.equal(f.calls[1].opts.method,"DELETE");
  assert.equal(f.find(n=>n.className==="library-list").children.length,0);
  const declined=fixture([data([file])],{confirm:false});await drain();
  await declined.find(n=>n.className==="library-delete").events.click();
  assert.equal(declined.calls.length,1);
});
test("unconfirmed deletion preserves row and prevents retry until refresh",async()=>{
  const f=fixture([data([file]),new Error("offline"),data([file])]);await drain();
  const del=f.find(n=>n.className==="library-delete");
  await del.events.click();
  assert.equal(del.disabled,true);assert.equal(f.find(n=>n.className==="library-list").children.length,1);
  await del.events.click();assert.equal(f.calls.length,2);
  await f.find(n=>n.className==="library-retry").events.click();
  assert.equal(f.find(n=>n.className==="library-delete").disabled,false);
});
test("pagehide clears private rows and aborts the request lifecycle",async()=>{
  const f=fixture([data([file])],{locale:"id"});await drain();
  assert.equal(f.doc.lang,"id");f.events.pagehide();
  assert.equal(f.root.children.length,0);assert.equal(f.calls[0].opts.signal.aborted,true);
});
