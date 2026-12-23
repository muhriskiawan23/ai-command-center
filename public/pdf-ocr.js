const MAX_OCR_PAGES = 10;
const MAX_RENDER_DIMENSION = 1800;
const MAX_OCR_TEXT_CHARS = 30000;
const PDF_READ_IDLE_TIMEOUT_MS = 120000;
const PDFJS_ASSET_BASE = "/vendor/pdfjs/6.5.438";

let sharedOcrWorkerPromise=null;
let sharedOcrWorker=null;
let activeOcrProgress=()=>{};
let ocrRecognitionQueue=Promise.resolve();

function abortError(){
  return new Error("Pembacaan PDF dihentikan karena tidak ada progres selama 2 menit. Periksa koneksi atau coba file ini lagi.");
}
function throwIfAborted(signal){
  if(signal?.aborted)throw signal.reason||abortError();
}
function safeName(file,fallback){
  return String(file.name||fallback).replace(/[\/\\\u0000-\u001f]/g,"_").slice(0,120);
}
async function withPdfReadWatchdog(run,onProgress,timeoutMs=PDF_READ_IDLE_TIMEOUT_MS){
  const controller=new AbortController();
  let timer;
  let settled=false;
  let rejectTimeout;
  const timeout=new Promise((_,reject)=>{rejectTimeout=reject;});
  const reset=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(settled)return;
      const error=abortError();
      controller.abort(error);
      rejectTimeout(error);
    },timeoutMs);
  };
  const progress=event=>{
    reset();
    onProgress(event);
  };
  reset();
  try{
    return await Promise.race([run(controller.signal,progress),timeout]);
  }finally{
    settled=true;
    clearTimeout(timer);
  }
}

async function openPdf(file,pdfjs,signal,onProgress){
  throwIfAborted(signal);
  onProgress({status:"loading",page:0,total:0});
  const buffer=await file.arrayBuffer();
  throwIfAborted(signal);
  const task=pdfjs.getDocument({
    data:new Uint8Array(buffer),
    isEvalSupported:false,
    cMapUrl:PDFJS_ASSET_BASE+"/cmaps/",
    cMapPacked:true,
    standardFontDataUrl:PDFJS_ASSET_BASE+"/standard_fonts/"
  });
  let aborting=false;
  const abort=()=>{
    aborting=true;
    void task.destroy?.();
  };
  signal?.addEventListener("abort",abort,{once:true});
  try{
    const pdf=await task.promise;
    if(aborting||signal?.aborted){await pdf.destroy?.();throw signal.reason||abortError();}
    signal?.addEventListener("abort",()=>{void pdf.destroy?.();},{once:true});
    return pdf;
  }catch(error){
    if(signal?.aborted)throw signal.reason||abortError();
    throw error;
  }finally{
    signal?.removeEventListener("abort",abort);
  }
}

async function getSharedOcrWorker(createWorker,signal){
  throwIfAborted(signal);
  if(sharedOcrWorker)return sharedOcrWorker;
  if(!sharedOcrWorkerPromise){
    sharedOcrWorkerPromise=createWorker("eng+ind",1,{
      logger:message=>activeOcrProgress({status:message.status||"loading-language",progress:message.progress||0,page:0,total:0}),
      workerPath:"https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
      corePath:"https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1",
      langPath:"https://tessdata.projectnaptha.com/4.0.0",
      gzip:true
    }).then(async worker=>{
      if(signal?.aborted){
        await worker.terminate?.();
        throw signal.reason||abortError();
      }
      sharedOcrWorker=worker;
      return worker;
    }).catch(error=>{
      sharedOcrWorkerPromise=null;
      throw error;
    });
  }
  return sharedOcrWorkerPromise;
}

async function recognizeWithSharedWorker(canvas,createWorker,onProgress,signal){
  let release;
  const previous=ocrRecognitionQueue;
  ocrRecognitionQueue=new Promise(resolve=>{release=resolve;});
  await previous;
  let worker;
  const abort=()=>{
    if(worker){
      if(sharedOcrWorker===worker)sharedOcrWorker=null;
      sharedOcrWorkerPromise=null;
      void worker.terminate?.();
    }
  };
  try{
    throwIfAborted(signal);
    signal?.addEventListener("abort",abort,{once:true});
    activeOcrProgress=onProgress;
    onProgress({status:"loading-language",progress:0,page:0,total:0});
    worker=await getSharedOcrWorker(createWorker,signal);
    throwIfAborted(signal);
    return await worker.recognize(canvas);
  }finally{
    signal?.removeEventListener("abort",abort);
    activeOcrProgress=()=>{};
    release();
  }
}

if(typeof window!=="undefined"&&!window.__borPdfOcrCleanupRegistered){
  window.__borPdfOcrCleanupRegistered=true;
  window.addEventListener("pagehide",()=>{
    const worker=sharedOcrWorker;
    sharedOcrWorker=null;
    sharedOcrWorkerPromise=null;
    if(worker)void worker.terminate();
  });
}

