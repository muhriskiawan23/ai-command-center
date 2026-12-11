# BOR AI — Master Roadmap V2.0

> **Founder policy revision — 2026-12-12 WIB:** See [#606](https://github.com/muhriskiawan23/ai-command-center/issues/606), [#253](https://github.com/muhriskiawan23/ai-command-center/issues/253) and [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520#issuecomment-7637314638). Blanket internal independent human security/privacy review and independent billing/finance attestation are **NOT REQUIRED BY INTERNAL POLICY — NOT INDEPENDENTLY ATTESTED**. Rp0 reviewer budget; recruitment stopped. Historical human-review requirements below are superseded only as to reviewer identity/attestation. All technical controls, independently verifiable provider-origin evidence, applicable external audit/legal/contractual obligations, residual-risk acceptance, G10 and exact-candidate founder approval remain mandatory. This does not mark any technical gate PASS or authorize deployment, paid calls, or commercial activation.

**Tanggal:** 4 Desember 2026 (WIB)  
**Repo utama:** muhriskiawan23/ai-command-center  
**Status:** arah produk disetujui owner; dokumentasi kandidat, belum merge ke main.  
**Baseline kode:** a7bf19904ad4b575659ef14f6d9609fec1ba5757.  
**Tracker eksekusi:** [#520](https://github.com/muhriskiawan23/ai-command-center/issues/520).

Dokumen ini merupakan acuan arah arsitektur dan urutan pengembangan terbaru. [Roadmap terdahulu](ROADMAP.md) dipertahankan sebagai arsip bukti, detail pekerjaan, dan persyaratan keamanan yang masih relevan. Apabila arah arsitektur bertentangan, keputusan owner dalam dokumen V2 ini menjadi acuan; status implementasi tetap harus dibuktikan dari commit, CI, staging dan production aktual.

## 1. Visi produk
One AI. One Identity. One Instruction. Seven Capabilities. Multiple Intelligence Models. One Integrated Core.

Pengguna cukup memberikan satu instruksi. BOR Core memahami tujuan, merencanakan dependensi, memilih model/tools, mengelola konteks serta biaya, menjalankan langkah yang diizinkan, memverifikasi hasil dan menyampaikan artifact/status. Bukan tujuh aplikasi terpisah dan bukan satu model yang dipaksa melakukan semua pekerjaan.

| Kemampuan | Tanggung jawab |
|---|---|
| Chat | Percakapan, analisis, penalaran, interaksi utama |
| Research | Pencarian, bukti, sitasi, sintesis, riset mendalam |
| Memory | Konteks personal/proyek, retrieval, provenance, kontrol pengguna |
| Automations | Jadwal/pemicu, pekerjaan berulang, notifikasi |
| Agent | Perencanaan, penggunaan tool, eksekusi, verifikasi |
| BOR Forge | Coding terisolasi, tes, diff, commit, PR, merge/deploy dengan persetujuan |
| Studio | Dokumen, visual, gambar, suara, multimedia bertahap |

Nama selain BOR AI dan BOR Forge adalah label kerja, bukan penetapan merek baru.

## 2. Target arsitektur
```mermaid
flowchart TD
 U[Pengguna: Chat / Voice / Workspace] --> C[BOR Core: Understand / Plan / Route / Execute / Verify]
 C --> G[Unified Model Gateway: OpenAI-first]
 C --> T[Universal Tool Registry & Task Orchestrator]
 G --> M[Eligible model pool]
 T --> A[Chat / Research / Memory / Automations / Agent / Forge / Studio]
 G --> A
 A --> S[Shared identity / context / workspace / artifacts / task state / events]
 S --> I[Database / security / permissions / billing / audit / infrastructure]
```
BOR Core bukan model baru. Mulai dengan modular monolith yang dapat diekstraksi jika kebutuhan terukur; isolasikan runtime Forge dan eksekusi berisiko. Jangan membuat tujuh ledger, tujuh memori atau tujuh identitas pengguna. Gunakan kontrak berversi, adapter, state kanonis, event/outbox dengan dedup, idempotency, receipt, cancellation, deadline, dan bounded retries. Jangan menganggap metadata registry sebagai izin eksekusi.

Contoh target: riset pasar -> simpan bukti dalam workspace -> buat laporan -> Forge membuat website dan tes -> pengguna menyetujui tindakan eksternal -> Automation memantau perubahan. Hasil satu tahap menjadi input tahap berikutnya melalui artifact refs dan task state; tidak mengandalkan salin-tempel antar chat.

## 3. Kebijakan engineering yang disetujui owner
- Roadmap-driven architecture, bukan legacy-driven architecture. Chat, model, routing, database, UI, billing, memory, Forge dan fondasi lama boleh direfactor, diganti atau dipensiunkan bila tidak sesuai. Reuse jika cocok, redesign jika tidak.
- Setiap perubahan signifikan membutuhkan ADR, analisis dependensi, migrasi/backfill, pengujian keamanan/privasi/biaya, compatibility dan rollback. Tes lama boleh diperbarui untuk perubahan perilaku yang disengaja dan terdokumentasi; jangan menghapus tes hanya untuk membuat CI hijau.
- Pekerjaan independen berjalan paralel dalam sesi aktif. Instruksi owner "lanjutkan" berarti periksa checkpoint, perbaiki kegagalan, dan lanjutkan beberapa task independen sesuai prioritas. Jangan menunggu CI secara pasif apabila ada pekerjaan lain yang aman. Ini bukan jaminan pekerjaan berjalan di luar sesi.
- Batch perubahan terkait di branch persiapan; tes modul terlebih dahulu; satu pembaruan PR per batch; pisahkan perubahan yang berbeda risiko; kandidat integrasi pin exact SHA. Hindari CI duplikat tanpa kehilangan coverage. Jangan force push atau bypass gate.
- Otorisasi arsitektur bukan otorisasi pengeluaran baru, tindakan destruktif production atau bypass review. Merge dan production deployment tetap memerlukan persetujuan founder sesuai aturan release yang berlaku.
- Owner Action Required: jika tindakan hanya bisa dilakukan owner, berikan langkah, alasan, target dan risiko secara spesifik. Gunakan secret manager/dashboard; jangan meminta raw API key dalam chat. Pakai credential yang ada bila scope memadai; pisahkan credential antar lingkungan jika diperlukan. Tidak perlu key baru hanya karena jumlah model bertambah.

## 4. OpenAI-first Unified Model Intelligence
Utamakan model OpenAI yang eligible. Pilih model non-OpenAI hanya bila ada gap kemampuan, kebutuhan availability/resilience, atau alternatif berkualitas dengan biaya per tugas berhasil lebih baik dalam batas kualitas/anggaran. Jangan menambah provider tanpa bukti kebutuhan. Tools pencarian, storage dan runtime bukan model LLM dan dapat dipilih independen.

| Peran | Kandidat evaluasi, bukan aktivasi |
|---|---|
| Everyday/primary | Luna |
| Balanced reasoning/vision | Terra |
| Advanced reasoning/Forge | Sol |
| Exceptional complexity | Astra, hanya jika justifikasi kualitas dan budget |
| Semantic memory | text-embedding-3-small; evaluasi alternatif jika dibutuhkan |
| Image | keluarga GPT Image yang masih didukung |
| Voice | model Realtime/STT/TTS yang eligible |
| Video | evaluasi fase lanjutan, provider lain jika diperlukan |

Verifikasi nama/ID API resmi, lifecycle, kemampuan per endpoint, project entitlement, pricing, data handling, consent dan limit sebelum aktivasi. Jangan menyamakan label model pada ChatGPT dengan akses API. Referensi: [model catalog](https://developers.openai.com/api/docs/models), [pricing](https://developers.openai.com/api/docs/pricing), [model selection](https://developers.openai.com/api/docs/guides/model-selection). Snapshot harga di branch UMI adalah estimasi teks standar, belum tariff production. Semua kandidat tambahan belum diverifikasi akses akun. Existing Sol paid test tidak perlu diulang tanpa izin baru.

Routing: hard eligibility (capability, identity, consent, data class, policy, budget, deadline, availability) -> model dengan kualitas minimum terukur dan biaya efektif terendah di pool yang diprioritaskan -> bounded escalation/fallback -> verifikasi output -> measured receipt. Jangan mengirim konteks/secret tanpa izin. Jangan otomatis mengulang external write atau hasil provider ambigu. Hitung biaya retry, tools, reasoning, modalitas dan storage; unknown cost bukan nol.

UI target: satu BOR AI, Auto default; Instant/Thinking/Work dapat diperkenalkan setelah perilakunya nyata dan teruji. Transparansi model aktual tetap tersedia. Voice dan modul yang belum tersedia tidak boleh terlihat seolah aktif.

## 5. Jalur paralel
| Track | Lingkup | Dependensi utama |
|---|---|---|
| A | Unified UI & UX | kontrak capability availability, mobile E2E |
| B | Infrastructure & Security | isolated staging, no-spend, protected ingress, rollback |
| C | BOR Core | baseline audit, context, registry, policy, task state |
| D | BOR Forge | repo scope, execution isolation, approval/receipt |
| E | CI Optimization | branch rules, canonical full E2E, exact candidate evidence |
| F | Ecosystem Integration | shared state, artifacts, events, E2E lintas modul |
| G | Unified Model Intelligence | catalog, entitlement, policy, budget, benchmark |

Task yang independen dapat berjalan sebelum fase lain selesai; deployment tetap mengikuti dependency dan quality gate. Jangan memaksakan urutan PR yang membuat pekerjaan independen terblokir.

## 6. Fase dan quality gate
| Fase | Hasil utama | Gate |
|---|---|---|
| F0 | Audit code/infra/schema/providers/Forge, baseline dan ADR | G0: inventaris dan gap terbukti, threat model, baseline reproducible |
| F1 | Core contracts, authenticated context, registry, model/tool adapters, admission, streaming | G1: kontrak, negative tests, backward compatibility atau migrasi tervalidasi |
| F2 | Workspace, projects, artifacts, memory, provenance, retention | G2: owner isolation, deletion/export, migration dan restore |
| F3 | Chat + Research terintegrasi, normalized evidence, citations | G3: no fabricated sources, correct routing, partial/failure behavior |
| F4 | Persistent task/event/outbox, checkpoint, retry/dedup, cancellation, approval | G4: durable recovery, idempotency, budget/approval exact version |
| F5 | Forge adapter dan isolated runner, scoped repo, diff/test/PR | G5: approval exact SHA untuk merge, approval deploy terpisah, rollback |
| F6 | Agentic planning, multi-step execution, verification | G6: task bounded, no unauthorized side effect, correct artifact handoff |
| F7 | Automations & Connectors | G7: consent/revocation, schedule dedup, bounded spend, cancel |
| F8 | Studio, documents, image, voice, multimedia | G8: storage/retention, safety, capability/quality/cost tests |
| F9 | Commercial readiness paralel sejak awal | G9: legal, mobile UX, ledger, sandbox payment, founder release approval |
| F10 | Full ecosystem E2E, resilience, capacity, operations | G10: cross-module scenarios, recovery, cost/quality and security gates |

UMI Track G berkembang paralel dengan F0-F8, bukan sesudah seluruh fitur selesai.

## 7. Backlog fondasi
| ID | Deliverable | Status checkpoint |
|---|---|---|
| BOR-001 | Architecture audit repo/infra/DB/Forge | Sebagian, belum G0 |
| BOR-002 | Gap analysis, ADR, threat model | Pemetaan awal |
| BOR-003 | Baseline regression & evidence | Bukti CI tersedia, audit baseline belum lengkap |
| BOR-004 | Versioned request context/contracts | Kandidat #522, CI lulus, belum runtime |
| BOR-005 | Registry + existing chat/tool adapter | Metadata registry #522; adapter/policy belum |
| BOR-006 | Search adapter | Evidence manifest #522; dispatch belum |
| BOR-007 | Workspace & artifacts | Offline schema + query plan #522; no migration |
| BOR-008 | Unified reservation/settlement | Pending |
| BOR-009 | Research artifact handoff | Pending |
| BOR-010 | Persistent tasks/events | Pending |
| BOR-011 | Forge adapter | Audit awal |
| BOR-012 | Forge task & approval | Pending |

UMI-001 audit model; UMI-002 evaluasi provider/entitlement; UMI-003 versioned catalog; UMI-004 model capability registry; UMI-005 normalized provider adapter; UMI-006 intelligent router; UMI-007 cross-model context; UMI-008 fallback/recovery; UMI-009 cost control; UMI-010 benchmark; UMI-011 seven-capability integration; UMI-012 production quality gate.

UMI-001 audit awal tersedia; UMI-003 kandidat katalog/estimasi disiapkan (3 tes belum dijalankan). UMI lainnya belum selesai. Tidak ada aktivasi baru.

## 8. Checkpoint aktual (4 Desember 2026)
| PR / branch | Exact head | Status |
|---|---|---|
| #517 Unified UI | 20325514cb7d0716202c461e12685087f703c901 | 4/4 CI, draft, sumber #519 |
| #518 Staging safety | 66ce85f518b2969168cab875efe5996571fee9a0 | 4/4 CI, draft, sumber #519 |
| #519 Combined integration | 3e449060a20567621dc5262f90132d7e3431e8f8 | 4/4 CI, draft, belum staging |
| #521 CI optimization | 8064187eef8056d43f4aea4e30996ed8e951b0e3 | 4/4 CI, draft, required checks belum terverifikasi |
| #522 Core V1 | 3162baf1c845ebbf8406352a05c944a7a33cb396 | 4/4 CI, draft, belum runtime |
| prep/bor-core-openai-first-20261204 | 96555bc02e6b1edafa2a43ea592ee1518816268b | Katalog dan tes kandidat, belum CI |

19/19 tes lokal fondasi pada batch #522 dilaporkan dalam tracker. CI sukses hanya berlaku untuk exact head yang diuji. #519 menggabungkan perubahan #517/#518; hindari merge ketiganya sebagai perubahan terpisah tanpa rekonsiliasi. CI #521 mempertahankan full E2E canonical dan fokus workspace spec pada workflow kedua; penghematan wall-time belum terukur. Belum ada merge, deploy, paid API baru, atau migrasi production dalam batch roadmap ini.

Audit awal menemukan chat masih banyak terpusat di src/index.js; model gateway dan Luna failover merupakan layer terpisah; search punya jalur sendiri; memory personal, image jobs dan billing mempunyai lifecycle domain masing-masing. Semua perlu dievaluasi terhadap shared contracts, bukan diasumsikan sudah terpadu. Registry, evidence manifest, offline workspace schema dan query plan belum membuktikan otorisasi runtime ataupun durable orchestration.

## 9. Owner actions dan blockers
- Owner Action Required saat ini: lihat GitHub Settings > Rules > Rulesets dan Settings > Branches untuk main; kirim screenshot required checks/absence of rules. Jangan ubah dulu. Connector tidak menyediakan pembacaan aturan tersebut.
- Staging: runner Wrangler yang dipercaya, bundle asset lengkap, no-spend binding removal, jalur protected ingress, isolated D1, secret retention dan rollback belum diverifikasi. Jangan gunakan production config untuk staging.
- API keys: audit terakhir menemukan secret text/search OpenAI sudah tersedia pada lingkungan terkait. Presence bukan bukti entitlement/scope. Belum perlu membuat key tambahan; verifikasi akses melalui jalur resmi/terotorisasi sebelum meminta tindakan owner.
- Model evaluation: no new paid inference tanpa budget approval yang spesifik; tidak ada deposit, gateway live, atau aktivasi otomatis.
- Forge: lab privat terpisah; state live/runner perlu rekonsiliasi. Jangan menyalin source/secret privat ke repo publik.

## 10. Bisnis, rilis, dan tata kelola
BOR AI tetap 100% milik owner. Target pengguna umum, mobile-first. Hybrid langganan + top-up kredit, USD sebagai mata uang utama, pembayaran lokal IDR dengan FX dikunci saat checkout. Harga paket adalah usulan sampai unit economics, biaya aktual, legalitas dan gateway tervalidasi. Payment live ditunda sampai persyaratan terpenuhi; free/bounded beta hanya jika aman dan mendapat approval. Legalitas Indonesia dan perlindungan data ditangani terpisah; tidak mengklaim persetujuan yang belum didapat.

Alur setiap batch: backlog -> spec/ADR -> dependency -> branch -> implement -> offline tests -> draft PR -> exact candidate CI -> review -> isolated staging -> owner release approval -> merge/deploy sesuai workflow yang sah -> smoke/monitor/rollback -> done. Jangan menandai done sebelum gate terkait lulus. Merge tidak boleh dianggap sama dengan deploy.

Gelombang rilis: (1) chat/search stabil dan UI + kesiapan legal/cost, (2) workspace/memory/files dan multimodal bertahap, (3) durable agent/research/Forge/connectors/automations, (4) tujuh kemampuan tersinkronisasi dan terverifikasi. Tidak ada deadline atau budget tambahan yang diasumsikan.

### Keputusan owner: billing dan usage komersial ditunda
Perhitungan tarif, paket, kredit, usage komersial dan unit economics dibahas kembali setelah model, kemampuan produk, pengukuran usage aktual dan inventaris biaya tools/runtime cukup tervalidasi. Beri notifikasi Owner Action Required sebelum penetapan harga, rollout berbayar, atau pengeluaran baru. Kontrol biaya teknis, reservasi, metering dan receipt tetap dikerjakan sebagai safety foundation; bukan keputusan tarif. Tidak ada perubahan harga, aktivasi pembayaran atau otorisasi biaya tambahan dari keputusan ini.

## 11. Pemeliharaan dokumen
Master Roadmap menyimpan keputusan stabil dan fase. Issue #520 menyimpan checkpoint operasional, bukti dan blocker. PR menyimpan exact SHA, tes dan persyaratan release. Setiap perubahan arah yang disetujui owner dicatat sebagai revisi/ADR dan disinkronkan ke tracker. Referensi lama dipertahankan untuk audit, bukan acuan status aktual.


## 12. Keputusan owner — 9 Desember 2026: payment gateway dikecualikan

Owner mengarahkan seluruh pekerjaan roadmap dilanjutkan **kecuali payment gateway**. Lingkup aktif tetap F0–F8, F10, UMI, dan bagian F9 non-gateway yang relevan (legalitas, UX, keamanan data, ledger/metering/reservasi/receipt dan pengukuran biaya teknis). Jangan mengerjakan integrasi, pendaftaran, sandbox, callback, checkout atau aktivasi Midtrans, DANA, Dodo maupun gateway lain sebagai bagian batch ini. Keputusan ini tidak mengaktifkan tarif, langganan, top-up atau pengeluaran baru.

G9/P0 payment-specific tetap dicatat **DEFERRED / OUT OF SCOPE**, bukan PASS dan bukan persetujuan commercial release. Rilis nonkomersial hanya dapat dipertimbangkan jika fitur pembayaran dan pengeluaran yang tidak disetujui terbukti dinonaktifkan, gate keamanan lain lulus, dan owner menyetujui scope serta exact SHA. Jangan menghapus bukti/gate pembayaran dari arsip atau menurunkan persyaratan untuk aktivasi komersial kelak.

Checkpoint implementasi saat ini:
- Main candidate `a3072f634b360d01911127bcc72ecf6a0297194b`, #704, [CI 48195278260](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48195278260): 3046 regression pass / 0 fail / 2 skip; build dan native lulus; browser masih berjalan pada checkpoint. Kandidat sebelumnya `b4b5a3c9bcbd58c43307eb7d26543df9fa50d268` [CI 48193297821](https://github.com/muhriskiawan23/ai-command-center/actions/runs/48193297821): semua 4 job lulus termasuk browser 1044 pass / 12 skip. Jangan mengalihkan bukti browser lama ke SHA baru.
- Forge private coding lab: [draft #3](https://github.com/muhriskiawan23/bor-ai-coding-lab/pull/3), exact tested source `9c0ad5a8defb0b2df88d48b517434415de6d46fc`, [CI 48197498087](https://github.com/muhriskiawan23/bor-ai-coding-lab/actions/runs/48197498087): 46/46 PASS. Persistent SQLite authority menyatukan publisher + transport untuk fixture tetap, session-bound consent, atomic single-use approval, expiry, immutable review digest, revocation di setiap request, no retry, hasil dan reconciliation hold. Tidak ada live publication, arbitrary-code sandbox, atau sambungan runtime main/hosted. PR #2 lama masih draft/open/unmerged; bukan bukti kandidat baru.
- Remaining F2/G2: shared project memory, retention/export/restore acceptance. F4/F6: real persistent cross-capability planning/execution and crash reconciliation, not synthetic task projection. F5: trusted runner isolation, review provenance and scoped handoff from BOR Core to lab plus independent effect verification. F7: hosted schedule/connector consent and recovery. F8: document/image/voice and multimedia coverage/quality/storage safety; no unavailable capability presented as active. UMI: independently observed provider charges, entitlement and model quality/cost benchmarks subject to specific budget authorization. F10: exact hosted integration, performance and evidence-based P0 review, release approval. These gates remain open, not waived by payment exclusion.

No production merge/deploy, migration, paid provider call, payment work, URL Reader modification or BCC work authorized by this checkpoint.
