import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const css=readFileSync(new URL("../public/workspace.css",import.meta.url),"utf8");
function element(){return {dataset:{},attributes:{},hidden:false,style:{},children:[],setAttribute(k,v){this.attributes[k]=v},removeAttribute(k){delete this.attributes[k]},addEventListener(){},focus(){this.focused=true},replaceChildren(){this.children=[]},append(child){this.children.push(child)}}}
function navigationFixture(){
 const nodes=new Map(),prefs=new Map();for(const id of ["app","sidebarCollapse","railSearch","railHistory","railSignIn","historySearch","historyHeading","googleButton","navigationMatches","navigationMatchList"])nodes.set(id,element());
 const mq={matches:false},sidebar=element(),workspace=element();
 const context=vm.createContext({$:id=>nodes.get(id),mq,sidebar,workspace,drawerOpen:false,window:{},localStorage:{getItem:k=>prefs.get(k),setItem:(k,v)=>prefs.set(k,v)},inChatView:()=>true,document:{createElement:()=>element()}});
 vm.runInContext(source.slice(source.indexOf("const isDrawerMode=()=>mq.matches;"),source.indexOf("function openDrawerDom()")),context);
 vm.runInContext(source.slice(source.indexOf("function renderNavigationMatches()"),source.indexOf("function renderHistory()")),context);
 return {nodes,prefs,mq,sidebar,workspace,context,run:code=>vm.runInContext(code,context)};
}
test("desktop collapse persists only presentation, mobile drawer ignores rail preference",()=>{
 const f=navigationFixture();f.run("syncInert();setSidebarCollapsed(true)");
 assert.equal(f.nodes.get("app").dataset.sidebarCollapsed,"true");
 assert.equal(f.nodes.get("sidebarCollapse").attributes["aria-expanded"],"false");
 assert.equal(f.prefs.get("borai-sidebar-collapsed"),"true");
 f.mq.matches=true;f.run("syncInert()");assert.equal(f.nodes.get("app").dataset.sidebarCollapsed,"false");assert.equal(f.sidebar.inert,true);
 f.run("drawerOpen=true;syncInert()");assert.equal(f.sidebar.attributes["aria-modal"],"true");assert.equal(f.workspace.inert,true);
 f.mq.matches=false;f.run("drawerOpen=false;syncInert()");assert.equal(f.nodes.get("app").dataset.sidebarCollapsed,"true");assert.equal(f.workspace.inert,false);assert.equal(f.sidebar.attributes["aria-modal"],undefined);
 f.run('setSidebarCollapsed(false,{focus:"historySearch"})');assert.equal(f.nodes.get("historySearch").focused,true);
});
test("navigation search returns only actually enabled destinations",()=>{
 const f=navigationFixture();
 for(const [id,label,disabled,hidden] of [["sidebarProjects","Projects",true,false],["sidebarWorkspace","Workspace",false,false],["sidebarLibrary","Library",false,true],["openPlugins","Integrations",false,false]]){
  const el=element();el.disabled=disabled;el.hidden=hidden;el.querySelector=()=>({textContent:label});el.textContent=label;f.nodes.set(id,el);
 }
 const input=f.nodes.get("historySearch"),list=f.nodes.get("navigationMatchList");
 input.value="projects";f.run("renderNavigationMatches()");assert.equal(list.children.length,0);
 input.value="library";f.run("renderNavigationMatches()");assert.equal(list.children.length,0);
 input.value="workspace";f.run("renderNavigationMatches()");assert.equal(list.children[0].textContent,"Workspace");
 input.value="connectors";f.run("renderNavigationMatches()");assert.equal(list.children[0].textContent,"Integrations");
});
function metadataFixture(){
 const chat={id:"c1",serverId:"c1",title:"Original",archived:false};
 const pending=new Map(),status=element(),notifications=[],requests=[];let resolve,reject;
 const context=vm.createContext({chat,conversations:[chat],state:"auth",AppState:{AUTH:"auth"},currentUser:{id:"owner"},historyMetadataPending:pending,$:()=>status,toast:m=>notifications.push(m),renderHistory(){},api:(path,opts)=>{requests.push({path,opts});return new Promise((a,b)=>{resolve=a;reject=b;})}});
 vm.runInContext(source.slice(source.indexOf("async function updateHistoryMetadata("),source.indexOf("async function renameChat(")),context);
 return {chat,pending,status,notifications,requests,context,run:code=>vm.runInContext(code,context),resolve:v=>resolve(v),reject:e=>reject(e)};
}
test("rename shows immediately, serializes per conversation, reconciles actual response",async()=>{
 const f=metadataFixture();
 const work=f.run('updateHistoryMetadata(chat,"title","New","Saved","Failed")');
 assert.equal(f.chat.title,"New");assert.equal(f.pending.size,1);
 await f.run('updateHistoryMetadata(chat,"title","Duplicate","Saved","Failed")');
 assert.equal(f.requests.length,1);
 f.resolve({updated:true,id:"c1",title:"Canonical"});await work;
 assert.equal(f.chat.title,"Canonical");assert.equal(f.pending.size,0);assert.equal(f.status.textContent,"Change saved");
});
test("failed optimistic archive rolls back and does not claim save",async()=>{
 const f=metadataFixture();const work=f.run('updateHistoryMetadata(chat,"archived",true,"Saved","Failed")');
 assert.equal(f.chat.archived,true);f.reject(new Error("Network failed"));await work;
 assert.equal(f.chat.archived,false);assert.equal(f.pending.size,0);assert.equal(f.status.textContent,"Change not confirmed");assert.deepEqual(f.notifications,["Network failed"]);
});
test("mutation finishing after account switch does not touch another user's state",async()=>{
 const f=metadataFixture();const work=f.run('updateHistoryMetadata(chat,"title","New","Saved","Failed")');
 f.run('historyMetadataPending.clear();currentUser={id:"other"};conversations=[{id:"c1",serverId:"c1",title:"Other"}]');
 f.resolve({updated:true,id:"c1",title:"Canonical"});await work;
 assert.equal(f.run("conversations[0].title"),"Other");assert.equal(f.notifications.length,0);
});
test("single existing route controls and accessible rail launchers",()=>{
 for(const id of ["sidebar","menuBtn","sidebarCollapse","railSearch","railHistory","railSignIn","historySearch","newChat","sidebarProjects","sidebarLibrary","sidebarWorkspace","sidebarTasks","sidebarForge","sidebarAiJobs","openPlugins","sidebarMemory","openSettings","userProfile"])assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
 assert.match(css,/@media\(min-width:1025px\)/);assert.match(css,/--sidebar-width:68px/);
 assert.match(css,/@media\(prefers-reduced-motion:reduce\)\{#sidebar/);
});
