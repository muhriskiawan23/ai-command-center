import {pngBytes} from '../helpers/media-fixtures.js';
import { test, expect, loginAs } from './fixtures.js';
import { processImageJob } from '../../src/image-jobs.js';

// Real Cloudflare Worker routes + real in-memory D1 + synthetic image provider.
const png=pngBytes();
test('owner generates from chat, reloads the same conversation and edits the prior image without menu',async({page,context,app})=>{
 const files=new Map();
 Object.assign(app.env,{
   BOR_IMAGES_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',
   OPENAI_API_KEY:'synthetic-no-network',IMAGE_CREDITS_GENERATE:'10',
   IMAGE_CREDITS_EDIT:'12',IMAGE_TARIFF_VERSION:'synthetic-v1',
   OPENAI_IMAGE_MODEL:'gpt-image-2',IMAGE_PILOT_QUALITY:'low',
   IMAGE_PROVIDER_TOTAL_ATTEMPT_LIMIT:'10',
   IMAGE_FILES:{
     put:async(key,bytes)=>files.set(key,Buffer.from(bytes)),
     get:async key=>{const bytes=files.get(key);return bytes?{body:bytes,size:bytes.length,httpMetadata:{contentType:({'png':'image/png','jpeg':'image/jpeg','webp':'image/webp'})[key.split('.').at(-1)]},arrayBuffer:async()=>bytes}:null;},
     delete:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])files.delete(key);}
   },
   IMAGE_FETCHER:async()=>Response.json({data:[{b64_json:png.toString('base64')}],usage:{input_tokens:1,output_tokens:1,total_tokens:2,input_tokens_details:{image_tokens:0,text_tokens:1}}}),
   IMAGE_QUEUE:{send:async ({id})=>{setTimeout(()=>processImageJob(app.env,id),20);}}
 });
 await loginAs(context,app,{id:'image-chat-reload',email:'image-chat-reload@example.test'});
 app.db.sqlite.prepare('INSERT INTO image_wallets VALUES(?,?,?)').run('image-chat-reload',100,1);
 await page.goto(app.url);
 await page.locator('#prompt').fill('Buat poster promo top up game');
 await page.locator('#send').click();
 await expect(page.locator('#imageDialog')).toBeVisible();
 await expect(page.locator('#imageQuote')).toContainText('10 kredit');
 await page.locator('#imageConfirm').click();
 await expect.poll(()=>page.locator('#messages .image-response .image-result img').first().evaluate(img=>img.naturalWidth),{timeout:15000}).toBe(64);
 const chatId=app.db.sqlite.prepare('SELECT conversation_id FROM image_jobs LIMIT 1').get().conversation_id;
 expect(chatId).toMatch(/^[a-f0-9-]{36}$/i);
 expect(app.db.sqlite.prepare('SELECT COUNT(*) AS n FROM conversations').get().n).toBe(1);
 await page.reload();
 await expect.poll(()=>page.locator('#messages .image-response .image-result img').first().evaluate(img=>img.naturalWidth),{timeout:15000}).toBe(64);
 await expect(page.locator('#messages .message.user .message-text')).toContainText('Buat poster promo top up game');
 await page.locator('#prompt').fill('Buat versi lain yang lebih cerah');
 await page.locator('#send').click();
 await expect(page.locator('#imageDialog')).toBeVisible();
 await expect(page.locator('#imageQuote')).toContainText('12 kredit');
 await page.locator('#imageConfirm').click();
 await expect(page.locator('#messages .image-response .image-result img')).toHaveCount(2,{timeout:15000});
 await expect.poll(()=>page.locator('#messages .image-response .image-result img').last().evaluate(img=>img.naturalWidth),{timeout:15000}).toBe(64);
 await page.reload();
 await expect(page.locator('#messages .image-response .image-result')).toHaveCount(2,{timeout:15000});
 await expect(page.locator('#messages .message.user .message-text')).toHaveCount(2);
 const all=app.db.sqlite.prepare('SELECT conversation_id,mode FROM image_jobs ORDER BY created_at,id').all();
 expect(all).toHaveLength(2);
 expect(all.every(row=>row.conversation_id===chatId)).toBe(true);
 expect(new Set(all.map(row=>row.mode))).toEqual(new Set(['generate','edit']));
 expect(app.db.sqlite.prepare('SELECT balance FROM image_wallets WHERE user_id=?').get('image-chat-reload').balance).toBe(78);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});

