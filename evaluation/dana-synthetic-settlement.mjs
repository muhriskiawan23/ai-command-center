// In-memory evaluation only; no production D1, provider fetch or entitlement writes.
import {DatabaseSync} from 'node:sqlite';
import {verifyDanaNotify} from '../src/dana-snap-signature.js';
import {buildDanaOrder,screenDanaQuery} from '../src/dana-payment-contracts.js';
const requireValue=ok=>{if(!ok)throw new Error('Invalid synthetic settlement input');};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(x);
const denied=()=>Object.freeze({result:'unverified',authorization:'not_granted',synthetic:true});
export function createDanaSettlementProof({providerKey,merchantId,clientId,nowMs}){
 requireValue(id(merchantId)&&id(clientId)&&Number.isSafeInteger(nowMs));
 const db=new DatabaseSync(':memory:');
 db.exec("PRAGMA foreign_keys=ON;");
 db.exec(
  "CREATE TABLE invoices(id TEXT PRIMARY KEY, owner TEXT NOT NULL, plan TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), credits INTEGER NOT NULL CHECK(credits>0));"+
  "CREATE TABLE attempts(id TEXT PRIMARY KEY, invoice TEXT NOT NULL REFERENCES invoices(id), merchant TEXT NOT NULL, reference TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(merchant,reference));"+
  "CREATE TABLE receipts(attempt TEXT PRIMARY KEY REFERENCES attempts(id), invoice TEXT NOT NULL REFERENCES invoices(id), outcome TEXT NOT NULL CHECK(outcome IN ('granted','held_duplicate_payment')));"+
  "CREATE TABLE synthetic_grants(invoice TEXT PRIMARY KEY REFERENCES invoices(id), attempt TEXT UNIQUE NOT NULL REFERENCES attempts(id), owner TEXT NOT NULL, plan TEXT NOT NULL, credits INTEGER NOT NULL);"
 );
 function registerInvoice({invoiceId,owner,plan,amountIdr,credits}){
  requireValue(id(invoiceId)&&id(owner)&&id(plan)&&Number.isSafeInteger(amountIdr)&&amountIdr>0&&Number.isSafeInteger(credits)&&credits>0);
  db.prepare('INSERT INTO invoices VALUES(?,?,?,?,?)').run(invoiceId,owner,plan,amountIdr,credits);
 }
 function registerAttempt(invoiceId,order){
  const i=db.prepare('SELECT * FROM invoices WHERE id=?').get(invoiceId);
  requireValue(i&&order.merchantId===merchantId&&order.clientId===clientId&&order.amountIdr===i.amount&&id(order.providerReference));
  // Snapshot server-owned attempt. Never use the callback to select the owner or credit grant.
  const snapshot=structuredClone(order);
  buildDanaOrder(snapshot,nowMs);
  db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?)').run(snapshot.orderId,invoiceId,merchantId,snapshot.providerReference,JSON.stringify(snapshot));
 }
 async function reconcile({request,queryResponse,simulateFailure=false}){
  // Query responses in this harness are synthetic fixtures, NOT trusted network evidence.
  let query;
  try{query=structuredClone(queryResponse);}catch{return denied();}
  const notify=await verifyDanaNotify({request,providerKey,partnerId:clientId,merchantId,nowMs});
  if(!notify.authenticated||notify.status!=='00')return denied();
  const a=db.prepare('SELECT * FROM attempts WHERE id=?').get(notify.orderId);
  if(!a)return denied();
  const order=JSON.parse(a.body);
  if(notify.providerReference!==order.providerReference||notify.amount!==String(order.amountIdr)+'.00'||notify.currency!=='IDR')return denied();
  const match=screenDanaQuery(order,query);
  if(!match.matched||match.status!=='paid_candidate')return denied();
  // Late/ambiguous paid timestamp needs human review, never automatic grant.
  const paidTime=query.paidTime;
  if(typeof paidTime!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/.test(paidTime))return denied();
  const paidAt=Date.parse(paidTime);
  if(!Number.isFinite(paidAt)||new Date(paidAt+25200000).toISOString().slice(0,19)!==paidTime.slice(0,19)||paidAt>order.expiresAtMs||paidAt>nowMs)return denied();
  db.exec('BEGIN IMMEDIATE');
  try{
   const existing=db.prepare('SELECT outcome FROM receipts WHERE attempt=?').get(a.id);
   if(existing){db.exec('COMMIT');return Object.freeze({result:existing.outcome,duplicate:true,authorization:'not_granted',synthetic:true});}
   const invoice=db.prepare('SELECT * FROM invoices WHERE id=?').get(a.invoice);
   const other=db.prepare('SELECT attempt FROM synthetic_grants WHERE invoice=?').get(a.invoice);
   const outcome=other?'held_duplicate_payment':'granted';
   db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(a.id,a.invoice,outcome);
   if(simulateFailure)throw new Error('Synthetic rollback injection');
   if(!other)db.prepare('INSERT INTO synthetic_grants VALUES(?,?,?,?,?)').run(a.invoice,a.id,invoice.owner,invoice.plan,invoice.credits);
   db.exec('COMMIT');
   return Object.freeze({result:outcome,duplicate:false,authorization:'not_granted',synthetic:true});
  }catch(e){db.exec('ROLLBACK');throw e;}
 }
 function inspect(){
  return {receipts:db.prepare('SELECT * FROM receipts ORDER BY attempt').all(),grants:db.prepare('SELECT * FROM synthetic_grants ORDER BY invoice').all()};
 }
 return Object.freeze({registerInvoice,registerAttempt,reconcile,inspect,close:()=>db.close()});
}
