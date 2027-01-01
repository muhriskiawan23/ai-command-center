import {test,expect,openSettings,drawerMode,loginAs,seedSession} from './fixtures.js';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {loadCoreResearchStagingMigration} from '../../scripts/prepare-core-research-staging.mjs';
async function enter(page,app){await page.goto(app.url);await page.locator('#continueGuest').click();await expect(page.locator('#prompt')).toBeVisible();}
test('workspace uses the original logo, readable light surfaces and a bounded viewport',async({page,app})=>{
 await enter(page,app);
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await expect(page.locator('#welcome h1')).toBeVisible();
 await expect(page.locator('.brand-logo')).toHaveAttribute('src','/logo-mark.svg');
 await expect(page.locator('.suggestion')).toHaveCount(4);
 await expect(page.locator('#planSelector')).toHaveCount(0);
 const sizes=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,send:document.querySelector('#send').getBoundingClientRect().right}));
 expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);expect(sizes.send).toBeLessThanOrEqual(sizes.width);
 expect(app.aiCalls).toHaveLength(0);
});
test('new-chat composer stays at the bottom and starters precede it',async({page,app})=>{
 await enter(page,app);
 const original=page.viewportSize();
 for(const size of [original,{width:360,height:720},{width:320,height:560}]){
  await page.setViewportSize(size);
  const bounds=await page.evaluate(()=>{
   const rect=selector=>document.querySelector(selector).getBoundingClientRect();
   return {workspaceBottom:rect('#workspace').bottom,areaBottom:rect('.composer-area').bottom,composerTop:rect('#chatForm').top,composerBottom:rect('#chatForm').bottom,startersBottom:rect('.unified-starters').bottom,titleBottom:rect('#welcome h1').bottom};
  });
  expect(Math.abs(bounds.workspaceBottom-bounds.areaBottom)).toBeLessThanOrEqual(2);
  expect(bounds.startersBottom).toBeLessThanOrEqual(bounds.composerTop);
  expect(bounds.titleBottom).toBeLessThanOrEqual(bounds.composerTop);
  expect(bounds.workspaceBottom-bounds.composerBottom).toBeLessThan(90);
 }
 expect(app.aiCalls).toHaveLength(0);
});
test('the plus menu gives access to attachments and image creation without dispatching AI',async({page,app})=>{
 await enter(page,app);
 await page.locator('#attachmentMenu > summary').click();await expect(page.locator('#attachPdf')).toBeVisible();await expect(page.locator('#attachCsv')).toBeHidden();
 await page.locator('#attachmentMenu > summary').press('Escape');await expect(page.locator('#attachPdf')).toBeHidden();await expect(page.locator('#attachmentMenu > summary')).toBeFocused();
 await expect(page.locator('#toolsMenu')).toHaveCount(0);
 await expect(page.locator('a[href*="media-lab"]')).toHaveCount(0);
 expect((await page.request.get(app.url+'/media-lab.html')).status()).toBe(404);
 await page.locator('#attachmentMenu > summary').click();
 await page.locator('#createImage').click();
 await expect(page.locator('#toast')).toContainText('Masuk dengan akun Google');
 if(drawerMode(page)){await page.locator('#menuBtn').click();await expect(page.locator('#sidebar')).toBeVisible();}
 await page.locator('#openPlugins').click();await expect(page.locator('#pluginsDialog')).toBeVisible();
 await expect(page.locator('#pluginEmailUse')).toBeVisible();await page.locator('#pluginsClose').click();
 expect(app.aiCalls).toHaveLength(0);
});
test('appearance preference survives reload without persisting guest messages',async({page,app})=>{
 await enter(page,app);await openSettings(page);await page.locator('#themePreference').selectOption('dark');
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');await expect(page.locator('#messages')).toBeHidden();
 await openSettings(page);await page.locator('#themePreference').selectOption('light');
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 const saved=await page.evaluate(()=>Object.entries(localStorage));
 expect(saved.every(([key])=>['borai-theme-preference','borai-language-preference'].includes(key))).toBe(true);
 expect(app.aiCalls).toHaveLength(0);
});
test('attachment chooser remains reachable through the compact plus menu',async({page,app})=>{
 await enter(page,app);await page.locator('#attachmentMenu > summary').click();
 const pending=page.waitForEvent('filechooser');await page.locator('#attachPdf').click();
 const chooser=await pending;await chooser.setFiles({name:'preview.csv',mimeType:'text/csv',buffer:Buffer.from('Name,Value\nSample,42')});
 await expect(page.locator('#attachmentChips .pdf-attachment').first()).toContainText('preview.csv');await expect(page.locator('#attachmentChips .pdf-attachment')).toBeVisible();
 await expect(page.locator('#attachmentMenu')).not.toHaveAttribute('open','');expect(app.aiCalls).toHaveLength(0);
});

