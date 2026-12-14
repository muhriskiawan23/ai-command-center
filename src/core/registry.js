// BOR-005 metadata-only registry. No dispatch, grant, or provider calls.
// A registry entry is not evidence that its tool is enabled or authorized.
import { defineCoreCapability } from "./contracts.js";

export function createCoreRegistry(descriptors = []) {
  if (!Array.isArray(descriptors) || descriptors.length > 256)
    throw new TypeError("invalid_registry_descriptors");
  const byKey = new Map();
  for (const input of descriptors) {
    const descriptor = defineCoreCapability(input);
    if (byKey.has(descriptor.key)) throw new TypeError("duplicate_capability_key");
    byKey.set(descriptor.key, descriptor);
  }
  const all = Object.freeze([...byKey.values()].sort((a,b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return Object.freeze({
    get(key) {
      return typeof key === "string" ? byKey.get(key) ?? null : null;
    },
    list() { return all; }
  });
}
