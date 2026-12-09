// Isolated static browser smoke. No app server, login, external request or deployment.
// This does NOT replace the authenticated browser E2E suite.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {renderFinance} from '../../src/company-finance-admin-offline.js';
const driver=process.env.BOR_LOCAL_PLAYWRIGHT_CORE;
const browserPath=process.env.PLAYWRIGHT_CHROMIUM_PATH;
assert.ok(driver&&isAbsolute(driver),'absolute installed Playwright core path required');
assert.ok(browserPath&&isAbsolute(browserPath),'absolute installed Chromium path required');
const require=createRequire(import.meta.url);
const {chromium}=require(driver);
const html=renderFinance({mode:'synthetic_projection_only',freeMicroUsd:'40000',basicMicroUsd:'20000',proMicroUsd:'30000',collectedMicroUsd:'13980000',earnedMicroUsd:'1500000',deferredMicroUsd:'12480000'});
const viewports=[[360,800],[375,812],[390,844],[412,915],[915,412],[768,1024],[1024,768],[1280,800]];
const browser=await chromium.launch({executablePath:browserPath,headless:true});
const cases=[];
try{
 for(const [width,height] of viewports){
  const context=await browser.newContext({viewport:{width,height},offline:true});
  try{
   const page=await context.newPage();let requests=0;
   page.on('request',()=>requests++);
   await page.setContent(html,{waitUntil:'domcontentloaded',timeout:5000});
   assert.equal(await page.locator('h1').innerText(),'Keuangan perusahaan');
   assert.equal(await page.getByText('$3.99 / 30 hari',{exact:true}).isVisible(),true);
   assert.equal(await page.getByText('$9.99 / 30 hari',{exact:true}).isVisible(),true);
   assert.equal(await page.getByText('Mode pengujian — data sintetis, bukan laporan aktual. USD.',{exact:true}).isVisible(),true);
   assert.equal(await page.locator('a[href="/admin/finance/report.csv"]').count(),1);
   assert.equal(await page.locator('a[href="/admin/finance/trial-balance.csv"]').count(),1);
   const dims=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth}));
   assert.ok(dims.scroll<=dims.width,JSON.stringify(dims));
   assert.equal(requests,0);
   cases.push({width,height,checks:8});
  }finally{await context.close()}
 }
 console.log(JSON.stringify({scope:'static synthetic finance HTML only',browser:browser.version(),cases,checks:cases.length*8,externalRequests:0,fullE2E:false,hosted:false},null,2));
}finally{await browser.close()}
