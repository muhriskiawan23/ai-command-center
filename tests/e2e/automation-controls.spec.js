import {test,expect,drawerMode,loginAs} from './fixtures.js';

// Browser contract tests use only synthetic automation responses. No provider,
// cron, live D1, or actual schedule creation is involved in this suite.
test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_AUTOMATIONS_ENABLED:'true'}}});
async function openTasks(page){
 if(drawerMode(page)){
  const toggle=page.locator('#menuBtn');
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
 }
 await expect(page.locator('#sidebarTasks')).toBeEnabled();
 await page.locator('#sidebarTasks').click();
 await expect(page.locator('#coreAutomationSchedulePanel')).toBeVisible();
}
const workspaces=[{id:'fixture-workspace',title:'Synthetic workspace'}];
const list=schedules=>({version:1,schedules,truncated:false,workspaces,workspacesTruncated:false});

test('review proposal requires explicit second click; cancel never confirms',async({page,app,context})=>{
 await loginAs(context,app,{id:'automation-owner',email:'automation@example.test'});
 let proposal=null,prepares=0,confirms=0;
 await page.route('**/api/core/automations/list',route=>route.fulfill({json:list([])}));
 await page.route('**/api/core/automations/prepare',route=>{
  const input=route.request().postDataJSON();
  expect(input.workspaceId).toBe(workspaces[0].id);expect(input.expectedVersion).toBe(0);
  expect(input.intervalSeconds).toBe(86400);expect(input.expiresAt-input.firstDue).toBe(604800);
  prepares++;proposal={...input,consentRef:'consent:fixture-'+prepares,proposalExpiresAt:Math.floor(Date.now()/1000)+50,taskAction:'automations.review_due',maxCostMicroUsd:0};
  return route.fulfill({json:{version:1,result:proposal}});
 });
 await page.route('**/api/core/automations/confirm',route=>{
  confirms++;const input=route.request().postDataJSON();
  expect(input).toEqual({workspaceId:proposal.workspaceId,scheduleId:proposal.scheduleId,expectedVersion:proposal.expectedVersion,intervalSeconds:proposal.intervalSeconds,firstDue:proposal.firstDue,expiresAt:proposal.expiresAt,consentRef:proposal.consentRef,confirmed:true});
  return route.fulfill({json:{version:1,result:{scheduleId:input.scheduleId,consentVersion:1,consentRef:input.consentRef}}});
 });
 await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
 const panel=page.locator('#coreAutomationSchedulePanel'),status=page.locator('#coreAutomationScheduleStatus');
 await expect(panel.getByText('Eksekusi otomatis belum aktif.',{exact:false})).toBeVisible();
 await panel.getByRole('button',{name:'Ajukan review harian 7 hari'}).click();
 await expect(status).toHaveText('Periksa proposal sebelum menyetujui.');
 await expect(panel).toContainText('Biaya inference US$0; tanpa tindakan eksternal.');
 expect(prepares).toBe(1);expect(confirms).toBe(0);
 await panel.getByRole('button',{name:'Batalkan proposal'}).click();
 await expect(panel.getByRole('button',{name:'Setujui jadwal'})).toBeDisabled();
 expect(confirms).toBe(0);
 await page.locator('#coreTasksRefresh').click();
 await panel.getByRole('button',{name:'Ajukan review harian 7 hari'}).click();
 await expect(status).toHaveText('Periksa proposal sebelum menyetujui.');
 expect(prepares).toBe(2);expect(confirms).toBe(0);
 await panel.getByRole('button',{name:'Setujui jadwal'}).click();
 await expect(status).toHaveText('Jadwal tersimpan. Muat ulang daftar.');
 expect(confirms).toBe(1);expect(app.aiCalls).toHaveLength(0);
 await page.locator('#coreTasksClose').click();await expect(panel).toBeHidden();
 await expect(page.locator('#coreAutomationScheduleList li')).toHaveCount(0);
});

test('review and revoke use exact displayed scope and uncertain mutation requires refresh',async({page,app,context})=>{
 await loginAs(context,app,{id:'automation-owner',email:'automation@example.test'});
 const now=Math.floor(Date.now()/1000),scope={workspaceId:workspaces[0].id,scheduleId:'fixture-schedule',expectedVersion:2};
 const row={workspaceId:scope.workspaceId,scheduleId:scope.scheduleId,workspaceTitle:workspaces[0].title,consentVersion:2,status:'active',intervalSeconds:86400,nextDue:now+100,expiresAt:now+604800,latestReview:{taskId:'fixture-task',dueAt:now-1,status:'pending'}};
 let ackCalls=0,revokeCalls=0;
 await page.route('**/api/core/automations/list',route=>route.fulfill({json:list([row])}));
 await page.route('**/api/core/automations/acknowledge',route=>{
  ackCalls++;expect(route.request().postDataJSON()).toEqual({...scope,expectedDue:row.latestReview.dueAt});
  return route.fulfill({status:503,json:{error:'synthetic private detail'}});
 });
 await page.route('**/api/core/automations/revoke',route=>{
  revokeCalls++;expect(route.request().postDataJSON()).toEqual(scope);
  return route.fulfill({json:{version:1,result:{revoked:true,task:{taskId:row.latestReview.taskId,status:'unverified'}}}});
 });
 await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await openTasks(page);
 const panel=page.locator('#coreAutomationSchedulePanel'),status=page.locator('#coreAutomationScheduleStatus');
 await panel.getByRole('button',{name:'Tandai review selesai'}).click();
 await expect(status).toContainText('Perubahan belum terkonfirmasi.');
 await expect(status).not.toContainText('synthetic private detail');
 await expect(panel.getByRole('button',{name:'Tandai review selesai'})).toBeDisabled();
 await expect(panel.getByRole('button',{name:'Cabut consent'})).toBeDisabled();
 expect(ackCalls).toBe(1);expect(revokeCalls).toBe(0);
 await page.locator('#coreTasksRefresh').click();
 await panel.getByRole('button',{name:'Cabut consent'}).click();
 await expect(status).toContainText('status tugas terakhir perlu pemeriksaan');
 expect(ackCalls).toBe(1);expect(revokeCalls).toBe(1);expect(app.aiCalls).toHaveLength(0);
});
