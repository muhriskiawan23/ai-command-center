# Pilot BOR Forge dari akun BOR AI

Tautan **BOR Forge** di sidebar chat menggunakan sesi BOR AI yang sudah ada. Pilot diarahkan ke satu akun dan satu repo privat `muhriskiawan23/bor-ai-coding-lab`. Browser menampilkan usulan, diff, hasil tes, dan target aksi sebelum meminta persetujuan. Persetujuan sekali pakai terikat ke sesi, run, aksi, dan rencana yang diperiksa.

## Konfigurasi staging

- Worker BOR AI staging memerlukan `BOR_FORGE_PILOT_ENABLED=true`, `BOR_FORGE_PILOT_USER_ID`, rahasia `BOR_FORGE_BRIDGE_SECRET`, dan service binding `BOR_FORGE_RUNNER` ke `relay-worker.mjs`.
- Relay privat menggunakan rahasia penandatanganan yang sama dan endpoint HTTPS `/v1/rpc` yang dikelola operator. `FORGE_LAB_ENDPOINT`, `FORGE_ACCESS_CLIENT_ID`, dan `FORGE_ACCESS_CLIENT_SECRET` menghubungkannya ke endpoint yang dilindungi Cloudflare Access.
- Jalankan `node tools/forge/lab-runner.mjs` di host Lab dengan ID akun pilot serta rahasia yang sama. Tetapkan `FORGE_LAB_CHECKOUT` ke worktree Forge Lab yang memuat workflow coding. Runner mendengarkan di `127.0.0.1:4182` dan memakai konfigurasi Sol, Docker, GitHub App, dan Cloudflare staging dari Forge Lab. UI hanya menawarkan aksi yang dikonfigurasi di runner.

Setel `FORGE_ENABLE_CODING=1` hanya jika panggilan Sol untuk pilot sudah diizinkan. Runner staging memakai versi Worker yang telah diunggah dan bukti upload yang terikat ke commit merge.

## Verifikasi offline

`node --test tests/forge-account-pilot.test.js` menggunakan jalur sesi Worker yang sebenarnya, database lokal, dan runner yang menjalankan logika persetujuan. Aksi GitHub dan Cloudflare dipalsukan oleh fixture.
