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
      if (response.ok) { await appendMyPlan(); appendPaymentHistory(); appendLibrary(); }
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
        if(!Array.isArray(body.items)||body.items.length>20||!body.items.every(p=>p&&/^[A-Za-z0-9]{16,30}$/.test(p.invoiceId)&&["basic","pro"].includes(p.sku)&&Number.isSafeInteger(p.amountIdr)&&p.amountIdr>0&&p.currency==="IDR"&&p.status==="payment_verified"&&Number.isSafeInteger(p.verifiedAtMs)&&p.verifiedAtMs>=0&&p.verifiedAtMs<=8640000000000000))throw Error("invalid history");
        if(body.next!==null&&(!body.next||!Number.isSafeInteger(body.next.beforeMs)||body.next.beforeMs<0||!/^[A-Za-z0-9]{16,30}$/.test(body.next.beforeInvoice)||!body.items.length||body.next.beforeMs!==body.items.at(-1).verifiedAtMs||body.next.beforeInvoice!==body.items.at(-1).invoiceId))throw Error("invalid cursor");
        for(const p of body.items){
          const li=document.createElement("li");
          li.textContent=p.invoiceId+" · "+p.sku.toUpperCase()+" · Rp"+p.amountIdr.toLocaleString("id-ID")+" · "+new Date(p.verifiedAtMs).toLocaleString("id-ID")+" · Pembayaran terverifikasi";
          list.append(li);
        }
        cursor=body.next;more.hidden=!cursor;
        status.textContent=list.children.length?"Riwayat pembelian terverifikasi.":"Belum ada pembelian terverifikasi.";
      }catch{status.textContent="Riwayat pembayaran belum dapat dimuat.";more.hidden=true;}
      finally{busy=false;more.disabled=false;}
    }
    more.addEventListener("click",load);void load();
  }

  function appendLibrary(){
    const section=document.createElement("section");
    const title=document.createElement("h3");title.textContent="Library";
    const status=document.createElement("p");status.setAttribute("role","status");
    section.append(title,status);summary.append(section);
    const controls=document.createElement("div");controls.hidden=true;
    const search=document.createElement("input");search.type="search";search.placeholder="Cari file";search.maxLength=255;search.setAttribute("aria-label","Cari file Library");
    const find=document.createElement("button");find.type="button";find.textContent="Cari";
    const upload=document.createElement("input");upload.type="file";upload.setAttribute("aria-label","Pilih file untuk upload");
    const meter=document.createElement("progress");meter.setAttribute("aria-label","Penggunaan storage");
    const usage=document.createElement("p"),list=document.createElement("ul");
    const more=document.createElement("button");more.type="button";more.textContent="Muat lebih banyak";more.hidden=true;
    controls.append(usage,meter,search,find,upload,list,more);section.append(controls);
    let busy=false,offset=0,query="";
    const fmt=n=>n.toLocaleString("id-ID")+" byte";
    async function request(url,options={}){
      const response=await fetch(url,{credentials:"same-origin",cache:"no-store",...options});
      if(!response.ok)throw Error("unavailable");
      return response.json();
    }
    async function load(reset=true){
      if(busy)return;busy=true;find.disabled=upload.disabled=more.disabled=true;
      if(reset){offset=0;query=search.value;list.replaceChildren();}
      status.textContent="Memuat Library…";
      try{
        const data=await request("/api/account/library?"+new URLSearchParams({search:query,offset:String(offset),limit:"30"}));
        if(![100000000,2000000000,5000000000].includes(data.quotaBytes)||![data.usedBytes,data.availableBytes].every(n=>Number.isSafeInteger(n)&&n>=0)||data.availableBytes!==Math.max(0,data.quotaBytes-data.usedBytes)||!Array.isArray(data.files)||data.files.length>30||!data.files.every(f=>f&&/^[a-f0-9]{32}$/.test(f.fileId)&&typeof f.displayName==="string"&&Number.isSafeInteger(f.sizeBytes)&&f.sizeBytes>0))throw Error("invalid library");
        if(data.nextOffset!==null&&data.nextOffset!==offset+30)throw Error("invalid pagination");
        usage.textContent=fmt(data.usedBytes)+" / "+fmt(data.quotaBytes)+" · Tersedia: "+fmt(data.availableBytes);
        meter.max=data.quotaBytes;meter.value=Math.min(data.usedBytes,data.quotaBytes);
        for(const f of data.files){
          const li=document.createElement("li"),label=document.createElement("span");
          label.textContent=f.displayName+" · "+fmt(f.sizeBytes)+" ";
          const link=document.createElement("a");link.href="/api/account/library/files/"+f.fileId;link.textContent="Download";
          const del=document.createElement("button");del.type="button";del.textContent="Hapus";
          del.addEventListener("click",async()=>{if(busy||!window.confirm("Hapus file ini?"))return;busy=true;del.disabled=true;try{await request(link.href,{method:"DELETE"});busy=false;await load();}catch{status.textContent="Penghapusan belum terkonfirmasi.";}finally{busy=false;del.disabled=false;}});
          li.append(label,link,del);list.append(li);
        }
        offset=data.nextOffset;more.hidden=offset===null;controls.hidden=false;
        status.textContent=data.usedBytes>data.quotaBytes?"Storage melebihi kuota. Hapus file sebelum upload baru.":list.children.length?"":"Tidak ada file.";
      }catch{controls.hidden=true;list.replaceChildren();status.textContent="Library belum tersedia atau sesi perlu diperbarui.";}
      finally{busy=false;find.disabled=upload.disabled=more.disabled=false;}
    }
    find.addEventListener("click",()=>load());more.addEventListener("click",()=>load(false));
    upload.addEventListener("change",async()=>{
      const file=upload.files?.[0];if(!file||busy)return;
      if(file.size<1||file.size>20000000||/[^\x20-\x7e]/.test(file.name)){status.textContent="File maksimal 20 MB; nama file sementara harus menggunakan karakter ASCII.";upload.value="";return;}
      busy=true;upload.disabled=true;status.textContent="Mengunggah file…";
      try{await request("/api/account/library/files",{method:"POST",headers:{"X-Library-Filename":file.name,"Content-Type":"application/octet-stream"},body:file});busy=false;await load();}
      catch{status.textContent="Upload belum terkonfirmasi. Periksa Library sebelum mencoba kembali.";}
      finally{busy=false;upload.disabled=false;upload.value="";}
    });
    void load();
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
