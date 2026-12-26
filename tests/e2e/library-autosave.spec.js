import { test, expect, loginAs } from "./fixtures.js";

test("a signed-in user's sent attachment is copied to the Library", async ({ page, context, app }) => {
  const uploads = [];
  await page.route("**/api/account/library/files", route => {
    uploads.push({ name: route.request().headers()["x-library-filename"], body: route.request().postData() });
    return route.fulfill({ status: 201, contentType: "application/json", body: "{}" });
  });
  await loginAs(context, app, { id: "123456789012", email: "a@example.com", name: "A" });
  await page.goto(app.url);
  await expect(page.locator("#app")).toBeVisible();
  await page.locator("#pdfFile").setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2", "utf8") });
  await expect(page.locator("#attachmentChips .pdf-attachment")).toBeVisible();
  expect(uploads).toHaveLength(0);
  await page.locator("#prompt").fill("Ringkas.");
  await page.locator("#send").click();
  await expect.poll(() => uploads.length).toBe(1);
  expect(uploads[0]).toEqual({ name: "sales.csv", body: "a,b\n1,2" });
});