test('composer menus stay inside the viewport on narrow Android layouts',async({page,app})=>{
 const original=page.viewportSize();
 const sizes=original.width===360?[{width:320,height:720},original]:[original];
 await page.setViewportSize(sizes[0]);
 await enter(page,app);
 for(const size of sizes){
  await page.setViewportSize(size);
  for(const [id,panel] of [['attachmentMenu','.composer-menu-panel'],['modelPicker','.model-picker-panel']]){
   const menu=page.locator('#'+id);
   await menu.locator('summary').click();
   const surface=menu.locator(panel);
   await expect(surface).toBeVisible();
   const bounds=await surface.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:document.documentElement.clientWidth,height:window.innerHeight,scroll:el.scrollWidth,client:el.clientWidth};
   });
   expect(bounds.left).toBeGreaterThanOrEqual(-1);
   expect(bounds.right).toBeLessThanOrEqual(bounds.width+1);
   expect(bounds.top).toBeGreaterThanOrEqual(-1);
   expect(bounds.bottom).toBeLessThanOrEqual(bounds.height+1);
   expect(bounds.scroll).toBeLessThanOrEqual(bounds.client+1);
   await menu.locator('summary').click();
   await expect(surface).toBeHidden();
  }
 }
 expect(app.aiCalls).toHaveLength(0);
});

test('plugin search covers connected and upcoming services and resets on close',async({page,app})=>{
 await enter(page,app);
 if(drawerMode(page)) await page.locator('#menuBtn').click();
 await page.locator('#openPlugins').click();
 const dialog=page.locator('#pluginsDialog');
 await expect(dialog.locator('[data-plugin-kind]')).toHaveCount(12);
 await page.locator('#pluginSearch').fill('GitHub');
 await expect(dialog.locator('[data-plugin-kind="github"]')).toBeVisible();
 await expect(dialog.locator('[data-plugin-kind="search"]')).toBeHidden();
 await page.locator('#pluginSearch').fill('Notion');
 await expect(dialog.locator('[data-plugin-kind="notion"]')).toBeVisible();
 await expect(dialog.locator('[data-plugin-kind="github"]')).toBeHidden();
 await page.locator('#pluginsClose').click();
 if(drawerMode(page)) await page.locator('#menuBtn').click();
 await page.locator('#openPlugins').click();
 await expect(page.locator('#pluginSearch')).toHaveValue('');
 await expect(dialog.locator('[data-plugin-kind="search"]')).toBeVisible();
 await expect(dialog.locator('[data-plugin-kind="notion"]')).toBeVisible();
 await dialog.locator('[data-integration-category="connectors"]').click();
 await expect(dialog.locator('[data-integration-category="connectors"]')).toHaveAttribute('aria-pressed','true');
 await expect(dialog.locator('[data-plugin-kind="search"]')).toBeHidden();
 await expect(dialog.locator('[data-plugin-kind="github"]')).toBeVisible();
 await page.locator('#pluginSearch').fill('Web search');
 await expect(dialog.locator('#integrationEmpty')).toBeVisible();
 await dialog.locator('[data-integration-category="mcp"]').click();
 await expect(dialog.locator('#integrationMcp')).toBeVisible();
 await expect(page.locator('#pluginSearch')).toBeHidden();
 await dialog.locator('[data-integration-category="plugins"]').click();
 await expect(dialog.locator('#integrationExtensions')).toBeVisible();
 await expect(dialog.locator('#integrationMcp')).toBeHidden();
 await dialog.locator('[data-integration-category="explore"]').click();
 await expect(page.locator('#pluginSearch')).toHaveValue('');
 await expect(dialog.locator('[data-plugin-kind="search"]')).toBeVisible();
 expect(app.aiCalls).toHaveLength(0);
});


