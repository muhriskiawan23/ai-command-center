import {pngBytes} from './helpers/media-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {processImageJob, DAILY_TARIFF} from '../src/image-jobs.js';
import {createD1,seedSession} from './e2e/harness.js';

const png=pngBytes();
function setup(limit='0.2'){
  const db=createD1(), stored=new Map(), calls=[];
  const env={DB:db,BOR_IMAGES_ENABLED:'true',BOR_PAID_DAILY_USD_LIMIT:limit,BOR_IMAGE_OPENAI_API_KEY:'fake-local-key',
    OPENAI_IMAGE_MODEL:'gpt-image-2',CHAT_LIMITER:{limit:async()=>({success:true})},
    IMAGE_FILES:{put:async(k,b)=>stored.set(k,Buffer.from(b)),get:async k=>stored.has(k)?{arrayBuffer:async()=>stored.get(k)}:null,delete:async()=>{}},
    IMAGE_QUEUE:{send:async()=>{}},
    IMAGE_FETCHER:async()=>{calls.push(1);return Response.json({data:[{b64_json:png.toString('base64')}],usage:{input_tokens:5,output_tokens:10,total_tokens:15,input_tokens_details:{image_tokens:0,text_tokens:5}}});}};
  const user=id=>seedSession(db,{id,email:id+'@example.test'});
  const create=token=>worker.fetch(new Request('https://bor.test/api/images/jobs',{method:'POST',
    headers:{Cookie:'__Host-borai_session='+token,Origin:'https://bor.test','Content-Type':'application/json'},
    body:JSON.stringify({mode:'generate',prompt:'poster',tariffVersion:DAILY_TARIFF,maxCredits:100000,requestId:crypto.randomUUID()})}),env);
  const one=sql=>db.sqlite.prepare(sql).get();
  return {db,env,user,create,calls,one};
}
const balance='SELECT COALESCE(SUM(balance),0) AS n FROM image_wallets';

test('signed-in users without credits generate images until the shared daily cap',async()=>{
  const h=setup('0.2');
  const a=await h.create(h.user('a')); assert.equal(a.status,202);
  await processImageJob(h.env,(await a.json()).id);
  assert.equal(h.one('SELECT status FROM image_jobs').status,'completed');
  assert.equal((await h.create(h.user('b'))).status,202);
  assert.equal((await h.create(h.user('c'))).status,429);
  assert.equal(h.one('SELECT units FROM daily_usage').units,200000);
  assert.equal(h.one(balance).n,0);
});
test('failure keeps the budget hold, leaves no wallet credit and does not freeze others',async()=>{
  const h=setup('1'), good=h.env.IMAGE_FETCHER;
  h.env.IMAGE_FETCHER=async()=>{throw Error('timeout');};
  const a=await (await h.create(h.user('a'))).json();
  await processImageJob(h.env,a.id);
  assert.equal(h.one('SELECT status FROM image_jobs').status,'failed');
  assert.equal(h.one('SELECT units FROM daily_usage').units,100000);
  assert.equal(h.one(balance).n,0);
  h.env.IMAGE_FETCHER=good;
  assert.equal((await h.create(h.user('b'))).status,202);
});
test('per-user limit refuses without holding budget; anonymous is rejected',async()=>{
  const h=setup('5'), token=h.user('a');
  for(let i=0;i<3;i++) assert.equal((await h.create(token)).status,202);
  assert.equal((await h.create(token)).status,429);
  assert.equal(h.one('SELECT units FROM daily_usage').units,300000);
  assert.equal((await h.create('nope')).status,401);
});
