// Pure receipt validation and pricing for Creative AI. No I/O or ledger mutation.
// Preserve the existing pilot tariff; invalid or unrepresentable usage is unpriced.
const count = n => Number.isSafeInteger(n) && n >= 0;
const safeCost = n => n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;

export function measuredVoiceCost(kind, usage) {
  if (kind === 'speech') {
    const {input_tokens: inputTotal, output_tokens: outputTotal, total_tokens: total,
      input_token_details: i, output_token_details: o} = usage ?? {};
    const input = i?.text_tokens, cached = i?.cached_tokens;
    const audio = o?.audio_tokens, text = o?.text_tokens;
    if (![inputTotal, outputTotal, total, input, cached, audio, text].every(count) ||
        inputTotal !== input || cached > input || audio === 0 || outputTotal > 2048 ||
        BigInt(outputTotal) !== BigInt(audio) + BigInt(text) ||
        BigInt(total) !== BigInt(inputTotal) + BigInt(outputTotal)) return null;
    return safeCost((60n * BigInt(input - cached) + 6n * BigInt(cached) +
      2000n * BigInt(audio) + 240n * BigInt(text) + 99n) / 100n);
  }
  if (kind !== 'transcribe' || usage?.type !== 'duration' ||
      !Number.isFinite(usage.seconds) || usage.seconds <= 0 || usage.seconds > 60) return null;
  return Math.ceil(usage.seconds * 75);
}

export function measuredImageCost(usage) {
  const {input_tokens: input, output_tokens: output, total_tokens: total,
    input_tokens_details: d} = usage ?? {};
  const text = d?.text_tokens, image = d?.image_tokens;
  if (![input, output, total, text, image].every(count) || output === 0 ||
      BigInt(input) !== BigInt(text) + BigInt(image) ||
      BigInt(total) !== BigInt(input) + BigInt(output)) throw Error('creative_usage_unpriced');
  const cost = safeCost(5n * BigInt(text) + 8n * BigInt(image) + 30n * BigInt(output));
  if (cost === null) throw Error('creative_usage_unpriced');
  return cost;
}
