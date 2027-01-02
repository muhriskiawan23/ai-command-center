import {test,expect,loginAs} from "./fixtures.js";

// Attachment-only English requests are intentional; later Indonesian prompts remain explicit.
test.use({uiLanguage:"en"});


function createMinimalPdf(text) {
  const parts = ["%PDF-1.4\n"];
  const offsets = [0];
  const add = (id, body) => {
    offsets[id] = Buffer.byteLength(parts.join(""), "binary");
    parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  };
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>");
  add(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  add(5, `<< /Length ${Buffer.byteLength(stream, "binary")} >>\nstream\n${stream}\nendstream`);
  const xrefOffset = Buffer.byteLength(parts.join(""), "binary");
  parts.push("xref\n0 6\n0000000000 65535 f \n");
  for (let id = 1; id <= 5; id++) parts.push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  parts.push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.from(parts.join(""), "binary");
}

const account={id:"attachment-style-tester",email:"attachments@example.test",name:"Attachment Tester"};
async function guest(page,app){await page.goto(app.url);await page.locator("#continueGuest").click();await expect(page.locator("#prompt")).toBeVisible();}
async function setTextImage(page,name="invoice.jpg"){
  // The actual input is disabled while chat/session history is loading.
  // Programmatically dispatching a change before readiness silently drops the
  // file via uploadAnyFile's busy/loadingChat guard and flakes on slow tablets.
  await expect(page.locator("#prompt")).toBeVisible();
  await expect(page.locator("#pdfFile")).toBeEnabled();
  // Construct a real JPEG using the browser itself: no paid vision model or network.
  await page.evaluate(async filename => {
    const canvas=document.createElement("canvas");
    canvas.width=80;canvas.height=80;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,80,80);
    ctx.fillStyle="blue";ctx.fillRect(15,15,50,50);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.85));
    const image=new File([blob],filename,{type:"image/jpeg"});
    const transfer=new DataTransfer();
    transfer.items.add(image);
    const input=document.getElementById("pdfFile");
    input.files=transfer.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  },name);
}
async function setCsv(page){
  await expect(page.locator("#prompt")).toBeVisible();
  await expect(page.locator("#pdfFile")).toBeEnabled();
  await page.locator("#pdfFile").setInputFiles({name:"sales.csv",mimeType:"text/csv",buffer:Buffer.from("Item,Price\nCoffee,120000\nTea,80000")});
}

test("image attachment is resized locally, sent on submit to vision model, and shown in chat bubble",async({page,app})=>{
 await guest(page,app);
 await setTextImage(page);
 await expect(page.locator("#attachmentPreview")).toBeVisible();
 await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
 await expect(page.locator("#attachmentProgress")).toBeHidden();
 await page.locator("#prompt").fill("Apa isi foto ini?");
 await page.locator("#send").click();
 await expect(page.locator("#attachmentPreview")).toBeHidden();
 await expect(page.locator(".message.user .sent-file-card")).toContainText("invoice.jpg");
 await expect(page.locator(".message.user .message-text")).toContainText("Apa isi foto ini?");
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 const vision=app.aiCalls.find(call=>call.task==="query");
 expect(vision).toBeTruthy();
 expect(vision.image).toMatch(/^data:image\/jpeg;base64,/);
 expect(vision.question).toContain("Apa isi foto ini?");
 const userText=app.aiCalls.at(-1).messages.filter(m=>m.role==="user").at(-1).content;
 expect(userText).toContain("<image_visual_observation>");
 expect(userText).toContain("kotak biru");
 expect(userText).not.toContain(vision.image);
});

test("two photos can be attached together and both reach vision in one chat turn",async({page,app})=>{
 await guest(page,app);
 await expect(page.locator("#pdfFile")).toBeEnabled();
 await page.evaluate(async()=>{
   const transfer=new DataTransfer();
   for(const [index,color] of ["red","blue"].entries()){
     const canvas=document.createElement("canvas");canvas.width=80;canvas.height=80;
     const ctx=canvas.getContext("2d");ctx.fillStyle="white";ctx.fillRect(0,0,80,80);
     ctx.fillStyle=color;ctx.fillRect(12,12,56,56);
     const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.85));
     transfer.items.add(new File([blob],"photo-"+index+".jpg",{type:"image/jpeg"}));
   }
   transfer.items.add(new File(["Item,Price\nCoffee,120000"],"sales.csv",{type:"text/csv"}));
   const input=document.getElementById("pdfFile");input.files=transfer.files;
   input.dispatchEvent(new Event("change",{bubbles:true}));
 });
 await expect(page.locator("#attachmentChips .pdf-attachment")).toHaveCount(3);
 await expect(page.locator("#attachmentProgress")).toBeHidden();
 await page.locator("#prompt").fill("Bandingkan dua foto ini.");
 const responsePromise=page.waitForResponse(response=>response.url().endsWith("/api/chat")&&response.request().method()==="POST");
 await page.locator("#send").click();
 const response=await responsePromise;
 if(response.status()!==200)throw Error("Multi-attachment /api/chat returned "+response.status()+": "+JSON.stringify(await response.json()));
 await expect(page.locator(".message.user .sent-file-card")).toHaveCount(3);
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 const visions=app.aiCalls.filter(call=>call.task==="query");
 expect(visions).toHaveLength(2);
 expect(visions.every(call=>call.image.startsWith("data:image/jpeg;base64,"))).toBe(true);
 const context=app.aiCalls.at(-1).messages.filter(message=>message.role==="user").at(-1).content;
 expect(context).toContain("IMAGE ATTACHMENT 1");
 expect(context).toContain("IMAGE ATTACHMENT 2");
 expect(context).toContain("<spreadsheet_document");
 expect(context).toContain("Coffee");
});

