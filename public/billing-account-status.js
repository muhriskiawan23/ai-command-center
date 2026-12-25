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
    if (pending) return;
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

      }
      if (!document.getElementById('userProfile')?.hidden) { await appendMyPlan(); appendPaymentHistory(); }
      loaded = response.ok;
    } catch {
      summary.textContent = "Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.";
    } finally {
      pending = false;
      refresh.disabled = false;
    }
  }

  async function appendMyPlan() {
    const section = document.createElement("section");
    const title = document.createElement("h3");
    title.textContent = "My Plan";
    section.append(title);
    const note = document.createElement("p");
    section.append(note);
    summary.append(section);
    try {
      const response = await fetch("/api/account/plan", {credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
      if (!response.ok) { note.textContent = "Data paket aktif belum tersedia."; return; }
      const body = await response.json();
      const p = body.account || body;
        const catalog = body.planCatalog || body.catalog;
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
            section.append(list);
            const note = document.createElement("p");
            note.textContent = "Katalog paket, bukan status langganan aktif. Pembelian belum tersedia.";
            section.append(note);
          }
        }
      const quotas = {free:100000000,basic:2000000000,pro:5000000000};
      if (p.authenticated !== true || !Object.hasOwn(quotas,p.plan) || p.quotaBytes !== quotas[p.plan]) throw Error("invalid plan");
      const paid = p.plan !== "free";
      const values = [p.creditsTotal,p.creditsUsed,p.creditsReserved,p.creditsRemaining];
      const known = paid && values.every(v=>Number.isSafeInteger(v)&&v>=0) && values[0]===(p.plan==="basic"?1000:2500) && values[0]===values[1]+values[2]+values[3];
      if (paid && !Number.isSafeInteger(p.expiresAtMs)) throw Error("invalid expiry");
      note.textContent = "Paket: "+p.plan.toUpperCase()+" · Kuota Library: "+(p.quotaBytes>=1000000000?p.quotaBytes/1000000000+" GB":p.quotaBytes/1000000+" MB");
      if(paid){
        const expiry=document.createElement("p");
        expiry.textContent="Berakhir: "+new Date(p.expiresAtMs).toLocaleString("id-ID");
        section.append(expiry);
        const balance=document.createElement("p");
        balance.textContent=known?"Total: "+values[0]+" · Terpakai: "+values[1]+" · Dicadangkan: "+values[2]+" · Tersedia: "+values[3]:"Rincian saldo belum tersedia.";
        section.append(balance);
        if(known){const meter=document.createElement("progress");meter.max=values[0];meter.value=values[1]+values[2];meter.setAttribute("aria-label","Kredit terpakai dan dicadangkan");section.append(meter);}
      }
    } catch { note.textContent = "Data paket aktif belum dapat diverifikasi."; }
  }

  function appendPaymentHistory() {
    const section=document.createElement("section");
    const title=document.createElement("h3"); title.textContent="Payment History";
    const status=document.createElement("p");
    const list=document.createElement("ul");
    const more=document.createElement("button"); more.type="button"; more.textContent="Muat transaksi berikutnya";
    more.hidden=true;
    section.append(title,status,list,more); summary.append(section);
    let cursor=null, busy=false;
    async function load(){
      if(busy)return;
      busy=true;more.disabled=true;status.textContent="Memuat riwayat pembayaran…";
      try{
        const q=new URLSearchParams({limit:"20"});
        if(cursor){q.set("beforeMs",String(cursor.beforeMs));q.set("beforeInvoice",cursor.beforeInvoice);}
        const response=await fetch("/api/account/payments?"+q,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
        if(!response.ok)throw Error("unavailable");
        const body=await response.json();
        if(!Array.isArray(body.items)||body.items.length>20||!body.items.every(p=>p&&/^[A-Za-z0-9]{16,30}$/.test(p.invoiceId)&&["basic","pro"].includes(p.sku)&&Number.isSafeInteger(p.amountIdr)&&p.amountIdr>0&&p.currency==="IDR"&&["payment_verified","refunded"].includes(p.status)&&Number.isSafeInteger(p.verifiedAtMs)&&p.verifiedAtMs>=0&&p.verifiedAtMs<=8640000000000000))throw Error("invalid history");
        if(body.next!==null&&(!body.next||!Number.isSafeInteger(body.next.beforeMs)||body.next.beforeMs<0||!/^[A-Za-z0-9]{16,30}$/.test(body.next.beforeInvoice)||!body.items.length||body.next.beforeMs!==body.items.at(-1).verifiedAtMs||body.next.beforeInvoice!==body.items.at(-1).invoiceId))throw Error("invalid cursor");
        for(const p of body.items){
          const li=document.createElement("li");
          li.textContent=p.invoiceId+" · "+p.sku.toUpperCase()+" · Rp"+p.amountIdr.toLocaleString("id-ID")+" · "+new Date(p.verifiedAtMs).toLocaleString("id-ID")+(p.status==="refunded"?" · Dana dikembalikan":" · Pembayaran terverifikasi");
          list.append(li);
        }
        cursor=body.next;more.hidden=!cursor;
        status.textContent=list.children.length?"Riwayat pembelian terverifikasi.":"Belum ada pembelian terverifikasi.";
      }catch{status.textContent="Riwayat pembayaran belum dapat dimuat.";more.hidden=true;}
      finally{busy=false;more.disabled=false;}
    }
    more.addEventListener("click",load);void load();
  }

  function toggle(force) {
    const open = typeof force === "boolean" ? force : panel.hidden;
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) loadStatus(true);
    else summary.replaceChildren();
  }

  button.addEventListener("click", () => toggle());
  refresh.addEventListener("click", () => loadStatus(true));
})();
