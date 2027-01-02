(() => {
  "use strict";
  const button=document.getElementById("openBillingStatus");
  const panel=document.getElementById("billingStatusPanel");
  const summary=document.getElementById("billingStatusSummary");
  const refresh=document.getElementById("refreshBillingStatus");
  if(!button||!panel||!summary||!refresh)return;
  const labels={
    not_enrolled:"Akun ini belum terdaftar untuk layanan billing.",
    under_review:"Status akun sedang ditinjau.",
    blocked:"Layanan billing untuk akun ini belum tersedia."
  };
  let pending=false,checkoutBusy=false;
  let invoiceKey='borDokuSandboxInvoice',live=false;
  const validInvoice=value=>typeof value==='string'&&(live?/^borprd1[a-f0-9]{23}$/:/^[A-Za-z0-9]{16,30}$/).test(value);
  const rememberedInvoice=()=>{try{const value=localStorage.getItem(invoiceKey);return validInvoice(value)?value:null;}catch{return null;}};
  function rememberInvoice(value){try{if(validInvoice(value))localStorage.setItem(invoiceKey,value);else localStorage.removeItem(invoiceKey);}catch{}}
  async function appendMyPlan(onRefresh){
    const section=document.createElement("section"),title=document.createElement("h3"),note=document.createElement("p");
    title.textContent="Subscription";section.append(title,note);summary.append(section);
    try{
      const response=await fetch("/api/account/plan",{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
      if(!response.ok)throw Error("unavailable");
      const body=await response.json(),p=body.account||body,catalog=body.planCatalog||body.catalog;
      const quotas={free:100000000,basic:2000000000,pro:5000000000};
      if(p.authenticated!==true||!Object.hasOwn(quotas,p.plan)||p.quotaBytes!==quotas[p.plan])throw Error("invalid plan");
      // The verified account endpoint is the sole source of current offer prices and credits.
      const offers=new Map();
      if(catalog?.checkoutEnabled===false&&Array.isArray(catalog.plans)){
        for(const item of catalog.plans){
          if(!item||!["free","basic","pro"].includes(item.sku)||offers.has(item.sku)||
             item.quotaBytes!==quotas[item.sku]||!Number.isSafeInteger(item.amountIdr)||
             (item.sku==="free"?(item.amountIdr!==0||item.credits!==null):(item.amountIdr<=0||!Number.isSafeInteger(item.credits)||item.credits<=0||item.periodDays!==30)))throw Error("invalid catalog");
          offers.set(item.sku,item);
        }
      }
      if(offers.size!==3)throw Error("catalog unavailable");
      {
        const list=document.createElement("ul");
        for(const item of offers.values()){
          const li=document.createElement("li");
          li.textContent=item.sku.toUpperCase()+" · Rp"+Number(item.amountIdr).toLocaleString("id-ID")+
            (item.credits===null?"":" · "+Number(item.credits).toLocaleString("id-ID")+" kredit / 30 hari")+
            " · Library "+(item.quotaBytes>=1000000000?item.quotaBytes/1000000000+" GB":item.quotaBytes/1000000+" MB");
          list.append(li);
        }
        section.append(list);
      }
      const storage=p.quotaBytes>=1000000000?p.quotaBytes/1000000000+" GB":p.quotaBytes/1000000+" MB";
      note.textContent="Paket aktif: "+p.plan.toUpperCase()+" · Kapasitas Library: "+storage;
      if(p.plan!=="free"){
        if(!Number.isSafeInteger(p.expiresAtMs))throw Error("invalid expiry");
        const expiry=document.createElement("p");
        expiry.textContent="Berakhir: "+new Date(p.expiresAtMs).toLocaleString("id-ID");section.append(expiry);
        const values=[p.creditsTotal,p.creditsUsed,p.creditsReserved,p.creditsRemaining];
        const total=offers.get(p.plan).credits;
        if(!values.every(v=>Number.isSafeInteger(v)&&v>=0)||values[0]!==total||values[0]!==values[1]+values[2]+values[3])throw Error("invalid credits");
        const balance=document.createElement("p");
        balance.textContent="Kredit: "+values[3].toLocaleString("id-ID")+" tersedia dari "+total.toLocaleString("id-ID")+
          " · Terpakai "+values[1].toLocaleString("id-ID")+" · Dicadangkan "+values[2].toLocaleString("id-ID");
        section.append(balance);
        const meter=document.createElement("progress");meter.max=total;meter.value=values[1]+values[2];
        meter.setAttribute("aria-label","Kredit terpakai dan dicadangkan");section.append(meter);
      }
      if(p.scheduledPlan){
        const scheduled=document.createElement("p");
        scheduled.textContent=p.scheduledKind==="cancel"
          ?"Pembatalan dijadwalkan pada "+new Date(p.scheduledAtMs).toLocaleString("id-ID")+". Paket tetap aktif sampai tanggal tersebut."
          :"Paket berikutnya: "+p.scheduledPlan.toUpperCase()+" mulai "+new Date(p.scheduledAtMs).toLocaleString("id-ID")+".";
        section.append(scheduled);
      }
      let capability=null;
      try{
        const r=await fetch("/api/billing/doku/checkout",{credentials:"same-origin",cache:"no-store"});
        if(r.ok){const value=await r.json();if(value.enabled===true&&(value.sandbox===true&&value.production!==true||value.sandbox===false&&value.production===true))capability=value;}
      }catch{}
      if(capability){
        live=capability.production===true;invoiceKey=live?'borDokuProductionInvoice':'borDokuSandboxInvoice';
        section.className='doku-sandbox-plan';
        const checkoutFeedback=document.createElement("div");
        checkoutFeedback.setAttribute("aria-live","polite");checkoutFeedback.className="doku-checkout-feedback";
        const label=document.createElement("p");label.textContent=live?"Pembayaran nyata melalui DOKU. Pastikan paket dan nominal sesuai sebelum membayar.":"Mode DOKU Sandbox staging. Pembayaran di sini bukan transaksi production.";section.append(label);
        if(p.scheduledKind==="cancel"){
          const resume=document.createElement("button");resume.type="button";resume.textContent="Batalkan pembatalan";
          resume.addEventListener("click",()=>manageSubscription("resume",resume,onRefresh));section.append(resume);
        }else if(!p.scheduledPlan){
          if(p.plan!=="free"){
            const cancel=document.createElement("button");cancel.type="button";cancel.textContent="Batalkan pada akhir periode";
            cancel.addEventListener("click",()=>manageSubscription("cancel",cancel,onRefresh));section.append(cancel);
          }
          const choices=p.plan==="free"?["basic","pro"]:p.plan==="basic"?["pro","basic"]:["basic","pro"];
          for(const sku of choices){
            const buy=document.createElement("button");buy.type="button";buy.className="doku-paid-action";
            const price=offers.get(sku).amountIdr;
            const action=p.plan==="basic"&&sku==="pro"?"Upgrade ke Pro":p.plan==="pro"&&sku==="basic"?"Jadwalkan downgrade ke Basic":sku===p.plan?"Perpanjang "+sku.toUpperCase():"Pilih "+sku.toUpperCase();
            buy.textContent=action+" · Rp"+price.toLocaleString("id-ID");
            buy.addEventListener("click",()=>startCheckout(sku,buy,checkoutFeedback,onRefresh));section.append(buy);
          }
        }
        const manual=document.createElement("p");manual.textContent="Perpanjangan dilakukan manual. Auto-renewal belum tersedia.";section.append(manual,checkoutFeedback);
        const prior=rememberedInvoice();
        if(prior)showPayment(checkoutFeedback,prior,null,null,onRefresh);
      }else{
        const unavailable=document.createElement("p");unavailable.textContent="Pengelolaan pembayaran belum tersedia pada environment ini.";section.append(unavailable);
      }
      return !!capability;
    }catch{section.replaceChildren(title,note);note.textContent="Data paket aktif belum dapat diverifikasi.";return false;}
  }
  function validatedCheckoutUrl(value){
    const url=new URL(value);
    if(!(live?url.origin==="https://checkout.doku.com":["https://sandbox.doku.com","https://staging.doku.com"].includes(url.origin))||url.username||url.password||url.search||url.hash||
      !(live||url.origin==="https://staging.doku.com"?/^\/checkout-link-v2\/[A-Za-z0-9._~+=-]+\/?$/:/^\/checkout(?:[-/][A-Za-z0-9._~+=-]+)+\/?$/).test(url.pathname))throw Error("Tautan pembayaran tidak valid.");
    return url.href;
  }
  function showPayment(feedback,invoiceId,sku,checkoutUrl,onRefresh,{redirect=false}={}){
    feedback.replaceChildren();
    const message=document.createElement("p"),link=document.createElement("a"),verify=document.createElement("button");
    message.textContent=sku?"Tagihan "+(sku==="pro"?"Pro":"Basic")+" menunggu pembayaran.":"Periksa status tagihan terakhir.";
    link.target="_self";link.rel="noopener noreferrer";link.textContent=live?"Lanjutkan pembayaran DOKU":"Lanjutkan pembayaran DOKU Sandbox";link.hidden=true;
    function setLink(value){if(value)try{link.href=validatedCheckoutUrl(value);link.hidden=false;}catch{link.hidden=true;message.textContent="Tautan pembayaran belum dapat digunakan. Periksa status tagihan.";} }
    function openLink(){
      if(link.hidden)return;
      message.textContent="Mengarahkan ke halaman pembayaran DOKU…";
      try{window.location.assign(link.href);}catch{message.textContent="Jika tidak dialihkan, buka tautan pembayaran DOKU.";} 
    }
    setLink(checkoutUrl);
    verify.type="button";verify.textContent="Periksa status pembayaran";
    async function reconcile(open=false){
      verify.disabled=true;
      try{
        const result=await fetch("/api/billing/doku/reconcile",{method:"POST",credentials:"same-origin",cache:"no-store",
          headers:{"Content-Type":"application/json"},body:JSON.stringify({invoiceId})});
        const state=await result.json();
        if(result.status===404&&state.error==="unknown_invoice"){if(rememberedInvoice()===invoiceId)rememberInvoice(null);message.textContent="Tagihan tidak ditemukan pada akun ini.";link.hidden=true;return;}
        if(!result.ok)throw Error("Status belum dapat diverifikasi.");
        if(["paid","already_paid","not_paid","refunded"].includes(state.status)){if(rememberedInvoice()===invoiceId)rememberInvoice(null);await onRefresh();return;}
        if(state.status==="pending"){
          message.textContent="Tagihan belum dibayar.";
          setLink(state.checkoutUrl);
          if(link.hidden)message.textContent="Tagihan belum dibayar. Jika tautan belum tersedia, tunggu sampai kedaluwarsa.";
          else if(open===true)openLink();
        }else message.textContent="Status belum dapat dipastikan. Coba periksa lagi.";
      }catch{message.textContent="Status belum dapat diverifikasi. Jangan buat tagihan lain.";}
      finally{verify.disabled=false;}
    }
    verify.addEventListener("click",()=>reconcile());
    feedback.append(message,link,verify);
    if(redirect)openLink();
    return reconcile;
  }
  async function startCheckout(sku,control,feedback,onRefresh){
    if(checkoutBusy)return;
    checkoutBusy=true;control.disabled=true;
    feedback.textContent="Memeriksa tagihan…";
    try{
      const response=await fetch("/api/billing/doku/checkout",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({sku})});
      const data=await response.json();
      if(data.error==="payment_review")throw Error("Tagihan perlu ditinjau. Jangan buat tagihan lain; hubungi dukungan.");
      if(data.error==="plan_change_pending")throw Error("Paket berikutnya sudah dijadwalkan.");
      if(data.error==="cancellation_scheduled")throw Error("Batalkan pembatalan sebelum memilih paket.");
      if(!validInvoice(data.invoiceId))throw Error(data.error==="payment_pending"?"Masih ada tagihan yang belum selesai. Periksa status pembayaran.":"Tagihan belum dapat dimuat. Coba periksa lagi.");
      if(response.ok&&(live?data.sandbox===false&&data.production===true:data.sandbox===true&&data.production!==true)){rememberInvoice(data.invoiceId);showPayment(feedback,data.invoiceId,sku,data.checkoutUrl,onRefresh,{redirect:true});return;}
      if(["payment_pending","checkout_unconfirmed"].includes(data.error)&&["basic","pro"].includes(data.sku)){
        // Never repeat creation: reconcile the existing invoice and recover its encrypted URL.
        rememberInvoice(data.invoiceId);
        const reconcile=showPayment(feedback,data.invoiceId,data.sku,null,onRefresh);
        await reconcile(data.sku===sku);return;
      }
      throw Error("Checkout belum terkonfirmasi. Periksa kembali status tagihan.");
    }catch(error){feedback.textContent=error.message||"Checkout tidak tersedia.";}
    finally{checkoutBusy=false;control.disabled=false;}
  }
  async function manageSubscription(action,control,onRefresh){
    control.disabled=true;
    try{
      const response=await fetch("/api/billing/doku/subscription",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action})});
      const data=await response.json();if(!response.ok)throw Error(({payment_pending:"Selesaikan tagihan sebelum membatalkan langganan.",paid_plan_already_scheduled:"Paket berikutnya sudah dibayar.",subscription_change_pending:"Perubahan lain sedang diproses. Muat ulang status."})[data.error]||"Perubahan belum terkonfirmasi.");
      await onRefresh();
    }catch(error){control.textContent=error.message||"Perubahan belum terkonfirmasi.";}
    finally{control.disabled=false;}
  }
  function appendPaymentHistory(){
    const section=document.createElement("section"),title=document.createElement("h3"),status=document.createElement("p");
    const list=document.createElement("ul"),more=document.createElement("button");
    title.textContent="Riwayat pembayaran";more.type="button";more.textContent="Muat transaksi berikutnya";more.hidden=true;
    section.append(title,status,list,more);summary.append(section);
    let cursor=null,busy=false;
    async function load(){
      if(busy)return;busy=true;more.disabled=true;status.textContent="Memuat riwayat pembayaran…";
      try{
        const q=new URLSearchParams({limit:"20"});if(cursor){q.set("beforeMs",String(cursor.beforeMs));q.set("beforeInvoice",cursor.beforeInvoice);}
        const response=await fetch("/api/account/payments?"+q,{credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
        if(!response.ok)throw Error("unavailable");
        const body=await response.json();
        if(!Array.isArray(body.items)||body.items.length>20||!body.items.every(p=>p&&/^[A-Za-z0-9]{16,30}$/.test(p.invoiceId)&&["basic","pro"].includes(p.sku)&&Number.isSafeInteger(p.amountIdr)&&p.amountIdr>0&&p.currency==="IDR"&&["payment_verified","refunded"].includes(p.status)&&Number.isSafeInteger(p.verifiedAtMs)&&p.verifiedAtMs>=0&&p.verifiedAtMs<=8640000000000000))throw Error("invalid history");
        if(body.next!==null&&(!body.next||!Number.isSafeInteger(body.next.beforeMs)||body.next.beforeMs<0||!/^[A-Za-z0-9]{16,30}$/.test(body.next.beforeInvoice)||!body.items.length||body.next.beforeMs!==body.items.at(-1).verifiedAtMs||body.next.beforeInvoice!==body.items.at(-1).invoiceId))throw Error("invalid cursor");
        for(const p of body.items){const li=document.createElement("li");li.textContent=p.invoiceId+" · "+p.sku.toUpperCase()+" · Rp"+p.amountIdr.toLocaleString("id-ID")+" · "+new Date(p.verifiedAtMs).toLocaleString("id-ID")+(p.status==="refunded"?" · Dana dikembalikan":" · Pembayaran terverifikasi");list.append(li);}
        cursor=body.next;more.hidden=!cursor;status.textContent=list.children.length?"Riwayat pembelian terverifikasi.":"Belum ada pembelian terverifikasi.";
      }catch{status.textContent="Riwayat pembayaran belum dapat dimuat.";more.hidden=true;}
      finally{busy=false;more.disabled=false;}
    }
    more.addEventListener("click",load);void load();
  }
  async function loadStatus(){
    if(pending)return;pending=true;refresh.disabled=true;summary.textContent="Memeriksa status akun…";
    try{
      const response=await fetch("/api/billing/account",{method:"GET",credentials:"same-origin",headers:{Accept:"application/json"},cache:"no-store"});
      let body=null;try{body=await response.json();}catch{}
      if(response.status===401)summary.textContent="Sesi Google tidak aktif. Masuk kembali untuk memeriksa status akun.";
      else if(response.status===404)summary.textContent="Pemeriksaan status akun belum tersedia di server.";
      else if(!response.ok)summary.textContent="Status akun belum dapat dimuat. Coba lagi sebentar.";
      else if(!body||typeof body.accountStatus!=="string"||!Object.hasOwn(labels,body.accountStatus)||body.billingReady!==false||body.commercialEntitlement!==false||body.credits!==null||body.productionCheckoutEnabled!==false||body.realCreditsGranted!==false||body.realSubscriptionEnabled!==false)summary.textContent="Respons status akun tidak valid. Data billing tidak ditampilkan.";
      else summary.textContent=labels[body.accountStatus];
      if(!document.getElementById("userProfile")?.hidden){
        const statusText=summary.firstChild;
        const sandbox=await appendMyPlan(()=>loadStatus());
        if(response.status===404&&sandbox&&statusText?.nodeType===3)statusText.textContent=live?"":"Status langganan DOKU Sandbox tersedia di bawah.";
        appendPaymentHistory();
      }
    }catch{summary.textContent="Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.";}
    finally{pending=false;refresh.disabled=false;}
  }
  function toggle(force){
    const open=typeof force==="boolean"?force:panel.hidden;panel.hidden=!open;button.setAttribute("aria-expanded",String(open));
    if(open)loadStatus();else summary.replaceChildren();
  }
  button.addEventListener("click",()=>toggle());refresh.addEventListener("click",loadStatus);
})();
