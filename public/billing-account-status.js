(() => {
  "use strict";

  const button = document.getElementById("openBillingStatus");
  const panel = document.getElementById("billingStatusPanel");
  const summary = document.getElementById("billingStatusSummary");
  const refresh = document.getElementById("refreshBillingStatus");
  if (!button || !panel || !summary || !refresh) return;

  const labels = {
    not_enrolled: "Akun ini belum terdaftar untuk layanan billing.",
    under_review: "Status akun sedang ditinjau.",
    blocked: "Layanan billing untuk akun ini belum tersedia."
  };

  let pending = false;
  let loaded = false;

  async function loadStatus(force = false) {
    if (pending || (loaded && !force)) return;
    pending = true;
    refresh.disabled = true;
    summary.textContent = "Memeriksa status akun…";

    try {
      const response = await fetch("/api/billing/account", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        cache: "no-store"
      });

      let body = null;
      try { body = await response.json(); } catch {}

      if (response.status === 401) {
        summary.textContent = "Sesi Google tidak aktif. Masuk kembali untuk memeriksa status akun.";
      } else if (response.status === 404) {
        summary.textContent = "Pemeriksaan status akun belum tersedia di server.";
      } else if (!response.ok) {
        summary.textContent = "Status akun belum dapat dimuat. Coba lagi sebentar.";
      } else if (!body || typeof body.accountStatus !== "string" ||
                 !Object.hasOwn(labels, body.accountStatus) ||
                 body.billingReady !== false ||
                 body.commercialEntitlement !== false ||
                 body.credits !== null ||
                 body.productionCheckoutEnabled !== false ||
                 body.realCreditsGranted !== false ||
                 body.realSubscriptionEnabled !== false) {
        summary.textContent = "Respons status akun tidak valid. Data billing tidak ditampilkan.";
      } else {
        summary.textContent = labels[body.accountStatus];
        const catalog = body.planCatalog;
        if (catalog?.checkoutEnabled === false && Array.isArray(catalog.plans)) {
          const plans = catalog.plans;
          const valid = plans.length === 3 && plans.every((p,i) =>
            p?.sku === ["free","basic","pro"][i] &&
            typeof p.priceUsd === "string" && /^\d+(\.\d{2})?$/.test(p.priceUsd) &&
            Number.isSafeInteger(p.amountIdr) && p.amountIdr >= 0 &&
            (p.credits === null || (Number.isSafeInteger(p.credits) && p.credits > 0)) &&
            Number.isSafeInteger(p.quotaBytes) && p.quotaBytes > 0);
          if (valid) {
            const list = document.createElement("ul");
            for (const p of plans) {
              const item = document.createElement("li");
              const name = p.sku[0].toUpperCase() + p.sku.slice(1);
              const storage = p.quotaBytes >= 1000000000 ? p.quotaBytes / 1000000000 + " GB" : p.quotaBytes / 1000000 + " MB";
              item.textContent = name + " · US$" + p.priceUsd + " · Rp" + p.amountIdr.toLocaleString("id-ID") + (p.credits === null ? "" : " · " + p.credits.toLocaleString("id-ID") + " kredit / 30 hari") + " · Library (rencana): " + storage;
              list.append(item);
            }
            summary.append(list);
            const note = document.createElement("p");
            note.textContent = "Katalog paket, bukan status langganan aktif. Pembelian belum tersedia.";
            summary.append(note);
          }
        }
      }
      loaded = response.ok;
    } catch {
      summary.textContent = "Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.";
    } finally {
      pending = false;
      refresh.disabled = false;
    }
  }

  function toggle(force) {
    const open = typeof force === "boolean" ? force : panel.hidden;
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) loadStatus();
  }

  button.addEventListener("click", () => toggle());
  refresh.addEventListener("click", () => loadStatus(true));
})();
