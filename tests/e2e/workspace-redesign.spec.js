import {test,expect,openSettings,drawerMode,loginAs} from './fixtures.js';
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
 await expect(page.locator('#csvName')).toContainText('preview.csv');await expect(page.locator('#csvAttachment')).toBeVisible();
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
 expect(app.aiCalls).toHaveLength(0);
});


test('unified starters only prepare prompts and planned modules remain disabled',async({page,app})=>{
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
  if(drawerMode(page)&&!(await page.locator('#sidebar').isVisible()))await page.locator('#menuBtn').click();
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
});
