import { test, expect, loginAs } from './fixtures.js';

const owner={id:'task-chat-owner',email:'task-chat@example.test',name:'Tasks Tester'};
test.use({harnessOptions:{extraEnv:{BOR_TASKS_ENABLED:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'1.00'}}});

async function send(page,text,expected){
  const replies=page.locator('.message.assistant:not(#typing)');
  const before=await replies.count();
  await expect(page.locator('#prompt')).toBeEnabled();
  await page.locator('#prompt').fill(text);
  await page.locator('#send').click();
  // Client intentionally cancels the NDJSON reader after the final event;
  // assert the rendered response, not the discarded network response body.
  await expect(replies).toHaveCount(before+1);
  await expect(replies.last()).toContainText(expected);
  await expect(page.locator('#prompt')).toBeEnabled();
}
test('user creates, runs, revises and approves a task through actual chat, then views it in Tasks',async({page,context,app})=>{
  await loginAs(context,app,owner);
  await page.goto(app.url);
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  await send(page,'Buatkan tugas untuk menyusun promosi','Belum dikerjakan');
  expect(app.aiCalls).toHaveLength(0);
  await send(page,'daftar tugas','menyusun promosi');
  expect(app.aiCalls).toHaveLength(0);
  app.control.aiText='Strategi promosi yang lengkap dengan sasaran, kanal, jadwal dan indikator keberhasilan.';
  await send(page,'kerjakan tugas: menyusun promosi','Perlu dicek');
  expect(app.aiCalls).toHaveLength(1);
  expect(app.aiCalls[0].tools).toBeUndefined();
  app.control.aiText='Strategi versi revisi dengan sasaran profesional, kanal terukur, serta indikator yang jelas.';
  await send(page,'revisi hasilnya agar lebih profesional','versi revisi');
  expect(app.aiCalls).toHaveLength(2);
  await send(page,'selesaikan tugas: menyusun promosi','Selesai');
  expect(app.aiCalls).toHaveLength(2);
  const saved=app.db.sqlite.prepare('SELECT status,result FROM user_tasks WHERE user_id=?').get(owner.id);
  expect(saved.status).toBe('done');expect(saved.result).toContain('versi revisi');
  if(page.viewportSize().width<=1024&&!(await page.locator('#sidebar').isVisible()))await page.locator('#menuBtn').click();
  await page.locator('#sidebarTasks').click();
  await expect(page.locator('#userTasksList')).toContainText('menyusun promosi');
  await expect(page.locator('#userTasksList')).toContainText(/Selesai|Done/);
  await page.locator('#userTasksList .task-view-result').click();
  await expect(page.locator('#userTasksList')).toContainText('versi revisi');
  expect(await page.locator('#userTasksList button').allTextContents()).not.toContain('Kerjakan');
  // Measured provider budget path has been used, not a mock bypass.
  expect(app.db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='provider:workers-ai:text:global:micro-usd'").get()?.units).toBeGreaterThan(0);
});

test('guest cannot create tasks, and ordinary chat does not execute user tasks',async({page,app})=>{
  await page.goto(app.url);
  await page.locator('#continueGuest').click();
  await expect(page.locator('#prompt')).toBeVisible();
  await send(page,'buat tugas: Guest','Masuk untuk menggunakan Tasks.');
  expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_tasks').get().n).toBe(0);
  expect(app.aiCalls).toHaveLength(0);
});

test.describe('feature disabled',()=>{
  test.use({harnessOptions:{extraEnv:{BOR_TASKS_ENABLED:'false'}}});
  test('disabled Tasks cannot mutate storage',async({page,context,app})=>{
    await loginAs(context,app,owner);
    await page.goto(app.url);
    await send(page,'buat tugas: Tidak aktif','Balasan uji');
    expect(app.aiCalls.length).toBeGreaterThan(0);
    expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_tasks').get().n).toBe(0);
  });
});

test('cancellation persists and is shown for a pending task in the Tasks panel',async({page,context,app})=>{
  await loginAs(context,app,owner);
  await page.goto(app.url);
  await send(page,'Buat tugas untuk QA cancellation','Belum dikerjakan');
  await send(page,'Batalkan tugas QA cancellation','Dibatalkan');
  await send(page,'Kerjakan tugas QA cancellation','Dibatalkan');
  expect(app.aiCalls).toHaveLength(0);
  expect(app.db.sqlite.prepare('SELECT cancelled_at FROM user_tasks WHERE user_id=?').get(owner.id)?.cancelled_at).toBeTruthy();
  if(page.viewportSize().width<=1024&&!(await page.locator('#sidebar').isVisible()))await page.locator('#menuBtn').click();
  await page.locator('#sidebarTasks').click();
  await expect(page.locator('#userTasksList')).toContainText(/Dibatalkan|Cancelled/);
});

test('Tasks panel creates, edits and deletes via the actual user task API without AI calls',async({page,context,app})=>{
  await loginAs(context,app,owner);await page.goto(app.url);
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  if(page.viewportSize().width<=1024)await page.locator('#menuBtn').click();
  await page.locator('#sidebarTasks').click();
  await page.locator('#taskNew').click();
  await page.locator('#taskTitle').fill('Review launch');
  await page.locator('#taskDescription').fill('Check the public site');
  await page.locator('#taskPriority').selectOption('high');
  await page.locator('#taskDue').fill('2027-01-15');
  await page.locator('#taskSave').click();
  const row=page.locator('#userTasksList .task-row').filter({hasText:'Review launch'});
  await expect(row).toBeVisible();
  await expect(row).toContainText('2027-01-15');
  await row.locator('.task-edit').click();
  await expect(page.locator('#taskDescription')).toHaveValue('Check the public site');
  await page.locator('#taskTitle').fill('Review launch updated');
  await page.locator('#taskPriority').selectOption('low');
  await page.locator('#taskDue').fill('');
  await page.locator('#taskSave').click();
  const updated=page.locator('#userTasksList .task-row').filter({hasText:'Review launch updated'});
  await expect(updated).toBeVisible();
  expect(app.db.sqlite.prepare('SELECT title,priority,due_date FROM user_tasks WHERE user_id=?').get(owner.id)).toEqual({title:'Review launch updated',priority:'low',due_date:null});
  page.once('dialog',d=>d.dismiss());await updated.locator('.task-delete').click();await expect(updated).toBeVisible();
  page.once('dialog',d=>d.accept());await updated.locator('.task-delete').click();
  await expect(updated).toHaveCount(0);
  expect(app.db.sqlite.prepare('SELECT count(*) n FROM user_tasks WHERE user_id=?').get(owner.id).n).toBe(0);
  expect(app.aiCalls).toHaveLength(0);
});
