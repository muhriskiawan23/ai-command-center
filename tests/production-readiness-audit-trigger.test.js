import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const workflow = readFileSync(
  new URL('../.github/workflows/bor-ai-readonly-production-readiness.yml', import.meta.url),
  'utf8'
);
const triggers = workflow.split('\npermissions:')[0];

test('read-only production safety checks run after merge of sensitive Worker and release changes', () => {
  assert.match(triggers, /^on:\n  workflow_dispatch:\n    inputs:[\s\S]*?\n  push:\n    branches: \[main\]\n    paths:/m);
  for (const path of [
    '.github/workflows/bor-ai-readonly-production-readiness.yml',
    '.github/workflows/bor-ai-deploy.yml',
    '.github/workflows/bor-ai-image-d1-release.yml',
    'wrangler.jsonc',
    'src/index.js',
    'src/links.js',
    'src/tavily-extract.js',
    'src/verified-egress.js',
    'src/plugin-capabilities.js',
    'src/image-jobs.js',
    'scripts/reader-preserve-guard.mjs'
  ]) {
    assert.ok(triggers.includes("      - '" + path + "'"), path + ' must trigger audited-main production inspection');
  }
  assert.match(workflow, /environment: production/);
});

test('audit checks the active 100-percent Worker version, not only source config', () => {
  assert.match(workflow, /\/deployments\?per_page=1/);
  assert.ok(workflow.includes('active?.length !== 1 || active[0].percentage !== 100'));
  assert.match(workflow, /\/versions\/["']? \+ encodeURIComponent\(active\[0\]\.version_id\)/);
  assert.match(workflow, /named\("URL_READER_ENABLED"\)/);
  assert.match(workflow, /named\("TAVILY_EXTRACT_DAILY_URL_LIMIT"\)/);
  assert.match(workflow, /named\("BOR_IMAGES_ENABLED"\)/);
  assert.match(workflow, /Active Worker URL Reader is not verifiably OFF/);
  assert.match(workflow, /Active Worker image generation is not verifiably OFF/);
  assert.match(workflow, /webReading\/webActions; cannot verify the safe-off release/);
});

test('readiness workflow never mutates production or calls billable providers', () => {
  assert.match(workflow, /Check production public health and agents without inference/);
  assert.doesNotMatch(workflow, /\bwrangler\s+(?:deploy|d1|r2|queues|secret|versions|triggers)\b/i);
  assert.doesNotMatch(workflow, /\bcurl\b[^\n]*\s(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b/i);
  assert.doesNotMatch(workflow, /api\/images\/jobs|api\/chat|tavily\.com|api\.openai\.com/i);
  assert.match(workflow, /Binding names and secret values are not printed/);
});

test('active image binding is triaged even when Reader state is a release blocker', () => {
  const readerFailure = workflow.indexOf('if (!activeReaderSafe) throw new Error("Active Worker URL Reader is not verifiably OFF")');
  const imageInspect = workflow.indexOf('const images = named("BOR_IMAGES_ENABLED")');
  const imageLog = workflow.indexOf('console.log("Active Image Assistant binding state:", imageState)');
  assert.ok(imageInspect > 0 && imageLog > imageInspect, 'image state must be inspected and reported');
  assert.ok(readerFailure > imageLog, 'Reader mismatch must not mask paid-image binding status');
  assert.match(workflow, /Active Worker URL Reader is not verifiably OFF/);
  assert.match(workflow, /Active Worker image generation is not verifiably OFF/);
});


test('read-only audit triages deployed release SHA before rejecting active URL Reader divergence', () => {
  const release = workflow.indexOf('const releaseMessage = deployment?.annotations?.["workers/message"]');
  const report = workflow.indexOf('console.log("Production release synchronization: PENDING")');
  const readerFail = workflow.indexOf('if (!activeReaderSafe) throw new Error("Active Worker URL Reader is not verifiably OFF")');
  assert.ok(release > 0 && report > release && readerFail > report,
    'Release drift evidence must be emitted even when the active Reader violates baseline');
  assert.match(workflow, /const activeExtractSafe = !limit\.length/);
  assert.match(workflow, /const activeImagesSafe = imageState === "absent" \|\| imageState === "off"/);
  assert.match(workflow, /"Read-only release safe-off checks:"/);
  assert.doesNotMatch(workflow, /console\.log\(["'].*secret.*(?:token|key|binding)\b/i);
});

test('public capability schema mismatch is classified without exposing response or relaxing fail-closed gate', () => {
  assert.match(workflow, /console\.log\("Public capabilities schema:"/);
  assert.match(workflow, /console\.log\("Public capability fields:"/);
  assert.match(workflow, /readerEnabled: feature\(reading\?\.enabled\)/);
  assert.match(workflow, /actionsAvailable: feature\(actions\?\.available\)/);
  assert.match(workflow, /Active production capabilities are missing webReading\/webActions/);
  assert.match(workflow, /reading\.enabled !== false \|\| reading\.available !== false \|\| actions\.available !== false/);
  assert.doesNotMatch(workflow, /console\.log\([^;\n]*(?:JSON\.stringify\(data\)|JSON\.stringify\(body\))/);
});


test('active Reader audit preserves approved state on main push; manual safe-off remains explicit', () => {
  assert.match(triggers, /default: preserve-existing-tavily/);
  assert.match(triggers, /- safe-off/);
  assert.match(triggers, /- preserve-existing-tavily/);
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/main'/);
  assert.ok(workflow.includes("github.event_name == 'push' && 'preserve-existing-tavily' || inputs.reader_policy"));
  assert.doesNotMatch(triggers, /pull_request/);
  assert.match(workflow, /redirect: "error"/);
});

const metadataScript = workflow.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n\s*NODE\n/)?.[1];
const publicScript = workflow.match(/node -e '\n([\s\S]*?)\n\s*\}\);'/)?.[1];
const readerBindings = ({enabled='true',provider='tavily',quota='8',secretType='secret_text',images='false'}={}) => [
  {name:'URL_READER_ENABLED',type:'plain_text',text:enabled},
  {name:'URL_READER_PROVIDER',type:'plain_text',text:provider},
  {name:'TAVILY_EXTRACT_DAILY_URL_LIMIT',type:'plain_text',text:quota},
  {name:'TAVILY_API_KEY',type:secretType,text:'synthetic-secret-do-not-print'},
  {name:'BOR_IMAGES_ENABLED',type:'plain_text',text:images}
];

async function inspectMetadata(policy, bindings, traffic=100) {
  assert.ok(metadataScript, 'actual workflow metadata script');
  const messages=[];
  let requests=0;
  await runInNewContext('(async()=>{'+metadataScript+'})()',{
    process:{env:{READER_POLICY:policy,CLOUDFLARE_ACCOUNT_ID:'fixture',CLOUDFLARE_API_TOKEN:'fixture',EXPECTED_MAIN_SHA:'fixture'}},
    AbortSignal,encodeURIComponent,
    console:{log:(...args)=>messages.push(args.join(' '))},
    fetch:async (url,options)=>{
      requests++;
      assert.match(url,/^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/fixture\/workers\/scripts\/ai-command-center\//);
      assert.equal(options.redirect,'error');
      const result=requests===1?{deployments:[{annotations:{'workers/message':'github-sha:fixture'},versions:[{percentage:traffic,version_id:'fixture'}]}]}:{resources:{bindings}};
      return {ok:true,json:async()=>({success:true,result})};
    }
  });
  assert.equal(requests,2);
  assert.doesNotMatch(messages.join('\n'),/synthetic-secret-do-not-print/);
  return messages.join('\n');
}

test('read-only active Reader audit accepts only bounded already-active Tavily metadata',async()=>{
  assert.match(await inspectMetadata('preserve-existing-tavily',readerBindings()),/upstream safety not attested/);
  assert.match(await inspectMetadata('preserve-existing-tavily',readerBindings({quota:'1'})),/verified/);
  for(const bindings of [
    readerBindings({enabled:'false'}),
    readerBindings({provider:'direct'}),
    readerBindings({quota:'9'}),
    readerBindings({quota:'08'}),
    readerBindings({quota:'0'}),
    readerBindings({secretType:'plain_text'}),
    readerBindings({images:'true'}),
    readerBindings().filter(b=>b.name!=='TAVILY_API_KEY'),
    [...readerBindings(),{name:'TAVILY_API_KEY',type:'secret_text'}]
  ]) await assert.rejects(inspectMetadata('preserve-existing-tavily',bindings));
  await assert.rejects(inspectMetadata('preserve-existing-tavily',readerBindings(),50));
});

test('safe-off audit remains fail closed and unknown policy never passes',async()=>{
  assert.match(await inspectMetadata('safe-off',readerBindings({enabled:'false',quota:'0'})),/URL Reader: OFF/);
  await assert.rejects(inspectMetadata('safe-off',readerBindings()));
  await assert.rejects(inspectMetadata('unexpected-policy',readerBindings()));
});

function inspectPublic(policy, tools) {
  assert.ok(publicScript,'actual public capability script');
  const process={env:{READER_POLICY:policy},exitCode:0,stdin:{on(event,handler){if(event==='data')handler(JSON.stringify({tools}));else if(event==='end')handler();return this;}}};
  runInNewContext(publicScript+'\n});',{process,console:{log(){},error(){}}});
  return process.exitCode;
}

test('active Reader public check does not confuse configuration with external verification',()=>{
  const tools={webReading:{enabled:true,available:true,externallyVerified:false},webActions:{available:false}};
  assert.equal(inspectPublic('preserve-existing-tavily',tools),0);
  assert.equal(inspectPublic('safe-off',tools),1);
  assert.equal(inspectPublic('preserve-existing-tavily',{...tools,webActions:{available:true}}),1);
  assert.equal(inspectPublic('preserve-existing-tavily',{...tools,webReading:{...tools.webReading,externallyVerified:true}}),1);
  assert.equal(inspectPublic('preserve-existing-tavily',{...tools,webReading:{enabled:true,available:false}}),1);
  assert.equal(inspectPublic('preserve-existing-tavily',{}),1);
  assert.equal(inspectPublic('safe-off',{webReading:{enabled:false,available:false},webActions:{available:false}}),0);
});
