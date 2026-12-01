import {parseUsdMicro} from "./credit-metering.js";
import {consumeUsage} from "./daily-limits.js";
const buckets=["guest","user","other"];
const configPrefix={workers:"BOR_WORKERS_TEXT_POOL_",luna:"BOR_LUNA_TEXT_POOL_"};

// Explicit, server-assigned partitions of an existing total. Never increase
// the provider budget or infer paid entitlements. All monetary values use
// integer micro-USD. No borrowing between partitions in this pilot.
export function providerPoolPlan(env,provider,total){
  if(!Object.hasOwn(configPrefix,provider)||!Number.isSafeInteger(total)||total<0)return null;
  try{
    const values=buckets.map(b=>parseUsdMicro(env[configPrefix[provider]+b.toUpperCase()]));
    if(values.reduce((s,v)=>s+v,0n)>BigInt(total))return null;
    return Object.fromEntries(buckets.map((b,i)=>[b,Number(values[i])]));
  }catch{return null;}
}

export async function reserveProviderBudget(env,day,provider,counter,units,total,bucket="other"){
  if(env.BOR_TEXT_PROVIDER_POOLS_ENABLED!=="true")return consumeUsage(env,day,counter,units,total);
  const plan=providerPoolPlan(env,provider,total);
  if(!plan||!buckets.includes(bucket)||!Number.isSafeInteger(units)||units<1)throw Error("provider_pool_unavailable");
  const pool=counter+":pool:"+bucket;
  const cap=plan[bucket];
  if(units>cap||units>total)return null;
  // A single SQL statement either increments both the original provider
  // ceiling and its partition or neither. Existing global spend is retained.
  const r=await env.DB.prepare(`WITH requested(subject,units,cap) AS
      (VALUES (?,?,?),(?,?,?)),
      blocked AS (
        SELECT 1 FROM requested r LEFT JOIN daily_usage d
        ON d.day=? AND d.subject=r.subject
        WHERE COALESCE(d.units,0)+r.units>r.cap
      )
      INSERT INTO daily_usage(day,subject,units,updated_at)
      SELECT ?,subject,units,? FROM requested
      WHERE NOT EXISTS(SELECT 1 FROM blocked)
      ON CONFLICT(day,subject) DO UPDATE SET
        units=daily_usage.units+excluded.units,updated_at=excluded.updated_at
      RETURNING subject,units`).bind(counter,units,total,pool,units,cap,day,day,Math.floor(Date.now()/1000)).all();
  if(!Array.isArray(r?.results))throw Error("provider_pool_unavailable");
  if(r.results.length===0)return null;
  if(r.results.length!==2||!r.results.some(row=>row.subject===pool))throw Error("provider_pool_unavailable");
  const global=r.results.find(row=>row.subject===counter);
  if(!global||!Number.isSafeInteger(Number(global.units)))throw Error("provider_pool_unavailable");
  return Number(global.units);
}
