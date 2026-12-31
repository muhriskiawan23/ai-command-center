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

test("Library compact list searches server files, offers explicit deletion and recovers from a failed read", async ({page,context,app})=>{
  await loginAs(context,app,{id:"123456789012",email:"a@example.com",name:"A"});
  const file={fileId:"a".repeat(32),displayName:"report.txt",sizeBytes:1024};
  let deleted=false,failed=true;
  await page.route("**/api/account/library?*",route=>{
    const query=new URL(route.request().url()).searchParams.get("search");
    if(failed){failed=false;return route.fulfill({status:503,json:{error:"busy"}});}
    return route.fulfill({json:{quotaBytes:100000000,usedBytes:deleted?0:1024,availableBytes:deleted?100000000:99998976,files:deleted||query==="missing"?[]:[file],nextOffset:null}});
  });
  await page.route("**/api/account/library/files/"+file.fileId,route=>{
    expect(route.request().method()).toBe("DELETE");deleted=true;return route.fulfill({json:{deleted:true}});
  });
  await page.goto(new URL("/library.html",app.url).href);
  await expect(page.locator(".library-retry")).toBeVisible();
  await expect(page.locator(".library-controls")).toBeHidden();
  await page.locator(".library-retry").click();
  await expect(page.locator(".library-row")).toContainText("report.txt");
  await page.getByRole("searchbox").fill("missing");
  await page.getByRole("button",{name:"Search",exact:true}).click();
  await expect(page.locator(".library-empty")).toHaveText("No matching files.");
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button",{name:"Search",exact:true}).click();
  await expect(page.locator(".library-row")).toBeVisible();
  page.once("dialog",dialog=>dialog.dismiss());
  await page.getByRole("button",{name:"Delete report.txt"}).click();
  expect(deleted).toBe(false);
  page.once("dialog",dialog=>dialog.accept());
  await page.getByRole("button",{name:"Delete report.txt"}).click();
  await expect(page.locator(".library-row")).toHaveCount(0);
  expect(deleted).toBe(true);
});
