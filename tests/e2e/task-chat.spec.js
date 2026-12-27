import { test, expect, loginAs } from './fixtures.js';

const owner={id:'task-chat-owner',email:'task-chat@example.test',name:'Tasks Tester'};
test.use({harnessOptions:{extraEnv:{BOR_TASKS_ENABLED:'true',BOR_TEXT_AI_DAILY_USD_LIMIT:'1.00'}}});

async function bodyResult(r){
  const raw=await r.text();
  if(r.headers()['content-type']?.includes('application/x-ndjson')){
    const final=raw.trim().split('\n').map(line=>JSON.parse(line)).findLast(x=>x.type==='result');
    return {status:final.status,data:final.data};
  }
  return {status:r.status(),data:JSON.parse(raw)};
}
async function send(page,text){
  await expect(page.locator('#prompt')).toBeEnabled();
  await page.locator('#prompt').fill(text);
  const response=page.waitForResponse(r=>r.url().endsWith('/api/chat')&&r.request().method()==='POST');
  await page.locator('#send').click();
  const r=await response;
  const result=await bodyResult(r);
  expect(result.status,JSON.stringify(result.data)).toBe(200);
  await expect(page.locator('#prompt')).toBeEnabled();
  return result.data;
}
test('user creates, runs, revises and approves a task through actual chat, then views it in Tasks',async({page,context,app})=>{
  await loginAs(context,app,owner);
  await page.goto(app.url);
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  expect((await send(page,'Buatkan tugas untuk menyusun promosi')).response).toContain('Belum dikerjakan');
  expect(app.aiCalls).toHaveLength(0);
  expect((await send(page,'daftar tugas')).response).toContain('menyusun promosi');
  expect(app.aiCalls).toHaveLength(0);
  app.control.aiText='Strategi promosi yang lengkap dengan sasaran, kanal, jadwal dan indikator keberhasilan.';
  expect((await send(page,'kerjakan tugas: menyusun promosi')).response).toContain('Perlu dicek');
  expect(app.aiCalls).toHaveLength(1);
  expect(app.aiCalls[0].tools).toBeUndefined();
  app.control.aiText='Strategi versi revisi dengan sasaran profesional, kanal terukur, serta indikator yang jelas.';
  expect((await send(page,'revisi hasilnya agar lebih profesional')).response).toContain('versi revisi');
  expect(app.aiCalls).toHaveLength(2);
  expect((await send(page,'selesaikan tugas: menyusun promosi')).response).toContain('Selesai');
  expect(app.aiCalls).toHaveLength(2);
  const saved=app.db.sqlite.prepare('SELECT status,result FROM user_tasks WHERE user_id=?').get(owner.id);
  expect(saved.status).toBe('done');expect(saved.result).toContain('versi revisi');
  if(page.viewportSize().width<=1024&&!(await page.locator('#sidebar').isVisible()))await page.locator('#menuBtn').click();
  await page.locator('#sidebarTasks').click();
  await expect(page.locator('#userTasksList')).toContainText('menyusun promosi');
  await expect(page.locator('#userTasksList')).toContainText(/Selesai|Done/);
  await page.locator('#userTasksList button').click();
  await expect(page.locator('#userTasksList')).toContainText('versi revisi');
  expect(await page.locator('#userTasksList button').allTextContents()).not.toContain('Kerjakan');
  // Measured provider budget path has been used, not a mock bypass.
  expect(app.db.sqlite.prepare("SELECT units FROM daily_usage WHERE subject='provider:workers-ai:text:global:micro-usd'").get()?.units).toBeGreaterThan(0);
});

test('guest cannot create tasks, and ordinary chat does not execute user tasks',async({page,app})=>{
  await page.goto(app.url);
  await page.locator('#continueGuest').click();
  await expect(page.locator('#prompt')).toBeVisible();
  await page.locator('#prompt').fill('buat tugas: Guest');
  const response=page.waitForResponse(r=>r.url().endsWith('/api/chat')&&r.request().method()==='POST');
  await page.locator('#send').click();
  const r=await response;
  expect((await bodyResult(r)).status).toBe(401);
  expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_tasks').get().n).toBe(0);
  expect(app.aiCalls).toHaveLength(0);
});

test.describe('feature disabled',()=>{
  test.use({harnessOptions:{extraEnv:{BOR_TASKS_ENABLED:'false'}}});
  test('disabled Tasks cannot mutate storage',async({page,context,app})=>{
    await loginAs(context,app,owner);
    await page.goto(app.url);
    const result=await send(page,'buat tugas: Tidak aktif');
    expect(result.workflow).not.toBe('user-task');
    expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM user_tasks').get().n).toBe(0);
  });
});
