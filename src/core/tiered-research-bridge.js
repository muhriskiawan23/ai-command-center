// Runtime bridge shared by legacy and tiered research paths. The caller supplies
// already validated source metadata from buildResearchContext, never raw hits.
// Native OpenAI/Google grounding, quotas, citation URLs and rendering stay separate.
import {createSearchEvidence} from './search-evidence.js';
const providers = new Set(['exa','tavily','brave']);
export function summarizeResearchEvidence(search, rendered) {
  if (!search || search.configured !== true || search.reason || !providers.has(search.provider))
    return Object.freeze({available:false,count:0,evidence:null});
  if (!rendered || !Array.isArray(rendered.sources)) throw new TypeError('invalid_research_context');
  const evidence = createSearchEvidence({provider:search.provider,sources:rendered.sources});
  const count = evidence.sources.length;
  return Object.freeze({available:count>0,count,evidence});
}
// Compatibility for prior callers; one evidence contract, not two adapters.
export const summarizeTieredResearch = summarizeResearchEvidence;
