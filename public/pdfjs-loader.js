"use strict";

const version = "6.5.438";
const base = `/vendor/pdfjs/${version}`;

window.BOR_PDFJS_READY = import(`${base}/legacy/build/pdf.min.mjs`)
  .then(pdfjs => {
    pdfjs.GlobalWorkerOptions.workerSrc = `${base}/legacy/build/pdf.worker.min.mjs`;
    window.pdfjsLib = pdfjs;
    return pdfjs;
  })
  .catch(() => {
    throw new Error("Komponen PDF belum tersedia. Muat ulang halaman atau coba lagi nanti.");
  });
