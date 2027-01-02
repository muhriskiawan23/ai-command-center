(() => {
  "use strict";
  const tr = value => window.BORLocale?.translate(value) ?? value;
  const CHECKOUT = "/api/billing/doku/checkout";
  let KEY = "borDokuSandboxInvoice", live = false;
  const $ = id => document.getElementById(id);
  const root = $("dokuSandbox");
  if (!root) return;
  const link = $("dokuPayLink"), check = $("dokuCheck"), status = $("dokuStatus"), plan = $("dokuPlan");
  const buttons = [...document.querySelectorAll("[data-doku-sku]")];
  const notice = $("dokuServiceNotice"), login = $("dokuLogin");
  const availability = [...document.querySelectorAll("[data-doku-availability]")];
  let available = false;
  const resume = $("dokuResume");
  let resumeSku;
  const store = {
    get() { try { return localStorage.getItem(KEY); } catch { return null; } },
    set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch {} }
  };
  const validInvoice = value => typeof value === 'string' && (live ? /^borprd1[a-f0-9]{23}$/ : /^[A-Za-z0-9]{16,30}$/).test(value);
  let invoice = store.get(), buying = false;
  if (!validInvoice(invoice)) invoice = null;

  const post = (url, body) => fetch(url, { method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });

  async function refreshPlan() {
    try {
      const response = await fetch("/api/account/plan", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) { plan.textContent = ""; return; }
      const body = await response.json();
      const p = body.account || body;
      plan.textContent = tr("Paket akun:") + " " + String(p.plan).toUpperCase() +
        (Number.isSafeInteger(p.creditsRemaining) && p.plan !== "free" ? " · " + tr("Sisa kredit:") + " " + p.creditsRemaining : "");
    } catch { plan.textContent = ""; }
  }

  const errors = {
    login_required: "Masuk dengan akun Google di halaman utama terlebih dahulu.",
    subscription_active: "Akun ini masih memiliki paket aktif.",
    upgrade_scheduled: "Upgrade ke Pro sudah dijadwalkan.",
    payment_pending: "Masih ada tagihan yang belum selesai. Cek status pembayaran sebelum membuat tagihan baru.",
    payment_review: "Tagihan perlu ditinjau. Jangan buat tagihan lain; hubungi dukungan.",
    checkout_unconfirmed: "Pembuatan tagihan DOKU belum terkonfirmasi. Jangan bayar atau buat tagihan lain; cek statusnya.",
    reconciliation_unavailable: "Status pembayaran belum terkonfirmasi. Tagihan tetap dilindungi dari pembelian ganda.",
    unknown_invoice: "Tagihan ini tidak ditemukan untuk akun yang sedang masuk.",
    plan_change_pending: "Akun memiliki perubahan paket terjadwal.",
    cancellation_scheduled: "Aktifkan kembali langganan sebelum membeli paket.",
    rate_limited: "Terlalu banyak permintaan. Coba lagi sebentar."
  };

  function errorMessage(body, fallback) {
    const urlIssue = ["checkout_url", "checkout_url_missing", "checkout_url_syntax", "checkout_url_origin", "checkout_url_path"].includes(body.diagnosticCode);
    const base = urlIssue && body.error === "checkout_unconfirmed"
      ? "Tagihan terdaftar, tetapi alamat halaman pembayaran belum bisa digunakan. Jangan buat tagihan lain."
      : errors[body.error] || fallback;
    const localized = tr(base);
    const code = body.providerHttpStatus;
    if (Number.isInteger(code) && code >= 300 && code <= 599) return localized + " (DOKU HTTP " + code + ").";
    const diagnostic = body.diagnosticCode;
    const labels = {
      signing: "SIGNING", transport: "TRANSPORT", timeout: "TIMEOUT",
      response_format: "RESPONSE_FORMAT", checkout_mismatch: "CHECKOUT_MISMATCH",
      checkout_url: "CHECKOUT_URL", checkout_url_missing: "CHECKOUT_URL_MISSING", checkout_url_syntax: "CHECKOUT_URL_SYNTAX",
      checkout_url_origin: "CHECKOUT_URL_ORIGIN", checkout_url_path: "CHECKOUT_URL_PATH", session: "SESSION", invoice_read: "INVOICE_READ",
      settlement: "SETTLEMENT", subscription_read: "SUBSCRIPTION_READ"
    };
    return Object.hasOwn(labels, diagnostic) ? localized + " (" + tr("Kode:") + " " + labels[diagnostic] + ")." : localized;
  }

  function showCheckoutLink(value) {
    const url = new URL(value);
    if (!(live ? url.origin === "https://checkout.doku.com" : ["https://sandbox.doku.com", "https://staging.doku.com"].includes(url.origin)) || url.username || url.password || !(live || url.origin === "https://staging.doku.com" ? /^\/checkout-link-v2\/[A-Za-z0-9._~+=-]+\/?$/ : /^\/checkout(?:[-/][A-Za-z0-9._~+=-]+)+\/?$/).test(url.pathname) || url.search || url.hash) throw Error("unexpected checkout URL");
    link.href = url.href;
    link.hidden = false;
    return url.href;
  }
  function openCheckout(value) {
    const url = showCheckoutLink(value);
    status.textContent = tr('Mengarahkan ke halaman pembayaran DOKU…');
    try { window.location.assign(url); }
    catch { status.textContent = tr('Jika tidak dialihkan, buka tautan pembayaran DOKU.'); }
  }
  function setResume(body) {
    resumeSku = body.resumeAvailable === true && ["basic", "pro"].includes(body.sku) ? body.sku : null;
    if (resume) resume.hidden = !resumeSku;
  }
  async function buy(sku, retry = false) {
    if (!available || buying) return;
    root.scrollIntoView?.({block:"nearest",behavior:document.documentElement?.dataset.motion==="reduced"?"auto":"smooth"});
    buying = true;
    buttons.forEach(b => { b.disabled = true; });
    if (resume) resume.disabled = true;
    if (!retry) link.hidden = true;
    status.textContent = tr(retry ? (live ? "Membuka kembali tagihan…" : "Membuka kembali tagihan uji…") : (live ? "Membuat tagihan…" : "Membuat tagihan uji…"));
    try {
      const response = await post(CHECKOUT, retry ? { sku, resume: true, invoiceId: invoice } : { sku });
      const body = await response.json();
      if (validInvoice(body.invoiceId)) { invoice = body.invoiceId; store.set(invoice); check.hidden = false; }
      setResume(body);
      if (!response.ok) {
        status.textContent = errorMessage(body, "Tagihan belum dapat dibuat.");
        if (response.status === 409 && body.error === "payment_pending" && validInvoice(body.invoiceId) && body.sku === sku && body.resumeAvailable === true) await checkStatus(true);
        return;
      }
      if ((live ? body.sandbox !== false || body.production !== true : body.sandbox !== true || body.production === true) || !validInvoice(body.invoiceId)) throw Error("invalid checkout response");
      if (resume) resume.hidden = true;
      openCheckout(body.checkoutUrl);
    } catch { status.textContent = tr("Tagihan belum dapat dibuat."); }
    finally { buying = false; buttons.forEach(b => { b.disabled = false; }); if (resume) resume.disabled = false; }
  }

  const results = {
    paid: "Pembayaran terverifikasi.", already_paid: "Pembayaran terverifikasi.",
    pending: "Pembayaran belum diterima.", unconfirmed: "Status belum dapat dipastikan. Coba lagi.",
    not_paid: "Pembayaran gagal atau kedaluwarsa.", refunded: "Dana dikembalikan.",
    review: "Pembayaran perlu ditinjau. Hubungi support@getborai.com."
  };

  async function checkStatus(redirect = false) {
    if (!invoice) return;
    check.disabled = true;
    try {
      const response = await post("/api/billing/doku/reconcile", { invoiceId: invoice });
      const body = await response.json();
      if (!response.ok) { status.textContent = errorMessage(body, "Status belum dapat dimuat."); return; }
      status.textContent = Number.isSafeInteger(body.startsAtMs)
        ? tr("Pembayaran terverifikasi. Paket berikutnya aktif mulai") + " " + new Date(body.startsAtMs).toLocaleString(window.BORLocale?.current || "id-ID") + "."
        : tr(results[body.status] || "Status belum dapat dipastikan.");
      if (body.status === "pending") {
        setResume(body);
        if (body.checkoutUrl) { showCheckoutLink(body.checkoutUrl); if (resume) resume.hidden = true; status.textContent = tr("Tagihan belum dibayar. Buka halaman pembayaran DOKU."); if (redirect === true) openCheckout(body.checkoutUrl); }
        else if (resumeSku) status.textContent = tr("Tagihan belum dibayar. Buka kembali tagihan untuk melanjutkan.");
        else if (link.hidden) status.textContent = tr("Pembayaran belum diterima. Jika link lama tidak tersedia, tunggu sampai tagihan kedaluwarsa.");
      }
      if (["paid", "already_paid", "not_paid", "refunded"].includes(body.status)) {
        link.hidden = true; check.hidden = true; setResume({}); invoice = null; store.set(null);
        await refreshPlan();
      }
    } catch { status.textContent = tr("Status belum dapat dimuat."); }
    finally { check.disabled = false; }
  }

  (async () => {
    try {
      const response = await fetch(CHECKOUT, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw Error("unavailable");
      const body = await response.json();
      if (body.enabled !== true || !(body.sandbox === true && body.production !== true || body.sandbox === false && body.production === true)) throw Error("unavailable");
      available = true;
      live = body.production === true;
      if (live) { KEY = "borDokuProductionInvoice"; invoice = store.get(); if (!validInvoice(invoice)) invoice = null; }
      const title = $("dokuSandboxTitle"), mode = $("dokuModeNotice");
      if (title) title.textContent = tr(live ? "Pembayaran DOKU" : "Uji pembayaran DOKU Sandbox");
      if (mode) { mode.hidden = live; mode.textContent = tr(live ? "" : "Lingkungan uji. Jangan bayar dengan uang asli."); }
      for (const cell of availability) cell.textContent = tr(live ? "Checkout tersedia" : "Uji coba saja");
      if (notice) notice.textContent = tr(live ? "Pembelian Basic dan Pro tersedia melalui pembayaran DOKU." : "Staging: pembelian uji Basic dan Pro tersedia melalui DOKU Sandbox. Pembayaran nyata belum aktif.");
      const caption = $("dokuPackageCaption");
      if (caption) caption.textContent = tr(live ? "Free tersedia tanpa pembayaran. Pilih Basic atau Pro untuk pembayaran DOKU." : "Free tersedia tanpa pembayaran. Gunakan tombol uji pada kartu paket untuk Basic dan Pro; transaksi nyata belum aktif.")
      for (const b of buttons) { b.disabled = false; b.textContent = tr((live ? "Pilih " : "Uji beli ") + String(b.getAttribute("data-doku-sku")).toUpperCase()); }
      if (live) { if (link) link.textContent = tr("Lanjutkan pembayaran DOKU"); if (resume) resume.textContent = tr("Buka kembali tagihan"); }
    } catch {
      available = false;
      if (notice) notice.textContent = tr("Checkout belum tersedia untuk sesi ini. Masuk ke akun BOR AI untuk memeriksa akses pembayaran.");
      if (login) login.hidden = false;
      for (const cell of availability) cell.textContent = tr("Belum tersedia untuk sesi ini");
      for (const b of buttons) b.disabled = true;
      return;
    }
    root.hidden = false;
    buttons.forEach(b => b.addEventListener("click", () => buy(b.getAttribute("data-doku-sku"))));
    check.addEventListener("click", () => checkStatus());
    if (resume) resume.addEventListener("click", () => { if (resumeSku && invoice) buy(resumeSku, true); });
    check.hidden = !invoice;
    await refreshPlan();
  })();
})();
