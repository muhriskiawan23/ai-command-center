const MAX_OCR_PAGES = 10;
const MAX_RENDER_DIMENSION = 1800;
const MAX_OCR_TEXT_CHARS = 30000;

let sharedOcrWorkerPromise=null;
let sharedOcrWorker=null;
let activeOcrProgress=()=>{};
let ocrRecognitionQueue=Promise.resolve();

async function getSharedOcrWorker(createWorker){
  if(sharedOcrWorker)return sharedOcrWorker;
  if(!sharedOcrWorkerPromise){
    sharedOcrWorkerPromise=createWorker("eng+ind",1,{
      logger:message=>activeOcrProgress({status:message.status||"loading-language",progress:message.progress||0,page:0,total:0}),
      workerPath:"https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
      corePath:"https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1",
      langPath:"https://tessdata.projectnaptha.com/4.0.0",
      gzip:true
    }).then(worker=>{
      sharedOcrWorker=worker;
      return worker;
    }).catch(error=>{
      sharedOcrWorkerPromise=null;
      throw error;
    });
  }
  return sharedOcrWorkerPromise;
}

async function recognizeWithSharedWorker(canvas,createWorker,onProgress){
  let release;
  const previous=ocrRecognitionQueue;
  ocrRecognitionQueue=new Promise(resolve=>{release=resolve;});
  await previous;
  try{
    activeOcrProgress=onProgress;
    onProgress({status:"loading-language",progress:0,page:0,total:0});
    const worker=await getSharedOcrWorker(createWorker);
    return await worker.recognize(canvas);
  }finally{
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
  },{once:true});
}

export async function ocrScannedPdf(file, {
  pdfjs = globalThis.pdfjsLib,
  tesseract = globalThis.Tesseract,
  onProgress = () => {},
  createWorker = tesseract?.createWorker?.bind(tesseract),
  createCanvas = () => document.createElement("canvas")
} = {}) {
  if (!file || typeof file.arrayBuffer !== "function") throw new Error("File PDF tidak valid.");
  if (!pdfjs?.getDocument || !createWorker) throw new Error("Komponen OCR belum termuat. Periksa koneksi lalu muat ulang halaman.");
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1) {
    await pdf.destroy?.();
    throw new Error("Halaman PDF tidak ditemukan.");
  }
  if (pdf.numPages > MAX_OCR_PAGES) {
    await pdf.destroy?.();
    throw new Error("PDF scan memiliki " + pdf.numPages + " halaman. OCR lokal dibatasi maksimal " + MAX_OCR_PAGES + " halaman per file.");
  }

  const pages = [];
  let totalChars = 0;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      onProgress({ status: "rendering", progress: pageNumber / pdf.numPages, page: pageNumber, total: pdf.numPages });
      const page = await pdf.getPage(pageNumber);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, MAX_RENDER_DIMENSION / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas();
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      try {
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Browser tidak dapat menyiapkan gambar OCR.");
        await page.render({ canvasContext: context, viewport }).promise;
        onProgress({ status: "recognizing", progress: pageNumber / pdf.numPages, page: pageNumber, total: pdf.numPages });
        const result = await recognizeWithSharedWorker(canvas,createWorker,onProgress);
        const text = String(result?.data?.text || "").trim();
        if (text) {
          const remaining = MAX_OCR_TEXT_CHARS - totalChars;
          if (remaining > 0) {
            const block = "### Page " + pageNumber + "\n" + text;
            const clipped = block.slice(0, remaining);
            pages.push(clipped);
            totalChars += clipped.length + 2;
          }
        } else {
          pages.push("### Page " + pageNumber + "\n[No readable text detected]");
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup?.();
      }
      if (totalChars >= MAX_OCR_TEXT_CHARS) break;
    }
  } finally {
    await pdf.destroy?.();
  }

  const content = pages.join("\n\n").slice(0, MAX_OCR_TEXT_CHARS).trim();
  if (!content || !pages.some(page => !page.includes("[No readable text detected]"))) {
    throw new Error("OCR tidak menemukan teks yang dapat dibaca. Coba PDF dengan resolusi lebih tinggi.");
  }
  return {
    name: String(file.name || "scanned.pdf").replace(/[\/\\\u0000-\u001f]/g, "_").slice(0, 120),
    content,
    pageCount: pdf.numPages,
    truncated: totalChars >= MAX_OCR_TEXT_CHARS,
    ocr: true
  };
}

export async function extractPdfLocally(file, options = {}) {
  const pdfjs = options.pdfjs || globalThis.pdfjsLib;
  if (!file || typeof file.arrayBuffer !== "function") throw new Error("File PDF tidak valid.");
  if (!pdfjs?.getDocument) throw new Error("Komponen pembaca PDF belum termuat. Periksa koneksi lalu muat ulang halaman.");
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1) {
    await pdf.destroy?.();
    throw new Error("Halaman PDF tidak ditemukan.");
  }
  const pages = [];
  let chars = 0;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages && chars < MAX_OCR_TEXT_CHARS; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const text = (textContent.items || []).map(item => typeof item.str === "string" ? item.str : "").join(" ").replace(/\s+/g, " ").trim();
        if (text) {
          const block = "### Page " + pageNumber + "\n" + text;
          const clipped = block.slice(0, Math.max(0, MAX_OCR_TEXT_CHARS - chars));
          if (clipped) pages.push(clipped);
          chars += clipped.length + 2;
        }
      } finally {
        page.cleanup?.();
      }
    }
    if (pages.length) {
      return {
        name: String(file.name || "document.pdf").replace(/[\/\\\u0000-\u001f]/g, "_").slice(0, 120),
        content: pages.join("\n\n").slice(0, MAX_OCR_TEXT_CHARS).trim(),
        pageCount: pdf.numPages,
        truncated: chars >= MAX_OCR_TEXT_CHARS,
        ocr: false
      };
    }
  } finally {
    await pdf.destroy?.();
  }
  return ocrScannedPdf(file, options);
}
