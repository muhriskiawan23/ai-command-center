import { test, expect, loginAs, openSettings, openHistoryOptions } from "./fixtures.js";

const ALICE = { id: "google-sub-alice", email: "alice@example.com", name: "Alice" };
const sentTurns = (call) => call.messages.filter((m) => m.role !== "system").map((m) => m.content);

async function enterGuest(page, app) {
  await page.goto(app.url);
  await page.locator("#continueGuest").click();
  await expect(page.locator("#app")).toBeVisible();
}
async function send(page, text) {
  await page.locator("#prompt").fill(text);
  await page.locator("#send").click();
}

test("akun dapat melihat ringkasan kuota harian dari sidebar, termasuk di mobile", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Tampilkan ringkasan penggunaan saya.");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await page.locator("#userProfile").click();
  await expect(page.locator("#accountDialog")).toBeVisible();
  await page.locator('[data-settings-page="billing"]').click();
  await page.locator("#openUsage").click();
  await expect(page.locator("#usagePanel")).toBeVisible();
  await expect(page.locator("#usageSummary")).toContainText("Akun Google");
  await expect(page.locator("#usageSummary")).toContainText("/ 150 unit");
  await expect(page.locator("#usageRemaining")).toContainText("unit tersisa");
  await expect(page.locator("#usageReset")).toContainText("Reset");
  await expect(page.locator("#usageError")).toBeHidden();
});

test("akun melihat jatah Web Search terpisah ketika fitur diaktifkan", async ({ page, app, context }) => {
  app.env.BOR_SEPARATE_WEB_SEARCH_QUOTA="true";
  app.env.BOR_SEARCH_TURN_DAILY_LIMIT_USER="3";
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await page.locator("#userProfile").click();
  await expect(page.locator("#accountDialog")).toBeVisible();
  await page.locator('[data-settings-page="billing"]').click();
  await page.locator("#openUsage").click();
  await expect(page.locator("#usageRemaining")).toContainText("Web Search: 0 / 3 giliran.");
  await expect(page.locator("#usageSummary")).toContainText("/ 150 unit");
});

test("tiered search displays only the combined Web Search quota, not the internal Exa allowance", async ({ page, app, context }) => {
  Object.assign(app.env,{
    BOR_WEB_SEARCH_MODE:"tiered",BOR_TIERED_SEARCH_ENABLED:"true",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",
    SEARCH_SHARED_BUDGET_ENABLED:"true",BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10"
  });
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await page.locator("#userProfile").click();
  await expect(page.locator("#accountDialog")).toBeVisible();
  const usage=await page.evaluate(async()=>{const r=await fetch("/api/usage");return r.json();});
  expect(usage.features.exaSearch.limit).toBe(3);
  expect(usage.features.webSearch.limit).toBe(10);
  await page.locator('[data-settings-page="billing"]').click();
  await page.locator("#openUsage").click();
  await expect(page.locator("#usageRemaining")).toContainText("Web Search: 0 / 10 giliran.");
  await expect(page.locator("#usageRemaining")).not.toContainText("Exa:");
  await expect(page.locator("#usageRemaining")).not.toContainText("Web Search (gabungan)");
});

