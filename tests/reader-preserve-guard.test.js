import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreservedTavilyReaderConfig } from '../scripts/reader-preserve-guard.mjs';
const baseline = () => ({
  name: 'ai-command-center',
  vars: {
    URL_READER_ENABLED: 'false',
    URL_READER_PROVIDER: 'tavily',
    TAVILY_EXTRACT_DAILY_URL_LIMIT: '0',
    SEARCH_PROVIDER: 'tavily',
    BOR_IMAGES_ENABLED: 'false',
    BOR_GITHUB_CHAT_TOOLS_ENABLED: 'true'
  },
  d1_databases: [{ binding: 'DB', database_name: 'bor-ai-chat', database_id: 'synthetic-id' }]
});
const preservedVars = {
  BOR_ACCOUNT_RECOVERY_ENABLED: 'false',
  BOR_FEEDBACK_REPORT_OWNER_ID: 'synthetic-owner',
  BOR_VOICE_ENABLED: 'false',
  BOR_WEB_SEARCH_DAILY_CALLS: '4',
  BOR_WEB_SEARCH_DAILY_MICRO_USD: '10000',
  BOR_WEB_SEARCH_KILL_SWITCH: 'true',
  BOR_WEB_SEARCH_MONTHLY_MICRO_USD: '100000',
  BOR_WEB_SEARCH_OPENAI_CALL_MICRO_USD: '2500',
  BOR_WEB_SEARCH_OPENAI_MODEL: 'synthetic-model',
  BOR_WEB_SEARCH_MODE: 'legacy',
  BOR_WEB_SEARCH_PILOT_USER_IDS: 'synthetic-pilot',
  BOR_WEB_SEARCH_USER_DAILY_CALLS: '2'
};
const active = () => [
  ...Object.entries(preservedVars).map(([name,text])=>({name,type:'plain_text',text})),
  { name: 'URL_READER_ENABLED', type: 'plain_text', text: 'true' },
  { name: 'URL_READER_PROVIDER', type: 'plain_text', text: 'tavily' },
  { name: 'TAVILY_EXTRACT_DAILY_URL_LIMIT', type: 'plain_text', text: '8' },
  { name: 'TAVILY_API_KEY', type: 'secret_text' }
];
function check(config, bindings) { return buildPreservedTavilyReaderConfig(config,bindings); }
test('copies only an already-active Tavily Reader with an at-most-eight-url budget', () => {
  const config=baseline(), bindings=active();
  const result=check(config,bindings);
  assert.equal(result.urlBudget,8);
  assert.equal(result.config.vars.URL_READER_ENABLED,'true');
  assert.equal(result.config.vars.URL_READER_PROVIDER,'tavily');
  assert.equal(result.config.vars.TAVILY_EXTRACT_DAILY_URL_LIMIT,'8');
  assert.deepEqual(result.config.d1_databases,config.d1_databases);
  assert.equal(config.vars.URL_READER_ENABLED,'false');
  assert.equal(config.vars.TAVILY_EXTRACT_DAILY_URL_LIMIT,'0');
  assert.equal(result.config.vars.BOR_IMAGES_ENABLED,'false');
  assert.doesNotMatch(JSON.stringify(result),/private-secret|api-key-value/);
});
test('rejects missing, malformed, non-Tavily, over-budget, secretless, or newly enabled URL readers',()=>{
  const cases=[
    b=>b.find(x=>x.name==='URL_READER_ENABLED').text='false',
    b=>b.find(x=>x.name==='URL_READER_ENABLED').type='secret_text',
    b=>b.find(x=>x.name==='URL_READER_PROVIDER').text='direct',
    b=>b.find(x=>x.name==='TAVILY_EXTRACT_DAILY_URL_LIMIT').text='0',
    b=>b.find(x=>x.name==='TAVILY_EXTRACT_DAILY_URL_LIMIT').text='9',
    b=>b.find(x=>x.name==='TAVILY_EXTRACT_DAILY_URL_LIMIT').text='008',
    b=>b.find(x=>x.name==='TAVILY_EXTRACT_DAILY_URL_LIMIT').text='10000',
    b=>b.find(x=>x.name==='TAVILY_API_KEY').type='plain_text',
    b=>b.push({name:'TAVILY_API_KEY',type:'secret_text'}),
    b=>b.splice(b.findIndex(x=>x.name==='TAVILY_API_KEY'),1)
  ];
  for(const change of cases){const b=active();change(b);assert.throws(()=>check(baseline(),b));}
  for(const change of [
    c=>c.name='unreviewed-worker',
    c=>c.vars.URL_READER_ENABLED='true',
    c=>c.vars.URL_READER_PROVIDER='direct',
    c=>c.vars.TAVILY_EXTRACT_DAILY_URL_LIMIT='8',
    c=>c.vars.BOR_IMAGES_ENABLED='true'
  ]){const c=baseline();change(c);assert.throws(()=>check(c,active()));}
});
test('preserving an eligible 1-url reader never expands its existing daily quota',()=>{
  const b=active();b.find(x=>x.name==='TAVILY_EXTRACT_DAILY_URL_LIMIT').text='1';
  const result=check(baseline(),b);
  assert.equal(result.urlBudget,1);
  assert.equal(result.config.vars.TAVILY_EXTRACT_DAILY_URL_LIMIT,'1');
});

test('routine release preserves exactly the attested missing and changed production variables',()=>{
  const c=baseline();
  c.vars.BOR_WEB_SEARCH_MODE='different';
  c.vars.BOR_WEB_SEARCH_USER_DAILY_CALLS='999';
  c.vars.BOR_WEB_SEARCH_PILOT_USER_IDS='';
  const b=active();
  b.push({name:'UNREVIEWED_FLAG',type:'plain_text',text:'true'});
  b.push({name:'OTHER_SECRET',type:'secret_text',text:'private-secret'});
  const r=check(c,b);
  for(const [name,value] of Object.entries(preservedVars)) assert.equal(r.config.vars[name],value);
  assert.equal(c.vars.BOR_WEB_SEARCH_USER_DAILY_CALLS,'999');
  assert.equal(r.config.vars.UNREVIEWED_FLAG,undefined);
  assert.equal(r.config.vars.OTHER_SECRET,undefined);
  assert.equal(r.config.vars.BOR_IMAGES_ENABLED,'false');
  assert.deepEqual(r.config.d1_databases,c.d1_databases);
  assert.doesNotMatch(JSON.stringify(r),/private-secret/);
});
test('routine release refuses missing, ambiguous, or non-text preserved settings',()=>{
  for(const name of Object.keys(preservedVars)){
    for(const mutate of [
      b=>b.splice(b.findIndex(x=>x.name===name),1),
      b=>b.push({...b.find(x=>x.name===name)}),
      b=>b.find(x=>x.name===name).type='secret_text',
      b=>delete b.find(x=>x.name===name).text
    ]){
      const b=active();mutate(b);
      assert.throws(()=>check(baseline(),b),/missing or ambiguous/);
    }
  }
});