async function ocrScannedPdfInternal(file,options,signal,onProgress){
  const pdfjs=options.pdfjs||globalThis.pdfjsLib;
  const tesseract=options.tesseract||globalThis.Tesseract;
  const createWorker=options.createWorker||tesseract?.createWorker?.bind(tesseract);
  const createCanvas=options.createCanvas||(()=>document.createElement("canvas"));
  if(!file||typeof file.arrayBuffer!=="function")throw new Error("File PDF tidak valid.");
  if(!pdfjs?.getDocument||!createWorker)throw new Error("Komponen OCR belum termuat. Periksa koneksi lalu muat ulang halaman.");
  const pdf=await openPdf(file,pdfjs,signal,onProgress);
  if(!Number.isInteger(pdf.numPages)||pdf.numPages<1){await pdf.destroy?.();throw new Error("Halaman PDF tidak ditemukan.");}
  if(pdf.numPages>MAX_OCR_PAGES){
    await pdf.destroy?.();
    throw new Error("PDF scan memiliki "+pdf.numPages+" halaman. OCR lokal dibatasi maksimal "+MAX_OCR_PAGES+" halaman per file.");
  }
  const pages=[];
  let totalChars=0;
  try{
    for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber++){
      throwIfAborted(signal);
      onProgress({status:"rendering",progress:pageNumber/pdf.numPages,page:pageNumber,total:pdf.numPages});
      const page=await pdf.getPage(pageNumber);
      const base=page.getViewport({scale:1});
      const scale=Math.min(2,MAX_RENDER_DIMENSION/Math.max(base.width,base.height));
      const viewport=page.getViewport({scale});
      const canvas=createCanvas();
      canvas.width=Math.max(1,Math.ceil(viewport.width));
      canvas.height=Math.max(1,Math.ceil(viewport.height));
      try{
        const context=canvas.getContext("2d",{alpha:false});
        if(!context)throw new Error("Browser tidak dapat menyiapkan gambar OCR.");
        await page.render({canvasContext:context,viewport}).promise;
        throwIfAborted(signal);
        onProgress({status:"recognizing",progress:pageNumber/pdf.numPages,page:pageNumber,total:pdf.numPages});
        const result=await recognizeWithSharedWorker(canvas,createWorker,onProgress,signal);
        const text=String(result?.data?.text||"").trim();
        if(text){
          const remaining=MAX_OCR_TEXT_CHARS-totalChars;
          if(remaining>0){
            const clipped=("### Page "+pageNumber+"\n"+text).slice(0,remaining);
            pages.push(clipped);totalChars+=clipped.length+2;
          }
        }else pages.push("### Page "+pageNumber+"\n[No readable text detected]");
      }finally{
        canvas.width=0;canvas.height=0;page.cleanup?.();
      }
      if(totalChars>=MAX_OCR_TEXT_CHARS)break;
    }
  }finally{await pdf.destroy?.();}
  const content=pages.join("\n\n").slice(0,MAX_OCR_TEXT_CHARS).trim();
  if(!content||!pages.some(page=>!page.includes("[No readable text detected]")))throw new Error("OCR tidak menemukan teks yang dapat dibaca. Coba PDF dengan resolusi lebih tinggi.");
  return {name:safeName(file,"scanned.pdf"),content,pageCount:pdf.numPages,truncated:totalChars>=MAX_OCR_TEXT_CHARS,ocr:true};
}

async function extractPdfLocallyInternal(file,options,signal,onProgress){
  const pdfjs=options.pdfjs||globalThis.pdfjsLib;
  if(!file||typeof file.arrayBuffer!=="function")throw new Error("File PDF tidak valid.");
  if(!pdfjs?.getDocument)throw new Error("Komponen pembaca PDF belum termuat. Periksa koneksi lalu muat ulang halaman.");
  const pdf=await openPdf(file,pdfjs,signal,onProgress);
  if(!Number.isInteger(pdf.numPages)||pdf.numPages<1){await pdf.destroy?.();throw new Error("Halaman PDF tidak ditemukan.");}
  const pages=[];
  let chars=0;
  try{
    for(let pageNumber=1;pageNumber<=pdf.numPages&&chars<MAX_OCR_TEXT_CHARS;pageNumber++){
      throwIfAborted(signal);
      onProgress({status:"extracting",progress:pageNumber/pdf.numPages,page:pageNumber,total:pdf.numPages});
      const page=await pdf.getPage(pageNumber);
      try{
        const textContent=await page.getTextContent();
        const text=(textContent.items||[]).map(item=>typeof item.str==="string"?item.str:"").join(" ").replace(/\s+/g," ").trim();
        if(text){
          const clipped=("### Page "+pageNumber+"\n"+text).slice(0,Math.max(0,MAX_OCR_TEXT_CHARS-chars));
          if(clipped)pages.push(clipped);
          chars+=clipped.length+2;
        }
      }finally{page.cleanup?.();}
    }
    if(pages.length)return {name:safeName(file,"document.pdf"),content:pages.join("\n\n").slice(0,MAX_OCR_TEXT_CHARS).trim(),pageCount:pdf.numPages,truncated:chars>=MAX_OCR_TEXT_CHARS,ocr:false};
  }finally{await pdf.destroy?.();}
  return ocrScannedPdfInternal(file,options,signal,onProgress);
}

export function ocrScannedPdf(file,options={}){
  const onProgress=options.onProgress||(()=>{});
  return withPdfReadWatchdog((signal,progress)=>ocrScannedPdfInternal(file,options,signal,progress),onProgress,options.idleTimeoutMs||PDF_READ_IDLE_TIMEOUT_MS);
}
export function extractPdfLocally(file,options={}){
  const onProgress=options.onProgress||(()=>{});
  return withPdfReadWatchdog((signal,progress)=>extractPdfLocallyInternal(file,options,signal,progress),onProgress,options.idleTimeoutMs||PDF_READ_IDLE_TIMEOUT_MS);
}
