(() => {
"use strict";
const summary=document.getElementById("libraryRoot");
if(!summary)return;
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


appendLibrary();
window.addEventListener("pagehide",()=>summary.replaceChildren());
window.addEventListener("pageshow",e=>{if(e.persisted)location.reload()});
})();
