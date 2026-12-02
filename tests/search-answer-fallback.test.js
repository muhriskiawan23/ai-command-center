import test from "node:test";
import assert from "node:assert/strict";
import { canGiveUnverifiedOverview, unavailableSearchNotice, searchVerificationGuidance, usableUnverifiedOverview, formatSearchFallback } from "../src/search-answer-fallback.js";

test("stable overview works across ordinary education, technology and public entity questions", () => {
  for (const [category, query] of [["education","Caritau terkait universitas Pamulang"],["technology","Explain what cloud computing is"],["company","Jelaskan gambaran umum perusahaan Microsoft"],["general","Apa itu revolusi industri"]]) {
    assert.equal(canGiveUnverifiedOverview({category,query}, query), true, query);
  }
});
test("fresh, high stakes, source-specific, and follow-up constraints remain verification-only", () => {
  for (const [category,query,message] of [["education","Biaya kuliah terbaru Universitas Pamulang","Berapa biayanya?"],["education","Akreditasi Universitas Pamulang","Akreditasinya?"],["general","Kebijakan pajak","Jelaskan"],["technology","Latest release","What changed?"],["company","Company address","Where is it?"],["jobs","Hotel vacancies","Cari kerja"],["news","Berita","Cari berita"],["health","Obat","Apa obatnya?"],["education","Universitas Pamulang","sertakan sumber resmi"],["general","Population 2026","Jelaskan"]]) {
    assert.equal(canGiveUnverifiedOverview({category,query},message),false,query);
  }
});
test("unverified overview rejects source-shaped hallucinations and router output", () => {
  assert.equal(usableUnverifiedOverview("A stable general explanation with sufficient descriptive detail."),true);
  for (const value of ["A very long sentence with an invented citation [1].","An invented source link https://example.com/source and explanation.","The source is [official page](example.com).","A sufficiently long assertion with a marker ⟦1⟧.","{\"search\":true,\"query\":\"A sufficiently long routing request\"}"]) assert.equal(usableUnverifiedOverview(value),false);
});
test("verification guidance is localized and no fake source is generated",()=>{
  assert.match(unavailableSearchNotice("id"),/belum menemukan sumber/);
  assert.match(unavailableSearchNotice("en"),/could not find a citable answer/);
  assert.match(searchVerificationGuidance({category:"education"},"id"),/akreditasi/);
  assert.match(searchVerificationGuidance({category:"jobs"},"en"),/vacancy/);
});

test("stable background leads with the answer and contains one server caveat",()=>{
  const overview="Universitas Trisakti adalah sebuah perguruan tinggi. Ini merupakan gambaran latar belakang umum.";
  const answer=formatSearchFallback({category:"education"},"id",overview,"admission_unavailable");
  assert.ok(answer.startsWith(overview));
  assert.equal((answer.match(/belum diverifikasi/g)||[]).length,1);
  assert.doesNotMatch(answer,/Cocokkan program|Pencarian web belum menemukan|Gambaran umum \(belum diverifikasi\)/);
});
test("unknown admission reason is not presented as a provider search failure or confirmed exhausted quota",()=>{
  const answer=formatSearchFallback({category:"news"},"en","","admission_unavailable");
  assert.match(answer,/usage limits or access checks/);
  assert.doesNotMatch(answer,/could not find a citable answer/);
});

test("capacity refusal explicitly preserves the personal allowance in both languages",()=>{
  const plan={category:"news"};
  assert.match(formatSearchFallback(plan,"id","","provider_capacity_unavailable"),/Kuota pencarian pribadi tidak terpotong/);
  assert.match(formatSearchFallback(plan,"en","","provider_capacity_unavailable"),/personal search allowance was not deducted/);
  const overview="A stable general explanation with sufficient descriptive detail.";
  const result=formatSearchFallback({category:"education"},"en",overview,"provider_capacity_unavailable");
  assert.ok(result.startsWith(overview));
  assert.match(result,/has not been verified/);
  assert.match(result,/personal search allowance was not deducted/);
});