test('unified starters only prepare prompts and signed-out modules remain disabled',async({page,app})=>{
 await enter(page,app);
 const starters=page.locator('.unified-starters .suggestion');
 await expect(starters).toHaveCount(4);
 for(let i=0;i<4;i++){
  const button=starters.nth(i);
  const draft=await button.getAttribute('data-prompt');
  await button.click();
  await expect(page.locator('#prompt')).toHaveValue(draft);
 }
 await page.locator('#topbarNewChat').click();
 await expect(page.locator('#welcome')).toBeVisible();
 if(drawerMode(page)) await page.locator('#menuBtn').click();
 await expect(page.locator('.unified-nav button:disabled')).toHaveCount(4);
 await page.locator('#sidebarMemory').click();
 await expect(page.locator('#memoryPanel')).toBeHidden();
 expect(app.aiCalls).toHaveLength(0);
});

test.describe('explicitly enabled shared Tasks read view',()=>{
 test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true'}}});
 test('signed-in user reads Studio coverage, guest cannot open Tasks',async({page,app,context})=>{
  await enter(page,app);
  if(drawerMode(page))await page.locator('#menuBtn').click();
  await expect(page.locator('#sidebarTasks')).toBeDisabled();
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  await page.reload();await expect(page.locator('#prompt')).toBeVisible();
  if(drawerMode(page)){
   const toggle=page.locator('#menuBtn');
   if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
   await expect(toggle).toHaveAttribute('aria-expanded','true');
   await expect(page.locator('#sidebarTasks')).toBeVisible();
  }
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  await page.locator('#sidebarTasks').click();
  await expect(page.locator('#coreTasksDialog')).toBeVisible();
  await expect(page.locator('#coreTasksStatus')).toHaveText('Belum ada pekerjaan Studio.');
  await expect(page.locator('#coreTasksList li')).toHaveCount(0);
  await page.locator('#coreTasksClose').click();
  await expect(page.locator('#coreTasksDialog')).toBeHidden();
  await expect(page.locator('#coreTasksList li')).toHaveCount(0);
  expect(app.aiCalls).toHaveLength(0);
 });

 async function openTasks(page){
  if(drawerMode(page)){
   const toggle=page.locator('#menuBtn');
   if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
   await expect(toggle).toHaveAttribute('aria-expanded','true');
   await expect(page.locator('#sidebarTasks')).toBeVisible();
  }
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  await page.locator('#sidebarTasks').click();
  await expect(page.locator('#coreTasksDialog')).toBeVisible();
 }
 test('real Worker returns only signed-in owner job metadata from migrated SQLite',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  const now=Math.floor(Date.now()/1000);
  app.db.sqlite.prepare('INSERT INTO users(id,email,name,picture,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('other-owner','other@example.test','Other','',now,now);
  const wallet=app.db.sqlite.prepare('INSERT INTO image_wallets(user_id,balance,updated_at) VALUES(?,?,?)');
  wallet.run('tasks-owner',100,now);wallet.run('other-owner',100,now);
  const job=app.db.sqlite.prepare('INSERT INTO image_jobs(id,user_id,request_id,request_hash,mode,prompt,model,output_format,size,status,credits,tariff_version,error_code,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const [id,owner,status,error,expiry] of [
   ['owned-success','tasks-owner','completed',null,now+600],
   ['owned-uncertain','tasks-owner','failed','image_provider_billing_unverified',now+600],
   ['other-secret-job','other-owner','queued',null,now+600],
   ['expired-owned-job','tasks-owner','completed',null,now-1]
  ])job.run(id,owner,'request-'+id,'synthetic-hash','generate','synthetic-private-prompt','synthetic-model','png','1024x1024',status,1,'synthetic-tariff',error,now-10,now-5,expiry);
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();
  await openTasks(page);
  const list=page.locator('#coreTasksList');
  await expect(list.locator('li')).toHaveCount(2);
  await expect(list).toContainText('owned-success');await expect(list).toContainText('Berhasil');
  await expect(list).toContainText('owned-uncertain');await expect(list).toContainText('Perlu pemeriksaan');
  await expect(list).not.toContainText('other-secret-job');await expect(list).not.toContainText('expired-owned-job');await expect(list).not.toContainText('synthetic-private-prompt');
  const response=await context.request.get(app.url+'/api/core/tasks');
  expect(response.status()).toBe(200);expect(response.headers()['cache-control']).toContain('no-store');
  const body=await response.json();
  expect(body.tasks.map(x=>x.id).sort()).toEqual(['owned-success','owned-uncertain']);
  for(const item of body.tasks)expect(Object.keys(item).sort()).toEqual(['capability','createdAt','id','kind','status','updatedAt'].sort());
  expect(app.aiCalls).toHaveLength(0);
 });
 test('API failure and malformed results clear the view and allow manual retry',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  let calls=0;
  await page.route('**/api/core/tasks',async route=>{
   calls++;
   if(calls===1)return route.fulfill({status:503,json:{error:'synthetic-private-error'}});
   if(calls===2)return route.fulfill({json:{version:1,sources:[{capability:'studio',status:'available'}],tasks:[{id:'bad',capability:'studio',kind:'image',status:'unknown',createdAt:100}]}});
   return route.fulfill({json:{version:1,sources:[{capability:'studio',status:'available'}],tasks:[]}});
  });
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
  for(let i=0;i<2;i++){
   await expect(page.locator('#coreTasksStatus')).toHaveText('Riwayat tugas tidak dapat dimuat. Coba lagi.');
   await expect(page.locator('#coreTasksList li')).toHaveCount(0);
   await expect(page.locator('#coreTasksRefresh')).toBeEnabled();await page.locator('#coreTasksRefresh').click();
  }
  await expect(page.locator('#coreTasksStatus')).toHaveText('Belum ada pekerjaan Studio.');
  expect(calls).toBe(3);expect(app.aiCalls).toHaveLength(0);
 });
 test('shared journal task renders cross-capability status and scoped details with no Studio source',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  await page.route('**/api/core/tasks',route=>route.fulfill({json:{version:1,sources:[{capability:'studio',status:'disabled'}],journalCoverage:{limit:8,truncated:true},tasks:[
   {id:'workflow-1',workspaceId:'workspace-1',capability:'agent',capabilities:['research','forge'],kind:'journal',status:'awaiting_approval',revision:3,createdAt:100,updatedAt:100}
  ]}}));
  await page.route('**/api/core/tasks/detail?*',route=>{
   const query=new URL(route.request().url()).searchParams;
   expect(query.get('workspaceId')).toBe('workspace-1');expect(query.get('taskId')).toBe('workflow-1');
   return route.fulfill({json:{version:1,task:{taskId:'workflow-1',revision:3,status:'awaiting_approval',steps:[
    {id:'research',capability:'research',status:'succeeded'},{id:'forge',capability:'forge',status:'awaiting_approval'}
   ]}}});
  });
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
  const list=page.locator('#coreTasksList');await expect(list.locator('li')).toHaveCount(1);
  await expect(list).toContainText('Research → BOR Forge — Menunggu persetujuan');
  await expect(page.locator('#coreTasksStatus')).toContainText('Sebagian riwayat jurnal belum ditampilkan.');
  await list.getByRole('button',{name:'Detail tugas'}).click();
  await expect(list).toContainText('Status tercatat: Menunggu persetujuan · 2 langkah');
  await expect(list.getByRole('group',{name:'Status tiap langkah tercatat'})).toContainText('1. Research — Berhasil');
  await expect(list.getByRole('group',{name:'Status tiap langkah tercatat'})).toContainText('2. BOR Forge — Menunggu persetujuan');
  await expect(page.locator('#coreTasksCoverage')).toContainText('Studio belum tersedia');
  await expect(page.locator('#coreTasksCoverage')).toContainText('Bukan status izin eksekusi');
  await page.locator('#coreTasksClose').click();
  await expect(page.locator('#coreTasksCoverage')).toBeHidden();
  await expect(page.locator('#coreTasksCoverage')).toHaveText('');
  expect(app.aiCalls).toHaveLength(0);
 });
 test('journal detail rejects older or inconsistent revisions and updates heading on confirmed progress',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  await page.route('**/api/core/tasks',route=>route.fulfill({json:{version:1,sources:[{capability:'studio',status:'disabled'}],journalCoverage:{limit:8,truncated:false},tasks:[
   {id:'workflow-1',workspaceId:'workspace-1',capability:'agent',capabilities:['research','forge'],kind:'journal',status:'awaiting_approval',revision:3,createdAt:100,updatedAt:100}
  ]}}));
  let calls=0;
  await page.route('**/api/core/tasks/detail?*',route=>{
   const n=++calls;
   const revision=[2,3,4,3,5,5,6][n-1];
   const status=['running','running','running','awaiting_approval','succeeded','running','succeeded'][n-1];
   const steps=[{id:'research',capability:'research',status:'succeeded'},{id:'forge',capability:n===5?'studio':'forge',status:status==='succeeded'?'succeeded':status==='awaiting_approval'?'awaiting_approval':'running'}];
   return route.fulfill({json:{version:1,task:{taskId:'workflow-1',revision,status,steps}}});
  });
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
  const list=page.locator('#coreTasksList'),heading=list.locator('strong'),group=list.getByRole('group',{name:'Status tiap langkah tercatat'}),button=list.getByRole('button',{name:/detail/i});
  await expect(heading).toContainText('Menunggu persetujuan');
  for(let i=0;i<2;i++){await button.click();await expect(list).toContainText('Status detail tidak konsisten. Muat ulang riwayat pekerjaan.');await expect(group).toBeEmpty();await expect(heading).toContainText('Menunggu persetujuan');}
  await button.click();await expect(heading).toContainText('Berjalan');await expect(group).toContainText('BOR Forge — Berjalan');
  await button.click();await expect(list).toContainText('Status detail tidak konsisten');await expect(group).toBeEmpty();await expect(heading).toContainText('Berjalan');
  await button.click();await expect(list).toContainText('Detail tugas tidak dapat dimuat.');await expect(group).toBeEmpty();await expect(heading).toContainText('Berjalan');
  await button.click();await expect(group).toContainText('BOR Forge — Berjalan');
  await button.click();await expect(heading).toContainText('Berhasil');await expect(group).toContainText('BOR Forge — Berhasil');
  expect(calls).toBe(7);expect(app.aiCalls).toHaveLength(0);
 });
 test('invalid journal metadata fails closed and refresh accepts a corrected response',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  let calls=0;
  await page.route('**/api/core/tasks',route=>{
   const task={id:'workflow-1',workspaceId:'workspace-1',capability:'agent',capabilities:['research','forge'],kind:'journal',status:'cancelled',revision:2,createdAt:100,updatedAt:100};
   const n=++calls;
   if(n===1)task.capabilities=['research','research'];
   return route.fulfill({json:{version:1,sources:[{capability:'studio',status:'disabled'}],journalCoverage:{limit:8,truncated:false},tasks:[task]}});
  });
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
  await expect(page.locator('#coreTasksStatus')).toHaveText('Riwayat tugas tidak dapat dimuat. Coba lagi.');
  await expect(page.locator('#coreTasksList li')).toHaveCount(0);
  await page.locator('#coreTasksRefresh').click();
  await expect(page.locator('#coreTasksList')).toContainText('Dibatalkan');
  expect(app.aiCalls).toHaveLength(0);
 });
 test.describe('shared journal on the real Worker and isolated migrated SQLite',()=>{
  test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'}}});
  test('cross-capability journal is visible only to its owner; inconsistent state clears the UI',async({page,app,context})=>{
   await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
   seedSession(app.db,{id:'other-owner',email:'other@example.test'});
   const db=app.db.sqlite;
   db.exec(loadCoreResearchStagingMigration().sql);
   const now=Math.floor(Date.now()/1000);
   const put=(owner,workspace,task,steps,events)=>{
    db.prepare('INSERT INTO core_workspaces VALUES(?,?,?,?)').run(workspace,owner,'Synthetic workspace',now);
    db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run(task,owner,workspace,'request-'+task,now);
    db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run(owner,workspace,task,JSON.stringify(steps),events.length);
    for(const [i,event] of events.entries())db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run(owner,workspace,task,i+1,'event-'+i,JSON.stringify({taskId:task,expectedRevision:i,...event}));
   };
   const plan=[{id:'research',capability:'research',action:'research.synthesize',dependsOn:[]},{id:'forge',capability:'forge',action:'forge.merge',dependsOn:['research']}];
   put('tasks-owner','owned-workspace','owned-workflow',plan,[
    {type:'start',stepId:'research',runId:'private-run',admissionRef:'private-admission'},
    {type:'finish',stepId:'research',runId:'private-run',receiptRef:'private-receipt',outcome:'succeeded'},
    {type:'wait_for_approval',stepId:'forge'}
   ]);
   put('other-owner','other-workspace','foreign-workflow',plan,[]);
   await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
   const list=page.locator('#coreTasksList');
   await expect(list.locator('li')).toHaveCount(1);
   await expect(list).toContainText('owned-workflow');
   await expect(list).toContainText('Research → BOR Forge — Menunggu persetujuan');
   await expect(list).not.toContainText('foreign-workflow');
   await list.getByRole('button',{name:'Detail tugas'}).click();
   await expect(list).toContainText('Status tercatat: Menunggu persetujuan · 2 langkah');
   const data=await context.request.get(app.url+'/api/core/tasks');
   expect(data.status()).toBe(200);expect(data.headers()['cache-control']).toContain('no-store');
   expect((await data.json()).tasks.map(x=>x.id)).toEqual(['owned-workflow']);
   const foreign=await context.request.get(app.url+'/api/core/tasks/detail?workspaceId=other-workspace&taskId=foreign-workflow');
   expect(foreign.status()).toBe(404);
   expect(await list.innerText()).not.toMatch(/private-run|private-admission|private-receipt/);
   db.prepare('DELETE FROM core_task_events WHERE user_id=? AND workspace_id=? AND task_id=? AND revision=?').run('tasks-owner','owned-workspace','owned-workflow',2);
   await page.locator('#coreTasksRefresh').click();
   await expect(page.locator('#coreTasksStatus')).toHaveText('Riwayat tugas tidak dapat dimuat. Coba lagi.');
   await expect(list.locator('li')).toHaveCount(0);
   expect(app.aiCalls).toHaveLength(0);
  });
 });
 test('late 401 from a closed Tasks dialog does not expire the active session',async({page,app,context})=>{
  await loginAs(context,app,{id:'tasks-owner',email:'tasks@example.test'});
  let release,started;const gate=new Promise(r=>{release=r}),arrived=new Promise(r=>{started=r});
  let calls=0;
  await page.route('**/api/core/tasks',async route=>{
   if(++calls===1){started();await gate;return route.fulfill({status:401,json:{error:'synthetic stale response'}});}
   return route.fulfill({json:{version:1,sources:[{capability:'studio',status:'available'}],tasks:[]}});
  });
  try{
   await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
   await arrived;await page.locator('#coreTasksClose').click();
   await expect(page.locator('#coreTasksDialog')).toBeHidden();
   if(drawerMode(page))await expect(page.locator('#menuBtn')).toHaveAttribute('aria-expanded','false');
   await openTasks(page);await expect(page.locator('#coreTasksStatus')).toHaveText('Belum ada pekerjaan Studio.');
   const response=page.waitForResponse(res=>res.url().endsWith('/api/core/tasks')&&res.status()===401);
   release();await response;
   await expect(page.locator('#coreTasksDialog')).toBeVisible();
   await expect(page.locator('#coreTasksStatus')).toHaveText('Belum ada pekerjaan Studio.');
   await expect(page.locator('#coreTasksList li')).toHaveCount(0);
   await page.locator('#coreTasksClose').click();
   await expect(page.locator('#userProfile')).toBeAttached();await expect(page.locator('#prompt')).toBeVisible();
   expect(app.aiCalls).toHaveLength(0);
  }finally{release();}
 });
});

