import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {handleTasks} from '../src/tasks/handler.js';

const script=readFileSync(new URL('../public/user-tasks-ui.js',import.meta.url),'utf8');
const window={};
vm.runInNewContext(script,{window,AbortSignal,Date,Error,Object});
function fixture(){
  const sql=new DatabaseSync(':memory:');
  sql.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner'),('other')");
  for(const migration of ['0042_user_tasks.sql','0044_task_chat_requests.sql','0045_user_task_cancellation.sql'])
    sql.exec(readFileSync(new URL('../migrations/'+migration,import.meta.url),'utf8'));
  const stmt=(q,v=[])=>({bind:(...args)=>stmt(q,args),first:async()=>sql.prepare(q).get(...v)??null,all:async()=>({results:sql.prepare(q).all(...v)}),run:async()=>({meta:{changes:Number(sql.prepare(q).run(...v).changes)}})});
  const env={BOR_TASKS_ENABLED:'true',DB:{prepare:q=>stmt(q)}};
  const nodes=new Map(),calls=[];let auth='owner',active=true,confirm=true,expired=0,override=null;
  class Element{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attrs={};this.events={};this.value='';this.hidden=false;this.disabled=false;this.isConnected=true;this.textContent='';}
    append(...xs){for(const x of xs)this.children.push(...(x.tag==='fragment'?x.children:[x]));}
    replaceChildren(...xs){this.children=[];this.append(...xs);}
    setAttribute(k,v){this.attrs[k]=v;}
    addEventListener(k,fn){this.events[k]=fn;}
    focus(){this.focused=true;}
    reset(){}
    async fire(k){if(!this.disabled)return this.events[k]?.({preventDefault(){}});}
  }
  const doc={getElementById:id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);},createElement:t=>new Element(t),createDocumentFragment:()=>new Element('fragment')};
  const $=doc.getElementById;
  const request=async(path,opts)=>{
    calls.push({path,opts});if(override)return override(path,opts);
    return handleTasks(new Request('https://x.test'+path,{...opts,headers:{...opts.headers,Origin:'https://x.test'}}),env,async()=>auth?{id:auth}:null);
  };
  const ui=window.BORUserTasks.create({doc,request,expire:()=>{expired++;active=false;},translate:s=>s,updateRefresh(){},confirmDelete:()=>confirm});
  const byClass=cls=>{
    const find=e=>e.className===cls?e:e.children.map(find).find(Boolean);
    return find($('userTasksList'));
  };
  const rows=()=>sql.prepare("SELECT * FROM user_tasks WHERE user_id='owner'").all();
  async function create(title='Draft'){await $('taskNew').fire('click');$('taskTitle').value=title;$('taskDescription').value='notes';$('taskPriority').value='high';$('taskDue').value='2027-01-10';await $('taskEditForm').fire('submit');}
  return {$,ui,calls,rows,byClass,create,externalUpdate:()=>sql.prepare("UPDATE user_tasks SET title=?,revision=revision+1 WHERE user_id=?").run("Updated elsewhere","owner"),load:()=>ui.load(()=>active),setActive:v=>{active=v},setConfirm:v=>{confirm=v},setAuth:v=>{auth=v},setOverride:v=>{override=v},get expired(){return expired}};
}
test('panel creates, edits and deletes through actual task handler and database',async()=>{
  const f=fixture();await f.load();assert.equal(f.$('taskNew').disabled,false);
  await f.create();let row=f.rows()[0];
  assert.equal(row.title,'Draft');assert.equal(row.priority,'high');assert.equal(row.due_date,'2027-01-10');
  assert.equal(f.$('userTasksStatus').textContent,'Task saved.');
  await f.byClass('task-edit').fire('click');assert.equal(f.$('taskDescription').value,'notes');
  f.$('taskTitle').value='Revised';f.$('taskPriority').value='low';f.$('taskDue').value='';
  await f.$('taskEditForm').fire('submit');row=f.rows()[0];
  assert.equal(row.title,'Revised');assert.equal(row.priority,'low');assert.equal(row.due_date,null);
  const patch=f.calls.find(x=>x.opts.method==='PATCH');assert.ok(Number.isInteger(JSON.parse(patch.opts.body).revision));
  f.setConfirm(false);await f.byClass('task-delete').fire('click');assert.equal(f.rows().length,1);
  f.setConfirm(true);await f.byClass('task-delete').fire('click');assert.equal(f.rows().length,0);
  assert.equal(f.$('userTasksStatus').textContent,'Task deleted.');
  assert.match(f.calls.find(x=>x.opts.method==='DELETE').path,/\?revision=\d+$/);
});
test('unconfirmed write preserves form and prevents automatic repeat until refresh',async()=>{
  const f=fixture();await f.load();f.setOverride(()=>{throw Error('network')});
  await f.create('Unsaved input');
  assert.equal(f.$('taskTitle').value,'Unsaved input');assert.equal(f.$('taskEditForm').hidden,false);assert.equal(f.$('taskSave').disabled,true);
  assert.match(f.$('taskFormError').textContent,/could not be confirmed/);
  const count=f.calls.length;await f.$('taskEditForm').fire('submit');assert.equal(f.calls.length,count);
  await f.$('taskCancelEdit').fire('click');assert.equal(f.$('taskNew').disabled,true);
  f.setOverride(null);await f.load();assert.equal(f.$('taskNew').disabled,false);
});
test('stale 401 after close or newer load does not expire a newer session',async()=>{
  const f=fixture();let resolve;f.setOverride(()=>new Promise(r=>{resolve=r}));
  const old=f.load();f.ui.reset();f.setOverride(null);await f.load();
  resolve(new Response('{}',{status:401}));await old;assert.equal(f.expired,0);assert.equal(f.$('taskNew').disabled,false);
});
test('current 401 expires the current session, and no write controls are enabled',async()=>{
  const f=fixture();f.setAuth(null);await f.load();assert.equal(f.expired,1);assert.equal(f.$('taskNew').disabled,true);
});
test('validation checks dates, priority and task status restrictions',()=>{
  const {taskPayload,canEdit,canDelete}=window.BORUserTasks;
  assert.throws(()=>taskPayload('x','','high','2027-02-30'),{code:'task_invalid'});
  assert.throws(()=>taskPayload('','','normal',null),{code:'task_invalid'});
  assert.throws(()=>taskPayload('x','','urgent',null),{code:'task_invalid'});
  assert.equal(canEdit({status:'cancelled'}),false);assert.equal(canEdit({status:'running'}),false);assert.equal(canDelete({status:'running'}),false);
  assert.equal(canDelete({status:'cancelled'}),true);
});

test('stale edit keeps draft and rejects overwrite; stale delete keeps canonical record',async()=>{
  const f=fixture();await f.load();await f.create("Initial");
  await f.byClass("task-edit").fire("click");f.$("taskTitle").value="My draft";f.externalUpdate();
  await f.$("taskEditForm").fire("submit");
  assert.equal(f.rows()[0].title,"Updated elsewhere");
  assert.equal(f.$("taskTitle").value,"My draft");
  assert.match(f.$("taskFormError").textContent,/This task changed/);
  await f.$("taskCancelEdit").fire("click");await f.load();f.externalUpdate();
  await f.byClass("task-delete").fire("click");
  assert.equal(f.rows().length,1);assert.match(f.$("userTasksStatus").textContent,/This task changed/);
});
