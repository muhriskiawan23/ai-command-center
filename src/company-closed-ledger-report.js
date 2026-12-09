// Read-only synthetic closed-period report. No actual bank/invoice evidence.
import {projectSubscriptionFinance} from './company-finance-projection-offline.js';
const accounts={'1100':'Kas dan bank','1120':'Clearing merchant','2100':'Pendapatan diterima di muka','2200':'Utang provider','3100':'Modal pemilik','4100':'Pendapatan langganan','5100':'Beban provider'};
const codes=Object.keys(accounts),OFFSET=25200000;
const money=x=>{if(typeof x!=='string'||!/^(0|[1-9]\d{0,17})$/.test(x))throw Error('invalid ledger amount');return BigInt(x)};
export async function readClosedLedger(db,now){
 if(!Number.isSafeInteger(now)||now<0||now>253402300799999)throw Error('invalid cutoff');
 const date=new Date(now+OFFSET);date.setUTCDate(1);date.setUTCHours(0,0,0,0);const end=date.getTime()-OFFSET;date.setUTCMonth(date.getUTCMonth()-1);const start=date.getTime()-OFFSET;
 const r=await db.batch([
  db.prepare('SELECT start_ms,end_ms FROM company_source_period_close WHERE end_ms=?').bind(end),
  db.prepare('SELECT end_ms,account,CAST(debit AS TEXT) debit,CAST(credit AS TEXT) credit FROM company_source_close_balance WHERE end_ms IN (?,?) ORDER BY end_ms,account').bind(start,end),
  db.prepare('SELECT source_key,occurred_ms,debit_account,credit_account,CAST(micro_usd AS TEXT) amount FROM company_source_journal WHERE occurred_ms<? ORDER BY occurred_ms,source_key LIMIT 501').bind(end),
  db.prepare('SELECT (SELECT count(*) FROM company_source_journal_mismatch)+(SELECT count(*) FROM company_source_journal_unexpected)+(SELECT count(*) FROM company_source_close_missing)+(SELECT count(*) FROM company_source_close_extra) AS mismatches'),
  db.prepare('SELECT record_json FROM company_subscription_receipt_fixture WHERE paid_ms<? ORDER BY paid_ms,order_id LIMIT 1001').bind(end)
 ]);
 if(!Array.isArray(r)||r.length!==5||r.some(x=>x?.success!==true||!Array.isArray(x.results)))throw Error('ledger read unconfirmed');
 const [period,balances,journal,check,records]=r.map(x=>x.results);
 if(period.length!==1||period[0].start_ms!==start||period[0].end_ms!==end||check.length!==1||check[0].mismatches!==0||journal.length>500||records.length>1000)throw Error('closed ledger unavailable');
 const totals=()=>Object.fromEntries(codes.map(a=>[a,{debit:0n,credit:0n}]));const opening=totals(),closing=totals();
 const entries=[],seen=new Set();let operating=0n,financing=0n;
 for(const [i,e] of journal.entries()){
  const d=e.debit_account,c=e.credit_account,v=money(e.amount),key=e.source_key;
  if(!Object.hasOwn(accounts,d)||!Object.hasOwn(accounts,c)||d===c||v===0n||typeof key!=='string'||key.length>1024||seen.has(key)||!Number.isSafeInteger(e.occurred_ms)||e.occurred_ms<0||e.occurred_ms>=end)throw Error('invalid journal row');seen.add(key);
  closing[d].debit+=v;closing[c].credit+=v;
  if(e.occurred_ms<start){opening[d].debit+=v;opening[c].credit+=v;continue;}
  entries.push({ref:'J-'+String(i+1).padStart(4,'0'),date:new Date(e.occurred_ms+OFFSET).toISOString().slice(0,10),d,c,v});
  if(d==='1100'||c==='1100'){const other=d==='1100'?c:d,delta=d==='1100'?v:-v;if(other==='3100')financing+=delta;else if(other==='1120'||other==='2200')operating+=delta;else throw Error('unsupported cash posting');}
 }
 const expected=new Map();for(const [at,t] of [[start,opening],[end,closing]])for(const a of codes)expected.set(at+':'+a,t[a]);
 let priorCount=0,closeCount=0;for(const b of balances){const k=b.end_ms+':'+b.account,t=expected.get(k);if(!t||money(b.debit)!==t.debit||money(b.credit)!==t.credit)throw Error('close balance mismatch');expected.delete(k);if(b.end_ms===start)priorCount++;else closeCount++;}
 if(closeCount!==7||(priorCount!==7&&(priorCount!==0||journal.some(e=>e.occurred_ms<start))))throw Error('missing opening or closing balance');
 const net=t=>Object.fromEntries(codes.map(a=>[a,t[a].debit-t[a].credit]));const o=net(opening),c=net(closing),delta=a=>c[a]-o[a];
 const projection=projectSubscriptionFinance({records:records.map(x=>JSON.parse(x.record_json)),asOfMs:end});
 if(-c['2100']!==BigInt(projection.deferredMicroUsd)||-c['4100']!==BigInt(projection.earnedMicroUsd)||delta('1100')!==operating+financing)throw Error('statement reconciliation failed');
 return {start,end,entries,opening:o,closing:c,operating,financing,providerInvoiceVerified:false};
}
const fmt=x=>{const a=x<0n?-x:x;return (x<0n?'-':'')+a/1000000n+'.'+(a%1000000n).toString().padStart(6,'0')};
export function renderClosedLedgerPdf(p){
 if(p?.providerInvoiceVerified!==false||!Array.isArray(p.entries)||p.entries.length>500)throw Error('invalid closed ledger');
 const pages=[],o=p.opening,c=p.closing,delta=a=>c[a]-o[a];
 const period=new Date(p.start+OFFSET).toISOString().slice(0,7)+' WIB';
 const eq=t=>-t['3100']-t['4100']-t['5100'],assets=t=>t['1100']+t['1120'],liab=t=>-t['2100']-t['2200'];
 if(assets(c)!==liab(c)+eq(c)||assets(o)!==liab(o)+eq(o))throw Error('unbalanced report');
 const metric=(label,v)=>[label,fmt(v)];
 const add=(title,head,rows,xs)=>{for(let i=0;i<Math.max(1,rows.length);i+=29)pages.push({title,head,rows:rows.slice(i,i+29),xs});};
 add('Laporan posisi keuangan',['AKUN / POS','USD'],[...codes.slice(0,2).map(a=>metric(a+' '+accounts[a],c[a])),metric('Total aset',assets(c)),...codes.slice(2,4).map(a=>metric(a+' '+accounts[a],-c[a])),metric('Total liabilitas',liab(c)),metric('Modal pemilik',-c['3100']),metric('Kontribusi kumulatif',-c['4100']-c['5100']),metric('Total ekuitas model uji',eq(c)),metric('Selisih',assets(c)-liab(c)-eq(c))],[43,395]);
 add('Hasil usaha dan perubahan ekuitas',['POS','USD'],[metric('Pendapatan periode',-delta('4100')),metric('Beban provider periode',delta('5100')),metric('Kontribusi sebelum biaya lain',-delta('4100')-delta('5100')),metric('Ekuitas pembuka',eq(o)),metric('Perubahan modal',-delta('3100')),metric('Ekuitas penutup',eq(c))],[43,395]);
 add('Arus kas periode',['POS','USD'],[metric('Kas pembuka (ledger uji)',o['1100']),metric('Arus kas operasi',p.operating),metric('Arus kas pendanaan',p.financing),metric('Perubahan kas',delta('1100')),metric('Kas penutup (ledger uji)',c['1100']),metric('Selisih',delta('1100')-p.operating-p.financing),['Arus kas investasi','Tidak tersedia']],[43,395]);
 add('Jurnal umum - transaksi terposting',['REF','TANGGAL WIB','DEBIT','KREDIT','USD'],p.entries.map(e=>[e.ref,e.date,e.d,e.c,fmt(e.v)]),[43,117,220,293,395]);
 for(const a of codes){let running=o[a];const rows=[['SALDO AWAL','-','-','-',fmt(running)]];for(const e of p.entries){if(e.d!==a&&e.c!==a)continue;running+=e.d===a?e.v:-e.v;rows.push([e.ref,e.date,e.d===a?fmt(e.v):'-',e.c===a?fmt(e.v):'-',fmt(running)]);}if(running!==c[a])throw Error('ledger projection mismatch');rows.push(['SALDO AKHIR','-','-','-',fmt(running)]);add('Buku besar '+a+' - '+accounts[a],['REF','TANGGAL','DEBIT','KREDIT','SALDO NET'],rows,[43,118,220,333,446]);}
 const debit=codes.reduce((s,a)=>s+(c[a]>0n?c[a]:0n),0n),credit=codes.reduce((s,a)=>s+(c[a]<0n?-c[a]:0n),0n);if(debit!==credit)throw Error('unbalanced trial balance');
 add('Neraca saldo',['AKUN','DEBIT','KREDIT'],[...codes.map(a=>[a+' '+accounts[a],c[a]>0n?fmt(c[a]):'-',c[a]<0n?fmt(-c[a]):'-']),['TOTAL',fmt(debit),fmt(credit)]],[43,325,440]);
 add('Catatan atas laporan',['BATASAN'],[['Data sintetis - tidak diaudit, bukan laporan resmi.'],['Berdasarkan jurnal persisten dan saldo penutupan bulan.'],['Referensi laporan merupakan nomor urut, bukan ID sumber.'],['Kas adalah saldo ledger uji, bukan saldo rekening bank.'],['Invoice, pajak, refund, investasi dan biaya lain belum diverifikasi.'],['Bukan laba bersih atau penutupan buku statutori.'],['Saldo net: positif debit, negatif kredit.']],[43]);
 const esc=s=>{s=String(s);if(!/^[ -~]{0,110}$/.test(s))throw Error('invalid PDF string');return s.replace(/[\\()]/g,'\\$&')};
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'];const kids=[];
 for(const [i,page] of pages.entries()){
  const ops=['0.07 0.15 0.23 rg 0 790 595 52 re f'];const text=(x,y,s,size=9,bold=false,color='0.07 0.15 0.23')=>ops.push(color+' rg BT /'+(bold?'F2':'F1')+' '+size+' Tf 1 0 0 1 '+x+' '+y+' Tm ('+esc(s)+') Tj ET');
  text(43,810,'BOR AI | FINANCE',17,true,'1 1 1');text(43,762,'SINTETIS - BELUM DIAUDIT | '+period,10,true);text(43,730,page.title,18,true);text(43,708,'USD - 6 desimal | Periode ditutup',9);ops.push('0.92 0.95 0.96 rg 40 672 515 25 re f');page.head.forEach((s,j)=>text(page.xs[j],681,s,9,true));
  page.rows.forEach((row,k)=>{if(k%2===0)ops.push('0.96 0.97 0.98 rg 40 '+(647-k*20)+' 515 19 re f');row.forEach((s,j)=>text(page.xs[j],652-k*20,s,String(s).length>18&&/^-?\d/.test(s)?7:9));});text(43,38,'Internal | Bukan laporan resmi',8);text(505,38,(i+1)+' / '+pages.length,9,true);
  const stream=ops.join('\n')+'\n',id=objects.length+1;kids.push(id+' 0 R');objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents '+(id+1)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'endstream');
 }
 objects[1]='<< /Type /Pages /Kids ['+kids.join(' ')+'] /Count '+pages.length+' >>';let pdf='%PDF-1.4\n',offsets=[];for(const [i,obj] of objects.entries()){offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';}const start=pdf.length;pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';return new TextEncoder().encode(pdf);
}
