import {test,expect,drawerMode} from './fixtures.js';
async function enter(page,app){await page.goto(app.url);await page.locator('#continueGuest').click();await expect(page.locator('#prompt')).toBeVisible();}
async function settings(page){if(drawerMode(page))await page.locator('#menuBtn').click();await page.locator('#openSettings').click();await expect(page.locator('#accountGeneral')).toBeVisible();}
const noOverflow=page=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
test('Quiet Focus display preferences change actual styles, respect OS motion and restore after reload',async({page,app},info)=>{
 await enter(page,app);await settings(page);
 await page.locator('#densityPreference').selectOption('compact');
 await expect(page.locator('html')).toHaveAttribute('data-density','compact');
 await expect(page.locator('#workspace .messages')).toHaveCSS('gap',page.viewportSize().width<=680?'20px':'24px');
 await page.locator('#densityPreference').selectOption('comfortable');
 await expect(page.locator('html')).toHaveAttribute('data-density','comfortable');
 await expect(page.locator('#workspace .messages')).toHaveCSS('gap',page.viewportSize().width<=680?'32px':'40px');
 await page.locator('#motionPreference').selectOption('standard');
 await page.emulateMedia({reducedMotion:'reduce'});
 await expect(page.locator('html')).toHaveAttribute('data-motion','reduced');
 await page.emulateMedia({reducedMotion:'no-preference'});
 await expect(page.locator('html')).toHaveAttribute('data-motion','standard');
 await page.locator('#motionPreference').selectOption('reduced');
 await expect(page.locator('html')).toHaveAttribute('data-motion','reduced');
 await page.locator('#themePreference').selectOption('dark');
 await info.attach('settings-dark',{body:await page.screenshot(),contentType:'image/png'});
 await page.locator('#accountClose').click();await page.reload();
 await expect(page.locator('html')).toHaveAttribute('data-density','comfortable');
 await expect(page.locator('html')).toHaveAttribute('data-motion','reduced');
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 expect(app.aiCalls).toHaveLength(0);
});
test('Quiet Focus guest layout stays bounded at representative viewport dimensions',async({page,app},info)=>{
 await enter(page,app);
 for(const size of [{width:320,height:600},{width:390,height:844},{width:768,height:1024},{width:1024,height:768},{width:1440,height:900}]){
  await page.setViewportSize(size);
  await expect(page.locator('#send')).toBeVisible();
  await expect.poll(()=>noOverflow(page)).toBe(true);
  const bounds=await page.locator('#send').boundingBox();
  expect(bounds.width).toBeGreaterThanOrEqual(44);expect(bounds.height).toBeGreaterThanOrEqual(44);
  expect(bounds.right??bounds.x+bounds.width).toBeLessThanOrEqual(size.width+1);
  expect(bounds.y+bounds.height).toBeLessThanOrEqual(size.height+1);
  await info.attach('chat-'+size.width,{body:await page.screenshot(),contentType:'image/png'});
 }
 expect(app.aiCalls).toHaveLength(0);
});
test('Quiet Focus public pricing shares appearance and stays within viewport without initiating checkout',async({page,app},info)=>{
 await page.goto(app.url+'/paket.html');
 await expect(page.locator('#plan-free')).toBeVisible();
 await expect(page.locator('#plan-basic')).toBeVisible();
 await expect(page.locator('#plan-pro')).toBeVisible();
 for(const size of [{width:320,height:600},{width:1440,height:900}]){
  await page.setViewportSize(size);
  await expect.poll(()=>noOverflow(page)).toBe(true);
  await info.attach('pricing-'+size.width,{body:await page.screenshot(),contentType:'image/png'});
 }
 await page.locator('#pricingAppearance').selectOption('dark');await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 await page.reload();await expect(page.locator('#pricingAppearance')).toHaveValue('dark');
 expect(app.aiCalls).toHaveLength(0);
});