test.describe("CHAT — memori percakapan, kegagalan, batas laju", () => {
  test("guest: pesan kedua membawa konteks pesan pertama (multi-turn)", async ({ page, app }) => {
    await enterGuest(page, app);
    await send(page, "Nama saya Budi.");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    await send(page, "Siapa nama saya?");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(2);
    const turns = sentTurns(app.aiCalls.at(-1));
    expect(turns[0]).toBe("Nama saya Budi.");
    expect(turns[1]).toContain("Balasan uji");
    expect(turns.at(-1)).toBe("Siapa nama saya?");
  });

  test("chat baru tidak membawa konteks chat lain", async ({ page, app }) => {
    await enterGuest(page, app);
    await send(page, "Rahasia-chat-satu");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
    await page.locator("#newChat").click();
    await send(page, "Topik lain");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    expect(JSON.stringify(sentTurns(app.aiCalls.at(-1)))).not.toContain("Rahasia-chat-satu");
  });

  test("akun: konteks dimuat dari database untuk giliran berikutnya, juga setelah refresh", async ({ page, app, context }) => {
    await loginAs(context, app, ALICE);
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await send(page, "Kota saya Bogor.");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/c\//);
    await page.reload();
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    await send(page, "Di kota mana saya tinggal?");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(2);
    const turns = sentTurns(app.aiCalls.at(-1));
    expect(turns[0]).toBe("Kota saya Bogor.");
    expect(turns.at(-1)).toBe("Di kota mana saya tinggal?");
  });

  test("REGRESI: mengirim pesan saat riwayat akun masih dimuat tidak menghilangkan jawaban", async ({ page, app, context }) => {
    await loginAs(context, app, ALICE);
    await page.route("**/api/conversations", async (route) => { if (route.request().method() === "GET") await new Promise((r) => setTimeout(r, 800)); await route.continue(); });
    await page.goto(app.url);
    await expect(page.locator("#app")).toBeVisible();
    await send(page, "Dikirim saat riwayat memuat");           // fill menunggu composer terbuka kuncinya
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    await expect(page.locator(".message.user .message-body")).toContainText("Dikirim saat riwayat memuat");
    expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM conversations").get().n).toBe(1);
  });

  test("AI gagal: tampil pesan jelas + Coba lagi; tidak ada yang tersimpan; retry berhasil tanpa duplikat; konteks tetap bersih", async ({ page, app, context }) => {
    await loginAs(context, app, ALICE);
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await send(page, "Pesan pertama berhasil");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    const stored = () => app.db.sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n;
    expect(stored()).toBe(2);

    app.control.aiFail = true;
    await send(page, "Pesan kedua gagal");
    await expect(page.locator(".message.failed")).toHaveCount(1);
    await expect(page.locator(".retry-btn")).toBeVisible();
    await expect(page.locator("#prompt")).toBeEditable();        // composer tidak macet setelah gagal
    expect(stored()).toBe(2);                                    // tidak ada setengah-simpan

    app.control.aiFail = false;
    await page.locator(".retry-btn").click();
    await expect(page.locator(".message.failed")).toHaveCount(0);
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(2);
    await expect(page.locator(".message.user .message-body", { hasText: "Pesan kedua gagal" })).toHaveCount(1); // tidak duplikat
    expect(stored()).toBe(4);

    await send(page, "Pesan ketiga");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(3);
    const turns = sentTurns(app.aiCalls.at(-1));
    expect(turns.filter((t) => t === "Pesan kedua gagal").length).toBe(1);   // hanya satu kali dalam konteks
    expect(turns.join("\n")).not.toContain("Maaf, permintaan gagal");        // pesan error tidak pernah jadi konteks
  });

  test("guest: giliran yang gagal tidak mencemari konteks berikutnya, dan hilang setelah memuat ulang chat", async ({ page, app }) => {
    await enterGuest(page, app);
    await send(page, "Halo pertama");
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    app.control.aiFail = true;
    await send(page, "Yang gagal");
    await expect(page.locator(".message.failed")).toHaveCount(1);
    app.control.aiFail = false;
    await send(page, "Lanjut biasa");                            // tanpa menekan Coba lagi
    await expect(page.locator(".message.assistant:not(#typing)").last()).toContainText("Balasan uji");
    const joined = sentTurns(app.aiCalls.at(-1)).join("\n");
    expect(joined).toContain("Halo pertama");
    expect(joined).not.toContain("Yang gagal");
    expect(joined).not.toContain("Maaf, permintaan gagal");
  });

  test.describe("batas laju", () => {
    test.use({ harnessOptions: { chatLimit: 1 } });
    test("429 ditampilkan sebagai pesan yang bisa dipahami dan bisa dicoba lagi", async ({ page, app }) => {
      await enterGuest(page, app);
      await send(page, "Pertama");
      await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
      await send(page, "Kedua");
      await expect(page.locator(".message.failed")).toContainText("Terlalu banyak permintaan");
      await expect(page.locator(".retry-btn")).toBeVisible();
    });
  });
});

test("pengguna dapat menghentikan generasi aktif tanpa menyimpan giliran parsial", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  app.control.aiHang = true;
  await page.locator("#prompt").fill("Permintaan yang akan dihentikan");
  await page.locator("#send").click();
  await expect(page.locator("#typing")).toBeVisible();
  await expect(page.locator("#stopGeneration")).toBeVisible();
  await page.locator("#stopGeneration").click();
  await expect(page.locator("#stopGeneration")).toBeHidden();
  await expect(page.locator("#send")).toBeVisible();
  await expect(page.locator("#prompt")).toBeEditable();
  await expect(page.locator("#typing")).toHaveCount(0);
  await expect(page.locator(".message.failed")).toHaveCount(0);
  await expect(page.locator("#toast")).toContainText("Generasi dihentikan");
  expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n).toBe(0);
  expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM conversations").get().n).toBe(0);
  await expect.poll(() => app.db.sqlite.prepare("SELECT COALESCE(SUM(units), 0) n FROM daily_usage").get().n, { timeout: 5000 }).toBe(0);
  app.control.aiHang = false;
});

