import {test,expect,loginAs} from './fixtures.js';
import {readFileSync} from 'node:fs';
import {tickUserReminders} from '../../src/automations/reminder-store.js';
const account={id:'reminder-e2e-user',email:'reminder@example.test',name:'Reminder tester'};
const command='Remind me tomorrow at 09:00 to attend a meeting';
const schema=readFileSync(new URL('../../staging/automations/0001_user_reminders.sql',import.meta.url),'utf8');

test.describe('personal reminders safe-off',()=>{
 test('default off hides the dedicated navigation',async({app,page,context})=>{
  await loginAs(context,app,account);await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();
  await expect(page.locator('#sidebarAiJobs')).toHaveAttribute('hidden','');
  const config=await context.request.get(app.url+'/api/config');expect((await config.json()).userRemindersEnabled).toBeUndefined();
 });
});
test.describe('personal reminders authenticated candidate',()=>{
 test.use({harnessOptions:{extraEnv:{BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'}}});
 test('natural request, explicit confirmation, real SQLite inbox, acknowledgement and no AI calls',async({app,page,context})=>{
  app.db.sqlite.exec(schema);await loginAs(context,app,account);await page.goto(app.url);
  await expect(page.locator('#prompt')).toBeEditable();await expect(page.locator('#sidebarAiJobs')).not.toHaveAttribute('hidden','');
  await page.locator('#prompt').fill(command);await page.locator('#send').click();
  const dialog=page.locator('#reminderDialog');await expect(dialog).toBeVisible();
  await expect(dialog.getByText('attend a meeting',{exact:true})).toBeVisible();
  expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_reminders').get().n).toBe(0);
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(dialog).not.toBeVisible();
  await expect(page.locator('#prompt')).toHaveValue(command);
  await page.locator('#send').click();await expect(dialog.getByRole('button',{name:'Confirm schedule'})).toBeVisible();
  await dialog.getByRole('button',{name:'Confirm schedule'}).click();await expect(dialog.getByText('Reminder saved.',{exact:true})).toBeVisible();
  await expect(page.locator('#prompt')).toHaveValue('');
  const row=app.db.sqlite.prepare('SELECT * FROM user_reminders').get();expect(row.note).toBe('attend a meeting');expect(row.user_id).toBe(account.id);
  expect(app.aiCalls.length).toBe(0);
  // Exercise the real scheduler function on isolated seeded SQLite, not production Cron.
  expect((await tickUserReminders(app.env,{now:()=>row.next_due})).delivered).toBe(1);
  await dialog.getByRole('button',{name:'Schedules',exact:true}).click();
  await expect(dialog.getByText('attend a meeting',{exact:true})).toBeVisible();
  // Use locale-independent IDs for tabs; workspace locale may be Indonesian.
  await page.locator('#reminderInboxTab').click();await expect(dialog.getByText('attend a meeting',{exact:true})).toBeVisible();
  await dialog.locator('.reminder-item button').click();await expect.poll(()=>app.db.sqlite.prepare('SELECT read_at FROM user_reminder_inbox').get().read_at).not.toBeNull();
  await expect(page.locator('#reminderUnread')).toHaveText('');expect(app.aiCalls.length).toBe(0);
 });
});

test.describe('push settings wired to the actual authenticated BOR workspace',()=>{
 test.use({harnessOptions:{extraEnv:{BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_PUSH_ENABLED:'true'}}});
 test('explicit feature config renders settings only in Automations and never auto-registers a worker',async({app,page,context})=>{
  app.db.sqlite.exec(schema);
  // Local harness is HTTP; provider capability and push API are mocked, while
  // the real BOR boot, authenticated config, session lifecycle and HTML run.
  let configRequests=0;
  await page.route('**/api/push/config',route=>{configRequests++;return route.fulfill({status:503,json:{error:'push_unavailable'}})});
  await page.route('**/api/push/devices',route=>route.fulfill({json:{devices:[]}}));
  await loginAs(context,app,account);
  await page.goto(app.url);
  await expect(page.locator('#sidebarAiJobs')).not.toHaveAttribute('hidden','');
  await expect.poll(()=>configRequests).toBeGreaterThan(0);
  await page.locator('#prompt').fill(command);
  await page.locator('#send').click();
  await expect(page.locator('#reminderDialog')).toBeVisible();
  await expect(page.locator('#pushSettings')).toBeVisible();
  expect(await page.evaluate(async()=>navigator.serviceWorker?(await navigator.serviceWorker.getRegistrations()).length:0)).toBe(0);
  expect(app.aiCalls.length).toBe(0);
 });
});

test.describe('automation management on a phone',()=>{
 test.use({viewport:{width:390,height:844},harnessOptions:{extraEnv:{BOR_USER_REMINDERS_ENABLED:'true',BOR_USER_REMINDER_TICK_ENABLED:'true'}}});
 test('form preview, confirmed create, edit, cancel, reschedule and readable mobile layout',async({app,page,context})=>{
  app.db.sqlite.exec(schema);await loginAs(context,app,account);await page.goto(app.url);
  await expect(page.locator('#prompt')).toBeEditable();
  // On mobile the navigation can be hidden by the responsive drawer.
  const menu=page.locator('#menuBtn');
  if(await menu.isVisible()&&await menu.getAttribute('aria-expanded')!=='true')await menu.click();
  await page.locator('#sidebarAiJobs').click();
  const dialog=page.locator('#reminderDialog');await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox()).width).toBeGreaterThan(370);
  await expect(page.locator('#reminderPushUnavailable')).toBeVisible();
  await page.locator('#reminderCreate').click();
  await dialog.locator('textarea').fill('Check project');
  await dialog.locator('select').first().selectOption('daily');
  await dialog.locator('input[type=time]').fill('09:00');
  await dialog.locator('input[type=text]').fill('Asia/Jakarta');
  await dialog.locator('button[type=submit]').click();
  await expect(dialog.getByRole('button',{name:'Confirm schedule'})).toBeVisible();
  expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_reminders').get().n).toBe(0);
  await dialog.getByRole('button',{name:'Confirm schedule'}).click();
  await dialog.getByRole('button',{name:'Schedules',exact:true}).click();
  await expect(dialog.getByText('Check project',{exact:true})).toBeVisible();
  const scheduleDetails=dialog.locator('.reminder-item .reminder-disclosure');
  await expect(scheduleDetails).not.toHaveAttribute('open','');
  await scheduleDetails.locator('summary').click();
  await expect(scheduleDetails.locator('dl')).toBeVisible();
  await scheduleDetails.locator('summary').click();
  await dialog.getByRole('button',{name:'Edit',exact:true}).click();
  await dialog.locator('textarea').fill('Updated project');
  await dialog.locator('button[type=submit]').click();
  await dialog.getByRole('button',{name:'Confirm schedule'}).click();
  await dialog.getByRole('button',{name:'Schedules',exact:true}).click();
  await expect(dialog.getByText('Updated project',{exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'Cancel reminder',exact:true}).click();
  await dialog.getByRole('button',{name:'Cancel this reminder?',exact:true}).click();
  await dialog.getByRole('button',{name:'Schedule again'}).click();
  await expect(dialog.locator('textarea')).toHaveValue('Updated project');
  expect(app.aiCalls.length).toBe(0);
 });
});