test('uploaded photo plus an edit prompt routes to image edit and survives chat reload',async({page,context,app})=>{
 const files=new Map();
 const providerCalls=[];
 Object.assign(app.env,{
   BOR_IMAGES_ENABLED:'true',BOR_IMAGE_CHAT_HISTORY_ENABLED:'true',
   OPENAI_API_KEY:'synthetic-no-network',IMAGE_CREDITS_GENERATE:'10',
   IMAGE_CREDITS_EDIT:'12',IMAGE_TARIFF_VERSION:'synthetic-v1',
   OPENAI_IMAGE_MODEL:'gpt-image-2',IMAGE_PILOT_QUALITY:'low',
   IMAGE_PROVIDER_TOTAL_ATTEMPT_LIMIT:'10',
   IMAGE_FILES:{
     put:async(key,bytes)=>files.set(key,Buffer.from(bytes)),
     get:async key=>{const bytes=files.get(key);return bytes?{body:bytes,size:bytes.length,httpMetadata:{contentType:({'png':'image/png','jpeg':'image/jpeg','webp':'image/webp'})[key.split('.').at(-1)]},arrayBuffer:async()=>bytes}:null;},
     delete:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])files.delete(key);}
   },
   IMAGE_FETCHER:async(url,options)=>{providerCalls.push({url,options});return Response.json({data:[{b64_json:png.toString('base64')}],usage:{input_tokens:1,output_tokens:1,total_tokens:2,input_tokens_details:{image_tokens:0,text_tokens:1}}});},
   IMAGE_QUEUE:{send:async ({id})=>{setTimeout(()=>processImageJob(app.env,id),20);}}
 });
 await loginAs(context,app,{id:'photo-edit-chat',email:'photo-edit-chat@example.test'});
 app.db.sqlite.prepare('INSERT INTO image_wallets VALUES(?,?,?)').run('photo-edit-chat',100,1);
 await page.goto(app.url);
 // The signed-in composer is hydrated asynchronously; never upload into the unbound input.
 await expect(page.locator('#prompt')).toBeVisible();
 await expect(page.locator('#pdfFile')).toBeEnabled();
 await page.locator('#pdfFile').setInputFiles({name:'source.png',mimeType:'image/png',buffer:png});
 await expect(page.locator('#attachmentPreview')).toHaveAttribute('data-status','ready',{timeout:12000});
 await page.locator('#prompt').fill('Ganti background foto ini jadi biru');
 await page.locator('#send').click();
 await expect(page.locator('#imageDialog')).toBeVisible();
 await expect(page.locator('#imageQuote')).toContainText('12 kredit');
 await page.locator('#imageConfirm').click();
 await expect.poll(()=>page.locator('#messages .image-response .image-result img').first().evaluate(img=>img.naturalWidth),{timeout:15000}).toBe(64);
 const stored=app.db.sqlite.prepare('SELECT mode,conversation_id FROM image_jobs').get();
 expect(stored.mode).toBe('edit');
 expect(stored.conversation_id).toMatch(/^[a-f0-9-]{36}$/i);
 expect(providerCalls).toHaveLength(1);
 expect(providerCalls[0].url.endsWith('/v1/images/edits')).toBe(true);
 expect(providerCalls[0].options.body instanceof FormData).toBe(true);
 expect(app.db.sqlite.prepare('SELECT balance FROM image_wallets').get().balance).toBe(88);
 expect(app.aiCalls.length).toBe(0);
 await page.reload();
 await expect(page.locator('#messages .image-response .image-result')).toHaveCount(1,{timeout:15000});
 await expect(page.locator('#messages .message.user .message-text')).toContainText('Ganti background foto ini jadi biru');
});