test("akun: respons hilang setelah server menyimpan chat; retry memakai request ID sama dan tidak menggandakan giliran", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  let loseFirstResponse = true;
  await page.route("**/api/chat", async (route) => {
    if (loseFirstResponse) {
      loseFirstResponse = false;
      await route.fetch(); // Worker menyelesaikan dan menyimpan giliran, tetapi respons tidak sampai ke browser.
      await route.abort();
      return;
    }
    await route.continue();
  });
  await send(page, "Permintaan yang responsnya hilang");
  await expect(page.locator(".message.failed")).toBeVisible();
  await expect(page.locator(".retry-btn")).toBeVisible();
  expect(app.db.sqlite.prepare("SELECT COUNT(*) AS n FROM messages").get().n).toBe(2);
  const aiCallsBeforeRetry = app.aiCalls.length;
  await page.locator(".retry-btn").click();
  await expect(page.locator(".message.failed")).toHaveCount(0);
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  expect(app.aiCalls.length).toBe(aiCallsBeforeRetry);
  expect(app.db.sqlite.prepare("SELECT COUNT(*) AS n FROM messages").get().n).toBe(2);
});

test("server macet: permintaan dibatalkan setelah batas waktu, ada pesan jelas + Coba lagi, composer tidak terkunci selamanya", async ({ page, app }) => {
  await page.clock.install();
  await page.goto(app.url);
  await page.locator("#continueGuest").click();
  app.control.aiHang = true;                                   // server tidak pernah menjawab
  await page.locator("#prompt").fill("Tolong jawab");
  await page.locator("#send").click();
  await expect(page.locator("#typing")).toBeVisible();
  await page.clock.fastForward(151_000);                      // melewati CHAT_TIMEOUT_MS
  await expect(page.locator(".message.failed")).toContainText("terlalu lama merespons");
  await expect(page.locator(".retry-btn")).toBeVisible();
  await expect(page.locator("#prompt")).toBeEditable();
  await expect(page.locator("#send")).toBeEnabled();
  app.control.aiHang = false;
  await page.locator(".retry-btn").click();
  await expect(page.locator(".message.assistant:not(#typing):not(.failed)")).toHaveCount(1);
});

test.describe("batas harian", () => {
  test.use({ harnessOptions: { extraEnv: { DAILY_LIMIT_GUEST: "1" } } });
  test("saat batas tercapai: pesan jelas dengan arahan masuk Google, tanpa tombol Coba lagi, kolom ketik tetap normal", async ({ page, app }) => {
    await page.goto(app.url);
    await page.locator("#continueGuest").click();
    await page.locator("#prompt").fill("Pesan pertama");
    await page.locator("#send").click();
    await expect(page.locator(".message.assistant:not(#typing):not(.failed)")).toHaveCount(1);
    await page.locator("#prompt").fill("Pesan kedua");
    await page.locator("#send").click();
    await expect(page.locator(".message.failed")).toContainText("Batas harian tamu tercapai");
    await expect(page.locator(".message.failed")).toContainText("Masuk dengan Google");
    await expect(page.locator(".retry-btn")).toHaveCount(0);
    await expect(page.locator("#prompt")).toBeEditable();
    await expect(page.locator("#send")).toBeEnabled();
  });
});

test.describe("pembaca link", () => {
  const PAGE = '<html><head><title>Judul &lt;img src=x onerror=window.__xss=1&gt; Aman</title></head><body><p>Isi halaman yang cukup panjang supaya dianggap berisi teks yang berguna oleh pembaca link.</p></body></html>';
  test.use({ harnessOptions: { extraEnv: { URL_READER_ENABLED: "true", LINK_FETCHER: async (url) => url.includes("rusak") ? new Response("x", { status: 500 }) : new Response(PAGE, { headers: { "content-type": "text/html" } }) } } });

  test("jawaban menampilkan tautan yang berhasil dan yang gagal beserta alasannya; judul berbahaya tampil sebagai teks", async ({ page, app }) => {
    await page.goto(app.url);
    await page.locator("#continueGuest").click();
    await page.locator("#prompt").fill("Tolong ringkas https://contoh.id/a dan https://rusak.id/b");
    await page.locator("#send").click();
    await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
    const sources = page.locator(".sources");
    await expect(sources).toBeVisible();
    await expect(sources).toContainText("Sumber dan status pembacaan:");
    await expect(sources.locator(".source.ok")).toContainText("contoh.id");
    await expect(sources.locator(".source.fail")).toContainText("rusak.id");
    await expect(sources.locator(".source.fail")).toContainText("500");
    await expect(sources).toContainText("<img src=x");                         // tampil sebagai teks
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    expect(await page.locator(".sources img").count()).toBe(0);
    await expect(page.locator("#prompt")).toBeEditable();
  });
});

