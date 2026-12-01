import test from "node:test";
import assert from "node:assert/strict";
import { equivalentUnitsIntent, equivalentUnitsOnly, extractEquivalentUnitFacts, calculateEquivalentUnits, renderEquivalentUnits, equivalentUnitsExtractionHint } from "../src/equivalent-units.js";
const prompt="Bantuin gw soal tersebut. Hitung unit ekuivalen dengan rata-rata tertimbang dan FIFO.";
const facts=[
 "opening_units: 4.000","received_units: 30.000","completed_units: 32.000","closing_units: 2.000",
 "opening_materials_pct: 100%","opening_labor_pct: 60%","opening_overhead_pct: 80%",
 "closing_materials_pct: 60%","closing_labor_pct: 40%","closing_overhead_pct: 50%","transferred_in: yes"
].join("\n");
test("weighted average and FIFO equivalent units do not depend on monetary costs",()=>{
 const result=calculateEquivalentUnits(extractEquivalentUnitFacts(facts+"\nTransfer cost unknown; $5000 is a cost."));
 assert.equal(result.status,"complete");
 assert.deepEqual(result.rows.map(r=>[r.key,r.wa,r.fifo]),[
  ["transferred","34000","30000"],["materials","33200","29200"],["labor","32800","30400"],["overhead","33000","29800"]
 ]);
 assert.match(renderEquivalentUnits(result),/Biaya transfer yang belum diketahui tidak menghalangi/);
});
test("a separate scenario supports fractional equivalent units and first department",()=>{
 const other=facts.replace("4.000","100").replace("30.000","250").replace("32.000","300").replace("2.000","50").replace("closing_labor_pct: 40%","closing_labor_pct: 33.33%").replace("transferred_in: yes","transferred_in: no");
 const r=calculateEquivalentUnits(extractEquivalentUnitFacts(other));
 assert.equal(r.status,"complete");assert.equal(r.rows.length,3);
 assert.deepEqual(r.rows.find(x=>x.key==="labor"),{key:"labor",wa:"316.665",fifo:"256.665"});
});
test("unknown, malformed and conflicting fields are not inferred",()=>{
 const r=calculateEquivalentUnits(extractEquivalentUnitFacts(facts.replace("closing_labor_pct: 40%","closing_labor_pct: [unclear]")+"\nopening_materials_pct: 90%"));
 assert.equal(r.status,"partial");
 assert.equal(r.rows.find(x=>x.key==="labor").wa,null);
 assert.equal(r.rows.find(x=>x.key==="materials").fifo,null);
 assert.equal(r.rows.find(x=>x.key==="materials").wa,"33200");
 assert.equal(calculateEquivalentUnits(extractEquivalentUnitFacts(facts.replace("32.000","31.000"))).status,"inconsistent-flow");
 assert.equal(calculateEquivalentUnits(extractEquivalentUnitFacts(facts.replace("4.000","$4000"))).status,"missing-flow");
 assert.equal(calculateEquivalentUnits(extractEquivalentUnitFacts(facts.replace("transferred_in: yes","transferred_in: [unclear]"))).status,"partial");
});
test("route is restricted to explicit method requests and preserves broader question scope",()=>{
 assert.equal(equivalentUnitsIntent(prompt),true);
 assert.equal(equivalentUnitsOnly(prompt),true);
 assert.equal(equivalentUnitsOnly(prompt+" Hitung biaya per unit."),false);
 assert.equal(equivalentUnitsOnly(prompt+"; hitung laporan produksi"),false);
 assert.equal(equivalentUnitsIntent("What is FIFO?"),false);
 assert.match(equivalentUnitsExtractionHint(prompt),/closing_overhead_pct/);
 assert.equal(equivalentUnitsExtractionHint("What is in this image?"),"");
});
test("missing rates still preserve supported physical counts; no fabricated results",()=>{
 const r=calculateEquivalentUnits(extractEquivalentUnitFacts("opening_units: 20\nreceived_units: 80\ncompleted_units: 70\nclosing_units: 30\ntransferred_in: yes"));
 assert.equal(r.status,"partial");
 assert.equal(r.rows[0].wa,"100");assert.equal(r.rows[0].fifo,"80");
 assert.ok(r.rows.slice(1).every(x=>x.wa===null&&x.fifo===null));
});


test("accept explicitly labeled localized transcription without assuming amounts from cost rows",()=>{
 const observed=["Departemen Kedua — Juli","BDP awal 4.000 unit; masuk 30.000 unit","Selesai 32.000 unit; BDP akhir 2.000 unit","BDP awal: BBL 100%; TKL 60%; BOP 80%","BDP akhir: BBL 60%, TKL 40%, BOP 50%","Biaya BDP awal: transfer $5.000; BBL $4.000; TKL $6.000; BOP $3.000","Biaya transfer masuk Juli belum diketahui"].join("\n");
 const result=calculateEquivalentUnits(extractEquivalentUnitFacts(observed));
 assert.equal(result.status,"complete");
 assert.deepEqual(result.rows.map(r=>[r.key,r.wa,r.fifo]),[
 ["transferred","34000","30000"],["materials","33200","29200"],["labor","32800","30400"],["overhead","33000","29800"]
 ]);
});
test("markdown-labeled prose keeps conflicting facts unknown and does not read a cost row as completion",()=>{
 const observed=["- **Barang Dalam Proses (BDP) Awal**: 4.000 unit","- **Masuk**: 30.000 unit","- **Selesai**: 32.000 unit","- **BDP Akhir**: 2.000 unit","- BDP Awal: BBL 100%, TKL 60%, BOP 80%","- BDP Akhir: BBL 60%, TKL 40%, BOP [unclear]","Biaya BDP akhir: BOP 50%","closing_labor_pct: 45%"].join("\n");
 const result=calculateEquivalentUnits(extractEquivalentUnitFacts(observed));
 assert.equal(result.status,"partial");
 assert.equal(result.rows.find(x=>x.key==="materials").wa,"33200");
 assert.equal(result.rows.find(x=>x.key==="labor").wa,null);
 assert.equal(result.rows.find(x=>x.key==="overhead").wa,null);
 assert.ok(!result.rows.some(x=>x.key==="transferred"));
});
test("no physical count inferred from an unlabelled number or monetary row",()=>{
 const observed="BDP awal: $4.000\nMasuk 30.000 unit\nSelesai 32.000 unit\nBDP akhir 2.000 unit\n4000\nBiaya BDP awal: 4000 unit";
 assert.equal(calculateEquivalentUnits(extractEquivalentUnitFacts(observed)).status,"missing-flow");
});
