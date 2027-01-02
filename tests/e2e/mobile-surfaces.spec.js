import { test, expect, loginAs, seedConversation, drawerMode, openSettings, choosePreference } from "./fixtures.js";

const owner = {id:"mobile-surfaces", email:"mobile@example.test"};
const file = {fileId:"a".repeat(32), displayName:"Laporan harian.csv", sizeBytes:1550};

test("Library follows the saved language and handles file controls at narrow widths", async ({page, app}) => {
  const files = [file];
  const offsetRequests = [];
  await page.route("**/api/account/library?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get("search") || "";
    offsetRequests.push(params.get("offset"));
    return route.fulfill({json:{quotaBytes:100000000, usedBytes:2035372, nextOffset:null,
      files:files.filter(item=>item.displayName.includes(query))}});
  });
  await page.route(/\/api\/account\/library\/files(?:\/[a-f0-9]{32})?$/, async route => {
    const request = route.request();
    if (request.method() === "POST") files.push({...file, fileId:"b".repeat(32), displayName:request.headers()["x-library-filename"]});
    if (request.method() === "DELETE") files.splice(files.findIndex(item=>request.url().endsWith(item.fileId)),1);
    await route.fulfill({json:{}});
  });
  await page.goto(app.url + "/library.html");
  await expect(page.getByRole("searchbox")).toHaveAccessibleName("Cari file");
  await page.evaluate(()=>localStorage.setItem("borai-language-preference","en"));
  await page.reload();
  await expect(page.getByRole("link",{name:"Back to chat"})).toBeVisible();
  await expect(page.locator("#libraryUsage")).toHaveText("2.04 MB of 100 MB used");
  await expect(page.getByText(file.displayName,{exact:true})).toBeVisible();
  await expect(page.getByRole("link",{name:"Download: " + file.displayName})).toHaveAttribute("download",file.displayName);
  await page.getByRole("searchbox",{name:"Search files"}).fill("missing");
  await page.getByRole("button",{name:"Search",exact:true}).click();
  await expect(page.getByRole("status")).toHaveText("No matching files.");
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button",{name:"Upload file"}).click();
  await (await picker).setFiles({name:"new.txt",mimeType:"text/plain",buffer:Buffer.from("new data")});
  await expect(page.getByText("new.txt",{exact:true})).toBeVisible();
  page.once("dialog", dialog=>dialog.accept());
  await page.getByRole("button",{name:"Delete: new.txt"}).click();
  await expect(page.getByText("new.txt",{exact:true})).toHaveCount(0);
  await expect(page.getByText(file.displayName,{exact:true})).toBeVisible();
  expect(offsetRequests.every(offset=>offset==="0")).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test.describe("signed-in chat and Settings", () => {
  test.use({harnessOptions:{extraEnv:{BOR_CORE_TASKS_READ_ENABLED:"true",BOR_CORE_JOURNAL_READ_ENABLED:"true",BOR_CORE_JOURNAL_LIST_ENABLED:"true"}}});

  test("English Settings, Workspace shortcuts and icon-only chat actions", async ({page, context, app}) => {
    const cid = "saved-chat-1234";
    await loginAs(context, app, owner);
    seedConversation(app.db,{id:cid,userId:owner.id,title:"Judul pengguna",updatedAt:1700000000,
      messages:[{role:"user",content:"Pertanyaan pengguna"},{role:"assistant",content:"Jawaban pengguna"}]});
    await page.route("**/api/account/library?*",route=>route.fulfill({json:{quotaBytes:100000000,files:[]}}));
    await page.route("**/api/core/workspaces",route=>route.fulfill({json:{
      version:1,projects:[],reviews:[],artifacts:[],truncated:false,
      workspaces:[{id:"chat:"+cid,title:"Judul pengguna [BORAI_FILES:%5B%22",conversationId:cid,taskCount:2}]
    }}));
    await page.route("**/api/billing/account", route=>route.fulfill({json:{accountStatus:"under_review",billingReady:false,
      commercialEntitlement:false,credits:null,productionCheckoutEnabled:false,realCreditsGranted:false,realSubscriptionEnabled:false}}));
    await page.goto(app.url);
    await expect(page.locator("#prompt")).toBeVisible();
    await openSettings(page);
    await choosePreference(page,"languagePreference","en");
    await expect(page.locator("html")).toHaveAttribute("lang","en");
    await openSettings(page,"billing");
    await expect(page.locator("#openBillingStatus")).toContainText("Account status");
    await page.locator("#openBillingStatus").click();
    await expect(page.locator("#billingStatusSummary")).toContainText("Account status is under review.");
    await openSettings(page,"data");
    await page.locator("#openMemory").click();
    await expect(page.locator("#memoryPanel .memory-copy").first()).toContainText("Memory saves details");
    await expect(page.locator("#memoryInput")).toHaveAttribute("placeholder",/e\.g\. Call me Alex/);
    await page.locator("#memoryClose").click();
    if (await page.locator("#accountDialog").isVisible()) await page.locator("#accountClose").click();

    if (drawerMode(page) && !(await page.locator("#sidebar").isVisible())) await page.locator("#menuBtn").click();
    await expect(page.locator("#sidebarLibrary")).toBeVisible();
    await page.locator("#sidebarWorkspace").click();
    await expect(page.locator("#workspaceModulesIntro")).toContainText("Open saved chats and projects");
    const workspace = page.locator("#workspaceModulesList");
    await expect(workspace.getByRole("heading",{name:"Saved chats"})).toBeVisible();
    await expect(workspace).toContainText("Judul pengguna");
    await expect(workspace).toContainText("2 recorded tasks");
    await expect(workspace).not.toContainText(/BORAI_FILES|saved-chat-1234/);
    await workspace.getByRole("button",{name:"Open chat"}).click();
    await expect(page.locator(".assistant .message-text")).toHaveText("Jawaban pengguna");
    const actions = page.locator(".assistant .message-actions");
    await expect(actions.getByRole("button",{name:"Copy",exact:true})).toBeVisible();
    await expect(actions.getByRole("button",{name:"Regenerate"})).toBeVisible();
    await expect(actions).toHaveText("");
    await expect(actions.locator("button > svg")).toHaveCount(7);
    await page.locator("#attachmentMenu > summary").click();
    await expect(page.locator("#attachPdf")).toBeVisible();
    await expect(page.locator("#createImage")).toBeVisible();
    await expect(page.locator("#attachmentMenu")).not.toContainText(/From Library|Ambil dari Library/);
  });
});