test("chat uses automatic focus without a separate tools menu", async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator("#continueGuest").click();
  await expect(page.locator("#toolsMenu")).toHaveCount(0);
  const posts = [];
  page.on("request", (r) => { if (r.url().endsWith("/api/chat") && r.method() === "POST") posts.push(JSON.parse(r.postData())); });
  await page.locator("#prompt").fill("Compare these two options");
  await page.locator("#send").click();
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  expect(posts[0].agent).toBe("coordinator");
});



test("akun: pencarian riwayat menemukan percakapan berdasarkan isi pesan dan dapat di-reset", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Cari-frasa-unik untuk pengujian riwayat");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await page.locator("#historySearch").fill("frasa-unik");
  await page.locator("#historySearchForm").evaluate(form => form.requestSubmit());
  await expect(page.locator(".history-row")).toHaveCount(1);
  await expect(page.locator(".history-item")).toContainText("Cari-frasa-unik");
  await page.locator("#historySearch").press("Escape");
  await expect(page.locator("#historySearch")).toHaveValue("");
  await expect(page.locator(".history-row")).toHaveCount(1);
});

test("akun: judul percakapan dapat diubah dan tetap tersimpan setelah reload", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Judul awal percakapan");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  // Mobile/tablet layouts keep conversation history inside the closed navigation drawer.
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();

  page.on("dialog", (dialog) => dialog.accept("Judul hasil edit"));
  await openHistoryOptions(page,"Judul awal percakapan");
  const renameSaved=page.waitForResponse(response=>response.request().method()==="PATCH"&&response.url().includes("/api/conversations/")&&response.ok());
  await page.getByRole("button", { name: "Ubah judul Judul awal percakapan" }).click();
  await expect(page.locator(".history-item")).toContainText("Judul hasil edit");
  await renameSaved;
  await expect(page.locator("#historyStatus")).toContainText(/Change saved|Perubahan tersimpan/);

  await page.reload();
  await expect(page.locator(".history-item")).toContainText("Judul hasil edit");
  expect(app.db.sqlite.prepare("SELECT title FROM conversations").get().title).toBe("Judul hasil edit");
});


test("akun: pesan terakhir dapat diedit dan jawaban dapat dibuat ulang", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Pertanyaan versi awal");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  await expect(page.locator(".edit-message")).toBeVisible();
  await expect(page.locator(".regenerate-message")).toBeVisible();

  page.once("dialog", dialog => dialog.accept("Pertanyaan versi edit"));
  await page.locator(".edit-message").click();
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  await expect(page.locator(".message.user .message-text")).toContainText("Pertanyaan versi edit");
  expect(app.db.sqlite.prepare("SELECT content FROM messages WHERE role = 'user'").all().map(r => r.content)).toEqual(["Pertanyaan versi edit"]);

  await page.locator(".regenerate-message").click();
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n).toBe(2);
  expect(app.db.sqlite.prepare("SELECT content FROM messages WHERE role = 'user'").get().content).toBe("Pertanyaan versi edit");
  expect(app.aiCalls.length).toBe(3);
});


test("akun: percakapan dapat disematkan, diprioritaskan, dan tetap tersimpan setelah reload", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Percakapan yang akan disematkan");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await page.locator("#newChat").click();
  await send(page, "Percakapan terbaru");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await openHistoryOptions(page,"Percakapan yang akan disematkan");
  await page.getByRole("button", { name: "Sematkan Percakapan yang akan disematkan" }).click();
  await expect(page.locator(".history-item").first()).toContainText("Percakapan yang akan disematkan");
  await openHistoryOptions(page,"Percakapan yang akan disematkan");
  await expect(page.getByRole("button", { name: "Lepas sematan Percakapan yang akan disematkan" })).toBeVisible();
  await page.reload();
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await expect(page.locator(".history-item").first()).toContainText("Percakapan yang akan disematkan");
  await openHistoryOptions(page,"Percakapan yang akan disematkan");
  await expect(page.getByRole("button", { name: "Lepas sematan Percakapan yang akan disematkan" })).toBeVisible();
  expect(app.db.sqlite.prepare("SELECT pinned FROM conversations WHERE title = ?").get("Percakapan yang akan disematkan").pinned).toBe(1);
});