test.describe('backend-connected workspace navigation',()=>{
 test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true'}}});
 test('Projects, Workspace, Tasks and Forge open real owner-scoped backend views',async({page,app,context})=>{
  await loginAs(context,app,{id:'module-owner',email:'modules@example.test'});
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();
  const open=async id=>{
   if(drawerMode(page)){
    const toggle=page.locator('#menuBtn');
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('#'+id)).toBeVisible();
   }
   await expect(page.locator('#'+id)).toBeEnabled();await page.locator('#'+id).click();
  };
  await open('sidebarProjects');await expect(page.locator('#workspaceModulesDialog')).toBeVisible();
  await expect(page.locator('#workspaceModulesStatus')).toHaveText('Belum ada proyek.');
  await page.locator('#projectTitle').fill('Persistent project');await page.locator('#projectCreate').click();
  await expect(page.locator('#workspaceModulesList')).toContainText('Persistent project');
  expect(app.db.sqlite.prepare("SELECT count(*) n FROM conversations WHERE user_id='module-owner'").get().n).toBe(1);
  await page.locator('#workspaceModulesClose').click();
  await open('sidebarWorkspace');await expect(page.locator('#workspaceModulesList')).toContainText('Persistent project');
  await page.locator('#workspaceModulesList').getByRole('button',{name:'Buka proyek'}).click();
  await expect(page.locator('#workspaceModulesTitle')).toHaveText('Projects');
  await expect(page.locator('.project-row').filter({hasText:'Persistent project'})).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('#projectComposer')).toBeVisible();
  await page.locator('#workspaceModulesClose').click();
  await expect(page.locator('#workspaceModulesDialog')).toBeHidden();await expect(page.locator('#prompt')).toBeVisible();
  await open('sidebarTasks');await expect(page.locator('#coreTasksDialog')).toBeVisible();await page.locator('#coreTasksClose').click();await expect(page.locator('#coreTasksDialog')).toBeHidden();
  await open('sidebarForge');await expect(page.locator('#workspaceModulesDialog')).toBeVisible();
  await expect(page.locator('#workspaceModulesStatus')).toContainText('Belum ada pekerjaan Forge.');
  await expect(page.locator('#forgeReviewForm')).toBeHidden();
  const db=app.db.sqlite,w=db.prepare("SELECT id FROM core_workspaces WHERE user_id='module-owner'").get().id,at=Math.floor(Date.now()/1000);
  db.exec(readFileSync(new URL('../../staging/core-forge-reviewed-patches.sql',import.meta.url),'utf8'));
  const patch='export const value = 1;',digest=createHash('sha256').update(patch).digest('hex');
  db.prepare('INSERT INTO core_tasks VALUES(?,?,?,?,?)').run('code-producer','module-owner',w,'producer-request',at);
  db.prepare('INSERT INTO core_task_journals VALUES(?,?,?,?,?)').run('module-owner',w,'code-producer',JSON.stringify([{id:'plan',capability:'agent',action:'agent.plan',dependsOn:[]}]),2);
  for(const [i,event] of [{type:'start',runId:'run',admissionRef:'admit'},{type:'finish',runId:'run',receiptRef:'receipt',outcome:'succeeded'}].entries())
   db.prepare('INSERT INTO core_task_events VALUES(?,?,?,?,?,?)').run('module-owner',w,'code-producer',i+1,'event-'+i,JSON.stringify({taskId:'code-producer',expectedRevision:i,stepId:'plan',...event}));
  db.prepare('INSERT INTO core_artifacts VALUES(?,?,?,?,?,?)').run('code-artifact','module-owner',w,'code-producer','code',at);
  db.prepare('INSERT INTO core_artifact_versions VALUES(?,?,?,?,?,?,?)').run('module-owner',w,'code-artifact',1,'code-producer',2,digest);
  await page.locator('#workspaceModulesRefresh').click();
  await expect(page.locator('#forgeReviewForm')).toBeVisible();
  await page.locator('#forgeBaseSha').fill('e'.repeat(40));
  await page.locator('#forgePatch').fill(patch);await page.locator('#forgeReviewConfirmed').check();
  await page.locator('#forgePatch').fill(patch+" ");
  await expect(page.locator('#forgeReviewConfirmed')).not.toBeChecked();
  await page.locator('#forgePatch').fill(patch);await page.locator('#forgeReviewConfirmed').check();
  await page.locator('#forgeReviewCreate').click();
  await expect(page.locator('#workspaceModulesList')).toContainText('Menunggu persetujuan');
  expect(db.prepare('SELECT count(*) n FROM core_forge_reviewed_patches').get().n).toBe(1);
  expect(db.prepare('SELECT count(*) n FROM core_forge_draft_admissions').get().n).toBe(0);
  await page.locator('#workspaceModulesClose').click();
  expect(app.aiCalls).toHaveLength(0);
 });
});
