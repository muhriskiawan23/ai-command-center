export function createLibraryReader({db,enabled=false}={}){
 return async function read(account,{search='',limit=30,offset=0}={}){
  if(enabled!==true||!db)throw Error('library disabled');
  if(typeof account!=='string'||!/^\d{6,255}$/.test(account)||typeof search!=='string'||search.length>255||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>100000)throw Error('invalid library query');
  const usage=await db.prepare(`SELECT q.quota_bytes AS quotaBytes,
  COALESCE(SUM(o.size_bytes),0) AS usedBytes,
  COALESCE(SUM(CASE WHEN o.state='ready' THEN o.size_bytes ELSE 0 END),0) AS readyBytes
  FROM library_account_quota q LEFT JOIN library_object o ON o.account_id=q.account_id
  WHERE q.account_id=? GROUP BY q.account_id,q.quota_bytes`).bind(account).first();
  if(!usage||![100000000,2000000000,5000000000].includes(usage.quotaBytes)||![usage.usedBytes,usage.readyBytes].every(v=>Number.isSafeInteger(v)&&v>=0)||usage.readyBytes>usage.usedBytes)throw Error('library quota unavailable');
  const result=await db.prepare(`SELECT file_id AS fileId,display_name AS displayName,size_bytes AS sizeBytes,created_at_ms AS createdAtMs
  FROM library_object WHERE account_id=? AND state='ready' AND instr(lower(display_name),lower(?))>0
  ORDER BY created_at_ms DESC,file_id DESC LIMIT ? OFFSET ?`).bind(account,search,limit+1,offset).all();
  if(result.success!==true||!Array.isArray(result.results)||result.results.length>limit+1)throw Error('library listing unavailable');
  return {quotaBytes:usage.quotaBytes,usedBytes:usage.usedBytes,readyBytes:usage.readyBytes,pendingBytes:usage.usedBytes-usage.readyBytes,availableBytes:Math.max(0,usage.quotaBytes-usage.usedBytes),overQuota:usage.usedBytes>usage.quotaBytes,files:result.results.slice(0,limit),nextOffset:result.results.length>limit?offset+limit:null};
 };
}
