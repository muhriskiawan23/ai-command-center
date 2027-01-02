/* User task management. Server owns task state, identity and permissions. */
(function () {
  "use strict";
  const states = {todo:"To do",running:"In progress",review:"Needs review",done:"Done",failed:"Failed",cancelled:"Cancelled"};
  const priorities = {low:"Low",normal:"Normal",high:"High"};
  const validDate = v => v===null || typeof v==="string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
  const validSummary = t => t && typeof t.id==="string" && /^[A-Za-z0-9-]{1,80}$/.test(t.id) &&
    typeof t.title==="string" && t.title.trim() && t.title.length<=160 &&
    Object.hasOwn(states,t.status) && Object.hasOwn(priorities,t.priority) && validDate(t.dueDate) &&
    Number.isSafeInteger(t.revision) && t.revision>=0;
  const validDetail = t => validSummary(t) && typeof t.description==="string" && t.description.length<=4000 &&
    (t.result===null || typeof t.result==="string" && t.result.length<=60000);
  const canEdit=t=>t.status!=="running" && t.status!=="cancelled";
  const canDelete=t=>t.status!=="running";
  function fault(code){return Object.assign(new Error(code),{code});}
  const knownErrors = {
    task_invalid:"Check the task title, priority and due date.",
    task_conflict:"This task changed. Cancel and refresh before trying again.",
    task_not_found:"This task no longer exists. Refresh the list.",
    task_limit:"You have reached the task limit. Delete a task before creating another.",
    task_unavailable:"Tasks are unavailable. Try refreshing.",
    task_origin:"The request was not accepted. Refresh the page.",
    task_too_large:"The task is too large.",
    auth_required:"Your session ended. Sign in again."
  };
  function taskPayload(title,description,priority,dueDate,revision){
    const clean=title.trim();
    if(!clean || clean.length>160 || description.length>4000 || !Object.hasOwn(priorities,priority) || !validDate(dueDate))throw fault("task_invalid");
    const payload={title:clean,description,priority,dueDate};
    if(revision!==undefined)payload.revision=revision;
    return payload;
  }
  function create({doc,request,expire,translate,updateRefresh,confirmDelete}){
    const $=id=>doc.getElementById(id);
    const text=s=>translate(s)||s;
    const node=(tag,cls,value)=>{const el=doc.createElement(tag);if(cls)el.className=cls;if(value!==undefined)el.textContent=value;return el;};
    const button=(label,cls)=>{const el=node("button",cls,text(label));el.type="button";return el;};
    const panel=$("userTasksPanel"),list=$("userTasksList"),status=$("userTasksStatus"),form=$("taskEditForm");
    const newButton=$("taskNew"),save=$("taskSave"),cancel=$("taskCancelEdit"),error=$("taskFormError");
    let view=null,editor=null,operation=null,writePending=null,loaded=false,blocked=false,actions=[];
    const current=v=>view===v&&v?.active();
    const canRefresh=()=>!editor&&!operation;
    function sync(){
      newButton.disabled=!loaded||!!editor||!!operation||!!writePending||blocked;
      for(const {el,allowed} of actions)el.disabled=!allowed||!!editor||!!operation||!!writePending||blocked;
      save.disabled=!editor||!!operation||!!writePending||blocked;
      cancel.disabled=!!operation||!!writePending;
      updateRefresh();
    }
    function reset(){
      view=null;editor=null;operation=null;loaded=false;blocked=false;actions=[];
      panel.hidden=true;form.hidden=true;form.reset();error.textContent="";status.textContent="";list.replaceChildren();newButton.disabled=true;
    }
    async function ask(v,path="",method="GET",payload){
      if(!current(v))throw fault("stale");
      let res;
      try{res=await request("/api/tasks"+path,{method,credentials:"same-origin",cache:"no-store",
        signal:AbortSignal.timeout(10000),...(payload?{headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}:{})});}
      catch{throw fault("unconfirmed");}
      if(!current(v))throw fault("stale");
      if(res.status===401){expire();throw fault("stale");}
      let body;
      try{body=await res.json();}catch{throw fault("unconfirmed");}
      if(!current(v))throw fault("stale");
      if(!res.ok)throw fault(res.status<500&&Object.hasOwn(knownErrors,body?.code)?body.code:"unconfirmed");
      return body;
    }
    const message=e=>text(knownErrors[e.code]||"Changes could not be confirmed. Cancel and refresh before trying again.");
    function hideEditor(restore=true){
      const launcher=editor?.launcher;editor=null;blocked=false;form.hidden=true;form.reset();error.textContent="";
      sync();if(restore&&launcher?.isConnected&&!launcher.disabled)launcher.focus();
    }
    function showEditor(v,task,launcher){
      if(!current(v))return;
      editor={id:task?.id,revision:task?.revision,launcher};
      $("taskFormTitle").textContent=text(task?"Edit task":"New task");
      $("taskTitle").value=task?.title||"";$("taskDescription").value=task?.description||"";
      $("taskPriority").value=task?.priority||"normal";$("taskDue").value=task?.dueDate||"";
      form.hidden=false;error.textContent="";sync();$("taskTitle").focus();
    }
    async function edit(v,summary,launcher){
      if(!current(v)||!canRefresh()||blocked||writePending)return;
      operation={};const token=operation;sync();status.textContent=text("Loading task…");
      try{
        const {task}=await ask(v,"/"+encodeURIComponent(summary.id));
        if(!validDetail(task)||task.id!==summary.id)throw fault("unconfirmed");
        if(!canEdit(task))throw fault("task_conflict");
        if(current(v)){operation=null;status.textContent="";showEditor(v,task,launcher);}
      }catch(e){if(current(v)){status.textContent=message(e);}}
      finally{if(current(v)&&operation===token){operation=null;sync();if(launcher.isConnected&&!launcher.disabled)launcher.focus();}}
    }
    async function saveTask(event){
      event.preventDefault();const v=view,e=editor;
      if(!current(v)||!e||operation||writePending||blocked)return;
      let payload;
      try{payload=taskPayload($("taskTitle").value,$("taskDescription").value,$("taskPriority").value,$("taskDue").value||null,e.revision);}
      catch(err){error.textContent=message(err);return;}
      const token={};operation=token;error.textContent=text("Saving…");
      const pending=ask(v,e.id?"/"+encodeURIComponent(e.id):"",e.id?"PATCH":"POST",payload);writePending=pending;sync();
      try{
        const {task}=await pending;
        if(!validDetail(task)||(e.id&&task.id!==e.id))throw fault("unconfirmed");
        if(!current(v))return;
        writePending=null;operation=null;hideEditor(false);
        await load(v.active,{notice:text("Task saved."),focus:true});
      }catch(err){
        if(current(v)){error.textContent=message(err);blocked=err.code!=="task_invalid"&&err.code!=="task_too_large";}
      }finally{
        if(writePending===pending)writePending=null;
        if(current(v)&&operation===token){operation=null;sync();}
      }
    }
    async function remove(v,task,launcher){
      if(!current(v)||!canRefresh()||blocked||writePending||!canDelete(task))return;
      if(!confirmDelete(text("Permanently delete this task and its result?")))return;
      if(!current(v))return;
      const token={};operation=token;status.textContent=text("Deleting…");
      const pending=ask(v,"/"+encodeURIComponent(task.id)+"?revision="+String(task.revision),"DELETE");writePending=pending;sync();
      try{
        const response=await pending;if(response?.deleted!==true)throw fault("unconfirmed");
        if(!current(v))return;
        writePending=null;operation=null;await load(v.active,{notice:text("Task deleted."),focus:true});
      }catch(err){if(current(v)){status.textContent=message(err);blocked=true;}}
      finally{
        if(writePending===pending)writePending=null;
        if(current(v)&&operation===token){operation=null;sync();if(launcher.isConnected&&!launcher.disabled)launcher.focus();}
      }
    }
    function render(v,tasks){
      const fragment=doc.createDocumentFragment();actions=[];
      for(const task of tasks){
        const item=node("li","task-row");item.dataset.taskStatus=task.status;
        const main=node("div","task-row-main"),heading=node("strong","",task.title);heading.dataset.noTranslate="";
        const summaryText=t=>[text(states[t.status]),text(priorities[t.priority]),t.dueDate?text("Due")+ " "+t.dueDate:null].filter(Boolean).join(" · ");
        const meta=node("span","task-meta",summaryText(task));
        main.append(heading,meta);const controls=node("div","task-row-actions");
        if(["review","done","failed","cancelled"].includes(task.status)){
          const result=node("p","task-result");result.id="user-task-result-"+task.id;result.hidden=true;result.setAttribute("role","status");
          const resultBtn=button("View result","task-view-result");resultBtn.setAttribute("aria-controls",result.id);resultBtn.setAttribute("aria-expanded","false");
          resultBtn.addEventListener("click",async()=>{
            if(!current(v)||resultBtn.disabled)return;
            if(!result.hidden){result.hidden=true;resultBtn.textContent=text("View result");resultBtn.setAttribute("aria-expanded","false");return;}
            resultBtn.disabled=true;result.hidden=false;result.textContent=text("Loading result…");resultBtn.setAttribute("aria-expanded","true");
            try{const {task:full}=await ask(v,"/"+encodeURIComponent(task.id));
              if(!validDetail(full)||full.id!==task.id)throw fault("unconfirmed");
              Object.assign(task,{title:full.title,status:full.status,priority:full.priority,dueDate:full.dueDate,revision:full.revision});
              heading.textContent=task.title;item.dataset.taskStatus=task.status;meta.textContent=summaryText(task);
              editAction.allowed=canEdit(task);deleteAction.allowed=canDelete(task);
              editBtn.setAttribute("aria-label",text("Edit")+" "+task.title);deleteBtn.setAttribute("aria-label",text("Delete")+" "+task.title);
              editBtn.title=editAction.allowed?"":text("Running or cancelled tasks cannot be edited.");
              deleteBtn.title=deleteAction.allowed?"":text("Running tasks cannot be deleted.");sync();
              result.textContent=full.result||text("No result yet.");if(full.result)result.dataset.noTranslate="";
              resultBtn.textContent=text("Hide result");
            }catch{if(current(v)){result.textContent=text("Result unavailable.");resultBtn.textContent=text("Hide result");}}
            finally{if(current(v))resultBtn.disabled=false;}
          });
          controls.append(resultBtn);item.append(main,controls,result);
        }else item.append(main,controls);
        const editBtn=button("Edit","task-edit"),deleteBtn=button("Delete","task-delete");
        editBtn.setAttribute("aria-label",text("Edit")+" "+task.title);deleteBtn.setAttribute("aria-label",text("Delete")+" "+task.title);
        if(!canEdit(task))editBtn.title=text("Running or cancelled tasks cannot be edited.");
        if(!canDelete(task))deleteBtn.title=text("Running tasks cannot be deleted.");
        editBtn.addEventListener("click",()=>edit(v,task,editBtn));deleteBtn.addEventListener("click",()=>remove(v,task,deleteBtn));
        const editAction={el:editBtn,allowed:canEdit(task)},deleteAction={el:deleteBtn,allowed:canDelete(task)};
        controls.append(editBtn,deleteBtn);actions.push(editAction,deleteAction);
        fragment.append(item);
      }
      list.replaceChildren(fragment);
    }
    async function load(active,{notice="",focus=false}={}){
      reset();if(!active())return;
      const v={active};view=v;panel.hidden=false;status.textContent=text("Loading tasks…");sync();
      // If the panel closed during a write, wait for it before reading again.
      if(writePending){try{await writePending;}catch{}if(!current(v))return;}
      try{
        const {tasks}=await ask(v,"?summary=1");
        if(!Array.isArray(tasks)||tasks.length>200||!tasks.every(validSummary)||new Set(tasks.map(t=>t.id)).size!==tasks.length)throw fault("unconfirmed");
        if(!current(v))return;render(v,tasks);loaded=true;
        status.textContent=notice||(!tasks.length?text("No tasks yet."):"");sync();if(focus)newButton.focus();
      }catch{if(current(v)){status.textContent=text("Tasks unavailable. Refresh to try again.");sync();}}
    }
    newButton.addEventListener("click",()=>{if(current(view)&&!newButton.disabled)showEditor(view,null,newButton);});
    cancel.addEventListener("click",()=>{if(current(view)&&!operation&&!writePending){const wasBlocked=blocked;hideEditor();if(wasBlocked){blocked=true;status.textContent=text("Refresh the list before making another change.");sync();$("coreTasksRefresh").focus();}}});
    form.addEventListener("submit",saveTask);
    return {load,reset,canRefresh};
  }
  window.BORUserTasks=Object.freeze({create,validSummary,validDetail,taskPayload,canEdit,canDelete});
})();
