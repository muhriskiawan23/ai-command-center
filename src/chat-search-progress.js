const encoder = new TextEncoder();
const ACTIVITY_TOOLS = new Set(["read_links","web_search","image_vision","github","answer_review","calculator","equivalent_unit_calculator","compose"]);
const ACTIVITY_STATES = new Set(["running","completed","partial","unavailable"]);
const ACTIVITY_PROVIDERS = new Set(["OpenAI","Google","Tavily","Brave","Exa"]);
export function publicActivity(tool, status, provider) {
  if (!ACTIVITY_TOOLS.has(tool) || !ACTIVITY_STATES.has(status)) return null;
  return { type: "activity", tool, status, ...(tool === "web_search" && ACTIVITY_PROVIDERS.has(provider) ? { provider } : {}) };
}

// Opt-in transport. Clients that expect JSON keep the existing HTTP status and body.
export function streamChatSearch(request, handle) {
  const disconnected = new AbortController();
  const signal = AbortSignal.any([request.signal, disconnected.signal]);
  let heartbeat;
  const stopHeartbeat=()=>{if(heartbeat!==undefined)clearInterval(heartbeat);heartbeat=undefined;};
  const body = new ReadableStream({
    start(controller) {
      const send = event => {
        if (signal.aborted) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(event) + "\n")); }
        catch { disconnected.abort();stopHeartbeat(); }
      };
      // A lightweight idle heartbeat keeps the transport active while the
      // model is producing or the final response is being persisted.
      heartbeat=setInterval(()=>send({type:"heartbeat"}),10000);
      signal.addEventListener("abort",stopHeartbeat,{once:true});
      (async () => {
        try {
          const response = await handle(new Request(request, { signal }), provider => send({ type: "searching", provider }), (tool, status, provider) => { const event = publicActivity(tool, status, provider); if (event) send(event); }, event => { if(event?.type==="draft_reset")send({type:"draft_reset"}); else if(event?.type==="draft_delta"&&typeof event.text==="string"&&event.text.length<=160000)send({type:"draft_delta",text:event.text}); });
          send({ type: "result", status: response.status, data: await response.json() });
        } catch {
          send({ type: "result", status: 503, data: { error: "Chat belum dapat diproses." } });
        } finally {
          stopHeartbeat();signal.removeEventListener("abort",stopHeartbeat);
          if (!disconnected.signal.aborted) {try{controller.close();}catch{}}
        }
      })();
    },
    cancel() { stopHeartbeat();disconnected.abort(); }
  });
  return new Response(body, { headers: {
    "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform",
    "X-Content-Type-Options": "nosniff"
  } });
}