test("file-only send persists safe filename card across signed-in account reload without uploading raw CSV",async({page,context,app})=>{
 await loginAs(context,app,account);
 await page.goto(app.url);
 await setCsv(page);
 await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
 await expect(page.locator("#attachmentChips .pdf-attachment").first()).toContainText("sales.csv");
 await expect(page.locator("#prompt")).toBeEmpty();
 await page.locator("#send").click();
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 await expect(page.locator("#attachmentPreview")).toBeHidden();
 await expect(page.locator(".message.user .sent-file-card")).toContainText("sales.csv");
 const stored=app.db.sqlite.prepare("SELECT content FROM messages WHERE role = 'user' LIMIT 1").get().content;
 expect(stored).toContain("[BORAI_FILES:");
 expect(stored).toContain("sales.csv");
 expect(stored).not.toContain("Coffee,120000");
 await page.reload();
 await expect(page.locator(".message.user .sent-file-card")).toContainText("sales.csv");
 await expect(page.locator(".message.user .message-text")).toContainText("Please analyze all attached files.");
 await expect(page.locator("#attachmentPreview")).toBeHidden();
});

test("removing an image before Send prevents raw image transmission and leaves chat usable",async({page,app})=>{
 await guest(page,app);
 await setTextImage(page,"removed.jpg");
 await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
 await expect(page.locator("#attachmentProgress")).toBeHidden();
 await page.locator("#attachmentChips .pdf-attachment button").first().click();
 await expect(page.locator("#attachmentPreview")).toBeHidden();
 await page.locator("#prompt").fill("halo");
 await expect(page.locator("#send")).toBeEnabled();
 await page.locator("#send").click();
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 expect(app.aiCalls.some(call=>call.task==="query")).toBe(false);
});

test("retry after AI provider error reuses extracted file context even after composer chip has been cleared",async({page,app})=>{
 await guest(page,app);
 await setCsv(page);
 await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
 app.control.aiFail=true;
 await page.locator("#prompt").fill("Ringkas angka penjualan pada dokumen ini.");
 await page.locator("#send").click();
 await expect(page.locator(".message.failed")).toBeVisible();
 await expect(page.locator("#attachmentPreview")).toBeHidden();
 await expect(page.locator(".message.user .sent-file-card")).toContainText("sales.csv");
 app.control.aiFail=false;
 await page.locator(".retry-btn").click();
 await expect(page.locator(".message.assistant:not(#typing):not(.failed)")).toHaveCount(1);
 const user=app.aiCalls.at(-1).messages.filter(m=>m.role==="user").at(-1).content;
 expect(user).toContain("<spreadsheet_document");
 expect(user).toContain("Coffee");
 await expect(page.locator("#attachmentPreview")).toBeHidden();
});

test("signed-in photo conversation never stores image pixels in D1 chat messages",async({page,context,app})=>{
 await loginAs(context,app,account);
 await page.goto(app.url);
 const composer=page.locator("#prompt");
 await expect(composer).toBeVisible();
 await expect(composer).toBeEditable();
 await setTextImage(page,"blue.jpg");
 await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
 await expect(page.locator("#attachmentProgress")).toBeHidden();
 await page.locator("#prompt").fill("Jelaskan gambar ini");
 await page.locator("#send").click();
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 const saved=app.db.sqlite.prepare("SELECT role,content FROM messages ORDER BY id").all();
 expect(saved.map(x=>x.role)).toEqual(["user","assistant"]);
 expect(saved[0].content).toContain("[BORAI_FILES:");
 expect(saved[0].content).toContain("blue.jpg");
 for(const row of saved){
   expect(row.content).not.toContain("data:image/");
   expect(row.content).not.toContain("/9j/");
 }
});


