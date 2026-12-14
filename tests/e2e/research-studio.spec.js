import { loadCoreResearchStagingMigration } from '../../scripts/prepare-core-research-staging.mjs';
import { loadCoreStudioReportStagingMigration } from '../../scripts/prepare-core-studio-report-staging.mjs';
import { drawerMode, expect, loginAs, test } from './fixtures.js';

// Browser runs over loopback HTTP; exercise the Worker HTTPS inspection contract.
test.use({harnessOptions:{studioInspectionHttps:true}});

test('Studio confirms a report after an interrupted save and after reload', async ({ page, context, app }) => {
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  app.db.sqlite.exec(loadCoreStudioReportStagingMigration().sql);
  Object.assign(app.env, {
    BOR_CORE_RESEARCH_HANDOFF_ENABLED: 'true',
    BOR_CORE_STUDIO_REPORT_STORE_ENABLED: 'true',
    BOR_WEB_SEARCH_MODE: 'legacy',
    SEARCH_PROVIDER: 'tavily',
    TAVILY_API_KEY: 'fixture',
    SEARCH_FETCHER: async () => Response.json({ results: [{
      title: 'Synthetic research source', url: 'https://publisher.example/research',
      content: 'Synthetic excerpt from a public source.', published_date: new Date().toISOString()
    }] })
  });
  await loginAs(context, app, { id: 'studio-owner', email: 'studio@example.invalid', sessionBytes: 32 });
  await page.goto(app.url);
  await page.locator('#prompt').fill('Cari berita terbaru tentang penelitian AI');
  await page.locator('#send').click();
  const action = page.getByRole('button', { name: 'Bukti di Studio' });
  const dialog = page.getByRole('dialog', { name: 'Studio · Bukti riset' });
  const save = dialog.getByRole('button', { name: 'Simpan laporan ke workspace' });
  const download = dialog.getByRole('button', { name: 'Unduh laporan tersimpan' });
  await action.click();
  await expect(save).toBeVisible();
  await expect(download).toBeHidden();

  await page.route('**/api/core/studio/saved-report?*', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort();
  });
  const calls = app.aiCalls.length;
  await save.click();
  await expect(download).toBeHidden();
  await dialog.getByRole('button', { name: 'Periksa ulang status laporan' }).click();
  await expect(download).toBeVisible();
  await expect(save).toBeHidden();

  await page.reload();
  await action.click();
  await expect(download).toBeVisible();
  await expect(save).toBeHidden();
  const downloaded = page.waitForEvent('download');
  await download.click();
  expect((await downloaded).suggestedFilename()).toBe('bor-ai-research-coverage.txt');
  expect(app.aiCalls).toHaveLength(calls);
});

test('a saved Research answer opens its Studio evidence before and after reload', async ({ page, context, app }) => {
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  Object.assign(app.env, {
    BOR_CORE_RESEARCH_HANDOFF_ENABLED: 'true',
    BOR_CORE_TASKS_READ_ENABLED: 'true',
    BOR_CORE_JOURNAL_READ_ENABLED: 'true',
    BOR_WEB_SEARCH_MODE: 'legacy',
    SEARCH_PROVIDER: 'tavily',
    TAVILY_API_KEY: 'fixture',
    SEARCH_FETCHER: async () => Response.json({ results: [{
      title: 'Synthetic research source',
      url: 'https://publisher.example/research',
      content: 'Synthetic excerpt from a public source.',
      published_date: new Date().toISOString()
    }] })
  });
  await loginAs(context, app, { id: 'studio-owner', email: 'studio@example.invalid' });
  await page.goto(app.url);
  await page.locator('#prompt').fill('Cari berita terbaru tentang penelitian AI');
  await page.locator('#send').click();
  const action = page.getByRole('button', { name: 'Bukti di Studio' });
  const dialog = page.getByRole('dialog', { name: 'Studio · Bukti riset' });
  await expect(action).toBeVisible();
  await action.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('status')).toHaveText('Tavily · 1 sumber');
  await expect(dialog.getByRole('listitem')).toHaveCount(1);
  await expect(dialog.getByRole('button',{name:'Periksa bukti dan catat tugas'})).toHaveCount(0);
  await expect(dialog).not.toContainText('publisher.example');
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(action).toBeVisible();
  await action.click();
  await expect(dialog.getByRole('status')).toHaveText('Tavily · 1 sumber');
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  if(drawerMode(page)){
    const toggle=page.locator('#menuBtn');
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('#sidebarTasks')).toBeVisible();
  }
  const callsBeforeTasks=app.aiCalls.length;
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  await page.locator('#sidebarTasks').click();
  const tasks=page.getByRole('dialog',{name:'Tasks'});
  await expect(tasks.getByText('Research · Bukti tersimpan',{exact:true})).toBeVisible();
  await expect(tasks).not.toContainText('publisher.example');
  await tasks.getByRole('button',{name:'Detail tugas',exact:true}).click();
  await expect(tasks.getByText('Status tercatat: Berhasil · 1 langkah',{exact:true})).toBeVisible();
  await tasks.getByRole('button',{name:'Muat ulang',exact:true}).click();
  await expect(tasks.getByText('Research · Bukti tersimpan',{exact:true})).toBeVisible();
  expect(app.aiCalls).toHaveLength(callsBeforeTasks);
});

