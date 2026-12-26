import { createLibraryService } from './library/service.js';
import { json, sha256Hex } from './http.js';
import { openStudioImage } from './core/studio-image-read.js';
import { decodeImageDataUri, validateImageBytes } from '../public/media-validation.js';
import { commercialImageConfigured, commercialImageCreditAvailable, getCommercialImageMeter, measuredImageCost } from './core/creative-image-meter.js';

const MAX_INPUT = 5 * 1024 * 1024;
const MAX_OUTPUT = 12 * 1024 * 1024;
const RETENTION = 7 * 86400;
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const nowSeconds = () => Math.floor(Date.now() / 1000);
const uuid = /^[a-f0-9-]{36}$/i;
const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

// Daily-budget mode: every signed-in user may use images; a shared UTC-day USD
// cap replaces wallet credits and the pilot meter. Reservations are never
// released, so failed or unknown provider outcomes cannot exceed the cap.
export const DAILY_TARIFF = 'daily-budget-v1';
export const DAILY_IMAGE_RESERVE_MICRO_USD = 100000; // conservative for one low 1024px image
const DAILY_SUBJECT = 'paid:openai:global';
export function dailyBudgetMicroUsd(env) {
  const usd = Number(env.BOR_PAID_DAILY_USD_LIMIT);
  return Number.isFinite(usd) && usd > 0 && usd <= 100 ? Math.floor(usd * 1e6) : 0;
}

export function imageConfig(env) {
  const daily = env.BOR_IMAGE_COMMERCIAL_LEDGER_ENABLED !== 'true' && dailyBudgetMicroUsd(env) >= DAILY_IMAGE_RESERVE_MICRO_USD;
  const generate = daily ? DAILY_IMAGE_RESERVE_MICRO_USD : positive(env.IMAGE_CREDITS_GENERATE);
  const edit = daily ? DAILY_IMAGE_RESERVE_MICRO_USD : positive(env.IMAGE_CREDITS_EDIT);
  const version = daily ? DAILY_TARIFF : typeof env.IMAGE_TARIFF_VERSION === 'string' ? env.IMAGE_TARIFF_VERSION.trim().slice(0,80) : '';
  // Pilot requires a lifetime provider-attempt cap, not merely a per-day quota.
  // Failed/ambiguous upstream requests still consume the cap because they may be billed.
  const totalAttemptLimit = positive(env.IMAGE_PROVIDER_TOTAL_ATTEMPT_LIMIT);
  const commercial = env.BOR_IMAGE_COMMERCIAL_LEDGER_ENABLED === 'true';
  const model = commercial ? commercialImageConfigured(env) : env.OPENAI_IMAGE_MODEL === 'gpt-image-2';
  const safePilot = totalAttemptLimit && totalAttemptLimit <= 10 && model && env.IMAGE_PILOT_QUALITY === 'low';
  const quoteAllowed = !commercial || (generate <= 2000000 && edit <= 2000000);
  const key = commercial || daily ? env.BOR_IMAGE_OPENAI_API_KEY : env.OPENAI_API_KEY;
  const enabled = env.BOR_IMAGES_ENABLED === 'true' && Boolean(key && env.DB && env.IMAGE_FILES && env.IMAGE_QUEUE && generate && edit && version && (daily ? model : safePilot) && quoteAllowed);
  return { enabled, creditSource: commercial ? 'commercial' : daily ? 'daily_budget' : 'image_wallet', pilotMaxAttempts: !daily && safePilot ? totalAttemptLimit : null, credits: { generate, edit }, tariffVersion: version || null, formats: Object.keys(MIME), sizes: ['1024x1024'], retentionDays: 7, provider: 'OpenAI', enhancement: 'generative' };
}

