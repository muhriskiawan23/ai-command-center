// Bound the full serialized tool message, including JSON escaping and UTF-8.
// Keep the existing per-action reservation in sync with this limit.
// Two results must fit within the existing 80,000-byte input ceiling,
// leaving room for the schema, message history and 8,192-byte overhead.
export const GITHUB_TOOL_RESULT_MAX_BYTES = 32_000;
const encoder = new TextEncoder();
const bytes = value => encoder.encode(JSON.stringify(value)).length;

export function boundedGitHubToolMessage(call, result) {
  const id = typeof call?.id === "string" ? call.id.slice(0, 128) : "";
  const name = typeof call?.name === "string" ? call.name.slice(0, 128) : "";
  const wrap = value => ({
    role: "tool", tool_call_id: id, name,
    content: JSON.stringify({ untrusted_plugin_result: true, tool: name, result: value })
  });
  try {
    const message = wrap(result);
    if (bytes(message) <= GITHUB_TOOL_RESULT_MAX_BYTES) return message;
    // Preserve the repository/path metadata and an honest truncation flag for files.
    if (result && typeof result.content === "string" &&
        typeof result.repository === "string" && typeof result.path === "string") {
      const chars = Array.from(result.content.slice(0, GITHUB_TOOL_RESULT_MAX_BYTES));
      let low = 0, high = chars.length;
      const partial = length => wrap({
        repository: result.repository.slice(0, 201), path: result.path.slice(0, 500),
        content: chars.slice(0, length).join(""), truncated: true
      });
      let best = partial(0);
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const candidate = partial(mid);
        if (bytes(candidate) <= GITHUB_TOOL_RESULT_MAX_BYTES) { best = candidate; low = mid + 1; }
        else high = mid - 1;
      }
      if (bytes(best) <= GITHUB_TOOL_RESULT_MAX_BYTES) return best;
    }
  } catch { /* malformed provider result must never escape as model input */ }
  return wrap({ error: "Plugin result exceeded the safe input limit or could not be serialized. No full result is available.", truncated: true });
}

export function githubToolFollowupFitsReservation(messages, definitions, inputByteCeiling) {
  if (!Number.isSafeInteger(inputByteCeiling) || inputByteCeiling < 1 ||
      !Array.isArray(messages) || !Array.isArray(definitions)) return false;
  try {
    return bytes(messages) + bytes(definitions) <= inputByteCeiling;
  } catch { return false; }
}

export const GITHUB_TOOL_EXECUTION_LIMIT = 2;

// The last permitted read must be followed by answer-only inference.
export function githubFollowupDefinitions(definitions, executed) {
  if (!Array.isArray(definitions) || !Number.isSafeInteger(executed) ||
      executed < 0 || executed >= GITHUB_TOOL_EXECUTION_LIMIT) return [];
  return definitions;
}

export function githubToolLimitResponse(language) {
  return { response: language === "id"
    ? "Batas penggunaan tool GitHub untuk giliran ini telah tercapai. Permintaan belum dapat diselesaikan sepenuhnya. Silakan persempit permintaan."
    : "The GitHub tool limit for this turn has been reached. The request could not be completed in full. Please narrow your request." };
}
