import {DOKU_PLAN_CATALOG} from '../src/doku-plan-catalog.js';
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pricing = readFileSync(new URL("../public/paket.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const limits = readFileSync(new URL("../src/daily-limits.js", import.meta.url), "utf8");

test("pricing presents Free, Basic and Pro, Free costs $0 / Rp0", () => {
  assert.match(pricing, /id="plan-free">Free</);
  assert.match(pricing, /id="plan-basic">Basic</);
  assert.match(pricing, /id="plan-pro">Pro</);
  assert.match(pricing, /US\$0/);
  assert.match(pricing, /Rp0/);
  assert.match(pricing, /US\$4,99/);
  assert.match(pricing, /US\$11,99/);
  assert.match(pricing, /href="\/\?plan=free#\/"/);
  assert.match(pricing, /tidak perlu kartu/i);
  assert.match(pricing, /data-doku-sku="basic" disabled/);
  assert.match(pricing, /data-doku-sku="pro" disabled/);
});

test("Free entry respects existing auth before entering Guest without checkout", () => {
  const boot = app.slice(app.indexOf("async function boot()"), app.indexOf('$(\"openEmailDraft\")'));
  const auth = boot.indexOf("if(me.authenticated)");
  const free = boot.indexOf('get("plan")==="free"');
  assert.ok(auth >= 0 && free > auth);
  assert.match(boot, /writeGuestFlag\(true\);currentUser=null;setState\(AppState.GUEST\);await enterChat\(\);loadGoogle\(\);return/);
  const executable = boot.split("\n").filter(line => !line.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(executable, /midtrans|checkout|payment/i);
});

test("Free quotas are accurately described as units, not credits or tokens", () => {
  assert.match(limits, /guest:\s*15,\s*user:\s*150,\s*global:\s*1500/);
  assert.match(limits, /MULTI_AGENT_UNITS\s*=\s*3/);
  assert.match(pricing, /15 unit penggunaan per hari/);
  assert.match(pricing, /150 unit\/hari/);
  assert.match(pricing, /Unit harian bukan token dan bukan kredit berbayar/);
});


test('official price cards and comparison show consistent IDR and flexible credits with fail-closed checkout controls', () => {
  assert.equal(DOKU_PLAN_CATALOG.basic.amountIdr, 91771);
  assert.equal(DOKU_PLAN_CATALOG.pro.amountIdr, 220508);
  for (const amount of ['Rp91.771', 'Rp220.508']) assert.equal(pricing.split(amount).length - 1, 2);
  assert.match(pricing, /1\.000 kredit AI fleksibel per 30 hari/);
  assert.match(pricing, /2\.500 kredit AI fleksibel per 30 hari/);
  assert.doesNotMatch(pricing, /US\$1,99|US\$6,99|US\$3,99|US\$9,99|Rp36\.622|Rp128\.637|harga sementara|estimasi rupiah|sekitar Rp/i);
  assert.match(pricing, /id="dokuServiceNotice"/);
  assert.match(pricing, /id="dokuModeNotice" hidden/);
  assert.doesNotMatch(pricing, /checkout belum aktif|belum tersedia untuk pembelian|belum dapat dibeli|setelah diluncurkan/i);
});

test('both comparison rows and English locale match the current catalog',()=>{
 const locale=readFileSync(new URL('../public/bor-ui-locales.js',import.meta.url),'utf8');
 const section=pricing.slice(pricing.indexOf('<tbody>'),pricing.indexOf('</tbody>'));
 for(const p of Object.values(DOKU_PLAN_CATALOG)){
  const usd=p.priceUsd.replace('.',','),idr=p.amountIdr.toLocaleString('id-ID'),credits=p.credits.toLocaleString('id-ID');
  assert.ok(section.includes('<td>US$'+usd+'</td>'));
  assert.ok(section.includes('<td>Rp'+idr+'</td>'));
  assert.ok(section.includes('<td>'+credits+' kredit</td>'));
  assert.ok(locale.includes('"US$'+usd+'":"US$'+p.priceUsd+'"'));
  assert.ok(locale.includes('"'+credits+' kredit":"'+p.credits.toLocaleString('en-US')+' credits"'));
 }
 assert.doesNotMatch(section,/US\$3,99|US\$9,99|<td>500 kredit<\/td>|<td>2\.000 kredit<\/td>/);
});
