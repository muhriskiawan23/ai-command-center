import { test, expect, loginAs, seedConversation, drawerMode, openSettings } from "./fixtures.js";
const ALICE={id:"account-experience-alice",name:"Alice",email:"alice@example.test"};

async function openSidebar(page) {
 if (drawerMode(page)) await page.locator("#menuBtn").click();
}

test("legacy quick settings retain preferences and history shortcuts", async ({page,app})=>{
 await page.goto(app.url);await page.locator("#continueGuest").click();await openSettings(page);
 await expect(page.locator("#workspaceSettings #themePreference")).toBeVisible();
 await expect(page.locator("#workspaceSettings .language-picker")).toBeVisible();
 await expect(page.locator("#workspaceSettings #toggleArchived")).toBeVisible();
 await expect(page.locator("#workspaceSettings #clearHistory")).toBeVisible();
 for(const id of ["openUsage","openMemory","about","signOut"]) {
  await expect(page.locator("#workspaceSettings #"+id)).toHaveCount(0);
 }
 await expect(page.locator("#userProfile")).toBeHidden();
 expect(app.aiCalls).toHaveLength(0);
});

test("signed-in account opens accessible profile and privacy center on every viewport",async({page,context,app})=>{
 await loginAs(context,app,ALICE);await page.goto(app.url);
 await expect(page.locator("#prompt")).toBeVisible();await openSidebar(page);
 await page.locator("#userProfile").click();
 await expect(page.locator("#accountDialog")).toBeVisible();
 await expect(page.locator("#accountName")).toHaveText("Alice");
 await expect(page.locator("#accountEmail")).toHaveText("alice@example.test");
 await expect(page.locator("#profilePhotoButton")).toBeVisible();
 await expect(page.locator("#profileUsername")).toHaveValue("Alice");
 await page.locator("#profileUsername").fill("Boris");
 await page.locator("#profileForm button[type=submit]").click();
 await expect(page.locator("#accountTitle")).toHaveText("Boris");
 await expect(page.locator("#userProfile")).toContainText("Boris");
 await page.locator('[data-settings-page="billing"]').click();
 await expect(page.locator("#openUsage")).toBeVisible();
 await page.locator('[data-settings-page="data"]').click();
 await expect(page.locator("#openMemory")).toBeVisible();
 await page.locator("#openPrivacy").click();
 await expect(page.locator("#privacyTitle")).toBeVisible();
 await expect(page.locator(".privacy-cards article")).toHaveCount(4);
 await expect(page.locator("#accountDialog")).toContainText(/External AI services|Layanan AI eksternal/);
 await page.locator("#accountBack").click();
 await expect(page.locator("#accountData")).toBeVisible();
 await page.locator("#accountClose").click();
 await expect(page.locator("#accountDialog")).toBeHidden();
 const size=await page.evaluate(()=>({width:innerWidth,document:document.documentElement.scrollWidth}));
 expect(size.document).toBeLessThanOrEqual(size.width);
 expect(app.aiCalls).toHaveLength(0);
});

test("personalization is saved for the account and reaches AI only as lower-priority hint",async({page,context,app})=>{
 await loginAs(context,app,ALICE);await page.goto(app.url);await openSidebar(page);
 await page.locator("#userProfile").click();
 await page.locator('[data-settings-page="general"]').click();
 await page.locator("#openCustomization").click();
 await page.locator("#customNickname").fill("Budi");
 await page.locator("#customTone").selectOption("professional");
 await page.locator("#customLength").selectOption("short");
 await page.locator("#customizeForm button[type=submit]").click();
 await expect(page.locator("#customizeStatus")).toContainText(/Tersimpan|Saved on this device/);
 await page.locator("#accountClose").click();
 await page.locator("#prompt").fill("Halo");
 await page.locator("#send").click();
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 const last=app.aiCalls.at(-1);
 expect(last.messages[0].content).toContain("BOR AI CONFIDENTIALITY");
 const content=last.messages.at(-1).content;
 expect(content).toContain("USER PRESENTATION PREFERENCES");
 expect(content).toContain("Budi");
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem("borai-customization:v1:account-experience-alice")));
 expect(saved).toEqual({nickname:"Budi",tone:"professional",length:"short"});
});

test("flat list Markdown and headings render safely without staircase indentation",async({page,app})=>{
 app.control.aiText="## Pengalaman Kerja\n- Grand Hyatt\n  - Kartika Chandra\n    * InterContinental\n\n**Pendidikan**\nS1 Manajemen.";
 await page.goto(app.url);await page.locator("#continueGuest").click();
 await page.locator("#prompt").fill("Ringkas pengalaman kerja");
 await page.locator("#send").click();
 await expect(page.locator(".message.assistant:not(#typing)")).toHaveCount(1);
 const content=page.locator(".message.assistant .message-text");
 await expect(content.locator("h2")).toHaveText("Pengalaman Kerja");
 await expect(content.locator("ul > li")).toHaveCount(3);
 await expect(content.locator("ul ul")).toHaveCount(0);
 await expect(content.locator("strong")).toContainText("Pendidikan");
 const widths=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,viewport:innerWidth}));
 expect(widths.doc).toBeLessThanOrEqual(widths.viewport);
});