// Validate complete, bounded image containers, not just magic-file headers.
// The shared validator is also used by browser preflight, so upload and
// downloaded provider outputs cannot disagree on basic format safety.
export function imageSignature(bytes, mime) {
  try { validateImageBytes(bytes, mime, { maxBytes: MAX_OUTPUT }); return true; }
  catch { return false; }
}
function decodeImage(dataUrl) {
  const { bytes, mime } = decodeImageDataUri(dataUrl, { maxBytes: MAX_INPUT });
  return { bytes, mime };
}
function publicJob(row) {
  const completed = row.status === 'completed' && row.expires_at > nowSeconds();
  return { id: row.id, type: 'image_result', mode: row.mode, prompt: row.prompt, conversationId: row.conversation_id || null, status: row.status === 'completed' && !completed ? 'expired' : row.status,
    jobStatus: row.status, credits: row.credits, creditSource: row.tariff_version === DAILY_TARIFF ? 'daily_budget' : row.credit_source || 'image_wallet',
    billedCredits: row.credit_source === 'commercial' && completed ? JSON.parse(row.usage_json).chargedUnits : null,
    tariffVersion: row.tariff_version, createdAt: row.created_at, expiresAt: row.expires_at,
    errorCode: row.error_code || null,
    files: completed ? [{ id: row.id, name: `bor-ai-${row.id}.${row.output_format}`, mimeType: MIME[row.output_format], size: row.output_bytes,
      previewUrl: `/api/files/${row.id}/preview`, downloadUrl: `/api/files/${row.id}/download` }] : [] };
}
// Optional read-only per-chat media view. Do not query an unmigrated production
// database unless an operator explicitly enables the separately reviewed schema.
export async function listChatImageJobs(env,userId,conversationId) {
  if (env.BOR_IMAGE_CHAT_HISTORY_ENABLED !== 'true' || !env.DB) return [];
  const result=await env.DB.prepare(
    "SELECT * FROM image_jobs WHERE user_id=? AND conversation_id=? AND status!='expired' ORDER BY created_at DESC,id DESC LIMIT 50"
  ).bind(userId,conversationId).all();
  return (result.results || []).reverse().map(publicJob);
}
const findJob = (env,id,userId) => env.DB.prepare('SELECT * FROM image_jobs WHERE id = ? AND user_id = ?').bind(id,userId).first();
// Reading existing images is allowed when generation is disabled, but an
// unmigrated D1 must give a stable response rather than leaking a SQL error.
const imageSchemaMissing = error => /\bno such table:\s*(?:main\.)?(?:image_jobs|image_wallets|image_credit_ledger)\b/i.test(String(error?.message || ''));
const imageSchemaUnavailable = () => json({error:'Riwayat gambar belum tersedia. Infrastruktur sedang disiapkan.',code:'image_schema_unavailable'},503);
// Operator-owned aggregate: no user IDs, no user/job foreign key and never
// decremented by account deletion, expiry or retry. Missing/corrupt state halts
// all paid calls rather than falling back to the deletable image_jobs table.
const BILLING_UNVERIFIED = 'image_provider_billing_unverified';
async function pilotState(env) {
  const row = await env.DB.prepare(
    'SELECT admitted_count,unsettled_calls,provider_hold FROM image_pilot_meter WHERE singleton=1'
  ).first();
  if (!row || !Number.isSafeInteger(row.admitted_count) || row.admitted_count < 0 ||
      ![0,1].includes(row.unsettled_calls) || ![0,1].includes(row.provider_hold))
    throw new Error('image_pilot_meter_unavailable');
  return row.provider_hold ? 'billing_reconciliation_pending'
    : row.unsettled_calls ? 'image_pilot_in_flight' : null;
}
const pilotBillingUnverified = async env => Boolean(await pilotState(env));
async function settlePilotCall(env) {
  const result = await env.DB.prepare(
    'UPDATE image_pilot_meter SET unsettled_calls=0,updated_at=? WHERE singleton=1 AND unsettled_calls=1 AND provider_hold=0'
  ).bind(nowSeconds()).run();
  if (result.meta?.changes!==1) throw new Error('image_pilot_meter_unavailable');
}
async function holdPilotBilling(env) {
  const result = await env.DB.prepare(
    'UPDATE image_pilot_meter SET provider_hold=1,updated_at=? WHERE singleton=1'
  ).bind(nowSeconds()).run();
  if (result.meta?.changes!==1) throw new Error('image_pilot_meter_unavailable');
}
async function failJob(env,id,code,from="'queued','processing'") {
  await env.DB.batch([
    env.DB.prepare(`UPDATE image_jobs SET status='failed', error_code=?, updated_at=? WHERE id=? AND status IN (${from})`).bind(code,nowSeconds(),id),
    env.DB.prepare(`UPDATE image_wallets SET balance=balance-(SELECT credits FROM image_jobs WHERE id=?1)
      WHERE changes()=1 AND user_id=(SELECT user_id FROM image_jobs WHERE id=?1 AND tariff_version=?2)`).bind(id,DAILY_TARIFF),
  ]);
}

