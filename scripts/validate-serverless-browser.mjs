// Validation-only Linux serverless browser. No root or system-library install.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import chromium from '@sparticuz/chromium';
import {chromium as pw} from '@playwright/test';
const executablePath=await chromium.executablePath();
const deps=spawnSync('ldd',[executablePath],{encoding:'utf8',timeout:10000});
assert.equal(deps.status,0,'Chromium dependency check failed');
assert.doesNotMatch(deps.stdout,/not found/,'missing Chromium library');
const browser=await pw.launch({executablePath,headless:true});
try{
 const page=await browser.newPage();
 await page.setContent('<button id="fixture">Click</button>');
 await page.locator('#fixture').click();
 assert.equal(await page.locator('#fixture').isVisible(),true);
 console.log('PASS serverless Chromium launch and fixture click',browser.version());
}finally{await browser.close();}
const result=spawnSync(process.execPath,['node_modules/@playwright/test/cli.js','test','--config','tests/e2e/playwright.config.js','--project=phone-390x844','--project=desktop-1280x800','foundation.spec.js','security-ui.spec.js','chat-core.spec.js','memory.spec.js','automation-controls.spec.js','research-studio.spec.js','--workers=1'],{stdio:'inherit',env:{...process.env,PLAYWRIGHT_CHROMIUM_PATH:executablePath},timeout:600000});
if(result.error)throw result.error;
assert.equal(result.status,0,'browser suite failed');