test("self-hosted PDF.js module and matching worker extract a normal PDF in Chromium",async({page,app})=>{
 await page.goto(app.url);
 const pdf=Array.from(createMinimalPdf("BOR AI PDF runtime fixture"));
 const result=await page.evaluate(async bytes=>{
   const pdfjs=await window.BOR_PDFJS_READY;
   const {extractPdfLocally}=await import("/pdf-ocr.js");
   const file=new File([new Uint8Array(bytes)],"normal.pdf",{type:"application/pdf"});
   return extractPdfLocally(file,{pdfjs});
 },pdf);
 expect(result.ocr).toBe(false);
 expect(result.content).toContain("BOR AI PDF runtime fixture");
});

test("English attachment-only ZIP, then Indonesian follow-ups use the same extracted files",async({page,context,app})=>{
  await loginAs(context,app,account);
  await page.goto(app.url);
  await expect(page.locator("#pdfFile")).toBeEnabled();
  // Real ZIP with hitung.js and catatan.txt, not a mocked extraction.
  const buffer=Buffer.from("UEsDBBQAAAAIACoFnF1YxhU5KgAAACgAAAAJAAAAaGl0dW5nLmpzSyvNSy7JzM9TKEnMTUrM0EjUUUjSVKhWKEotKS3KU0hU0FZIslao5QIAUEsDBBQAAAAIACoFnF2/PamUHgAAAB8AAAALAAAAY2F0YXRhbi50eHRzTiwBwjwrhaLEgsQSBa/SXCBZUJpdmqNgaKDHBQBQSwECFAMUAAAACAAqBZxdWMYVOSoAAAAoAAAACQAAAAAAAAAAAAAAgAEAAAAAaGl0dW5nLmpzUEsBAhQDFAAAAAgAKgWcXb89qZQeAAAAHwAAAAsAAAAAAAAAAAAAAIABUQAAAGNhdGF0YW4udHh0UEsFBgAAAAACAAIAcAAAAJgAAAAAAA==","base64");
  await page.locator("#pdfFile").setInputFiles({name:"tes-kecil.zip",mimeType:"application/zip",buffer});
  await expect(page.locator("#attachmentChips .pdf-attachment")).toContainText("tes-kecil.zip");
  await expect(page.locator("#attachmentProgress")).toBeHidden();
  await expect(page.locator("#prompt")).toBeEmpty();
  const lastModelTurn=()=>{
    const call=app.aiCalls.filter(c=>c.messages?.some(m=>m.role==="user"&&m.content.includes("ACTUAL USER REQUEST:"))).at(-1);
    expect(call).toBeTruthy();
    return {system:call.messages.find(m=>m.role==="system").content,user:call.messages.filter(m=>m.role==="user").at(-1).content};
  };
  const send=async count=>{
    const responsePromise=page.waitForResponse(r=>r.url().endsWith("/api/chat")&&r.request().method()==="POST");
    await page.locator("#send").click();
    expect((await responsePromise).status()).toBe(200);
    await expect(page.locator(".message.assistant:not(#typing):not(.failed)")).toHaveCount(count);
    return lastModelTurn();
  };
  const first=await send(1);
  expect(first.system).toContain("entire user-facing answer in English");
  expect(first.user).toContain("ACTUAL USER REQUEST:\nPlease analyze all attached files.\nEND ACTUAL USER REQUEST");
  expect(first.user).toContain("function tambah(a, b)");
  expect(first.user).toContain("Catatan: rapat Jumat pukul 10.");
  // The harness uses a deterministic stub, not a live language model. These
  // assertions verify the actual model input and file persistence, not fluency.
  await page.reload();
  await expect(page.locator(".message.user .sent-file-card")).toContainText("tes-kecil.zip");
  await expect(page.locator("#prompt")).toBeEditable();
  await page.locator("#prompt").fill("Tambahkan komentar di baris pertama hitung.js");
  const second=await send(2);
  expect(second.system).toContain("latest request is written in Bahasa Indonesia");
  expect(second.system).toContain("New code comments should describe");
  expect(second.user).toContain("ACTUAL USER REQUEST:\nTambahkan komentar di baris pertama hitung.js\nEND ACTUAL USER REQUEST");
  expect(second.user).toContain("function tambah(a, b) { return a + b; }");
  await page.locator("#prompt").fill("Apa isi catatan.txt?");
  const third=await send(3);
  expect(third.system).toContain("latest request is written in Bahasa Indonesia");
  expect(third.user).toContain("Catatan: rapat Jumat pukul 10.");
});
