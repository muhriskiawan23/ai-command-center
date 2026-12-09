import {test,expect,loginAs,drawerMode} from './fixtures.js';
import {readFileSync} from 'node:fs';
const user={id:'workspace-browser-owner',email:'workspace-browser@example.invalid',name:'Workspace Tester',sessionBytes:32};
const marker='Prefer detailed workspace summaries';
test.use({harnessOptions:{workspaceMemoryHttps:true,extraEnv:{BOR_CORE_CHAT_WORKSPACE_MEMORY_ENABLED:'true',BOR_WEB_SEARCH_MODE:'off',URL_READER_ENABLED:'false'}}});
function schema(app){
 for(const name of ['core-workspace-schema.sql','core-task-journal.sql','core-artifact-handoff.sql','core-research-evidence.sql','core-chat-research.sql'])app.db.sqlite.exec(readFileSync(new URL('../../evaluation/'+name,import.meta.url),'utf8'));
 app.db.sqlite.exec(readFileSync(new URL('../../staging/core-chat-workspace-memory.sql',import.meta.url),'utf8'));
}
async function openMemory(page){
 if(drawerMode(page)){
  const menu=page.locator('#menuBtn');
  if(await menu.getAttribute('aria-expanded')!=='true')await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded','true');
 }
 await page.locator('#sidebarMemory').click();
 await expect(page.locator('#memoryPanel')).toBeVisible();
}
async function send(page,text){
 await page.locator('#prompt').fill(text);await page.locator('#send').click();
 await expect(page.locator('.message.assistant:not(#typing):not(.failed)').last()).toBeVisible();
}
test('workspace memory UI creates an ordinary chat workspace and supports export, clear and explicit restore',async({page,app,context})=>{
 schema(app);await loginAs(context,app,user);await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();
 await send(page,'First project greeting');await expect.poll(()=>page.evaluate(()=>location.hash)).toMatch(/^#\/c\//);
 await openMemory(page);
 await expect(page.locator('#workspaceMemorySection')).toBeVisible();await expect(page.locator('#workspaceMemoryStatus')).toContainText('Aktifkan memori akun');
 await expect(page.locator('#workspaceMemoryToggle')).toBeDisabled();
 await page.locator('#memoryToggle').check();
 await expect(page.locator('#workspaceMemoryToggle')).toBeEnabled();await page.locator('#workspaceMemoryToggle').check();
 await expect(page.locator('#workspaceMemoryStatus')).toContainText('Aktif untuk percakapan ini saja');
 await page.locator('#workspaceMemoryInput').fill(marker);await page.locator('#workspaceMemoryAdd').click();
 await expect(page.locator('#workspaceMemoryList')).toContainText(marker);await expect(page.locator('#memoryList')).not.toContainText(marker);
 const downloadPromise=page.waitForEvent('download');await page.locator('#workspaceMemoryExport').click();const download=await downloadPromise;
 expect(download.suggestedFilename()).toBe('bor-workspace-memory.json');
 const bytes=readFileSync(await download.path());expect(JSON.parse(bytes)).toEqual({version:1,kind:'bor-workspace-memory',items:[{content:marker}]});
 page.once('dialog',d=>d.accept());await page.locator('#workspaceMemoryClear').click();await expect(page.locator('#workspaceMemoryCount')).toHaveText('0 / 30');
 page.once('dialog',d=>d.accept());await page.locator('#workspaceMemoryFile').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:bytes});
 await expect(page.locator('#workspaceMemoryList')).toContainText(marker);
 await page.locator('#memoryClose').click();await expect(page.locator('#memoryPanel')).toBeHidden();
 await page.locator('#prompt').fill('Second greeting in same project');await page.locator('#send').click();
 await expect(page.locator('.message.assistant:not(#typing):not(.failed)')).toHaveCount(2);
 expect(JSON.stringify(app.aiCalls.at(-1))).toContain(marker);
 if(drawerMode(page)){
  const menu=page.locator('#menuBtn');
  if(await menu.getAttribute('aria-expanded')!=='true')await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded','true');
 }
 await page.locator('#newChat').click();
 if(drawerMode(page))await expect(page.locator('#menuBtn')).toHaveAttribute('aria-expanded','false');
 await openMemory(page);
 await expect(page.locator('#workspaceMemoryStatus')).toContainText('Buka percakapan yang tersimpan');
 await expect(page.locator('#workspaceMemoryControls')).toBeHidden();await expect(page.locator('#workspaceMemoryList')).toBeEmpty();
});
test('closing the memory panel during delayed private read discards stale results',async({page,app,context})=>{
 schema(app);await loginAs(context,app,user);await page.goto(app.url);await expect(page.locator('#prompt')).toBeVisible();await send(page,'A saved chat greeting');
 await expect.poll(()=>page.evaluate(()=>location.hash)).toMatch(/^#\/c\//);
 let release;const pending=new Promise(r=>{release=r});let requested=false;
 await page.route('**/api/core/workspace/memory?*',async route=>{requested=true;await pending;try{await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({available:true,enabled:true,optedIn:true,accountEnabled:true,items:[{id:'a'.repeat(36),content:marker,created_at:100}],limits:{maxItems:30}})});}catch{}});
 await openMemory(page);await expect.poll(()=>requested).toBe(true);await page.locator('#memoryClose').click();await expect(page.locator('#memoryPanel')).toBeHidden();
 release();await expect(page.locator('#workspaceMemoryList')).toBeEmpty();await expect(page.locator('#workspaceMemoryControls')).toBeHidden();
});
