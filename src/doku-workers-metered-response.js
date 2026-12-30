// Accept only a trusted, non-streaming native Workers AI response from the call
// above. The model is bound by the server-selected binding argument; the
// provider-issued request ID and measured token usage must be present.
import {validateTextUsageUnits} from './provider-text-usage-units.js';
export async function readWorkersMeteredResponse(raw, model){
 if(!(raw instanceof Response)||!raw.ok||!raw.headers.get('content-type')?.includes('application/json'))throw Error('provider_reconciliation_required');
 const data=await raw.json();
 const result=data?.result&&data.success===true?data.result:data;
 const header=raw.headers.get('cf-ai-req-id');
 const id=result?.id??header;
 if(typeof id!=='string'||!/^[A-Za-z0-9_.:-]{1,255}$/.test(id)||
  (result?.model!==undefined&&result.model!==model)||
  !validateTextUsageUnits(result?.usage)||typeof result?.response!=='string'||!result.response.trim())throw Error('provider_reconciliation_required');
 return {...result,id,model};
}