// All state-changing routes require a real session and a same-origin request.
export async function handleImageRoute(request, env, url, deps) {
  if (url.pathname === '/api/images/config' && request.method === 'GET') {
    const config = imageConfig(env);
    if (!config.enabled) return json(config);
    try {
      const unavailableReason = config.creditSource === 'daily_budget' ? null : await pilotState(env);
      if (unavailableReason) return json({...config,enabled:false,unavailableReason});
      if (config.creditSource === 'commercial') await env.DB.prepare('SELECT credit_source FROM image_jobs LIMIT 1').first();
    } catch {
      // Availability must fail closed rather than advertise a paid service that
      // cannot prove its D1 billing marker state. No raw SQL/provider errors.
      return json({...config,enabled:false,unavailableReason:'image_billing_preflight_unavailable'});
    }
    return json(config);
  }
  const isJobs = url.pathname === '/api/images/jobs';
  const jobMatch = /^\/api\/images\/jobs\/([a-f0-9-]{36})$/i.exec(url.pathname);
  const fileMatch = /^\/api\/files\/([a-f0-9-]{36})\/(preview|download)$/i.exec(url.pathname);
  if (!isJobs && !jobMatch && !fileMatch) return json({error:'Endpoint gambar tidak ditemukan.'},404);
  if (!['GET','POST','DELETE'].includes(request.method) || (fileMatch && request.method !== 'GET') || (isJobs && request.method === 'DELETE') || (jobMatch && request.method === 'POST')) return json({error:'Metode tidak didukung.'},405);
  if (request.method !== 'GET' && !deps.sameOrigin(request)) return json({error:'Origin tidak valid.'},403);
  const user = await deps.getSession(request,env);
  if (!user) return json({error:'Masuk dengan akun Google untuk membuat dan membuka gambar.'},401);
  if (!env.DB) return json({error:'Penyimpanan gambar belum siap.'},503);
  if (isJobs && request.method === 'GET') {
    try {
    const conversationId = url.searchParams.get('conversationId');
    if (conversationId !== null && !/^[a-zA-Z0-9-]{8,80}$/.test(conversationId))
      return json({error:'Percakapan tidak valid.'},400);
    if (conversationId !== null) {
      const owner = await env.DB.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').bind(conversationId,user.id).first();
      if (!owner) return json({error:'Percakapan tidak ditemukan.'},404);
    }
    const rows = conversationId === null
      ? await env.DB.prepare("SELECT * FROM image_jobs WHERE user_id=? AND status!='expired' ORDER BY created_at DESC LIMIT 50").bind(user.id).all()
      : await env.DB.prepare("SELECT * FROM image_jobs WHERE user_id=? AND conversation_id=? AND status!='expired' ORDER BY created_at DESC LIMIT 50").bind(user.id,conversationId).all();
    const wallet = await env.DB.prepare('SELECT balance FROM image_wallets WHERE user_id=?').bind(user.id).first();
    return json({ jobs: (rows.results || []).map(publicJob), balance: wallet?.balance || 0, creditSource:imageConfig(env).creditSource });
    } catch (error) {
      if (imageSchemaMissing(error)) return imageSchemaUnavailable();
      throw error;
    }
  }
  if (jobMatch || fileMatch) {
    const id = (jobMatch || fileMatch)[1];
    let row;
    try { row = await findJob(env,id,user.id); }
    catch (error) {
      if (imageSchemaMissing(error)) return imageSchemaUnavailable();
      throw error;
    }
    if (!row) return json({error:'Gambar tidak ditemukan.'},404);
    if (request.method === 'DELETE') {
      // Do not delete in-flight work or refund an ambiguous provider call.
      if (['queued','processing'].includes(row.status)) return json({error:'Tunggu pemrosesan selesai sebelum menghapus gambar.'},409);
      if (!env.IMAGE_FILES) return json({error:'Penyimpanan gambar belum siap.'},503);
      await env.IMAGE_FILES.delete([row.source_key,row.output_key].filter(Boolean));
      await env.DB.prepare("UPDATE image_jobs SET status='expired', prompt='', source_key=NULL, output_key=NULL, usage_json=NULL, updated_at=? WHERE id=? AND user_id=?").bind(nowSeconds(),id,user.id).run();
      return json({deleted:true});
    }
    if (jobMatch) return json(publicJob(row));
    const file = await openStudioImage({row,userId:user.id,jobId:id,storage:env.IMAGE_FILES,
      readCurrent:()=>findJob(env,id,user.id),readOwner:async()=>(await deps.getSession(request,env))?.id,now:nowSeconds});
    if (file.status!==200) {
      const messages={401:'Masuk untuk membuka gambar.',404:'File tidak ditemukan.',409:'File berubah. Muat ulang riwayat gambar.',410:'File belum tersedia atau sudah kedaluwarsa.',503:'File belum dapat diverifikasi.'};
      return json({error:messages[file.status]||messages[503]},file.status);
    }
    return new Response(file.body, {headers:{'Content-Type':file.mimeType, 'Content-Length':String(file.bytes),
      'Content-Disposition':`${fileMatch[2] === 'download' ? 'attachment' : 'inline'}; filename="bor-ai-${id}.${file.format}"`,
      'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy':"default-src 'none'; sandbox"}});
  }
  const config = imageConfig(env);
  if (!config.enabled) return json({error:'Fitur buat/edit gambar belum aktif di BOR AI saat ini.',code:'images_unavailable'},503);
  if (config.creditSource !== 'daily_budget' && await pilotBillingUnverified(env)) return json({error:'Pembuatan gambar dihentikan sementara untuk pemeriksaan biaya API. Riwayat gambar tetap tersedia.',code:'image_pilot_suspended'},503);
  if (!env.CHAT_LIMITER?.limit) return json({error:'Pembatasan gambar belum siap.'},503);
  const limited = await env.CHAT_LIMITER.limit({key:'images:'+user.id});
  if (!limited?.success) return json({error:'Terlalu banyak permintaan gambar.'},429,{'Retry-After':'60'});
  const parsed = await deps.readJsonRequest(request,7*1024*1024);
  if (parsed.error) return parsed.error;
  const body = parsed.body || {};
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const {mode,requestId} = body;
  const format = body.outputFormat || 'png', size = body.size || '1024x1024';
  if (!['edit','generate'].includes(mode) || !prompt || prompt.length > 4000 || !uuid.test(requestId || '') || !Object.hasOwn(MIME,format) || !config.sizes.includes(size)) return json({error:'Parameter gambar tidak valid.'},400);
  let source = null;
  if (body.sourceImage && body.sourceJobId) return json({error:'Pilih satu sumber gambar.'},400);
  if (mode === 'generate' && (body.sourceImage || body.sourceJobId)) return json({error:'Gunakan mode edit untuk gambar sumber.'},400);
  if (mode === 'edit' && !body.sourceImage && !body.sourceJobId) return json({error:'Unggah foto atau pilih hasil sebelumnya untuk diedit.'},400);
  if (body.sourceImage) { try { source = decodeImage(body.sourceImage); } catch { return json({error:'Pilih JPG, PNG, atau WEBP yang valid, maksimal 5 MB.'},400); } }
  const requestedConversationId = body.conversationId === undefined ? null : body.conversationId;
  if (requestedConversationId !== null && (typeof requestedConversationId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(requestedConversationId)))
    return json({error:'Percakapan gambar tidak valid.'},400);
  if (requestedConversationId !== null) {
    const owner = await env.DB.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').bind(requestedConversationId,user.id).first();
    if (!owner) return json({error:'Percakapan gambar tidak ditemukan.'},404);
  }
  const fingerprint = await sha256Hex(JSON.stringify([mode,prompt,format,size,body.sourceImage || '',body.sourceJobId || '',requestedConversationId || '']));
  const previous = await env.DB.prepare('SELECT * FROM image_jobs WHERE user_id=? AND request_id=?').bind(user.id,requestId).first();
  if (previous) return previous.request_hash === fingerprint ? json(publicJob(previous)) : json({error:'Request ID telah digunakan untuk instruksi berbeda.'},409);
  if (body.tariffVersion !== config.tariffVersion || body.maxCredits !== config.credits[mode]) return json({error:'Tarif gambar berubah. Tutup dialog dan periksa biaya lagi.',code:'image_tariff_changed'},409);
  const commercial = config.creditSource === 'commercial';
  if (commercial && !await commercialImageCreditAvailable(env,user.id,config.credits[mode])) {
    return json({error:'Kredit akun tidak cukup untuk reservasi gambar.',code:'image_insufficient_credits'},402);
  }
  if (body.sourceJobId) {
    if (!uuid.test(body.sourceJobId)) return json({error:'Sumber gambar tidak valid.'},400);
    const parent = await findJob(env,body.sourceJobId,user.id);
    if (!parent || parent.status !== 'completed' || parent.expires_at <= nowSeconds()) return json({error:'Sumber gambar tidak ditemukan atau kedaluwarsa.'},404);
    const object = await env.IMAGE_FILES.get(parent.output_key);
    if (!object || parent.output_bytes > MAX_INPUT) return json({error:'Sumber tidak tersedia atau melebihi 5 MB.'},400);
    const original = new Uint8Array(await object.arrayBuffer());
    if (original.length > MAX_INPUT || !imageSignature(original,MIME[parent.output_format]))
      return json({error:'Sumber gambar rusak atau tidak didukung.'},400);
    source = {bytes:original,mime:MIME[parent.output_format]};
  }
  const id = crypto.randomUUID(), now = nowSeconds(), key = source ? `images/${user.id}/${id}/source` : null;
  const conversationId = requestedConversationId || crypto.randomUUID();
  let madeConversation = false;
  if (source) await env.IMAGE_FILES.put(key,source.bytes,{httpMetadata:{contentType:source.mime}});
  try {
    if (!requestedConversationId) {
      const title = prompt.replace(/\s+/g,' ').slice(0,72) || 'Gambar baru';
      await env.DB.prepare('INSERT INTO conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?)')
        .bind(conversationId,user.id,title,now,now).run();
      madeConversation = true;
    }
  } catch (error) {
    if (key) await env.IMAGE_FILES.delete(key);
    throw error;
  }
  const cleanupUnusedChat = async () => {
    if (madeConversation) await env.DB.prepare('DELETE FROM conversations WHERE id=? AND user_id=?').bind(conversationId,user.id).run();
  };
  let inserted;
  try {
    // Atomic admission + triggers: per-account/global daily caps and credit reservation.
    const day = new Date(now*1000).toISOString().slice(0,10), since = now-now%86400;
    const userLimit = positive(env.IMAGE_DAILY_LIMIT_USER)||3, globalLimit = positive(env.IMAGE_DAILY_LIMIT_GLOBAL)||20;
    const daily = config.creditSource === 'daily_budget';
    const countGate = `(SELECT COUNT(*) FROM image_jobs WHERE created_at>=? AND user_id=?) < ?
        AND (SELECT COUNT(*) FROM image_jobs WHERE created_at>=?) < ?`;
    const counts = [since,user.id,userLimit,since,globalLimit];
    const job = env.DB.prepare(`INSERT INTO image_jobs
      (id,user_id,request_id,request_hash,mode,prompt,model,output_format,size,status,source_key,source_mime,credits,tariff_version,created_at,updated_at,expires_at,conversation_id${commercial ? ',credit_source' : ''})
      SELECT ?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?,?,?${commercial ? ",'commercial'" : ''}
      WHERE ${daily ? 'changes()=1' : `${countGate}
        AND (SELECT admitted_count FROM image_pilot_meter WHERE singleton=1) < ?`}`)
      .bind(id,user.id,requestId,fingerprint,mode,prompt,env.OPENAI_IMAGE_MODEL,format,size,key,source?.mime || null,config.credits[mode],config.tariffVersion,now,now,now+RETENTION,conversationId,
        ...(daily ? [] : [...counts,config.pilotMaxAttempts]));
    if (!daily) inserted = await job.run();
    else {
      // One D1 transaction: budget hold, then the wallet grant the reserve trigger consumes, then the job.
      const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO daily_usage(day,subject,units,updated_at) SELECT ?,?,?,? WHERE ${countGate}
          ON CONFLICT(day,subject) DO UPDATE SET units=daily_usage.units+excluded.units, updated_at=excluded.updated_at
          WHERE daily_usage.units+excluded.units<=?`)
          .bind(day,DAILY_SUBJECT,config.credits[mode],now,...counts,dailyBudgetMicroUsd(env)),
        env.DB.prepare(`INSERT INTO image_credit_ledger(user_id,event,delta,reference,created_at)
          SELECT ?,'grant',?,?,? WHERE changes()=1`).bind(user.id,config.credits[mode],'daily:'+id,now),
        job,
      ]);
      inserted = results[2];
    }
  } catch (error) {
    const replay = await env.DB.prepare('SELECT * FROM image_jobs WHERE user_id=? AND request_id=?').bind(user.id,requestId).first();
    if (key && replay?.id !== id) await env.IMAGE_FILES.delete(key);
    if (replay?.id !== id) await cleanupUnusedChat();
    if (replay) return replay.request_hash === fingerprint ? json(publicJob(replay)) : json({error:'Request ID telah digunakan.'},409);
    if (String(error?.message).includes('image_insufficient_credits')) return json({error:'Kredit gambar tidak cukup. Isi kredit melalui pengelola BOR AI.',code:'image_insufficient_credits'},402);
    throw error;
  }
  if (!inserted.meta?.changes) {
    if (key) await env.IMAGE_FILES.delete(key);
    await cleanupUnusedChat();
    return json({error:'Batas harian gambar tercapai. Coba lagi besok.',code:'image_daily_limit'},429);
  }
  if (requestedConversationId) {
    // A chat can still be read even if reordering its navigation metadata fails.
    await env.DB.prepare('UPDATE conversations SET updated_at=? WHERE id=? AND user_id=?')
      .bind(now,requestedConversationId,user.id).run().catch(()=>{});
  }
  try { await env.IMAGE_QUEUE.send({id}); }
  catch {
    // Queue send errors may mean it was accepted; only fail if no consumer has claimed it.
    await failJob(env,id,'queue_unavailable',"'queued'");
  }
  const created = await findJob(env,id,user.id);
  if (created.status === 'failed' && key) { await env.IMAGE_FILES.delete(key); await env.DB.prepare('UPDATE image_jobs SET source_key=NULL WHERE id=?').bind(id).run(); }
  return json(publicJob(created),202);
}

async function boundedBytes(response, limit) {
  if (Number(response.headers.get('Content-Length')) > limit) throw new Error('provider_output_too_large');
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) { const {value,done} = await reader.read(); if (done) break; size += value.length;
      if (size > limit) throw new Error('provider_output_too_large'); chunks.push(value); }
  } finally { await reader.cancel().catch(()=>{}); }
  const bytes = new Uint8Array(size); let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  return bytes;
}

function imageUsage(usage) {
  const { input_tokens, output_tokens, total_tokens, input_tokens_details } = usage ?? {};
  const { image_tokens, text_tokens } = input_tokens_details ?? {};
  const counts = [input_tokens, output_tokens, total_tokens, image_tokens, text_tokens];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0) ||
      output_tokens === 0 || total_tokens !== input_tokens + output_tokens ||
      input_tokens !== image_tokens + text_tokens) {
    throw new Error(BILLING_UNVERIFIED);
  }
  return { input_tokens, output_tokens, total_tokens, input_tokens_details: { image_tokens, text_tokens } };
}

async function finishCommercialImage(env,row) {
  const record = JSON.parse(row.usage_json);
  const amount = measuredImageCost(imageUsage(record));
  const output = await env.IMAGE_FILES.get(row.output_key);
  if (!output || output.size !== row.output_bytes || amount !== record.chargedUnits) throw new Error(BILLING_UNVERIFIED);
  const meter = await getCommercialImageMeter(env,row);
  if (!await meter.settle(record.providerReceipt,amount)) throw new Error(BILLING_UNVERIFIED);
  const now = nowSeconds();
  const writes = await env.DB.batch([
    env.DB.prepare("UPDATE image_jobs SET status='completed',updated_at=? WHERE id=? AND status='processing' AND output_key=?")
      .bind(now,row.id,row.output_key),
    env.DB.prepare(`UPDATE image_pilot_meter SET unsettled_calls=0,updated_at=?
      WHERE singleton=1 AND provider_hold=0 AND unsettled_calls=1 AND EXISTS
       (SELECT 1 FROM image_jobs WHERE id=? AND status='completed')`).bind(now,row.id)
  ]);
  if (!writes.every(write=>write.success)) throw new Error(BILLING_UNVERIFIED);
}

export async function processImageJob(env,id) {
  if (!uuid.test(id || '')) return;
  // Never retry an already-started paid call. At-least-once queue delivery cannot double-charge.
  const row = await env.DB.prepare("UPDATE image_jobs SET status='processing', updated_at=? WHERE id=? AND status='queued' RETURNING *").bind(nowSeconds(),id).first();
  if (!row) {
    const staged = await env.DB.prepare("SELECT * FROM image_jobs WHERE id=? AND status='processing' AND output_key IS NOT NULL").bind(id).first();
    if (staged?.credit_source === 'commercial') await finishCommercialImage(env,staged);
    return;
  }
  let outputKey = null;
  let providerAttempted = false;
  let pilotClaimed = false;
  const commercial = row.credit_source === 'commercial';
  const daily = row.tariff_version === DAILY_TARIFF;
  let meter, providerReceipt;
  try {
    const config = imageConfig(env);
    if (!config.enabled || commercial !== (config.creditSource === 'commercial') || row.model !== env.OPENAI_IMAGE_MODEL || row.size !== '1024x1024' ||
        (commercial && (row.tariff_version !== config.tariffVersion || row.credits !== config.credits[row.mode]))) throw new Error('images_unavailable');
    if (daily !== (config.creditSource === 'daily_budget')) throw new Error('images_unavailable');
    if (!daily && await pilotBillingUnverified(env)) throw new Error('image_pilot_suspended');
    const options = {model:row.model,prompt:row.prompt,n:1,quality:'low',size:row.size,output_format:row.output_format,safety_identifier:await sha256Hex('bor-image:'+row.user_id)};
    let body, headers = {Authorization:'Bearer '+(commercial || daily ? env.BOR_IMAGE_OPENAI_API_KEY : env.OPENAI_API_KEY)};
    if (row.mode === 'edit') {
      const source = await env.IMAGE_FILES.get(row.source_key);
      if (!source) throw new Error('source_unavailable');
      body = new FormData();
      for (const [key,value] of Object.entries(options)) body.set(key,String(value));
      const original = new Uint8Array(await source.arrayBuffer());
      if (original.length > MAX_INPUT || !imageSignature(original,row.source_mime)) throw new Error('source_unavailable');
      body.set('image',new Blob([original],{type:row.source_mime}),'source.'+(row.source_mime.split('/')[1]));
    } else { body = JSON.stringify(options); headers['Content-Type']='application/json'; }
    const signal = AbortSignal.timeout(150_000);
    // Persist a global pending-provider-call marker BEFORE any network dispatch.
    // It survives Worker termination and account deletion. Only one call may be
    // unsettled at once; extra queue consumers cannot bypass this D1 guard.
    if (!daily) {
      const admitted = await env.DB.prepare(
        'UPDATE image_pilot_meter SET unsettled_calls=1,updated_at=? WHERE singleton=1 AND provider_hold=0 AND unsettled_calls=0'
      ).bind(nowSeconds()).run();
      if (admitted.meta?.changes!==1) throw new Error('image_pilot_suspended');
      pilotClaimed = true;
    }
    if (commercial) {
      meter = await getCommercialImageMeter(env,row);
      if (!await meter.claim()) throw new Error('image_insufficient_credits');
    }
    providerAttempted = true;
    const response = await (env.IMAGE_FETCHER || fetch)('https://api.openai.com/v1/images/'+(row.mode === 'edit' ? 'edits' : 'generations'),{method:'POST',headers,body,signal,redirect:'error'});
    providerReceipt = response.headers.get('x-request-id');
    if (!response.ok) throw new Error(response.status === 400 ? 'image_request_rejected' : response.status === 429 ? 'image_provider_limit' : 'image_provider_error');
    const result = JSON.parse(new TextDecoder().decode(await boundedBytes(response,18*1024*1024)));
    const base64 = result?.data?.[0]?.b64_json;
    if (typeof base64 !== 'string' || base64.length > MAX_OUTPUT*4/3+4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new Error('invalid_provider_output');
    const bytes = Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    if (bytes.length > MAX_OUTPUT || !imageSignature(bytes,MIME[row.output_format])) throw new Error('invalid_provider_output');
    // Image and text inputs have different rates. An incomplete receipt cannot settle the pilot.
    const usage = imageUsage(result.usage);
    if (commercial && (!/^req_[A-Za-z0-9_-]{1,120}$/.test(providerReceipt || '') || measuredImageCost(usage)>row.credits)) throw new Error(BILLING_UNVERIFIED);
    outputKey = `images/${row.user_id}/${row.id}/output.${row.output_format}`;
    await env.IMAGE_FILES.put(outputKey,bytes,{httpMetadata:{contentType:MIME[row.output_format]}});
    if (commercial) {
      const pending = await env.DB.prepare("UPDATE image_jobs SET output_key=?,output_bytes=?,usage_json=?,updated_at=? WHERE id=? AND status='processing' RETURNING *")
        .bind(outputKey,bytes.length,JSON.stringify({...usage,providerReceipt,chargedUnits:measuredImageCost(usage)}),nowSeconds(),id).first();
      if (!pending) throw new Error(BILLING_UNVERIFIED);
      await finishCommercialImage(env,pending);
      return;
    }
    const updated = await env.DB.prepare("UPDATE image_jobs SET status='completed', output_key=?, output_bytes=?, usage_json=?, updated_at=? WHERE id=? AND status='processing'")
      .bind(outputKey,bytes.length,JSON.stringify(usage),nowSeconds(),id).run();
    if (!updated.meta?.changes) {
      await env.IMAGE_FILES.delete(outputKey);
      throw new Error('image_completion_unverifiable');
    }
    if (pilotClaimed) await settlePilotCall(env);
    await saveImageToLibrary(env,row,bytes);
  } catch (error) {
    const persisted = await env.DB.prepare('SELECT status,output_key FROM image_jobs WHERE id=?').bind(id).first();
    if (persisted?.status === 'completed') return; // successful output exists; leftover unsettled marker safely pauses further calls
    if (commercial && persisted?.status === 'processing' && persisted.output_key) throw error; // Retry settlement only.
    const allowed = ['images_unavailable','image_pilot_suspended','image_insufficient_credits','source_unavailable','image_request_rejected','image_provider_limit','image_provider_error','invalid_provider_output','provider_output_too_large'];
    // Confirmed 400/429 rejections are not completed image generations; every
    // other post-dispatch failure is conservatively treated as billing-unknown.
    // Customer credit refund policy is unchanged; no automatic paid retry.
    const definitelyRejected = !commercial && ['image_request_rejected','image_provider_limit'].includes(error?.message);
    const code = providerAttempted && !definitelyRejected
      ? BILLING_UNVERIFIED
      : allowed.includes(error?.message) ? error.message : 'image_processing_failed';
    if (pilotClaimed) {
      // Independent of image_jobs: if the user deleted their account during
      // provider execution, an uncertain charge still freezes the whole pilot.
      if (!providerAttempted || definitelyRejected) await settlePilotCall(env);
      else await holdPilotBilling(env);
    }
    await failJob(env,id,code);
    if (outputKey) await env.IMAGE_FILES.delete(outputKey);
  } finally {
    if (row.source_key) {
      await env.IMAGE_FILES.delete(row.source_key);
      await env.DB.prepare('UPDATE image_jobs SET source_key=NULL WHERE id=?').bind(id).run();
    }
  }
}

// Keeps a copy of a finished image (and the photo it edited) in the owner's Library.
// A full quota or storage error never changes the image job.
export async function saveImageToLibrary(env,row,bytes) {
  if (env.BOR_LIBRARY_ENABLED !== 'true' || !env.BOR_LIBRARY_BUCKET) return;
  const library = createLibraryService({db:env.DB,bucket:env.BOR_LIBRARY_BUCKET});
  const name = 'gambar-' + String(row.id).slice(0,8);
  const save = async (file,data) => {
    try { await library.upload(row.user_id,file,data); }
    catch (error) { console.error('library_image_save_failed', error?.code || 'unknown'); }
  };
  await save(name + '.' + row.output_format, bytes);
  if (row.source_key) {
    const source = await env.IMAGE_FILES.get(row.source_key).catch(() => null);
    const ext = Object.keys(MIME).find(key => MIME[key] === row.source_mime) || 'img';
    if (source) await save(name + '-asli.' + ext, new Uint8Array(await source.arrayBuffer()));
  }
}

export async function consumeImageQueue(batch,env) {
  for (const message of batch.messages) {
    try { await processImageJob(env,message.body?.id); message.ack(); }
    catch { message.retry({delaySeconds:60}); } // storage/admission failures only; claimed jobs never call provider again
  }
}
export async function cleanupImageJobs(env) {
  // Pausing paid image generation must not pause retention or stale-job refunds.
  // Only skip cleanup when the database or private object-store binding is absent.
  if (!env.DB || !env.IMAGE_FILES) return;
  const now = nowSeconds();
  const rows = await env.DB.prepare("SELECT * FROM image_jobs WHERE (expires_at<=? AND status!='expired') OR (status IN ('queued','processing') AND updated_at<?) OR (status='failed' AND source_key IS NOT NULL) ORDER BY updated_at LIMIT 100").bind(now,now-900).all();
  for (const row of rows.results || []) {
    if (row.credit_source === 'commercial' && row.status === 'processing' && row.output_key && row.expires_at>now) {
      await finishCommercialImage(env,row).catch(()=>{});
      continue;
    }
    if (row.status === 'processing') await failJob(env,row.id,BILLING_UNVERIFIED);
    else if (row.status === 'queued') await failJob(env,row.id,'processing_interrupted');
    await env.IMAGE_FILES.delete([row.source_key,row.output_key].filter(Boolean));
    await env.DB.prepare('UPDATE image_jobs SET source_key=NULL WHERE id=?').bind(row.id).run();
    if (row.expires_at <= now) await env.DB.prepare("UPDATE image_jobs SET status='expired', prompt='', source_key=NULL, output_key=NULL, usage_json=NULL, updated_at=? WHERE id=?").bind(now,row.id).run();
  }
}