test("akun: ekspor percakapan mengunduh seluruh pesan yang dimuat dan menyertakan peringatan privasi", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Pesan privat untuk ekspor");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  const exportButton = page.locator("#exportConversation");
  await expect(exportButton).toBeVisible();
  await expect(exportButton).toBeEnabled();

  const downloadPromise = page.waitForEvent("download");
  await exportButton.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^bor-ai-pesan-privat-untuk-ekspor\.txt$/);
  const filePath = await download.path();
  const { readFile } = await import("node:fs/promises");
  const exported = await readFile(filePath, "utf8");
  expect(exported).toContain("BOR AI — Ekspor Percakapan");
  expect(exported).toContain("Pesan privat untuk ekspor");
  expect(exported).toContain("CATATAN PRIVASI");
  expect(exported).toContain("BOR AI");
});

test("akun: percakapan dapat diarsipkan dan dipulihkan dari tampilan arsip", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page, "Percakapan untuk diarsipkan");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  await openHistoryOptions(page,"Percakapan untuk diarsipkan");
  await page.getByRole("button", { name: "Arsipkan Percakapan untuk diarsipkan" }).click();
  await expect(page.getByRole("button", { name: "Arsipkan Percakapan untuk diarsipkan" })).toHaveCount(0);
  await openSettings(page);
  await page.locator("#toggleArchived").click();
  await openHistoryOptions(page,"Percakapan untuk diarsipkan");
  await expect(page.getByRole("button", { name: "Pulihkan dari arsip Percakapan untuk diarsipkan" })).toBeVisible();
  await openHistoryOptions(page,"Percakapan untuk diarsipkan");
  await page.getByRole("button", { name: "Pulihkan dari arsip Percakapan untuk diarsipkan" }).click();
  await expect(page.getByRole("button", { name: "Pulihkan dari arsip Percakapan untuk diarsipkan" })).toHaveCount(0);
  await openSettings(page);
  await page.locator("#toggleArchived").click();
  await openHistoryOptions(page,"Percakapan untuk diarsipkan");
  await expect(page.getByRole("button", { name: "Arsipkan Percakapan untuk diarsipkan" })).toBeVisible();
  expect(app.db.sqlite.prepare("SELECT archived FROM conversations WHERE title = ?").get("Percakapan untuk diarsipkan").archived).toBe(0);
});


test("akun: riwayat lebih dari 100 percakapan dapat dimuat bertahap dari sidebar", async ({ page, app, context }) => {
  await loginAs(context, app, ALICE);
  const insert = app.db.sqlite.prepare("INSERT INTO conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,?,?,?)");
  for (let i = 0; i < 103; i++) {
    const id = "conv-pagination-" + String(i).padStart(4, "0");
    insert.run(id, ALICE.id, "Riwayat paginasi " + i, 1000 + i, 1000 + i);
  }
  await page.goto(app.url);
  await expect(page.locator(".history-row")).toHaveCount(100);
  // On phone/tablet the sidebar drawer starts closed and inert; open it before interacting with history controls.
  if (page.viewportSize().width <= 1024) await page.locator("#menuBtn").click();
  const more = page.getByRole("button", { name: "Muat lebih banyak percakapan" });
  await expect(more).toBeVisible();
  await more.click();
  await expect(page.locator(".history-row")).toHaveCount(103);
  await expect(more).toHaveCount(0);
  await expect(page.locator(".history-item").filter({ hasText: "Riwayat paginasi 0" })).toHaveCount(1);
});


