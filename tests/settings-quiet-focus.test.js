import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const js=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
const views={general:"accountGeneral",home:"accountHome",billing:"accountBilling",data:"accountData",permissions:"accountPermissions",information:"accountInformation",customize:"accountCustomization",privacy:"accountPrivacy",recovery:"accountRecovery"};

function fixture(auth=true,mobile=false){
  const nodes=new Map(),nav=[],protectedNodes=[];
  function node(id){
    const el={id,hidden:false,attributes:{},dataset:{},parentElement:null,scrollTop:100,
      focus(){this.focused=true},querySelector(){return null},setAttribute(k,v){this.attributes[k]=v},
      append(child){child.parentElement=this},prepend(child){child.parentElement=this}};
    nodes.set(id,el);return el;
  }
  for(const id of [...Object.values(views),"accountBack","workspacePreferences","settingsPreferencesMount","settingsOverviewHeading"])node(id);
  const dialog=node("accountDialog");dialog.open=true;
  const content=node("scroll");
  for(const page of ["general","home","billing","data","permissions","information"]){
    const el=node("nav-"+page);el.dataset.settingsPage=page;nav.push(el);
    if(["home","billing"].includes(page))protectedNodes.push(el);
  }
  dialog.querySelectorAll=selector=>selector==="[data-settings-auth]"?protectedNodes:nav;
  dialog.querySelector=selector=>selector===".account-scroll"?content:nav.find(n=>selector.includes('"'+n.dataset.settingsPage+'"'));
  const history={state:{overlay:"account"},replaceState(value){this.state=value},back(){this.action="back"},go(n){this.action=n}};
  const context=vm.createContext({$:id=>nodes.get(id),accountDialog:dialog,history,window:{matchMedia:()=>({matches:mobile})},location:{href:"http://test/"},state:auth?"auth":"guest",AppState:{AUTH:"auth"},currentUser:auth?{id:"test"}:null,clearIssuedRecoveryCode(){},renderProfileEditor(){}});
  const begin=js.indexOf("const settingsPages=");
  const end=js.indexOf("function customizationKey()",begin);
  assert.ok(begin>=0&&end>begin);
  const viewBegin=js.indexOf('function accountView(page="home"');
  const viewEnd=js.indexOf("function showSettingsPage",viewBegin);
  const backBegin=js.indexOf("function settingsBack()");
  const backEnd=js.indexOf('$("accountBack").addEventListener',backBegin);
  const closeBegin=js.indexOf("function closeAccount()");
  const closeEnd=js.indexOf("function profilePhotoDataUrl",closeBegin);
  assert.ok(viewBegin>=0&&viewEnd>viewBegin);
  vm.runInContext(js.slice(begin,end)+js.slice(viewBegin,viewEnd)+js.slice(closeBegin,closeEnd)+js.slice(backBegin,backEnd),context);
  return {nodes,nav,history,select:page=>context.accountView(page),back:()=>context.settingsBack(),close:()=>context.closeAccount()};
}
test("all six settings tabs have a matching view; original account controls are unique",()=>{
  for(const [key,id] of Object.entries(views)){
    assert.match(html,new RegExp('id="'+id+'"'));
    if(!["customize","privacy","recovery"].includes(key))assert.match(html,new RegExp('data-settings-page="'+key+'"'));
  }
  for(const id of ["themePreference","workspacePreferences","profileForm","openUsage","billingStatusPanel","openMemory","openRecoveryCode","openPrivacy","signOut","about","clearHistory","toggleArchived"]){
    assert.equal([...html.matchAll(new RegExp('id="'+id+'"','g'))].length,1,id);
  }
});
test("accountView actually switches each panel and sets current category",()=>{
  const f=fixture();
  for(const [page,id] of Object.entries(views)){
    f.select(page);
    assert.equal(f.nodes.get(id).hidden,false);
    assert.equal(Object.values(views).filter(id=>!f.nodes.get(id).hidden).length,1);
    assert.equal(f.history.state.accountPage,page);
    assert.equal(f.nav.filter(n=>n.attributes["aria-current"]==="page").length,1);
  }
  assert.match(html, /id="settingsPreferencesMount"[^>]*><div class="workspace-preferences" id="workspacePreferences"/);
  assert.doesNotMatch(html,/id="workspaceSettings"|id="quickSettingsContent"/);
});
test("guest is prevented from opening signed-in pages and can still navigate available tabs",()=>{
  const f=fixture(false);
  for(const page of ["general","data","permissions","information"]){
    f.select(page);assert.equal(f.nodes.get(views[page]).hidden,false);
  }
  for(const page of ["home","billing","customize","privacy","recovery"]){
    f.select(page);assert.equal(f.nodes.get(views[page]).hidden,true);
    assert.equal(f.nodes.get("accountGeneral").hidden,false);
  }
  assert.equal(f.nav.find(n=>n.dataset.settingsPage==="billing").hidden,true);
});

test("mobile overview hides detail panels and Back respects subpages and history",()=>{
  const f=fixture(true,true);
  f.select("overview");assert.equal(f.nodes.get("accountDialog").dataset.settingsScreen,"overview");
  assert.equal(f.nodes.get("accountBack").hidden,true);
  assert.equal(Object.values(views).filter(id=>!f.nodes.get(id).hidden).length,0);
  f.select("home");assert.equal(f.nodes.get("accountBack").hidden,false);
  f.select("recovery");f.back();assert.equal(f.nodes.get("accountDialog").dataset.settingsScreen,"home");
  f.back();assert.equal(f.nodes.get("accountDialog").dataset.settingsScreen,"overview");
  f.select("billing");f.history.state.settingsDetail=true;f.back();assert.equal(f.history.action,"back");
  f.close();assert.equal(f.history.action,-2);
});
test("desktop normalizes mobile overview to General; guest cannot select protected mobile pages",()=>{
  const desktop=fixture();desktop.select("overview");assert.equal(desktop.nodes.get("accountDialog").dataset.settingsScreen,"general");
  const guest=fixture(false,true);guest.select("overview");guest.select("billing");
  assert.equal(guest.nodes.get("accountDialog").dataset.settingsScreen,"general");
  assert.equal(guest.nodes.get("accountBilling").hidden,true);
});
