// BOR-006: metadata-only bridge for already validated citation sources.
// No provider calls, URLs, snippets, HTML, or claims are copied. Existing
// source validators and citation rendering remain authoritative.
const PROVIDERS = new Set(['exa','tavily','brave','openai','google']);
export function createSearchEvidence({provider, sources, partial = false, failed = false} = {}) {
  if (!PROVIDERS.has(provider) || !Array.isArray(sources) || sources.length > 128 ||
      typeof partial !== 'boolean' || typeof failed !== 'boolean') throw new TypeError('invalid_search_evidence');
  // Google grounding has a separate block/attribution contract. Do not flatten.
  if (provider === 'google') throw new TypeError('native_grounding_required');
  const seen = new Set();
  const refs = [];
  for (const source of sources) {
    if (!source || !Number.isSafeInteger(source.sourceId) || source.sourceId < 1 ||
        typeof source.ok !== 'boolean' || seen.has(source.sourceId)) throw new TypeError('invalid_source_identity');
    seen.add(source.sourceId);
    if (!source.ok) continue;
    const coverage = source.pageRead === true ? 'page_read' : source.providerExcerpt === true ? 'provider_excerpt' : 'citation_only';
    refs.push(Object.freeze({sourceId:source.sourceId,coverage,truncated:source.pageTruncated === true}));
  }
  if (failed && refs.length) throw new TypeError('conflicting_search_status');
  return Object.freeze({version:1,provider,status:refs.length === 0 ? 'unavailable' : partial ? 'partial' : 'sources_available',
    sources:Object.freeze(refs),excludedCount:sources.length-refs.length});
}