test("news headline is a clickable exact-source link in the response, without a duplicate article panel",async({page,app,context})=>{
  const url="https://publisher.example/berita/article-1";
  const second="https://publisher.example/berita/article-2";
  const answer="1. **Berita ekonomi pertama.** Ringkasan laporan pertama yang tersedia. [1]\n\n2. **Berita ekonomi kedua.** Ringkasan laporan kedua yang tersedia. [2]";
  Object.assign(app.env,{BOR_WEB_SEARCH_MODE:"tiered",BOR_TIERED_SEARCH_ENABLED:"true",BOR_EXA_SEARCH_ENABLED:"true",BOR_SEPARATE_WEB_SEARCH_QUOTA:"true",SEARCH_SHARED_BUDGET_ENABLED:"true",BOR_SEARCH_TURN_DAILY_LIMIT_USER:"10",SEARCH_DAILY_ATTEMPT_LIMIT_TAVILY:"12",TAVILY_API_KEY:"synthetic"});
  app.env.AI={async run(_model,payload){
    if(payload.messages[0].content.includes("Decide if the latest message needs a public web lookup"))return {response:JSON.stringify({search:true,category:"news",query:"Berita ekonomi Indonesia hari ini"})};
    return {response:answer};
  }};
  app.env.SEARCH_FETCHER=async()=>{const now=Date.now();return Response.json({results:[{url,title:"Artikel pertama",content:"Laporan pertama yang tersedia.",published_date:new Date(now-60_000).toISOString()},{url:second,title:"Artikel kedua",content:"Laporan kedua yang tersedia.",published_date:new Date(now-120_000).toISOString()}]});};
  await loginAs(context,app,ALICE);
  await page.goto(app.url);
  await send(page,"Berita ekonomi Indonesia hari ini");
  const reply=page.locator(".message.assistant").last();
  await expect(reply.locator(".message-text").getByRole("link",{name:"Berita ekonomi pertama.",exact:true})).toHaveAttribute("href",url);
  await expect(reply.locator(".message-text").getByRole("link",{name:"Berita ekonomi kedua.",exact:true})).toHaveAttribute("href",second);
  await expect(reply.locator(".message-link-sources")).toHaveCount(0);
  await expect(reply.locator(".message-text ol li")).toHaveCount(2);
});


test("guarded browser stream renders early text, resets draft and renders canonical Markdown once",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const path=typeof input==="string"?input:input.url;
      if(!path?.endsWith("/api/chat"))return original(input,init);
      const encoder=new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        const send=event=>controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));
        send({type:"draft_delta",text:"Early <b>literal</b> text"});
        window.__resetDraftFixture=()=>send({type:"draft_reset"});
        window.__finishDraftFixture=()=>{send({type:"result",status:200,data:{response:"**Canonical answer**",saved:false}});controller.close();};
      }}),{headers:{"Content-Type":"application/x-ndjson"}}));
    };
  });
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page,"Jelaskan contoh secara lengkap.");
  const preview=page.locator("#typing .live-answer-draft");
  await expect(preview).toHaveText("Early <b>literal</b> text");
  await expect(preview.locator("b")).toHaveCount(0);
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(0);
  await page.evaluate(()=>window.__resetDraftFixture());
  await expect(preview).toHaveCount(0);
  await page.evaluate(()=>window.__finishDraftFixture());
  await expect(page.locator(".message.assistant:not(#typing) .message-text strong")).toHaveText("Canonical answer");
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  await expect(page.locator("#typing")).toHaveCount(0);
});

test("live draft renders received bursts promptly, preserves manual scrolling, and jump-to-latest returns to bottom",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const path=typeof input==="string"?input:input.url;
      if(!path?.endsWith("/api/chat"))return original(input,init);
      const encoder=new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        const send=event=>controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));
        const first="Streaming paragraph with detail and examples.\n".repeat(120);
        window.__firstDraftLength=first.length;
        window.__addDraft=()=>send({type:"draft_delta",text:"More verified text.\n".repeat(20)});
        window.__finishDraft=()=>{send({type:"result",status:200,data:{response:"**Canonical answer**",saved:false}});controller.close();};
        send({type:"draft_delta",text:first});
      }}),{headers:{"Content-Type":"application/x-ndjson"}}));
    };
  });
  await page.setViewportSize({width:390,height:740});
  await page.goto(app.url);
  await send(page,"Jelaskan secara lengkap.");
  const draft=page.locator("#typing .live-answer-draft");
  await expect.poll(()=>page.evaluate(()=>{const n=document.querySelector(".live-answer-draft")?.textContent.length||0;return n===window.__firstDraftLength;})).toBe(true);
  await expect.poll(()=>page.evaluate(()=>{const c=document.querySelector("#conversation");return c.scrollHeight-c.clientHeight>400&&c.scrollHeight-c.scrollTop-c.clientHeight<100;})).toBe(true);
  await page.evaluate(()=>document.querySelector("#conversation").scrollTo({top:0,behavior:"instant"}));
  await expect.poll(()=>page.evaluate(()=>document.querySelector("#conversation").scrollTop)).toBeLessThan(100);
  const arrow=page.locator("#jumpToLatest");
  await expect(arrow).toBeVisible();
  await page.evaluate(()=>window.__addDraft());
  await expect.poll(()=>page.evaluate(()=>document.querySelector("#conversation").scrollTop)).toBeLessThan(100);
  await arrow.click();
  await expect.poll(()=>page.evaluate(()=>{const c=document.querySelector("#conversation");return c.scrollHeight-c.scrollTop-c.clientHeight;})).toBeLessThan(100);
  await page.evaluate(()=>window.__finishDraft());
  await expect(page.locator(".message.assistant:not(#typing) .message-text strong")).toHaveText("Canonical answer");
  await expect(draft).toHaveCount(0);
});

