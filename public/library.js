(() => {
"use strict";
const summary=document.getElementById("libraryRoot");
if(!summary)return;
  const locale=(()=>{try{return localStorage.getItem("borai-language-preference")||"en";}catch{return "en";}})();
  const isId=locale==="id"||(locale==="auto"&&/^id\b/i.test(navigator.language||""));
  const t=(id,en)=>isId?id:en;
  document.documentElement.lang=isId?"id":"en";
  document.getElementById("libraryBack").textContent=t("Kembali ke chat","Back to chat");
  let pageAlive=true;const controller=new AbortController();
  function element(tag,cls,content){const node=document.createElement(tag);if(cls)node.className=cls;if(content!==undefined)node.textContent=content;return node;}
  function appendLibrary(){
    const section=element("section","library-section"),status=element("p","library-status");
    status.setAttribute("role","status");status.setAttribute("aria-live","polite");
    const retry=element("button","library-retry",t("Muat ulang","Refresh"));retry.type="button";retry.hidden=true;
    section.append(status,retry);summary.append(section);
    const controls=element("div","library-controls");controls.hidden=true;
    const search=element("input");search.type="search";search.placeholder=t("Cari file","Search files");search.maxLength=255;search.setAttribute("aria-label",t("Cari file Library","Search Library files"));
    const find=element("button",null,t("Cari","Search"));find.type="button";
    const upload=element("input");upload.type="file";upload.setAttribute("aria-label",t("Pilih file untuk upload","Upload file"));
    const uploadLabel=element("label","library-upload",t("+ Unggah file","+ Upload file"));uploadLabel.append(upload);
    const meter=element("progress");meter.setAttribute("aria-label",t("Penggunaan storage","Storage usage"));
    const storage=element("section","library-storage"),usage=element("p"),storageTitle=element("strong",null,t("Penyimpanan","Storage"));
    storage.append(storageTitle,meter,usage);
    const toolbar=element("div","library-toolbar"),searchForm=element("div","library-search");
    searchForm.append(search,find);toolbar.append(searchForm,uploadLabel);
    const list=element("ul","library-list"),empty=element("p","library-empty");empty.hidden=true;
    const more=element("button","library-more",t("Muat lebih banyak","Load more"));more.type="button";more.hidden=true;
    controls.append(storage,toolbar,list,empty,more);section.append(controls);
    let busy=false,needsRefresh=false,offset=0,query="",dokuMode=false;
    const fmt=n=>new Intl.NumberFormat(isId?"id-ID":"en",{maximumFractionDigits:1}).format(n>=1000000000?n/1000000000:n>=1000000?n/1000000:n>=1000?n/1000:n)+(n>=1000000000?" GB":n>=1000000?" MB":n>=1000?" KB":" B");
    const exact=n=>n.toLocaleString(isId?"id-ID":"en")+" bytes";
    const lock=value=>{busy=value;list.setAttribute("aria-busy",String(value));find.disabled=retry.disabled=value;upload.disabled=more.disabled=value||needsRefresh;for(const button of list.querySelectorAll("button"))button.disabled=value||needsRefresh;};
    async function request(url,options={}){
      const response=await fetch(url,{credentials:"same-origin",cache:"no-store",signal:controller.signal,...options});
      if(!response.ok){const data=await response.json().catch(()=>({}));const messages={login_required:t("Masuk dengan akun Google di halaman chat dulu.","Sign in on the chat page first."),quota:t("Kuota tidak cukup.","Storage limit reached."),busy:t("File masih diproses. Coba lagi.","File is still being processed. Try again."),file_too_large:t("Ukuran file maksimal 20 MB.","Maximum file size is 20 MB."),rate_limited:t("Terlalu banyak permintaan. Tunggu sebentar.","Too many requests. Try again shortly."),invalid:t("File atau nama file tidak valid.","Invalid file or filename."),blocked:t("File APK dan EXE tidak bisa diunggah.","APK and EXE files cannot be uploaded.")};throw Error(messages[data.error]||t("Library belum tersedia atau sesi perlu diperbarui.","Library unavailable or session needs to be refreshed."));}
      return response.json();
    }
    async function load(reset=true){
      if(busy||!pageAlive)return;lock(true);retry.hidden=true;empty.hidden=true;
      if(reset){offset=0;query=search.value;list.replaceChildren();}
      status.textContent=t("Memuat Library…","Loading Library…");
      try{
        const data=await request("/api/account/library?"+new URLSearchParams({search:query,offset:String(offset),limit:"30"}));
        if(!pageAlive)return;needsRefresh=false;dokuMode=Object.hasOwn(data,"availableBytes");
        if(!dokuMode)data.availableBytes=Math.max(0,data.quotaBytes-data.usedBytes);
        if(![100000000,2000000000,5000000000].includes(data.quotaBytes)||![data.usedBytes,data.availableBytes].every(n=>Number.isSafeInteger(n)&&n>=0)||data.availableBytes!==Math.max(0,data.quotaBytes-data.usedBytes)||!Array.isArray(data.files)||data.files.length>30||!data.files.every(f=>f&&/^[a-f0-9]{32}$/.test(f.fileId)&&typeof f.displayName==="string"&&Number.isSafeInteger(f.sizeBytes)&&f.sizeBytes>0))throw Error(t("Respons Library tidak valid.","Invalid Library response."));
        if(data.nextOffset!==null&&data.nextOffset!==offset+30)throw Error(t("Halaman Library tidak valid.","Invalid Library page."));
        usage.textContent=fmt(data.usedBytes)+" / "+fmt(data.quotaBytes)+t(" · Tersedia: "," · Available: ")+fmt(data.availableBytes);usage.title=exact(data.usedBytes)+" / "+exact(data.quotaBytes)+" · "+exact(data.availableBytes);
        meter.max=data.quotaBytes;meter.value=Math.min(data.usedBytes,data.quotaBytes);
        for(const f of data.files){
          const li=element("li","library-row"),file=element("div","library-file"),label=element("div","library-file-text"),actions=element("div","library-actions");
          const icon=document.createElementNS("http://www.w3.org/2000/svg","svg"),use=document.createElementNS("http://www.w3.org/2000/svg","use");
          icon.setAttribute("width","21");icon.setAttribute("height","21");icon.setAttribute("aria-hidden","true");use.setAttribute("href","/workspace-icons.svg#file");icon.append(use);
          const size=element("small",null,fmt(f.sizeBytes));size.title=exact(f.sizeBytes);
          label.append(element("strong",null,f.displayName),size);file.append(icon,label);li.append(file,actions);
          const link=document.createElement("a");link.href="/api/account/library/files/"+f.fileId;link.textContent=t("Unduh","Download");link.setAttribute("aria-label",link.textContent+" "+f.displayName);link.download=f.displayName;
          const del=document.createElement("button");del.type="button";del.className="library-delete";del.textContent=t("Hapus","Delete");del.setAttribute("aria-label",del.textContent+" "+f.displayName);
          del.addEventListener("click",async()=>{if(busy||needsRefresh||!pageAlive||!window.confirm(t("Hapus file ini? ","Delete this file? ")+f.displayName))return;lock(true);status.textContent=t("Menghapus file…","Deleting file…");try{await request(link.href,{method:"DELETE"});lock(false);await load();}catch{status.textContent=t("Penghapusan belum terkonfirmasi. Muat ulang sebelum mencoba lagi.","Deletion not confirmed. Refresh before retrying.");needsRefresh=true;retry.hidden=false;}finally{lock(false);}});
          actions.append(link);
          if(/\.(png|jpe?g|webp|gif)$/i.test(f.displayName)&&f.sizeBytes<=20000000){
            const preview=document.createElement("button");preview.type="button";preview.textContent="Preview";preview.setAttribute("aria-label","Preview "+f.displayName);
            preview.addEventListener("click",async()=>{
              if(busy||needsRefresh||!pageAlive)return;lock(true);status.textContent=t("Memuat preview…","Loading preview…");let objectUrl;
              try{
                const response=await fetch(link.href,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
                if(!response.ok){const data=await response.json().catch(()=>({}));const messages={login_required:t("Masuk dengan akun Google di halaman chat dulu.","Sign in on the chat page first."),quota:t("Kuota tidak cukup.","Storage limit reached."),busy:t("File masih diproses. Coba lagi.","File is still being processed. Try again."),file_too_large:t("Ukuran file maksimal 20 MB.","Maximum file size is 20 MB."),rate_limited:t("Terlalu banyak permintaan. Tunggu sebentar.","Too many requests. Try again shortly."),invalid:t("File atau nama file tidak valid.","Invalid file or filename."),blocked:t("File APK dan EXE tidak bisa diunggah.","APK and EXE files cannot be uploaded.")};throw Error(messages[data.error]||t("Library belum tersedia atau sesi perlu diperbarui.","Library unavailable or session needs to be refreshed."));}
                const bytes=new Uint8Array(await response.arrayBuffer());
                if(bytes.length!==f.sizeBytes)throw Error("size mismatch");
                const ascii=(start,end)=>String.fromCharCode(...bytes.slice(start,end));
                let type;
                if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))type="image/png";
                else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)type="image/jpeg";
                else if(["GIF87a","GIF89a"].includes(ascii(0,6)))type="image/gif";
                else if(ascii(0,4)==="RIFF"&&ascii(8,12)==="WEBP")type="image/webp";
                else throw Error("unsupported image");
                if(!li.isConnected||!pageAlive)return;
                objectUrl=URL.createObjectURL(new Blob([bytes],{type}));
                const dialog=element("dialog","library-preview"),img=document.createElement("img"),close=element("button",null,t("Tutup","Close")),header=element("header"),title=element("h2",null,f.displayName);
                dialog.setAttribute("aria-label",f.displayName);img.src=objectUrl;img.alt=f.displayName;close.type="button";header.append(title,close);
                dialog.append(header,img);document.body.append(dialog);
                const cleanup=()=>{URL.revokeObjectURL(objectUrl);dialog.remove();window.removeEventListener("pagehide",cleanup)};
                close.addEventListener("click",()=>dialog.close());dialog.addEventListener("close",cleanup,{once:true});window.addEventListener("pagehide",cleanup,{once:true});
                dialog.showModal();status.textContent="";
              }catch{if(objectUrl)URL.revokeObjectURL(objectUrl);status.textContent=t("Preview gambar tidak tersedia.","Image preview unavailable.");}
              finally{lock(false);}
            });
            actions.append(preview);
          }
          actions.append(del);list.append(li);
        }
        offset=data.nextOffset;more.hidden=offset===null;controls.hidden=false;
        status.textContent=data.usedBytes>data.quotaBytes?t("Storage melebihi kuota. Hapus file sebelum upload baru.","Storage is over the limit. Delete files before uploading."): "";empty.hidden=list.children.length>0;empty.textContent=query?t("Tidak ada file yang cocok.","No matching files."):t("Belum ada file. Unggah file untuk memulai.","No files yet. Upload a file to get started.");
      }catch(error){if(pageAlive){controls.hidden=true;list.replaceChildren();status.textContent=error.message;retry.hidden=false;}}
      finally{lock(false);}
    }
    search.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();void load();}});
    find.addEventListener("click",()=>load());more.addEventListener("click",()=>load(false));retry.addEventListener("click",()=>load());
    upload.addEventListener("change",async()=>{
      const file=upload.files?.[0];if(!file||busy||needsRefresh||!pageAlive)return;
      if(file.size<1||file.size>20000000||(dokuMode&&/[^\x20-\x7e]/.test(file.name))){status.textContent=t("File maksimal 20 MB; nama file DOKU harus menggunakan karakter ASCII.","File must be 1 byte–20 MB. DOKU filenames must use ASCII characters.");upload.value="";return;}
      lock(true);status.textContent=t("Mengunggah file…","Uploading file…");
      try{await request("/api/account/library/files",{method:"POST",headers:{"X-Library-Filename":dokuMode?file.name:encodeURIComponent(file.name),"Content-Type":"application/octet-stream"},body:file});lock(false);await load();}
      catch(error){status.textContent=error.message+t(" Upload belum terkonfirmasi. Periksa Library sebelum mencoba kembali."," Upload not confirmed. Refresh Library before retrying.");needsRefresh=true;retry.hidden=false;}
      finally{lock(false);upload.value="";}
    });
    void load();
  }


appendLibrary();
window.addEventListener("pagehide",()=>{pageAlive=false;controller.abort();summary.replaceChildren();});
window.addEventListener("pageshow",e=>{if(e.persisted)location.reload()});
})();