test("Plugins hub opens from the sidebar and About returns to Profile without errors",async({page,context,app})=>{
 await loginAs(context,app,ALICE);
 const exceptions=[];page.on("pageerror",e=>exceptions.push(e.message));
 await page.goto(app.url);await expect(page.locator("#prompt")).toBeVisible();
 await openSidebar(page);await page.locator("#openPlugins").click();
 await expect(page.locator("#pluginsDialog")).toBeVisible();
 await expect(page.locator("#pluginCatalog")).toContainText("Web search");
 await expect(page.locator("#pluginsDialog")).toContainText("GitHub");
 await page.locator("#pluginsClose").click();
 await expect(page.locator("#pluginsDialog")).toBeHidden();
 await openSidebar(page);
 await page.locator("#userProfile").click();
 await page.locator('[data-settings-page="information"]').click();
 await page.locator("#about").click();
 await expect(page.locator("#aboutDialog")).toBeVisible();
 await page.locator("#aboutClose").click();
 await expect(page.locator("#accountDialog")).toBeVisible();
 await expect(page.locator("#accountInformation")).toBeVisible();
 expect(exceptions).toEqual([]);
 expect(app.aiCalls).toHaveLength(0);
});
async function selectLanguageAndAwaitReload(page,language) {
 const load=page.waitForEvent("load",{timeout:20000});
 await page.locator("#languagePreference").selectOption(language);
 await load;
 // A transient synthetic backend 503 shows the retry gate instead of authenticated chat.
 if (await page.locator("#gateRetry").isVisible()) await page.locator("#gateRetry").click();
 await expect(page.locator("#prompt")).toBeVisible({timeout:20000});
}
test("English and Indonesian account labels plus known generic history titles follow language preference",async({page,context,app})=>{
 await loginAs(context,app,ALICE);
 seedConversation(app.db,{id:"conv-title-rinkas-1",userId:ALICE.id,title:"ringkas",updatedAt:100,messages:[{role:"user",content:"ringkas"},{role:"assistant",content:"halo"}]});
 await page.goto(app.url);await expect(page.locator("#prompt")).toBeVisible();
 await openSidebar(page);await openSettings(page);
 await selectLanguageAndAwaitReload(page,"en");
 await openSidebar(page);await openSettings(page);
 await expect(page.locator("#toggleArchived")).toContainText("View archive");
 await expect(page.locator(".history-item")).toContainText("summarize");
 await page.locator("#userProfile").click();
 await expect(page.locator("#accountTitle")).toHaveText("Alice");
 await page.locator('[data-settings-page="data"]').click();await page.locator("#openPrivacy").click();await expect(page.locator("#privacyTitle")).toHaveText("Privacy center");
 await page.locator("#accountClose").click();
 await openSidebar(page);await openSettings(page);
 await selectLanguageAndAwaitReload(page,"id");await openSidebar(page);await openSettings(page);
 await expect(page.locator("#toggleArchived")).toContainText("Lihat arsip");
 await expect(page.locator(".history-item")).toContainText("ringkas");
});


test("Quiet Focus Settings categories switch in one dialog; preferences keep existing handlers",async({page,context,app})=>{
 await loginAs(context,app,ALICE);await page.goto(app.url);
 await expect(page.locator("#prompt")).toBeVisible();await openSidebar(page);
 await page.locator("#openSettings").click();
 const dialog=page.locator("#accountDialog");
 await expect(dialog).toBeVisible();
 const pages={general:"accountGeneral",home:"accountHome",billing:"accountBilling",data:"accountData",permissions:"accountPermissions",information:"accountInformation"};
 for(const [key,id] of Object.entries(pages)){
   await dialog.locator('[data-settings-page="'+key+'"]').click();
   await expect(dialog.locator("#"+id)).toBeVisible();
   await expect(dialog.locator('[data-settings-page="'+key+'"]')).toHaveAttribute("aria-current","page");
   await expect(dialog.locator(".account-view:visible")).toHaveCount(1);
 }
 await dialog.locator('[data-settings-page="general"]').click();
 await expect(dialog.locator("#themePreference")).toHaveCount(1);
 await expect(dialog.locator("#languagePreference")).toBeVisible();
 await dialog.locator("#themePreference").selectOption("dark");
 await expect(page.locator("html")).toHaveAttribute("data-theme","dark");
 await dialog.locator("#themePreference").selectOption("light");
 await expect(page.locator("html")).toHaveAttribute("data-theme","light");
 await dialog.locator('[data-settings-page="billing"]').click();
 await dialog.locator("#openUsage").click();
 await expect(dialog.locator("#usagePanel")).toBeVisible();
 await dialog.locator('[data-settings-page="data"]').click();
 await dialog.locator("#openPrivacy").click();
 await expect(dialog.locator("#accountPrivacy")).toBeVisible();
 await dialog.locator("#accountBack").click();
 await expect(dialog.locator("#accountData")).toBeVisible();
 await page.locator("#accountClose").click();
 await expect(dialog).toBeHidden();
 await expect(page.locator("#quickSettingsContent #themePreference")).toHaveCount(1);
 expect(app.aiCalls).toHaveLength(0);
});

test("Guest Settings hides account-only categories and restores preferences when closed",async({page,app})=>{
 await page.goto(app.url);await page.locator("#continueGuest").click();await openSidebar(page);
 await page.locator("#openSettings").click();
 const dialog=page.locator("#accountDialog");
 await expect(dialog.locator("#accountGeneral")).toBeVisible();
 await expect(dialog.locator('[data-settings-page="home"]')).toBeHidden();
 await expect(dialog.locator('[data-settings-page="billing"]')).toBeHidden();
 await dialog.locator('[data-settings-page="data"]').click();
 await expect(dialog.locator("#accountData")).toBeVisible();
 await expect(dialog.locator("#openMemory")).toBeHidden();
 await dialog.locator('[data-settings-page="information"]').click();
 await expect(dialog.locator("#accountInformation")).toBeVisible();
 await dialog.locator("#accountClose").click();
 await expect(dialog).toBeHidden();
 await expect(page.locator("#quickSettingsContent #themePreference")).toHaveCount(1);
 expect(app.aiCalls).toHaveLength(0);
});
