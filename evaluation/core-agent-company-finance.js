// Opt-in co-located disposable Agent + company finance fixture ONLY.
// A real provider/production database must never be passed to this helper.
// Core provider counters and company holds are separate constraints, not two expenses.
export function createAgentCompanyFinance(db,config){
 if(config===null||config===undefined)return null;
 if(config?.rehearsal!==true||typeof config.termId!=='string'||!/^[A-Za-z0-9:_-]{1,128}$/.test(config.termId))throw Error('agent_company_finance_config');
 const term=config.termId,provider='openai-responses';
 const fence=(sql,...args)=>db.prepare("SELECT json(CASE WHEN EXISTS ("+sql+") THEN 'null' ELSE 'agent company funding unavailable' END)").bind(...args);
 const identity=()=>fence("SELECT 1 FROM company_finance_attestation WHERE id=1 AND service='bor-company-finance-synthetic' AND schema_version=1 AND EXISTS(SELECT 1 FROM company_agent_bridge_fixture WHERE id=1)");
 const hold=(op,user,amount,rate)=>fence('SELECT 1 FROM company_credit_holds h JOIN company_credit_terms t ON t.term_id=h.term_id WHERE h.job_id=? AND h.user_id=? AND h.term_id=? AND h.max_units=? AND h.provider=? AND h.rate_version=? AND t.user_id=h.user_id',op,user,term,amount,provider,rate);
 const noReceipt=op=>fence('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM company_expense_receipts WHERE job_id=?)',op);
 const solvent=()=>fence('SELECT 1 FROM company_funding_exposure_fixture WHERE overrun_micro_usd=0');
 const active=(op,user,amount,rate)=>[identity(),hold(op,user,amount,rate),noReceipt(op),solvent()];
 return Object.freeze({
  reserve(op,user,amount,rate,now){return [identity(),solvent(),db.prepare('INSERT INTO company_credit_holds VALUES(?,?,?,?,?,?,?)').bind(op,term,user,now,amount,provider,rate),...active(op,user,amount,rate)];},
  active,
  settle(op,user,amount,rate,now,actual,receipt){return {
   writes:()=>[db.prepare('INSERT INTO company_expense_receipts SELECT ?,?,?,t.sku,?,?,?,? FROM company_credit_terms t WHERE t.term_id=? AND t.user_id=?').bind(provider,receipt,op,rate,now,actual,actual,term,user)],
   after:()=>[identity(),hold(op,user,amount,rate),fence('SELECT 1 FROM company_expense_receipts r JOIN company_credit_terms t ON t.term_id=? WHERE r.job_id=? AND r.provider=? AND r.receipt_id=? AND r.bucket=t.sku AND r.rate_version=? AND r.incurred_ms=? AND r.cost_micro_usd=? AND r.debit_microcredits=?',term,op,provider,receipt,rate,now,actual,actual),solvent()]
  };},
  // Only the existing pre-start cancellation proof can release a company hold.
  // A zero-cost synthetic cancellation receipt is not a provider invoice.
  cancellation(op,user,now){return [identity(),
   fence('SELECT 1 FROM company_credit_holds h JOIN core_task_budget_reservations c ON c.operation_key=h.job_id WHERE h.job_id=? AND h.user_id=? AND h.term_id=? AND h.provider=? AND h.rate_version=c.rate_version AND h.max_units=c.reserved_micro_usd AND h.held_ms<=?',op,user,term,provider,now),
   db.prepare("INSERT INTO company_expense_receipts SELECT ?,?,h.job_id,t.sku,h.rate_version,?,0,0 FROM company_credit_holds h JOIN company_credit_terms t ON t.term_id=h.term_id JOIN core_task_budget_cancellation_releases c ON c.operation_key=h.job_id WHERE h.job_id=? AND NOT EXISTS(SELECT 1 FROM company_expense_receipts r WHERE r.job_id=h.job_id)").bind(provider,'cancel:'+op,now,op),
   fence('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM core_task_budget_cancellation_releases WHERE operation_key=?) OR EXISTS(SELECT 1 FROM company_expense_receipts r JOIN company_credit_holds h ON h.job_id=r.job_id JOIN company_credit_terms t ON t.term_id=h.term_id WHERE r.job_id=? AND r.provider=? AND r.receipt_id=? AND r.rate_version=h.rate_version AND r.bucket=t.sku AND r.cost_micro_usd=0 AND r.debit_microcredits=0 AND r.incurred_ms>=h.held_ms)',op,op,provider,'cancel:'+op)
  ];}
 });
}
