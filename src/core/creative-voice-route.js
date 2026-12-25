import { json } from '../http.js';
import { getDanaCommercialAccountContext } from '../dana-commercial-notify-runtime.js';
import { createVoiceMeter, voiceFeatures } from './creative-voice-meter.js';
import { speechEvents, synthesizeSpeech } from './openai-speech.js';
import { pcmToWav, transcribeSpeech, validateWav } from './openai-transcribe.js';

const maxWavBytes = 44 + 24000 * 2 * 60;
const endpoint = '/api/voice/creative/';
const wavHeaders = {
  'Content-Type': 'audio/wav',
  'Content-Disposition': 'attachment; filename="bor-ai-voice.wav"',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-BOR-AI-Generated': 'true',
};

async function readWav(request, readRequestBytesWithinLimit) {
  if (!/^audio\/wav(?:;|$)/i.test(request.headers.get('Content-Type') ?? '')) return null;
  if (!request.body || Number(request.headers.get('Content-Length')) > maxWavBytes) return null;
  try {
    const result = await readRequestBytesWithinLimit(request, maxWavBytes);
    if (result.tooLarge) return null;
    validateWav(result.bytes);
    return result.bytes;
  } catch {
    return null;
  }
}

export async function handleCreativeVoice(request, env, {getSession, sameOrigin, readJsonRequest, readRequestBytesWithinLimit}) {
  const kind = new URL(request.url).pathname.slice(endpoint.length);
  if (!['status', 'speech', 'transcribe'].includes(kind)) return json({error:'voice_not_found'},404);
  const expected = kind === 'status' ? 'GET' : 'POST';
  if (request.method !== expected) return json({error:'voice_method_not_allowed'},405,{Allow:expected});
  if (expected === 'POST' && !sameOrigin(request)) return json({error:'voice_origin_invalid'},403);

  try {
    const user = await getSession(request, env);
    if (!user) return json({error:'voice_auth_required'},401);
    const features = voiceFeatures(env);
    if (kind === 'status') {
      // A configured flag is not proof of a usable commercial ledger.
      // This checks only identity and merchant configuration; never dispatches
      // a provider request or exposes a secret, credit balance or DB metadata.
      if ((features.speech || features.transcribe) && env.DANA_COMMERCIAL_MODE === 'production-authorized-v1') {
        try { await getDanaCommercialAccountContext(env); }
        catch { return json({speech:false,transcribe:false}); }
        if ((await getSession(request,env))?.id !== user.id) return json({error:'voice_auth_required'},401);
      }
      return json(features);
    }
    if (!features[kind] || !env.CHAT_LIMITER?.limit) return json({error:'voice_unavailable'},503);
    const quota = await env.CHAT_LIMITER.limit({key:'creative-voice:'+user.id});
    if (!quota?.success) return json({error:'voice_rate_limit'},429,{'Retry-After':'60'});
    if ((await getSession(request,env))?.id !== user.id) return json({error:'voice_auth_required'},401);

    let input;
    if (kind === 'speech') {
      const parsed = await readJsonRequest(request, 4096);
      if (parsed.error) return parsed.error;
      const { text, voice } = parsed.body ?? {};
      try { speechEvents(text, voice); }
      catch { return json({error:'voice_input_invalid'},400); }
      input = {text, voice};
    } else {
      const wav = await readWav(request, readRequestBytesWithinLimit);
      if (!wav) return json({error:'voice_wav_invalid'},400);
      input = {wav};
    }

    if ((await getSession(request,env))?.id !== user.id) return json({error:'voice_auth_required'},401);
    const meter = await createVoiceMeter(env, user.id, kind, request.headers.get('X-BOR-Voice-Request'));
    if (!meter) return json({error:'voice_request_invalid'},400);
    let claimed = false, sessionLost = false;
    const currentOwner = async () => {
      if ((await getSession(request,env))?.id === user.id) return true;
      sessionLost = true;
      return false;
    };
    const claimDispatch = async evidence => {
      if (!await currentOwner()) return false;
      claimed = await meter.claim(evidence);
      if (!claimed) return false;
      // The durable hold may await D1. Never dispatch paid inference after
      // session revocation during that interval. Preserve the existing hold
      // for reconciliation rather than deleting or pretending it was settled.
      return await currentOwner();
    };
    const options = {...input, operationId:meter.operationId, claimDispatch};
    let result;
    try {
      result = kind === 'speech' ? await synthesizeSpeech(env, options) : await transcribeSpeech(env, options);
    } catch (error) {
      if (sessionLost && !claimed) return json({error:'voice_auth_required'},401);
      return !claimed && error?.message === 'voice_dispatch_denied'
        ? json({error:'voice_credit_or_pilot_limit'},409)
        : json({error:'voice_reconciliation_required'},503);
    }
    if (!await meter.settle(result.responseId, result.usage)) return json({error:'voice_reconciliation_required'},503);
    if ((await getSession(request,env))?.id !== user.id) return json({error:'voice_auth_required'},401);
    if (kind === 'transcribe') return json({text:result.text});
    return new Response(pcmToWav(result.pcm), {headers:wavHeaders});
  } catch {
    return json({error:'voice_unavailable'},503);
  }
}