test('explicit Studio inspection button records one completion without new inference',async({page,context,app})=>{
  app.db.sqlite.exec(loadCoreResearchStagingMigration().sql);
  Object.assign(app.env,{
    BOR_CORE_RESEARCH_HANDOFF_ENABLED:'true',BOR_CORE_STUDIO_INSPECT_ENABLED:'true',
    BOR_CORE_TASKS_READ_ENABLED:'true',BOR_CORE_JOURNAL_READ_ENABLED:'true',BOR_CORE_JOURNAL_LIST_ENABLED:'true',
    BOR_WEB_SEARCH_MODE:'legacy',SEARCH_PROVIDER:'tavily',TAVILY_API_KEY:'fixture',
    SEARCH_FETCHER:async()=>Response.json({results:[{title:'Synthetic research source',url:'https://publisher.example/research',content:'Synthetic excerpt from a public source.',published_date:new Date().toISOString()}]})
  });
  await loginAs(context,app,{id:'studio-owner',email:'studio@example.invalid',sessionBytes:32});
  await page.goto(app.url);await page.locator('#prompt').fill('Cari berita terbaru tentang penelitian AI');await page.locator('#send').click();
  await page.getByRole('button',{name:'Bukti di Studio'}).click();
  const dialog=page.getByRole('dialog',{name:'Studio · Bukti riset'});
  const button=dialog.getByRole('button',{name:'Periksa bukti dan catat tugas'});
  await expect(button).toBeVisible();
  const state=()=>app.db.sqlite.prepare("SELECT task_id,revision FROM core_task_journals WHERE task_id LIKE 'chat-studio:%'").get();
  const initial=state();expect(initial.revision).toBe(0);
  const calls=app.aiCalls.length;
  await button.click();
  await expect(dialog.getByRole('status')).toHaveText('Pemeriksaan bukti tercatat · Berhasil');
  await expect(dialog.getByRole('button',{name:'Pemeriksaan tercatat'})).toBeDisabled();
  expect(state().revision).toBe(2);
  await dialog.getByRole('button',{name:'Tutup'}).click();
  await page.getByRole('button',{name:'Bukti di Studio'}).click();await button.click();
  await expect(dialog.getByRole('status')).toHaveText('Pemeriksaan bukti tercatat · Berhasil');
  expect(app.db.sqlite.prepare('SELECT count(*) AS n FROM core_task_events WHERE task_id=?').get(initial.task_id).n).toBe(2);
  await dialog.getByRole('button',{name:'Tutup'}).click();
  if(drawerMode(page)){
    const toggle=page.locator('#menuBtn');
    if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(page.locator('#sidebarTasks')).toBeVisible();
  }
  await expect(page.locator('#sidebarTasks')).toBeEnabled();
  await page.locator('#sidebarTasks').click();
  const tasks=page.getByRole('dialog',{name:'Tasks'});
  const inspection=tasks.locator('li').filter({hasText:initial.task_id});
  await expect(inspection).toHaveCount(1);
  await expect(inspection).toContainText('Studio — Berhasil');
  await inspection.getByRole('button',{name:'Detail tugas'}).click();
  await expect(inspection).toContainText('Status tercatat: Berhasil · 1 langkah');
  expect(app.aiCalls).toHaveLength(calls);
});