test("interrupted NDJSON keeps already visible preview labelled unsaved without persisting it",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const path=typeof input==="string"?input:input.url;
      if(!path?.endsWith("/api/chat"))return original(input,init);
      const encoder=new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        controller.enqueue(encoder.encode(JSON.stringify({type:"draft_delta",text:"Already verified partial text."})+"\n"));
        window.__interruptDraft=()=>controller.close();
      }}),{headers:{"Content-Type":"application/x-ndjson"}}));
    };
  });
  await page.goto(app.url);
  await send(page,"Jelaskan contoh.");
  await expect(page.locator("#typing .live-answer-draft")).toHaveText("Already verified partial text.");
  await page.evaluate(()=>window.__interruptDraft());
  await expect(page.locator(".interrupted-preview")).toHaveText("Already verified partial text.");
  await expect(page.locator(".interrupted-label")).toContainText("belum dikonfirmasi tersimpan");
  await expect(page.locator(".message.assistant.failed .message-text")).toContainText("Aliran jawaban terputus");
  await expect(page.locator(".retry-btn")).toBeVisible();
  await expect(page.locator("#typing")).toHaveCount(0);
});

test("stream cadence displays each received burst promptly and commits the canonical final answer",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const path=typeof input==="string"?input:input.url;
      if(!path?.endsWith("/api/chat"))return original(input,init);
      const encoder=new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        const send=event=>controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));
        const first="A verified stream fragment. ".repeat(5), second="Another verified fragment. ".repeat(5);
        const tail="The validated final tail follows. ".repeat(10);
        window.__cadenceFirst=first.length;
        window.__cadenceReceived=first.length+second.length;
        window.__cadenceFull=first+second+tail;
        window.__cadenceSecond=()=>send({type:"draft_delta",text:second});
        window.__cadenceFinish=()=>{send({type:"result",status:200,data:{response:window.__cadenceFull,saved:false}});controller.close();};
        send({type:"draft_delta",text:first});
      }}),{headers:{"Content-Type":"application/x-ndjson"}}));
    };
  });
  await page.goto(app.url);
  await send(page,"Jelaskan contoh secara lengkap.");
  const draft=page.locator("#typing .live-answer-draft");
  const count=()=>page.evaluate(()=>document.querySelector(".live-answer-draft")?.textContent.length||0);
  await expect.poll(count).toBe(await page.evaluate(()=>window.__cadenceFirst));
  await page.evaluate(()=>window.__cadenceSecond());
  await expect.poll(count).toBe(await page.evaluate(()=>window.__cadenceReceived));
  await page.evaluate(()=>window.__cadenceFinish());
  await expect(page.locator(".message.assistant:not(#typing) .message-text")).toHaveText((await page.evaluate(()=>window.__cadenceFull)).trim());
  await expect(draft).toHaveCount(0);
});

test("a reset immediately discards queued preview text and never animates replacement output",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const path=typeof input==="string"?input:input.url;
      if(!path?.endsWith("/api/chat"))return original(input,init);
      const encoder=new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        const send=event=>controller.enqueue(encoder.encode(JSON.stringify(event)+"\n"));
        send({type:"draft_delta",text:"This preview is no longer valid. ".repeat(40)});
        window.__resetPendingCadence=()=>send({type:"draft_reset"});
        window.__finishPendingCadence=()=>{send({type:"result",status:200,data:{response:"**Verified replacement.**",saved:false}});controller.close();};
      }}),{headers:{"Content-Type":"application/x-ndjson"}}));
    };
  });
  await page.goto(app.url);
  await send(page,"Jelaskan contoh.");
  await expect.poll(()=>page.evaluate(()=>document.querySelector(".live-answer-draft")?.textContent.length||0)).toBeGreaterThan(0);
  await page.evaluate(()=>window.__resetPendingCadence());
  await expect(page.locator(".live-answer-draft")).toHaveCount(0);
  await page.evaluate(()=>window.__finishPendingCadence());
  await expect(page.locator(".message.assistant:not(#typing) .message-text strong")).toHaveText("Verified replacement.");
  await expect(page.locator(".live-answer-draft")).toHaveCount(0);
});

