import { test, expect } from "./fixtures.js";

test("code and unreadable files reach chat, renamed programs do not", async ({ page, app }) => {
  await page.goto(app.url);
  await page.locator("#continueGuest").click();
  await page.locator("#pdfFile").setInputFiles({ name: "setup.jpg", mimeType: "image/jpeg", buffer: Buffer.concat([Buffer.from("MZ"), Buffer.alloc(80)]) });
  await expect(page.locator("#toast")).toContainText("APK dan EXE");
  await expect(page.locator("#attachmentChips .pdf-attachment")).toHaveCount(0);
  await page.locator("#pdfFile").setInputFiles([
    { name: "config.json", mimeType: "application/json", buffer: Buffer.from('{"warna":"KODE-BIRU-77"}') },
    { name: "data.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0, 1, 2, 3]) },
    { name: "rusak.pdf", mimeType: "application/pdf", buffer: Buffer.from([0, 9, 9]) },
  ]);
  await expect(page.locator("#attachmentChips .pdf-attachment")).toHaveCount(3);
  await page.locator("#prompt").fill("Apa isi config.json?");
  await page.locator("#send").click();
  await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
  const sent = JSON.stringify(app.aiCalls.at(-1)?.messages || []);
  expect(sent).toContain("KODE-BIRU-77");
  expect(sent).toContain("FILE NOT READ");
  expect(sent).toContain("data.bin");
});
