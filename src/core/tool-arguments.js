// Narrow V1 decoder for tool schemas containing required string fields only.
// Not a general JSON Schema validator or an authorization check.
export function parseExactStringToolArguments(raw, schema) {
  if (schema?.type !== 'object' || schema.additionalProperties !== false ||
      !schema.properties || !Array.isArray(schema.required)) return null;
  const names = Object.keys(schema.properties);
  if (names.length > 16 || schema.required.length !== names.length ||
      new Set(schema.required).size !== names.length ||
      !names.every(name => schema.required.includes(name) && schema.properties[name]?.type === 'string')) return null;
  try {
    if (typeof raw === 'string') {
      if (raw.length > 4000) return null;
      raw = JSON.parse(raw);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) return null;
    const keys = Reflect.ownKeys(raw);
    if (keys.length !== names.length || !keys.every(key => typeof key === 'string' && names.includes(key))) return null;
    const entries = [];
    for (const name of names) {
      const field = Object.getOwnPropertyDescriptor(raw, name);
      if (!field || !field.enumerable || !Object.hasOwn(field, 'value') ||
          typeof field.value !== 'string' || !field.value.trim() || field.value.length > 4000) return null;
      entries.push([name, field.value]);
    }
    const result = Object.fromEntries(entries);
    if (JSON.stringify(result).length > 4000) return null;
    return Object.freeze(result);
  } catch { return null; }
}