for(const streaming of [false,true]){
  test("non-retryable provider result hides retry control ("+(streaming?"stream":"JSON")+")",async({page,app,context})=>{
    await loginAs(context,app,ALICE);
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    let calls=0;
    await page.route("**/api/chat",async route=>{
      calls++;
      const data={error:"Hasil permintaan AI belum dapat dipastikan. Jangan kirim ulang secara otomatis.",code:"ai_provider_reconciliation_required",retryable:false};
      if(streaming)return route.fulfill({status:200,contentType:"application/x-ndjson",body:JSON.stringify({type:"result",status:503,data})+"\n"});
      return route.fulfill({status:503,json:data});
    });
    await send(page,"Permintaan yang hasilnya belum pasti");
    await expect(page.locator(".message.failed")).toContainText("belum dapat dipastikan");
    await expect(page.locator(".retry-btn")).toHaveCount(0);
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(page.locator("#prompt")).toBeEditable();
    expect(calls).toBe(1);
    expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n).toBe(0);
  });
}
test("non-retryable regeneration restores original turn without preparing a resend",async({page,app,context})=>{
  await loginAs(context,app,ALICE);
  await page.goto(app.url);
  await expect(page.locator("#prompt")).toBeVisible();
  await send(page,"Jawaban pertama");
  await expect(page.locator(".regenerate-message")).toBeVisible();
  const answer=await page.locator(".message.assistant .message-text").innerText();
  let calls=0;
  await page.route("**/api/chat",async route=>{
    calls++;
    return route.fulfill({status:503,json:{error:"Permintaan AI masih diproses. Jangan kirim ulang permintaan ini.",code:"ai_provider_in_flight",retryable:false}});
  });
  await page.locator(".regenerate-message").click();
  await expect(page.locator("#toast")).toContainText("masih diproses");
  await expect(page.locator(".message.assistant .message-text")).toHaveText(answer);
  await expect(page.locator("#prompt")).toHaveValue("");
  await expect(page.locator(".retry-btn")).toHaveCount(0);
  await expect(page.locator("#prompt")).toBeEditable();
  expect(calls).toBe(1);
  expect(app.db.sqlite.prepare("SELECT COUNT(*) n FROM messages").get().n).toBe(2);
});

test("local attempt status check never resends a held chat",async({page,app,context})=>{
 await loginAs(context,app,ALICE);
 await page.goto(app.url);
 await expect(page.locator("#prompt")).toBeVisible();
 let calls=0,checks=0,requestId;
 await page.route("**/api/chat",async route=>{
  calls++;requestId=route.request().postDataJSON().requestId;
  return route.fulfill({status:503,json:{error:"Hasil permintaan AI belum dapat dipastikan.",code:"ai_provider_reconciliation_required",retryable:false}});
 });
 await page.route("**/api/core/chat/attempt-status?*",async route=>{
  checks++;expect(route.request().method()).toBe("GET");
  expect(new URL(route.request().url()).searchParams.get("requestId")).toBe(requestId);
  return route.fulfill({status:200,json:{version:1,status:checks===1?"held":"saved",providerOutcomeVerified:false,executionAuthorized:false}});
 });
 await send(page,"Permintaan yang tertahan");
 await expect(page.locator(".attempt-status-btn")).toBeVisible();
 await expect(page.locator(".retry-btn")).toHaveCount(0);
 await page.locator(".attempt-status-btn").click();
 await expect(page.locator(".attempt-status-result")).toContainText("Hasil provider belum terverifikasi");
 await page.locator(".attempt-status-btn").click();
 await expect(page.locator(".attempt-status-result")).toContainText("Jawaban tercatat di riwayat");
 await expect(page.locator(".retry-btn")).toHaveCount(0);
 expect(calls).toBe(1);expect(checks).toBe(2);
});
