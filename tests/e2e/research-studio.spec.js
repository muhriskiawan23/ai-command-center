import { readFileSync } from 'node:fs';
import { expect, loginAs, test } from './fixtures.js';

test('a saved Research answer opens its Studio evidence before and after reload', async ({ page, context, app }) => {
  for (const name of ['core-workspace-schema.sql', 'core-task-journal.sql', 'core-artifact-handoff.sql',
    'core-research-evidence.sql', 'core-chat-research.sql']) {
    app.db.sqlite.exec(readFileSync(new URL('../../evaluation/' + name, import.meta.url), 'utf8'));
  }
  Object.assign(app.env, {
    BOR_CORE_RESEARCH_HANDOFF_ENABLED: 'true',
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
  await expect(dialog).not.toContainText('publisher.example');
  await dialog.getByRole('button', { name: 'Tutup' }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(action).toBeVisible();
  await action.click();
  await expect(dialog.getByRole('status')).toHaveText('Tavily · 1 sumber');
});
