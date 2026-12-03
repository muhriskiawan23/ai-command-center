// Opt-in quality profile for an explicitly approved isolated evaluation.
// Never select a provider, grant credits, change admission limits, or add calls.
export function answerDepth(message, preference) {
  const text = String(message || "");
  // Common short follow-up edits should override a saved detailed preference.
  if (/^(?:(?:tolong|coba|please)\s+)?(?:(?:buat(?:kan)?|bikin|jadikan|make it|keep it)\s+)?(?:lebih\s+(?:singkat|ringkas|pendek)|(?:singkat|ringkas|pendek)\s+(?:aja|saja|lagi)|(?:persingkat|ringkas)(?:\s+(?:lagi|jawabannya|jawabanmu|jawaban tadi|itu))?|shorter|more concise|summari[sz]e (?:it|that|the answer)|no explanation)(?=\s*[:,.!?]|\s*$)/iu.test(text.trim())) return "compact";
  if (/\b(?:jawab\s+(?:(?:(?:dengan|secara)\s+)?(?:singkat|ringkas)|(?:dengan\s+)?hanya\s+(?:angka|satu\s+kata)|(?:dengan\s+)?angka\s+saja|satu\s+kata)|answer\s+(?:with\s+)?only\s+(?:the\s+)?(?:number|a\s+single\s+word)|secara\s+singkat|keep it short|briefly|one sentence|satu kalimat|jawab\s+ya\s+atau\s+tidak)\b/i.test(text)) return "compact";
  if (/\b(?:mendalam|detail|lengkap|komprehensif|thorough|in.depth|step.by.step|detailed|comprehensive)\b/i.test(text)) return "detailed";
  if (preference === "short") return "compact";
  if (preference === "detailed" || text.length > 420 || (text.match(/\?/g) || []).length >= 2 ||
      (text.match(/^\s*(?:\d+[.)]|[-*])\s+\S/gm) || []).length >= 3) return "detailed";
  return "standard";
}

export function qualityOutputLimit(base, agentId, message, env = {}) {
  if (env.BOR_ANSWER_QUALITY_PROFILE !== "enhanced" || !["coordinator", "writer"].includes(agentId)) return base;
  const depth = answerDepth(message, env.BOR_CUSTOMIZATION?.length);
  if (depth !== "detailed") return base;
  // Preserve the adapter's existing ceiling. All metering uses the chosen limit.
  return Math.min(2200, Math.max(base, agentId === "writer" ? 2200 : 1800));
}

// Vision requests may have a short typed question but a dense attached problem.
// Use only the already-extracted observation; do not introduce a model call.
export function visualAnswerOutputLimit(base, agentId, message, observation, preference) {
  if (!["coordinator", "writer", "analyst"].includes(agentId) || typeof observation !== "string" || !observation.trim()) return base;
  if (answerDepth(message, preference) === "compact") return base;
  const source = observation.slice(0, 4500);
  const numericFields = source.match(/\d+(?:[.,]\d+)*/g) || [];
  const explicitProblem = /\b(?:soal|hitung|perhitungan|selesaikan|calculate|solve|compute|exercise|problem|equation|analisis|analy[sz]e)\b/i.test(String(message || ""));
  const denseProblem = numericFields.length >= 6 || (explicitProblem && numericFields.length >= 2);
  return denseProblem ? Math.min(2200, Math.max(base, 1800)) : base;
}


// Interactive final answers get room proportional to the request, never above
// the already validated provider ceiling. Internal agents keep their own caps.
export function adaptiveChatOutputLimit(base,message,preference,hasEvidence=false){
  const text=String(message||"").trim();
  const depth=answerDepth(text,preference);
  if(depth==="compact"||/^(?:hi|hey|hai|halo|hello|thanks|terima kasih|makasih|oke|ok|sip)[!.?\s]*$/i.test(text))return base;
  const substantial=/\b(?:jelaskan|uraikan|analisis|analisa|rancang|bandingkan|panduan|tutorial|essay|esai|laporan|artikel|cerita|proposal|kode|code|program|implementasi|explain|analy[sz]e|compare|guide|report|write|design)\b/i.test(text);
  if(depth==="detailed"||hasEvidence)return Math.min(2200,Math.max(base,2200));
  return Math.min(2200,Math.max(base,substantial?1800:1400));
}
