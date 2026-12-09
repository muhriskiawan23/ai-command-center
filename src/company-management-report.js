// Synthetic reporting only. No actual invoices, bank balances or dispatch permit.
import {selectModelCandidate} from './core/model-selection.js';
const nat=v=>Number.isSafeInteger(v)&&v>=0;
const money=v=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,17})$/.test(v))throw Error('invalid amount');return BigInt(v)};
export function projectFunding(r){
 if(!r)throw Error('funding unavailable');
 const cap=money(r.cap),liability=money(r.liability),pending=money(r.pending),cost=money(r.cost),headroom=money(r.headroom),overrun=money(r.overrun);
 const total=liability+pending+cost;
 if(cap===0n||headroom!==(cap>total?cap-total:0n)||overrun!==(total>cap?total-cap:0n))throw Error('inconsistent funding');
 return {cap:String(cap),liability:String(liability),pending:String(pending),cost:String(cost),headroom:String(headroom),overrun:String(overrun),basicGrantsOnly:String(headroom/500000n),proGrantsOnly:String(headroom/2000000n)};
}
// Trusted server evidence only. Headroom limits ranking; atomic reservation
// is still mandatory before every dispatch. No live model activation here.
export function planFundedModel(funding,candidates,requirements){
 const f=projectFunding(funding),headroom=BigInt(f.headroom);
 if(!nat(requirements?.remainingMicroUsd))throw Error('invalid task budget');
 if(headroom===0n)return {status:'unavailable',reason:'company_funding_unavailable'};
 return selectModelCandidate(candidates,{...requirements,remainingMicroUsd:Number(headroom<BigInt(requirements.remainingMicroUsd)?headroom:BigInt(requirements.remainingMicroUsd))});
}
export function projectCashStatement(snapshot,movements){
 if(snapshot?.mode!=='synthetic_projection_only'||!nat(snapshot.asOfMs)||!Array.isArray(movements)||movements.length>10000)throw Error('invalid cash scope');
 const collected=money(snapshot.collectedMicroUsd),earned=money(snapshot.earnedMicroUsd),deferred=money(snapshot.deferredMicroUsd),expense=money(snapshot.freeMicroUsd)+money(snapshot.basicMicroUsd)+money(snapshot.proMicroUsd);
 if(collected!==earned+deferred)throw Error('unbalanced revenue');
 // No source rows means unknown, not zero actual bank balance.
 if(!movements.length)return null;
 let capital=0n,settled=0n,paid=0n,prior=-1;const seen=new Set();
 for(const r of movements){
  const v=money(r.amount);
  if(!nat(r.incurred_ms)||r.incurred_ms>snapshot.asOfMs||r.incurred_ms<prior||typeof r.reference!=='string'||!r.reference||seen.has(r.reference)||v===0n)throw Error('invalid cash movement');
  seen.add(r.reference);prior=r.incurred_ms;
  if(r.kind==='capital')capital+=v;else if(r.kind==='merchant_settlement')settled+=v;else if(r.kind==='provider_payment')paid+=v;else throw Error('invalid cash kind');
  if(capital+settled<paid)throw Error('cash deficit');
 }
 if(settled>collected||paid>expense)throw Error('unmatched settlement');
 const bank=capital+settled-paid,clearing=collected-settled,payable=expense-paid,contribution=earned-expense,assets=bank+clearing,liabilities=deferred+payable,equity=capital+contribution;
 if(assets!==liabilities+equity)throw Error('unbalanced statement');
 return {bank:String(bank),clearing:String(clearing),assets:String(assets),deferred:String(deferred),payable:String(payable),liabilities:String(liabilities),capital:String(capital),contribution:String(contribution),equity:String(equity),operatingCash:String(settled-paid),financingCash:String(capital),netCash:String(bank),merchantCash:String(settled),providerCash:String(paid)};
}
const usd=v=>{const n=BigInt(v),a=n<0n?-n:n;return (n<0n?'-':'')+'$'+a/1000000n+'.'+(a%1000000n).toString().padStart(6,'0')};
export function managementRows(report){
 const f=report.funding,c=report.cash;
 const rows=[['Anggaran uji',usd(f.cap)],['Kewajiban kredit',usd(f.liability)],['Risiko reservasi',usd(f.pending)],['Biaya tercatat',usd(f.cost)],['Sisa anggaran',usd(f.headroom)],['Kelebihan anggaran',usd(f.overrun)],['Basic tambahan (grant saja)',f.basicGrantsOnly],['Pro tambahan (grant saja)',f.proGrantsOnly]];
 if(c)for(const [label,key] of [['Kas sintetis','bank'],['Dana clearing','clearing'],['Total aset','assets'],['Pendapatan diterima di muka','deferred'],['Utang provider','payable'],['Total liabilitas','liabilities'],['Modal','capital'],['Kontribusi sebelum biaya lain','contribution'],['Ekuitas model uji','equity'],['Arus kas operasi','operatingCash'],['Arus kas pendanaan','financingCash'],['Perubahan kas kumulatif','netCash']])rows.push([label,usd(c[key])]);
 else rows.push(['Neraca dan arus kas','Belum tersedia']);
 rows.push(['Invoice aktual','Belum terverifikasi']);return rows;
}
// Fixed ASCII PDF layout, bounded rows, no remote renderer or third-party calls.
export function renderManagementPdf(report){
 const lines=['BOR AI | LAPORAN MANAJEMEN UJI','DATA SINTETIS - BUKAN LAPORAN AKUNTANSI AKTUAL','Cutoff UTC: '+new Date(report.asOfMs).toISOString(),' ',...managementRows(report).map(([k,v])=>k+': '+v),' ','Tidak mencakup pajak, biaya lain, refund atau investasi.','Kapasitas grant bukan jaminan kapasitas layanan.'];
 if(lines.length>35||lines.some(x=>!/^[ -~]{1,110}$/.test(x)))throw Error('invalid PDF text');
 const stream='BT /F1 11 Tf 45 790 Td 17 TL '+lines.map((x,i)=>(i?'T* ':'')+'('+x.replace(/[\\()]/g,'\\$&')+') Tj').join('\n')+' ET\n';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream'];
 let pdf='%PDF-1.4\n',offsets=[0];for(const [i,o] of objects.entries()){offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
 const start=pdf.length;pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';return new TextEncoder().encode(pdf);
}
