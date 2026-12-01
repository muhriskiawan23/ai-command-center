// Explicit, authenticated, bounded numerical tool. No arbitrary Python execution.
const encoder = new TextEncoder();
const MAX_SOURCE = 4096, MAX_RESULT = 65536;
const numeric = /^-?[0-9]{1,37}(?:\/[1-9][0-9]{0,36})?$/;
export function parsePythonCommand(message) {
  const m = /^\/python(?:\s|$)/i.exec(String(message || ""));
  return m ? { source: message.slice(m[0].length).trim() } : null;
}
export function pythonAvailable(env) {
  return env.BOR_RESTRICTED_PYTHON_ENABLED === "true" &&
    Boolean(env.DB?.prepare && env.CHAT_LIMITER?.limit &&
      typeof env.PYTHON_ANALYSIS?.analyze_numeric === "function");
}
export function validPythonSource(source) {
  return typeof source === "string" && source.length > 0 && encoder.encode(source).length <= MAX_SOURCE;
}
export async function runRestrictedPython(env, source) {
  if (!pythonAvailable(env) || !validPythonSource(source)) return { ok: false, reason: "unavailable" };
  let timer;
  try {
    const raw = await Promise.race([
      env.PYTHON_ANALYSIS.analyze_numeric(JSON.stringify({source})),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 5000); })
    ]);
    if (typeof raw !== "string" || encoder.encode(raw).length > MAX_RESULT) return { ok: false, reason: "unavailable" };
    const data = JSON.parse(raw);
    if (data?.status === 422 && data?.result?.error === "unsupported_or_out_of_bounds")
      return { ok: false, reason: "unsupported" };
    const outputs = data?.result?.outputs;
    const isNumber = value => typeof value === "string" && numeric.test(value);
    if (data?.status !== 200 || data?.result?.mode !== "restricted-numeric-python" ||
        !Array.isArray(outputs) || outputs.length > 16 ||
        !outputs.every(value => isNumber(value) ||
          Array.isArray(value) && value.length <= 64 && value.every(isNumber)))
      return { ok: false, reason: "unavailable" };
    return { ok: true, outputs };
  } catch {
    return { ok: false, reason: "unavailable" };
  } finally { clearTimeout(timer); }
}
